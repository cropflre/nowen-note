import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearQueue,
  discardNoteQueueItems,
  discardResolvedQueueItems,
  enqueue,
  flushQueue,
  generateLocalNoteId,
  getOfflineQueueStorageKey,
  getQueue,
  getQueueLength,
  replaceItem,
  retryQueueItem,
  subscribe,
  updateItem,
} from "@/lib/offlineQueue";

function seedIdentity() {
  localStorage.setItem("nowen-server-url", "http://sync-test.local");
  localStorage.setItem("nowen-token", "test.token.value");
}

function enqueueUpdate(noteId = "note-1", version = 1) {
  enqueue({
    type: "updateNote",
    noteId,
    url: `/notes/${noteId}`,
    method: "PUT",
    body: {
      title: "offline title",
      content: "{}",
      contentText: "offline title",
      contentFormat: "markdown",
      version,
    },
  });
}

describe("offlineQueue reliability", () => {
  it("DCC-003: 断网先改了标题，接着写的加密正文不带标题，合到一起两处都还在", () => {
    const update = (body: Record<string, unknown>) =>
      enqueue({ type: "updateNote", noteId: "secret", url: "/notes/secret", method: "PUT", body });
    update({ title: "断网改的标题", baseTitle: "原标题", version: 3 });
    update({ content: "密文", contentText: "", contentFormat: "encrypted-note-v1", version: 3 });
    expect(getQueue()).toHaveLength(1);
    expect(getQueue()[0].body).toEqual({
      title: "断网改的标题", baseTitle: "原标题", content: "密文", contentText: "", contentFormat: "encrypted-note-v1", version: 3,
    });
  });

  beforeEach(() => {
    localStorage.clear();
    seedIdentity();
    clearQueue();
  });

  it("DCC-006: 留给另一个账号的修改存进它自己的队列，现在的账号看不到，也不会替它送出去", async () => {
    const signIn = (userId: string) => localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId }))}.x`);
    signIn("alice");
    enqueueUpdate("note-1", 1);
    const alice = getOfflineQueueStorageKey();
    signIn("bob");
    enqueue({ type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT", body: { title: "后来的标题", version: 1 } }, { scope: alice });
    expect(getQueue()).toEqual([]);
    const fetchFn = vi.fn();
    await flushQueue(fetchFn);
    expect(fetchFn).not.toHaveBeenCalled();
    signIn("alice");
    expect(getQueue()).toEqual([expect.objectContaining({ body: expect.objectContaining({ title: "后来的标题", content: "{}" }) })]);
  });

  it("marks a VERSION_CONFLICT update as conflict without replaying currentVersion", async () => {
    enqueueUpdate("note-1", 1);
    const conflictEvents = vi.fn();
    window.addEventListener("offlineQueue:conflict", conflictEvents);
    const fetchFn = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 409,
      data: { code: "VERSION_CONFLICT", currentVersion: 5 },
    });

    const result = await flushQueue(fetchFn);
    const queue = getQueue();
    window.removeEventListener("offlineQueue:conflict", conflictEvents);

    expect(result).toEqual({ success: 0, failed: 1, remaining: 1 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      "/notes/note-1",
      "PUT",
      expect.objectContaining({ version: 1 }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(queue[0]).toEqual(expect.objectContaining({
      conflict: true,
      blocked: true,
      retryable: false,
      errorCode: "VERSION_CONFLICT",
      serverVersion: 5,
      retryCount: 0,
    }));
    expect(queue[0].localPayload).toEqual(expect.objectContaining({ version: 1, title: "offline title" }));
    expect(conflictEvents).not.toHaveBeenCalled();
  });

  it("目录重新锁上时被拒绝的移动会留着，解锁后自动发出去", async () => {
    enqueue({ type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT", body: { notebookId: "target" } });
    const fetchFn = vi.fn()
      .mockResolvedValueOnce({
        ok: false, status: 403,
        data: { code: "FOLDER_UNLOCK_REQUIRED", error: "目录“战略规划”设有密码，请先解锁" },
      })
      .mockResolvedValueOnce({ ok: true, status: 200, data: {} });

    expect(await flushQueue(fetchFn)).toEqual({ success: 0, failed: 1, remaining: 1 });
    expect(getQueue()[0]).toMatchObject({
      body: { notebookId: "target" }, retryable: true, retryCount: 0,
      errorCode: "FOLDER_UNLOCK_REQUIRED", message: "HTTP 403: 目录“战略规划”设有密码，请先解锁",
    });

    expect(await flushQueue(fetchFn)).toEqual({ success: 1, failed: 0, remaining: 0 });
  });

  it("does not automatically process an existing conflict item", async () => {
    enqueueUpdate("note-2", 2);
    await flushQueue(vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 409,
      data: { code: "VERSION_CONFLICT", currentVersion: 8 },
    }));

    const fetchFn = vi.fn();
    const result = await flushQueue(fetchFn);

    expect(result).toEqual({ success: 0, failed: 0, remaining: 1 });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(retryQueueItem(getQueue()[0].id)).toBe(false);
  });

  it("keeps a newer replacement when a stale conflict resolution tries to clear its snapshot", () => {
    enqueueUpdate("note-race", 2);
    const original = getQueue()[0];

    const replacement = replaceItem(original.id, {
      body: { ...original.body, content: "newer body", contentText: "newer body" },
      localPayload: { ...original.body, content: "newer body", contentText: "newer body" },
      conflict: true,
      errorCode: "VERSION_CONFLICT",
    });

    expect(replacement?.id).not.toBe(original.id);
    expect(discardResolvedQueueItems(original)).toEqual({
      discarded: false,
      remainingForNote: true,
      editedAgain: true,
    });
    expect(getQueue()).toEqual([
      expect.objectContaining({
        id: replacement?.id,
        noteId: "note-race",
        localPayload: expect.objectContaining({ content: "newer body" }),
      }),
    ]);
  });

  it("DCC-003: 冲突还在等处理时，后来的置顶送到了，也不能把冲突里的正文一起清掉", async () => {
    enqueueUpdate("note-1", 1);
    await flushQueue(vi.fn().mockResolvedValue({ ok: false, status: 409, data: { code: "VERSION_CONFLICT", currentVersion: 5 } }));
    enqueue({ type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT", body: { isPinned: 1 } });
    await flushQueue(vi.fn().mockResolvedValue({ ok: true, status: 200, data: { version: 6 } }));
    expect(getQueue()).toEqual([expect.objectContaining({ conflict: true, localPayload: expect.objectContaining({ title: "offline title", content: "{}" }) })]);
  });

  it("DCC-004: 冲突还在等处理时接着写，并进同一条，不会多出一篇副本", async () => {
    enqueue({ type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT", body: { content: "先写的", version: 1, isPinned: 1 } });
    await flushQueue(vi.fn().mockResolvedValue({ ok: false, status: 409, data: { code: "VERSION_CONFLICT", currentVersion: 5 } }));
    const conflictId = getQueue()[0].id;
    enqueue({ type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT", body: { content: "先写的，又接着写", version: 1 } });
    expect(getQueue()).toEqual([expect.objectContaining({
      id: conflictId, conflict: true, localPayload: { content: "先写的，又接着写", version: 1, isPinned: 1 },
    })]);
  });

  it("其他标签页送到或新增了修改时，本页的状态也跟着更新", () => {
    const listener = vi.fn();
    const stop = subscribe(listener);
    enqueueUpdate("note-1", 1);
    listener.mockClear();
    const key = Object.keys(localStorage).find((name) => name.startsWith("nowen-offline-queue:"))!;
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key: "something-else" }));
    expect(listener).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent("storage", { key }));
    expect(listener).toHaveBeenLastCalledWith(0);
    stop();
  });

  it("DCC-002: an offline change without a body keeps the body still waiting to be sent", async () => {
    const body = { title: "旧标题", content: "断网时写的正文", contentText: "断网时写的正文", contentFormat: "tiptap-json", version: 3 };
    const changes: Array<Record<string, unknown>> = [
      { title: "新标题", contentFormat: "tiptap-json", version: 5 },
      { isPinned: 1 },
      { notebookId: "book-2" },
    ];
    for (const change of changes) {
      for (const payload of [body, change]) {
        enqueue({ type: "updateNote", noteId: "note-offline", url: "/notes/note-offline", method: "PUT", body: payload });
      }
      const send = vi.fn().mockResolvedValue({ ok: true, status: 200, data: { version: 4 } });
      await flushQueue(send);
      // 正文是照着第 3 版写的：换成更新的版本号去交，会盖掉别处在第 4、5 版写的正文。
      expect(send.mock.calls.map((call) => call[2])).toEqual([{ ...body, ...change, version: 3 }]);
    }
  });

  it("lets a later trash intent replace an earlier conflicted update", async () => {
    enqueueUpdate("note-trash", 2);
    await flushQueue(vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 409,
      data: { code: "VERSION_CONFLICT", currentVersion: 5 },
    }));

    enqueue({
      type: "updateNote",
      noteId: "note-trash",
      url: "/notes/note-trash",
      method: "PUT",
      body: { isTrashed: 1 },
    });

    expect(getQueue()).toEqual([
      expect.objectContaining({
        noteId: "note-trash",
        type: "updateNote",
        body: { isTrashed: 1 },
      }),
    ]);
    expect(getQueue()[0].conflict).toBeUndefined();
  });

  it("lets a permanent delete intent replace an earlier conflicted update", async () => {
    enqueueUpdate("note-delete", 3);
    await flushQueue(vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 409,
      data: { code: "VERSION_CONFLICT", currentVersion: 6 },
    }));

    enqueue({
      type: "deleteNote",
      noteId: "note-delete",
      url: "/notes/note-delete",
      method: "DELETE",
      body: null,
    });

    expect(getQueue()).toEqual([
      expect.objectContaining({ noteId: "note-delete", type: "deleteNote" }),
    ]);
  });

  it("discards only queue items belonging to acknowledged deleted notes", () => {
    enqueueUpdate("deleted-a", 1);
    enqueueUpdate("kept-b", 1);

    expect(discardNoteQueueItems(["deleted-a"])).toBe(1);
    expect(getQueue().map((item) => item.noteId)).toEqual(["kept-b"]);
  });

  it("keeps normal server errors retryable", async () => {
    enqueueUpdate("note-4", 4);
    const fetchFn = vi.fn().mockResolvedValueOnce({ ok: false, status: 500, data: {} });

    const result = await flushQueue(fetchFn);
    const queue = getQueue();

    expect(result).toEqual({ success: 0, failed: 1, remaining: 1 });
    expect(queue[0].retryCount).toBe(1);
    expect(queue[0].retryable).toBe(true);
    expect(queue[0].body).toEqual(expect.objectContaining({ version: 4 }));
  });

  it("removes successful queued updates only after the server ACK", async () => {
    enqueueUpdate("note-5", 5);
    const fetchFn = vi.fn().mockResolvedValueOnce({ ok: true, status: 200, data: { id: "note-5", version: 6 } });

    const result = await flushQueue(fetchFn);

    expect(result).toEqual({ success: 1, failed: 0, remaining: 0 });
    expect(getQueueLength()).toBe(0);
  });

  it("does not discard a newer queued edit after a stale in-flight HTTP 200", async () => {
    enqueueUpdate("inflight-race", 2);
    let resolveRequest: ((value: { ok: boolean; status: number; data: { id: string; version: number } }) => void) | undefined;
    const fetchFn = vi.fn(() => new Promise<{ ok: boolean; status: number; data: { id: string; version: number } }>((resolve) => {
      resolveRequest = resolve;
    }));
    const replay = flushQueue(fetchFn);
    expect(fetchFn).toHaveBeenCalledOnce();
    enqueue({
      type: "updateNote", noteId: "inflight-race", url: "/notes/inflight-race", method: "PUT",
      body: { content: "newer edit", contentText: "newer edit", title: "newer", version: 2 },
    });
    resolveRequest?.({ ok: true, status: 200, data: { id: "inflight-race", version: 3 } });
    await replay;
    expect(getQueue()).toHaveLength(1);
    expect(getQueue()[0].body).toMatchObject({ content: "newer edit" });
  });
  it("makes concurrent manual and automatic flush callers await the same in-flight work", async () => {
    enqueueUpdate("note-race", 1);
    let resolveRequest: ((value: { ok: boolean; status: number; data: { id: string; version: number } }) => void) | undefined;
    const fetchFn = vi.fn(() => new Promise<{ ok: boolean; status: number; data: { id: string; version: number } }>((resolve) => {
      resolveRequest = resolve;
    }));

    const automatic = flushQueue(fetchFn);
    const manual = flushQueue(fetchFn);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(getQueueLength()).toBe(1);

    resolveRequest?.({ ok: true, status: 200, data: { id: "note-race", version: 2 } });
    await expect(Promise.all([automatic, manual])).resolves.toEqual([
      { success: 1, failed: 0, remaining: 0 },
      { success: 1, failed: 0, remaining: 0 },
    ]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("preserves a permanent client failure and its local payload instead of dropping it", async () => {
    enqueueUpdate("missing-note", 3);
    const fetchFn = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 404,
      data: { code: "NOT_FOUND", error: "Note not found" },
    });

    const result = await flushQueue(fetchFn);
    const item = getQueue()[0];

    expect(result).toEqual({ success: 0, failed: 1, remaining: 1 });
    expect(item).toEqual(expect.objectContaining({
      blocked: true,
      retryable: false,
      errorCode: "NOTE_NOT_FOUND",
    }));
    expect(item.localPayload).toEqual(expect.objectContaining({ version: 3, title: "offline title" }));
  });

  it("allows a manually retried non-conflict item to run again", async () => {
    enqueueUpdate("retry-note", 1);
    const itemId = getQueue()[0].id;
    updateItem(itemId, {
      blocked: true,
      retryable: true,
      errorCode: "NETWORK_ERROR",
      message: "offline",
      retryCount: 10,
    });

    expect(retryQueueItem(itemId)).toBe(true);
    expect(getQueue()[0]).toEqual(expect.objectContaining({ retryCount: 0 }));
    expect(getQueue()[0].blocked).toBeUndefined();

    const fetchFn = vi.fn().mockResolvedValueOnce({ ok: true, status: 200, data: { version: 2 } });
    await expect(flushQueue(fetchFn)).resolves.toEqual({ success: 1, failed: 0, remaining: 0 });
  });

  it("uses an RFC 4122 UUID for offline-created note ids", () => {
    expect(generateLocalNoteId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("treats an existing UUID create as an idempotent success", async () => {
    const noteId = generateLocalNoteId();
    enqueue({
      type: "createNote",
      noteId,
      url: "/notes",
      method: "POST",
      body: { id: noteId, notebookId: "nb-1", title: "offline note" },
    });

    const fetchFn = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 409,
      data: { code: "NOTE_ID_CONFLICT" },
    });

    await expect(flushQueue(fetchFn)).resolves.toEqual({ success: 1, failed: 0, remaining: 0 });
    expect(getQueueLength()).toBe(0);
  });
});
