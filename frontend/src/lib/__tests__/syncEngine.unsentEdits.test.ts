// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import {
  discardUnsentEdit, NOTE_CONFLICT_AUTO_RESOLVED_EVENT, resetPausedAutoConflicts, saveUnsentEditAsNote, type NoteConflictAutoResolvedDetail,
} from "@/lib/conflictResolution";
import envelopeV1 from "@/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json";
import envelopeV2 from "@/lib/encryptedNotes/__tests__/fixtures/envelope-v2.json";
import { saveEncryptedNoteCiphertext } from "@/lib/encryptedNotes/saveNote";
import { setCurrentUser } from "@/lib/localStore";
import { forgetSeenBodies, rememberServerBody } from "@/lib/noteBody";
import {
  enqueue, getOfflineQueueStorageKey, getQueue, getStoppedQueueItems, hasDueQueueItems, updateItem,
} from "@/lib/offlineQueue";
import { bootstrap, retryUnsentEdits, syncNow, resumeBootstrapOnOpen, teardown } from "@/lib/syncEngine";
import type { Note, User } from "@/types";

interface ServerNote { id: string; notebookId: string; title: string; content: string; contentText: string; contentFormat: string; version: number }

/** 与真实服务端相同的版本规则：带的版本号不对就拒绝。 */
const server = {
  notes: new Map<string, ServerNote>(),
  requests: [] as string[],
  /** 某次写入到达时先做的事，用来模拟“送的途中”。 */
  onWrite: null as null | (() => void),
  refuse: new Map<string, () => Response>(),
  answer(input: RequestInfo | URL, init?: RequestInit): Response {
    const request = input instanceof Request ? input : null;
    const url = new URL(request?.url ?? String(input), "https://sync.test");
    const method = init?.method ?? request?.method ?? "GET";
    const path = url.pathname.replace(/^\/api/, "");
    if (method !== "GET") this.requests.push(`${method} ${path}`);
    const refusal = this.refuse.get(`${method} ${path}`);
    if (refusal) return refusal();
    const id = path.match(/^\/notes\/([^/]+)$/)?.[1];
    if (method === "PUT" && id) {
      const body = JSON.parse(String(init?.body));
      const note = this.notes.get(id);
      const hook = this.onWrite;
      this.onWrite = null;
      hook?.();
      if (!note) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
      if (body.version !== undefined && body.version !== note.version) {
        return Response.json({ code: "VERSION_CONFLICT", currentVersion: note.version }, { status: 409 });
      }
      Object.assign(note, body, { version: note.version + 1 });
      return Response.json(note);
    }
    if (method === "POST" && path === "/notes") {
      const note = { version: 1, contentFormat: "markdown", ...JSON.parse(String(init?.body)) } as ServerNote;
      this.notes.set(note.id, note);
      return Response.json(note, { status: 201 });
    }
    if (id) {
      const note = this.notes.get(id);
      return note ? Response.json(note) : Response.json({ code: "NOT_FOUND" }, { status: 404 });
    }
    return Response.json(path === "/notebooks" ? [{ id: "mine", workspaceId: null }] : []);
  },
};

/** 服务器存下了，但回音没有传回来。 */
const loseNextAnswer = () => vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
  server.answer(input, init);
  throw new TypeError("Failed to fetch");
});

const note = (id: string, content: string, version: number): ServerNote =>
  ({ id, notebookId: "book", title: id, content, contentText: content, contentFormat: "markdown", version });
const edit = (noteId: string, content: string, version: number) => enqueue({
  type: "updateNote", noteId, url: `/notes/${noteId}`, method: "PUT",
  body: { title: noteId, content, contentText: content, contentFormat: "markdown", version },
});
const writes = () => server.requests.splice(0);

