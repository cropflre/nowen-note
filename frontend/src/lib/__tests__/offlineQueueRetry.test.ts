import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { offlineQueueFetch } from "@/lib/offlineQueueFetch";
import {
  enqueue,
  flushQueue,
  getQueue,
  getStoppedQueueItems,
  hasDueQueueItems,
  updateItem,
  type OfflineQueueFetch,
} from "@/lib/offlineQueue";

const claims = (payload: object) => `header.${btoa(JSON.stringify(payload))}.signature`;
const OLD_TOKEN = claims({ userId: "user-1", jti: "session-1", tver: 1, iat: 1 });
const NEW_TOKEN = claims({ userId: "user-1", jti: "session-1", tver: 1, iat: 2 });
const MINUTE = 60_000;

const ok = (version: number) => ({ ok: true, status: 200, data: { version } });
const failure = (status: number, code?: string) => ({ ok: false, status, data: code ? { code } : {} });
const update = (noteId: string, body: Record<string, unknown> = { content: `${noteId} 的正文`, version: 1 }) =>
  enqueue({ type: "updateNote", noteId, url: `/notes/${noteId}`, method: "PUT", body });
const sent = (send: { mock: { calls: unknown[][] } }) => send.mock.calls.map((call) => String(call[0]).split("/").pop());

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T08:00:00Z"));
  localStorage.clear();
  localStorage.setItem("nowen-server-url", "http://sync-test.local");
  localStorage.setItem("nowen-token", OLD_TOKEN);
  localStorage.setItem("nowen-refresh-token", "refresh-1");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("离线修改的重放", () => {
  it("DCC-003: 旧版本断网保存的加密笔记因为带着目录和锁定状态被拒绝，升级后只送改过的内容", async () => {
    update("secret");
    const key = Object.keys(localStorage).find((name) => name.startsWith("nowen-offline-queue:"))!;
    const changed = { title: "加密的一篇", content: "密文", contentText: "", contentFormat: "encrypted-note-v1", version: 3 };
    const whole = { id: "secret", userId: "user-1", notebookId: "__nowen_root_documents__", isLocked: 0, isPinned: 0, tags: [], ...changed };
    localStorage.setItem(key, JSON.stringify(getQueue().map((item) => ({
      ...item, body: whole, localPayload: whole, blocked: true, retryable: false, errorCode: "KNOWLEDGE_CAPABILITY_FORBIDDEN", lastHttpStatus: 403,
    }))));
    expect(getStoppedQueueItems()).toEqual([]);
    expect(getQueue()[0]).toMatchObject({ body: changed, note: { notebookId: "__nowen_root_documents__", userId: "user-1" } });
    const send = vi.fn().mockResolvedValue(ok(4));
    await flushQueue(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][2]).toEqual(changed);
    expect(getQueue()).toEqual([]);
  });

  it("DCC-002: 断网超过登录有效期，恢复后先续期再把离线修改送到服务器", async () => {
    update("note-1");
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("Authorization");
      requests.push(`${init?.method} ${new URL(input, "http://sync-test.local").pathname} ${authorization === `Bearer ${NEW_TOKEN}` ? "新令牌" : authorization ? "旧令牌" : ""}`.trim());
      if (String(input).endsWith("/auth/refresh")) return Response.json({ token: NEW_TOKEN });
      if (authorization !== `Bearer ${NEW_TOKEN}`) return Response.json({ code: "TOKEN_INVALID" }, { status: 401 });
      return Response.json({ id: "note-1", version: 2 });
    }));

    expect(await flushQueue(offlineQueueFetch)).toEqual({ success: 1, failed: 0, remaining: 0 });
    expect(requests).toEqual(["PUT /api/notes/note-1 旧令牌", "POST /api/auth/refresh", "PUT /api/notes/note-1 新令牌"]);
  });

  it("DCC-002: 登录确实失效时保留离线修改，重新登录后自动送出，其余修改不逐条去试", async () => {
    update("note-1");
    update("note-2");
    const send = vi.fn<Parameters<OfflineQueueFetch>, ReturnType<OfflineQueueFetch>>().mockResolvedValue(failure(401, "TOKEN_REVOKED"));

    expect(await flushQueue(send)).toMatchObject({ success: 0, remaining: 2 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(getStoppedQueueItems()).toEqual([]);
    expect(getQueue()[0]).toMatchObject({ errorCode: "AUTH_REQUIRED", body: { content: "note-1 的正文" } });

    send.mockResolvedValue(ok(2));
    expect(await flushQueue(send, { retryNow: true })).toEqual({ success: 2, failed: 0, remaining: 0 });
  });

  it("DCC-003: 旧版本因为登录过期、限流或连续出错停住的修改，升级后自动继续", async () => {
    for (const [noteId, state] of [
      ["expired", { errorCode: "TOKEN_INVALID", lastHttpStatus: 401, retryable: false }],
      ["limited", { errorCode: "HTTP_429", lastHttpStatus: 429, retryable: false }],
      ["exhausted", { errorCode: "MAX_RETRY_REACHED", lastHttpStatus: 502, retryCount: 10 }],
      ["forbidden", { errorCode: "FORBIDDEN", lastHttpStatus: 403, retryable: false }],
    ] as const) {
      update(noteId);
      updateItem(getQueue().find((item) => item.noteId === noteId)!.id, { blocked: true, ...state });
    }
    const send = vi.fn().mockResolvedValue(ok(2));

    expect(await flushQueue(send)).toMatchObject({ success: 3, remaining: 1 });
    // 没有权限属于永久失败，等用户处理，不自动去撞。
    expect(getStoppedQueueItems().map((item) => item.noteId)).toEqual(["forbidden"]);
  });

  it("限流按服务器给的时间等，期间不再发任何请求", async () => {
    update("note-1");
    update("note-2");
    const send = vi.fn().mockResolvedValueOnce({ ...failure(429), retryAfterMs: 5 * MINUTE }).mockResolvedValue(ok(2));

    await flushQueue(send);
    expect(getStoppedQueueItems()).toEqual([]);
    vi.advanceTimersByTime(4 * MINUTE);
    expect(hasDueQueueItems()).toBe(false);
    await flushQueue(send);
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2 * MINUTE);
    expect(hasDueQueueItems()).toBe(true);
    expect(await flushQueue(send)).toMatchObject({ success: 2, remaining: 0 });
  });

  it("连不上服务器时逐步拉长间隔，不会试满次数就永久停住", async () => {
    update("note-1");
    const send = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const waits: number[] = [];
    for (let round = 0; round < 14; round += 1) {
      await flushQueue(send);
      waits.push((getQueue()[0].nextAttemptAt! - Date.now()) / 1000);
      // 切换标签页会多次触发自动同步，没到时间不能再发。
      await flushQueue(send);
      expect(send).toHaveBeenCalledTimes(round + 1);
      vi.setSystemTime(getQueue()[0].nextAttemptAt!);
    }
    expect(waits.slice(0, 6)).toEqual([30, 60, 120, 300, 900, 900]);
    expect(getStoppedQueueItems()).toEqual([]);

    send.mockResolvedValue(ok(2));
    expect(await flushQueue(send)).toMatchObject({ success: 1, remaining: 0 });
  });

  it("用户要求重试或网络刚恢复时不等间隔", async () => {
    update("note-1");
    const send = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(ok(2));
    await flushQueue(send);
    expect(await flushQueue(send)).toMatchObject({ success: 0, remaining: 1 });
    expect(await flushQueue(send, { retryNow: true })).toMatchObject({ success: 1, remaining: 0 });
  });

  it("一篇笔记总是出错时，不拦住其他笔记的修改", async () => {
    update("broken");
    update("good-1");
    update("good-2");
    const send = vi.fn(async (url: string) => (url.endsWith("broken") ? failure(500) : ok(2)));
    expect(await flushQueue(send)).toMatchObject({ success: 2, failed: 1, remaining: 1 });
    expect(getQueue()).toMatchObject([{ noteId: "broken", retryCount: 1, lastHttpStatus: 500 }]);

    // 之后新产生的修改先发，出过错的排在后面。
    vi.advanceTimersByTime(MINUTE);
    update("good-3");
    await flushQueue(send);
    expect(sent(send).slice(-2)).toEqual(["good-3", "broken"]);
  });

  it("服务器对所有修改都出错时，一轮只试几条", async () => {
    for (let index = 0; index < 20; index += 1) update(`note-${index}`);
    const send = vi.fn().mockResolvedValue(failure(503));
    await flushQueue(send);
    expect(send).toHaveBeenCalledTimes(3);
    expect(hasDueQueueItems()).toBe(false);
    expect(getQueue()).toHaveLength(20);
  });

  it("DCC-007: 新建没送到时不抢先发后面的删除，免得已删除的笔记又冒出来", async () => {
    enqueue({ type: "createNote", noteId: "new", url: "/notes", method: "POST", body: { id: "new", title: "离线新建" } });
    enqueue({ type: "deleteNote", noteId: "new", url: "/notes/new", method: "DELETE", body: null });
    update("other");
    const send = vi.fn(async (url: string) => (url === "/notes" ? failure(500) : ok(2)));
    await flushQueue(send);
    expect(sent(send)).toEqual(["notes", "other"]);

    vi.advanceTimersByTime(MINUTE);
    send.mockImplementation(async () => ok(1));
    expect(await flushQueue(send)).toMatchObject({ success: 2, remaining: 0 });
    expect(send.mock.calls.slice(2).map((call) => `${(call as unknown[])[1]} ${call[0]}`)).toEqual(["POST /notes", "DELETE /notes/new"]);
  });

  it("DCC-004: 重放途中又写了字，接着用服务器刚确认的版本送出，不把自己的修改当成冲突", async () => {
    update("note-1", { content: "离线写的", version: 4 });
    const send = vi.fn()
      .mockImplementationOnce(async () => {
        update("note-1", { content: "离线写的，又接着写", version: 4 });
        return ok(5);
      })
      .mockImplementation(async (_url, _method, body) => (body.version === 5 ? ok(6) : { ok: false, status: 409, data: { code: "VERSION_CONFLICT", currentVersion: 5 } }));

    expect(await flushQueue(send)).toMatchObject({ failed: 0, remaining: 1, continued: true });
    expect(await flushQueue(send)).toEqual({ success: 1, failed: 0, remaining: 0 });
    expect(send.mock.calls.map((call) => call[2])).toEqual([
      { content: "离线写的", version: 4 },
      { content: "离线写的，又接着写", version: 5 },
    ]);
  });

  it("DCC-004: 途中写的字基于别的版本时不改版本号，由服务器判断冲突", async () => {
    update("note-1", { content: "离线写的", version: 4 });
    const send = vi.fn()
      .mockImplementationOnce(async () => {
        updateItem(getQueue()[0].id, { body: { content: "照着第 7 版写的", version: 7 } });
        return ok(5);
      })
      .mockResolvedValue({ ok: false, status: 409, data: { code: "VERSION_CONFLICT", currentVersion: 8 } });
    await flushQueue(send);
    await flushQueue(send);
    expect(send.mock.calls[1][2]).toEqual({ content: "照着第 7 版写的", version: 7 });
    expect(getQueue()[0]).toMatchObject({ conflict: true, serverVersion: 8 });
  });

  it("等了超过 7 天的正文仍会自动送出，没有版本保护的操作交给用户决定", async () => {
    update("content", { content: "出差前写的", version: 3 });
    enqueue({ type: "createNote", noteId: "new", url: "/notes", method: "POST", body: { id: "new", title: "新笔记" } });
    update("pin", { isPinned: 1 });
    vi.advanceTimersByTime(8 * 24 * 60 * MINUTE);
    const send = vi.fn().mockResolvedValue(ok(4));

    expect(await flushQueue(send)).toMatchObject({ success: 2, remaining: 1 });
    expect(getStoppedQueueItems()).toMatchObject([{ noteId: "pin", errorCode: "QUEUE_ITEM_EXPIRED", retryable: true }]);
  });

  it("一次没有回音的请求会按时放弃，不把后面的同步一直堵住", async () => {
    update("note-1");
    vi.stubGlobal("fetch", vi.fn((_input: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const replay = flushQueue(offlineQueueFetch);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(await replay).toMatchObject({ failed: 1, remaining: 1 });
    expect(getQueue()[0]).toMatchObject({ errorCode: "NETWORK_ERROR", retryable: true });
  });

  it("大正文在慢网络上有足够的时间传完", async () => {
    update("note-1", { content: "长".repeat(1_500_000), version: 1 });
    vi.stubGlobal("fetch", vi.fn((_input: string, init?: RequestInit) => new Promise((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      setTimeout(() => resolve(Response.json({ version: 2 })), 3 * MINUTE);
    })));
    const replay = flushQueue(offlineQueueFetch);
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(await replay).toMatchObject({ success: 1, remaining: 0 });
  });

  it("DCC-001: 上网认证页或代理返回的页面不算服务器的答复，修改留着等会儿再送", async () => {
    update("saved");
    enqueue({ type: "deleteNote", noteId: "deleted", url: "/notes/deleted", method: "DELETE", body: null });
    const page = (status: number) => new Response("<!doctype html><title>请先登录网络</title>", { status });
    vi.stubGlobal("fetch", vi.fn(async (_input: string, init?: RequestInit) => page(init?.method === "DELETE" ? 404 : 200)));

    expect(await flushQueue(offlineQueueFetch)).toMatchObject({ success: 0, failed: 2, remaining: 2 });
    expect(getStoppedQueueItems()).toEqual([]);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ version: 2, success: true })));
    expect(await flushQueue(offlineQueueFetch, { retryNow: true })).toMatchObject({ success: 2, remaining: 0 });
  });

  it("内容超过代理允许的大小时停下来等用户处理，不反复上传", async () => {
    update("large");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>413 Request Entity Too Large</html>", { status: 413 })));
    await flushQueue(offlineQueueFetch);
    vi.advanceTimersByTime(60 * MINUTE);
    await flushQueue(offlineQueueFetch, { retryNow: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getStoppedQueueItems()).toMatchObject([{ noteId: "large", lastHttpStatus: 413, localPayload: { content: "large 的正文" } }]);
  });

  it("DCC-003: 新建其实已经送到、只是没收到回音时，后来写进去的内容仍会送到", async () => {
    const create = { id: "new", notebookId: "book", title: "离线新建" };
    enqueue({ type: "createNote", noteId: "new", url: "/notes", method: "POST", body: create });
    const send = vi.fn().mockRejectedValueOnce(new TypeError("回音丢了"));
    await flushQueue(send);
    update("new", { content: "之后写的", version: 1 });
    send.mockResolvedValueOnce({ ok: false, status: 409, data: { code: "NOTE_ID_CONFLICT" } }).mockResolvedValueOnce(ok(2));

    expect(await flushQueue(send)).toMatchObject({ remaining: 1, continued: true });
    expect(await flushQueue(send)).toMatchObject({ success: 1, remaining: 0 });
    expect(send.mock.calls[2].slice(0, 3)).toEqual([
      "/notes/new", "PUT", { notebookId: "book", title: "离线新建", content: "之后写的", version: 1 },
    ]);
  });

  it("DCC-003: 正在新建时又写了字，建好之后接着用更新送到", async () => {
    enqueue({ type: "createNote", noteId: "new", url: "/notes", method: "POST", body: { id: "new", notebookId: "book", title: "离线新建" } });
    const send = vi.fn().mockImplementationOnce(async () => {
      update("new", { content: "建的时候写的", version: 1 });
      return { ok: true, status: 201, data: { id: "new", version: 1 } };
    }).mockResolvedValueOnce(ok(2));
    await flushQueue(send);
    expect(await flushQueue(send)).toMatchObject({ success: 1, remaining: 0 });
    expect(send.mock.calls[1].slice(0, 3)).toEqual([
      "/notes/new", "PUT", { notebookId: "book", title: "离线新建", content: "建的时候写的", version: 1 },
    ]);
  });

  it("DCC-004: 送去的时候又写了字而服务器判定冲突，留下的是最新写的内容", async () => {
    update("note-1", { content: "离线写的", version: 4 });
    await flushQueue(vi.fn(async () => {
      update("note-1", { content: "离线写的，又接着写", version: 4 });
      return { ok: false, status: 409, data: { code: "VERSION_CONFLICT", currentVersion: 9 } };
    }));
    expect(getQueue()).toMatchObject([{ conflict: true, serverVersion: 9, localPayload: { content: "离线写的，又接着写" } }]);
  });

  it("DCC-002: 本机存不下时明确报错，不能让界面说“已存本机”", () => {
    update("note-1");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("满了", "QuotaExceededError"); });
    expect(() => update("note-2")).toThrow();
    full.mockRestore();
    expect(getQueue().map((item) => item.noteId)).toEqual(["note-1"]);
  });

  it("同一浏览器的几个标签页轮流重放，不会同时把一条修改发两遍", async () => {
    // 两个标签页各有一份模块，共用 localStorage 和浏览器的锁。
    const queues = new Map<string, Promise<unknown>>();
    const request = (name: string, options: { mode?: string }, run: () => Promise<unknown>) => {
      if (options.mode === "shared") return run();
      const next = (queues.get(name) ?? Promise.resolve()).then(run, run);
      queues.set(name, next.catch(() => undefined));
      return next;
    };
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { locks: { request } }));
    update("note-1");
    vi.resetModules();
    const otherTab = await import("@/lib/offlineQueue");
    expect(otherTab.flushQueue).not.toBe(flushQueue);
    const send = vi.fn(() => new Promise<Awaited<ReturnType<OfflineQueueFetch>>>((resolve) => setTimeout(() => resolve(ok(2)), 1_000)));

    const both = Promise.all([flushQueue(send), otherTab.flushQueue(send)]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await both).toEqual([
      { success: 1, failed: 0, remaining: 0 },
      { success: 0, failed: 0, remaining: 0 },
    ]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