describe("没有送到服务器的修改", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.clear();
    localStorage.setItem("nowen-server-url", "https://sync.test");
    localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId: "alice" }))}.x`);
    setCurrentUser("alice");
    resetPausedAutoConflicts();
    forgetSeenBodies();
    Object.assign(server, { notes: new Map(), requests: [], onWrite: null, refuse: new Map() });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => server.answer(input, init)));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    setCurrentUser(null);
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const snapshotReads = () => vi.mocked(fetch).mock.calls.filter(([input]) =>
    new URL(String(input), "https://sync.test").pathname === "/api/notebooks").length;

  it("首次连接在补拉前就绪只读一轮，之后的重连仍重新补拉", async () => {
    const ready = bootstrap({ id: "alice" } as User, { waitForRealtime: true });
    expect(resumeBootstrapOnOpen()).toBe(true);
    await ready;
    expect(snapshotReads()).toBe(1);
    expect(resumeBootstrapOnOpen()).toBe(false);
    await syncNow();
    expect(snapshotReads()).toBe(2);
  });

  it("实时连接不可用仍补拉，超时后的连接不能复用已发出的请求", async () => {
    await bootstrap({ id: "alice" } as User, { waitForRealtime: true });
    expect(snapshotReads()).toBe(1);
    expect(resumeBootstrapOnOpen()).toBe(false);
  });

  it("等待连接时退出登录，旧账号不再拉取", async () => {
    const ready = bootstrap({ id: "alice" } as User, { waitForRealtime: true });
    teardown();
    await ready;
    expect(snapshotReads()).toBe(0);
    expect(resumeBootstrapOnOpen()).toBe(false);
  });

  it("有待发送的编辑时直接同步，不等实时连接", async () => {
    server.notes.set("n1", note("n1", "旧", 3));
    edit("n1", "新", 3);
    const ready = bootstrap({ id: "alice" } as User, { waitForRealtime: true });
    expect(resumeBootstrapOnOpen()).toBe(false);
    await ready;
    expect(server.notes.get("n1")?.content).toBe("新");
  });

  it("DCC-004: 送的途中又写了字，同一次同步接着送到，不会给自己多出一篇冲突副本", async () => {
    server.notes.set("n1", note("n1", "原来的", 3));
    edit("n1", "离线写的", 3);
    server.onWrite = () => edit("n1", "离线写的，又接着写", 3);

    expect(await syncNow()).toMatchObject({ ok: true, pending: 0 });
    expect(server.notes.get("n1")).toMatchObject({ content: "离线写的，又接着写", version: 5 });
    expect(writes()).toEqual(["PUT /notes/n1", "PUT /notes/n1"]);
  });

  it("DCC-004: 服务器其实已经存下、只是回音丢了，之后再写的内容接着送到，不产生冲突副本", async () => {
    server.notes.set("n1", note("n1", "原来的", 3));
    edit("n1", "弱网写的", 3);
    loseNextAnswer();
    expect(await syncNow()).toMatchObject({ pending: 1 });
    expect(server.notes.get("n1")).toMatchObject({ content: "弱网写的", version: 4 });

    // 没有接着写：服务器上就是这一份，不必再送。
    updateItem(getQueue()[0].id, { nextAttemptAt: undefined });
    const waiting = getQueue();
    expect(await syncNow()).toMatchObject({ ok: true, pending: 0 });
    expect(server.notes.get("n1")).toMatchObject({ content: "弱网写的", version: 4 });

    // 接着写了：正文是在自己刚存的那一份上改的。
    localStorage.setItem(getOfflineQueueStorageKey(), JSON.stringify(waiting));
    edit("n1", "弱网写的，又接着写", 3);
    expect(await syncNow()).toMatchObject({ ok: true, pending: 0 });
    expect([...server.notes.values()].map((row) => row.content)).toEqual(["弱网写的，又接着写"]);
    expect(writes()).toEqual(["PUT /notes/n1", "PUT /notes/n1", "PUT /notes/n1", "PUT /notes/n1"]);
  });

  it("DCC-004: 离线期间别处只是置顶或移动过，正文照常送到；正文也改过才保留两份", async () => {
    for (const [id, theirs] of [["moved", "原来的"], ["edited", "别处写的"]]) {
      rememberServerBody(note(id, "原来的", 3));
      edit(id, `${id} 离线写的`, 3);
      server.notes.set(id, note(id, theirs, 4));
    }
    expect(await syncNow()).toMatchObject({ pending: 0 });
    expect(server.notes.get("moved")).toMatchObject({ content: "moved 离线写的", version: 5 });
    expect(server.notes.get("edited")).toMatchObject({ content: "别处写的", version: 4 });
    expect([...server.notes.values()].map((row) => row.content)).toContain("edited 离线写的");
    expect(server.notes.size).toBe(3);
  });

  it("DCC-004: 断网只改了标题、别处只改了正文，两处都生效，不多出副本；标题两边都改了才保留两份", async () => {
    for (const [id, theirTitle] of [["renamed", "renamed"], ["clash", "别处改的标题"]]) {
      rememberServerBody(note(id, "原来的", 3));
      enqueue({ type: "updateNote", noteId: id, url: `/notes/${id}`, method: "PUT", body: { title: `${id} 断网改的标题`, version: 3 } });
      server.notes.set(id, { ...note(id, "别处写的", 4), title: theirTitle });
    }
    expect(await syncNow()).toMatchObject({ pending: 0 });
    expect(server.notes.get("renamed")).toMatchObject({ title: "renamed 断网改的标题", content: "别处写的", version: 5 });
    expect(server.notes.get("clash")).toMatchObject({ title: "别处改的标题", content: "别处写的", version: 4 });
    expect([...server.notes.values()].map((row) => row.title)).toContainEqual(expect.stringContaining("clash 断网改的标题"));
    expect(server.notes.size).toBe(3);
  });

  it("DCC-003: 正文冲突留了两份，同一条里的置顶和移动照样生效", async () => {
    server.notes.set("n1", note("n1", "别处写的", 9));
    edit("n1", "离线写的", 3);
    enqueue({ type: "updateNote", noteId: "n1", url: "/notes/n1", method: "PUT", body: { isPinned: 1, notebookId: "book" } });
    expect(getQueue()).toHaveLength(1);
    expect(await syncNow()).toMatchObject({ ok: true, pending: 0 });
    // 笔记本本来就是这个，不必再送。
    expect(server.notes.get("n1")).toMatchObject({ content: "别处写的", isPinned: 1, version: 10 });
    expect([...server.notes.values()].map((row) => row.content).sort()).toEqual(["别处写的", "离线写的"].sort());
  });

  it("DCC-004: 冲突没处理成时按间隔再试，不随每次同步反复提交；用户要求时马上再试", async () => {
    server.notes.set("n1", note("n1", "别处写的", 9));
    server.refuse.set("POST /notes", () => Response.json({ code: "DISK_FULL" }, { status: 507 }));
    edit("n1", "离线写的", 3);

    expect(await syncNow()).toMatchObject({ ok: true, pending: 1, versionConflicts: 1 });
    expect(writes()).toEqual(["PUT /notes/n1", "POST /notes"]);
    await syncNow();
    await syncNow();
    expect(writes()).toEqual([]);
    expect(hasDueQueueItems()).toBe(false);

    server.refuse.clear();
    await retryUnsentEdits(getQueue()[0].id);
    expect(writes()).toEqual(["POST /notes"]);
    expect(getQueue()).toEqual([]);
    expect(server.notes.get("n1")).toMatchObject({ content: "别处写的", version: 9 });
    expect([...server.notes.values()].map((row) => row.content).sort()).toEqual(["别处写的", "离线写的"].sort());
  });

  it("DCC-002: 重新登录或重新打开后，正在等待重试的修改马上送出", async () => {
    server.notes.set("n1", note("n1", "原来的", 1));
    edit("n1", "离线写的", 1);
    updateItem(getQueue()[0].id, { errorCode: "AUTH_REQUIRED", retryCount: 5, nextAttemptAt: Date.now() + 900_000 });
    await syncNow();
    expect(writes()).toEqual([]);

    await bootstrap({ id: "alice" } as User);
    expect(writes()).toEqual(["PUT /notes/n1"]);
    expect(getQueue()).toEqual([]);
  });

  it("DCC-003: 停下来的修改说明有几处要处理，可以只重试一处，也可以全部重试", async () => {
    for (const id of ["a", "b"]) {
      server.notes.set(id, note(id, "原来的", 1));
      server.refuse.set(`PUT /notes/${id}`, () => Response.json({ code: "FORBIDDEN" }, { status: 403 }));
      edit(id, `${id} 离线写的`, 1);
    }
    expect(await syncNow()).toMatchObject({ ok: false, pending: 2, error: "有 2 处修改没有送到服务器，需要你处理" });
    expect(getStoppedQueueItems()).toHaveLength(2);
    writes();

    await syncNow({ retryNow: true });
    expect(writes()).toEqual([]);
    await retryUnsentEdits(getQueue().find((item) => item.noteId === "b")!.id);
    expect(writes()).toEqual(["PUT /notes/b"]);

    server.refuse.clear();
    expect(await retryUnsentEdits()).toMatchObject({ ok: true, pending: 0 });
    expect(writes()).toEqual(["PUT /notes/a", "PUT /notes/b"]);
    expect(server.notes.get("a")).toMatchObject({ content: "a 离线写的" });
  });

  it("DCC-003: 服务器拒绝的修改可以另存成新笔记，确认存好才从队列去掉，原笔记不动", async () => {
    server.notes.set("n1", note("n1", "别人的笔记", 4));
    server.refuse.set("PUT /notes/n1", () => Response.json({ code: "FORBIDDEN" }, { status: 403 }));
    edit("n1", "没有权限时写的", 4);
    await syncNow();
    server.refuse.set("POST /notes", () => Response.json({ code: "DISK_FULL" }, { status: 507 }));
    await expect(saveUnsentEditAsNote(getQueue()[0])).rejects.toMatchObject({ status: 507 });
    expect(getQueue()).toHaveLength(1);

    server.refuse.delete("POST /notes");
    const shown = vi.fn();
    const onShown = (event: Event) => shown((event as CustomEvent<NoteConflictAutoResolvedDetail>).detail.note.content);
    window.addEventListener(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, onShown);
    const copy = await saveUnsentEditAsNote(getQueue()[0]);
    window.removeEventListener(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, onShown);
    expect(copy).toMatchObject({ title: "n1（未送达的修改）", content: "没有权限时写的" });
    expect(server.notes.get("n1")).toMatchObject({ content: "别人的笔记", version: 4 });
    expect(shown).toHaveBeenCalledWith("别人的笔记");
    expect(getQueue()).toEqual([]);
  });

  it("DCC-003: 新建时笔记本已经删除，另存时放进自己的笔记本", async () => {
    enqueue({ type: "createNote", noteId: "new", url: "/notes", method: "POST", body: { id: "new", notebookId: "gone", title: "", content: "离线写的", contentText: "离线写的", contentFormat: "markdown" } });
    server.refuse.set("POST /notes", () => Response.json({ code: "NOTEBOOK_TRASHED" }, { status: 400 }));
    await syncNow();
    expect(getStoppedQueueItems()).toHaveLength(1);
    const post = server.answer.bind(server);
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const inOwnNotebook = init?.method === "POST" && JSON.parse(String(init.body)).notebookId === "mine";
      if (inOwnNotebook) server.refuse.clear();
      return post(input, init);
    });
    expect(await saveUnsentEditAsNote(getQueue()[0])).toMatchObject({ notebookId: "mine", title: "无标题笔记（未送达的修改）", content: "离线写的" });
    expect(getQueue()).toEqual([]);
  });

  it("DCC-004: 加密笔记的冲突不自动处理，另存出来的仍是同一份密文", async () => {
    for (const [id, fixture] of [["v1", envelopeV1], ["v2", envelopeV2]] as const) {
      const content = JSON.stringify(fixture.envelope);
      const contentFormat = `encrypted-note-${id}`;
      server.notes.set(id, { ...note(id, content, 9), contentFormat });
      enqueue({ type: "updateNote", noteId: id, url: `/notes/${id}`, method: "PUT", body: { title: id, content, contentText: "", contentFormat, version: 3 } });
      await syncNow();
      const item = getQueue().find((queued) => queued.noteId === id)!;
      expect(item).toMatchObject({ conflict: true });
      expect(writes().filter((request) => request.startsWith("POST"))).toEqual([]);
      expect(await saveUnsentEditAsNote(item)).toMatchObject({ content, contentFormat, contentText: "" });
      expect(getQueue()).toEqual([]);
      writes();
    }
  });

  describe("加密笔记", () => {
    const [first, second, third] = [0, 1, 2].map((indent) => JSON.stringify(envelopeV1.envelope, null, indent));
    const secret = (content: string, version: number) =>
      ({ ...note("note-id", content, version), title: "加密的一篇", contentText: "", contentFormat: "encrypted-note-v1" });
    const save = (from: ServerNote, content: string) =>
      saveEncryptedNoteCiphertext({ ...from, userId: "alice" } as unknown as Note, content, new AbortController().signal);
    const disconnect = () => vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    beforeEach(() => {
      server.notes.set("note-id", secret(first, 3));
      rememberServerBody(secret(first, 3));
    });

    it("DCC-004: 断网写的加密正文送到时，别处改好的标题、置顶和移动都不动", async () => {
      disconnect();
      expect(await save(secret(first, 3), second)).toMatchObject({ __offlineQueued: true });
      server.notes.set("note-id", { ...secret(first, 5), title: "别处改的标题", notebookId: "别处移到的目录" });

      expect(await syncNow()).toMatchObject({ pending: 0 });
      expect(server.notes.get("note-id")).toMatchObject({ content: second, title: "别处改的标题", notebookId: "别处移到的目录", version: 6 });
      expect(getQueue()).toEqual([]);
    });

    it("DCC-004: 加密正文其实已经存下、只是回音丢了，断网又接着写，不会停在冲突上等用户处理", async () => {
      loseNextAnswer();
      await save(secret(first, 3), second);
      disconnect();
      await save(secret(second, 3), third);
      expect(server.notes.get("note-id")).toMatchObject({ content: second, version: 4 });

      expect(await syncNow()).toMatchObject({ pending: 0 });
      expect(server.notes.get("note-id")).toMatchObject({ content: third, version: 5 });
    });

    it("DCC-003: 断网写过之后恢复网络马上接着写，别处置顶过也直接存好，断网时改的标题一起送到", async () => {
      disconnect();
      await save(secret(first, 3), second);
      enqueue({ type: "updateNote", noteId: "note-id", url: "/notes/note-id", method: "PUT", body: { title: "断网改的标题" } });
      server.notes.set("note-id", secret(first, 4));

      expect(await save(secret(second, 3), third)).toMatchObject({ content: third, version: 5 });
      expect(server.notes.get("note-id")).toMatchObject({ content: third, title: "断网改的标题" });
      expect(getQueue()).toEqual([]);
    });

    it("DCC-004: 断网改的标题和别处改的不一样时，由用户决定，不盖掉别处的", async () => {
      disconnect();
      await save(secret(first, 3), second);
      enqueue({ type: "updateNote", noteId: "note-id", url: "/notes/note-id", method: "PUT", body: { title: "断网改的标题" } });
      server.notes.set("note-id", { ...secret(first, 4), title: "别处改的标题" });

      await expect(save(secret(second, 3), third)).rejects.toMatchObject({ status: 409 });
      await syncNow();
      expect(server.notes.get("note-id")).toMatchObject({ content: first, title: "别处改的标题", version: 4 });
      expect(getQueue()).toEqual([expect.objectContaining({ conflict: true, body: expect.objectContaining({ content: second, title: "断网改的标题" }) })]);
    });
  });

  it("DCC-007: 放弃之后不再提交，也不会另外多出笔记", async () => {
    server.notes.set("n1", note("n1", "服务器上的", 4));
    server.refuse.set("PUT /notes/n1", () => Response.json({ code: "NOTE_LOCKED" }, { status: 403 }));
    edit("n1", "不要了", 4);
    await syncNow();
    server.refuse.clear();
    writes();
    await discardUnsentEdit(getQueue()[0]);
    await syncNow({ retryNow: true });
    expect(writes()).toEqual([]);
    expect([...server.notes.values()].map((row) => row.content)).toEqual(["服务器上的"]);
  });

  it("服务器出错时说明还在等，不要求用户处理", async () => {
    server.refuse.set("PUT /notes/n1", () => new Response("Bad Gateway", { status: 502 }));
    edit("n1", "离线写的", 1);
    expect(await syncNow()).toMatchObject({ ok: false, error: "有 1 处修改还没有送到服务器，会自动重试" });
    expect(getStoppedQueueItems()).toEqual([]);
  });
});
