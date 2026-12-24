import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";
import { getNote as getCachedNote, putNote, setCurrentUser } from "@/lib/localStore";
import { installNoteSyncSafety } from "@/lib/noteSyncSafety";
import { clearQueue, enqueue, getQueue, isStoppedQueueItem } from "@/lib/offlineQueue";
import type { Note } from "@/types";

const sort = { sortBy: "updatedAt", sortOrder: "desc", pinnedFirst: false };
const cached = (id: string, changes: Partial<Note> & { treeParentId?: string } = {}): Note => ({
  id, userId: "alice", workspaceId: null, notebookId: "book", treeParentId: "notebook:book", title: id, version: 3,
  content: `${id} 服务器上的`, contentText: `${id} 服务器上的`, contentFormat: "markdown",
  isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0, sortOrder: 0,
  createdAt: "2026-12-01 00:00:00", updatedAt: "2026-12-01 00:00:00", ...changes,
}) as Note;
const store = (...notes: Note[]) => Promise.all(notes.map((note) => putNote({ ...note, __detailCached: true })));
/** 编辑器就是这样保存的：送不到时抛出“已进入离线队列”。 */
const save = (id: string, data: Partial<Note>) => api.updateNote(id, data).catch((error) => {
  if (error?.code !== "OFFLINE_WRITE_QUEUED") throw error;
});
const edit = (noteId: string, body: Record<string, unknown>) =>
  enqueue({ type: "updateNote", noteId, url: `/notes/${noteId}`, method: "PUT", body });
const ids = (notes: { id: string }[]) => notes.map((note) => note.id).sort();

let online = false;
const server = vi.fn<[string, RequestInit | undefined], Response>();

installNoteSyncSafety();

describe("还没送到服务器的修改，打开和列出时都看得到", () => {
  beforeEach(() => {
    online = false;
    server.mockReset();
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => server(url, init)));
    localStorage.clear();
    localStorage.setItem("nowen-server-url", "https://reads.test");
    localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId: "alice" }))}.x`);
    setCurrentUser("alice");
  });
  afterEach(() => {
    setCurrentUser(null);
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("DCC-002: 断网改过的内容合到打开和列出的笔记上，缓存里仍是服务器的版本", async () => {
    await store(cached("a"), cached("b"));
    await save("a", { version: 3, title: "新标题", content: "断网写的", contentText: "断网写的", contentFormat: "markdown" });

    expect(await api.getNote("a")).toMatchObject({ title: "新标题", content: "断网写的", version: 3 });
    expect((await api.getNotesPage(sort)).items.find((note) => note.id === "a")).toMatchObject({ title: "新标题", contentText: "断网写的" });
    expect((await api.getNotes({ notebookId: "book" })).find((note) => note.id === "a")).toMatchObject({ title: "新标题" });
    expect(await getCachedNote("a")).toMatchObject({ title: "a", content: "a 服务器上的" });
  });

  it("DCC-002: 断网新建的笔记离开后还能打开，也在列表和所在的文件夹里", async () => {
    await store(cached("a"));
    const created = await api.createNote({ notebookId: "book", title: "", contentFormat: "markdown" });
    await save(created.id, { version: 1, title: "断网新建", content: "正文", contentText: "正文", contentFormat: "markdown" });
    await vi.waitFor(async () => expect(await getCachedNote(created.id)).toBeTruthy());

    expect(await api.getNote(created.id)).toMatchObject({ title: "断网新建", content: "正文", version: 1, notebookId: "book", userId: "alice" });
    expect(ids((await api.getNotesPage(sort)).items)).toEqual(ids([{ id: "a" }, created]));
    expect(ids(await api.getNotes({ treeParentId: "notebook:book" }))).toEqual(ids([{ id: "a" }, created]));
    expect(getQueue()).toHaveLength(1);
  });

  it("断网移动过的笔记出现在新的文件夹里，不再留在原来的", async () => {
    await store(cached("a"), cached("b"), cached("c", { notebookId: "other", treeParentId: "notebook:other" }));
    await save("a", { notebookId: "other" });
    expect(ids(await api.getNotes({ treeParentId: "notebook:other" }))).toEqual(["a", "c"]);
    expect(ids(await api.getNotes({ treeParentId: "notebook:book" }))).toEqual(["b"]);
    expect(ids(await api.getNotes({ notebookId: "other" }))).toEqual(["a", "c"]);
  });

  it("断网移进回收站的不再列出，收藏马上看得到", async () => {
    await store(cached("a"), cached("b"));
    await save("a", { isTrashed: 1 });
    await save("b", { isFavorite: 1 });
    expect(ids((await api.getNotesPage(sort)).items)).toEqual(["b"]);
    expect(ids(await api.getNotes({ isTrashed: "1" }))).toEqual(["a"]);
    expect(ids(await api.getNotes({ isFavorite: "1" }))).toEqual(["b"]);
  });

  it("往下翻页时也看得到没送到的修改", async () => {
    await store(...Array.from({ length: 160 }, (_, index) => cached(String(index).padStart(3, "0"))));
    const first = await api.getNotesPage(sort);
    const second = await api.getNotesPage(sort, first.nextCursor!);
    const last = second.items[second.items.length - 1].id;
    edit(last, { version: 3, title: "最后一篇改过" });
    expect((await api.getNotesPage(sort, first.nextCursor!)).items.find((note) => note.id === last)).toMatchObject({ title: "最后一篇改过" });
  });

  it("DCC-003: 断网时先置顶、移动、改标题，再写字，前面的修改都还在", async () => {
    edit("a", { isPinned: 1 });
    edit("a", { notebookId: "other" });
    edit("a", { version: 3, title: "只改标题", baseTitle: "a" });
    edit("a", { isLocked: 1 });
    expect(getQueue().map((item) => item.body)).toEqual([
      { isPinned: 1, notebookId: "other", version: 3, title: "只改标题", baseTitle: "a", isLocked: 1 },
    ]);
    edit("a", { version: 4, title: "又写了字", content: "正文", contentText: "正文" });
    expect(getQueue().map((item) => item.body)).toEqual([
      { isPinned: 1, notebookId: "other", isLocked: 1, version: 4, title: "又写了字", baseTitle: "a", content: "正文", contentText: "正文" },
    ]);
  });

  it("先后几处修改按顺序合上；只改属性的不改版本号；删除不影响显示的内容", async () => {
    await store(cached("a"));
    edit("a", { isPinned: 1 });
    expect(await api.getNote("a")).toMatchObject({ isPinned: 1, version: 3, content: "a 服务器上的" });
    edit("a", { version: 2, content: "第一次" });
    edit("a", { version: 2, content: "第二次" });
    expect(await api.getNote("a")).toMatchObject({ isPinned: 1, version: 2, content: "第二次" });
    enqueue({ type: "deleteNote", noteId: "b", url: "/notes/b", method: "DELETE", body: null });
    await store(cached("b"));
    expect(await api.getNote("b")).toMatchObject({ content: "b 服务器上的" });
  });

  it("联网后服务器的正文进缓存，页面上看到的仍是自己没送到的那一份", async () => {
    await store(cached("a"));
    edit("a", { version: 3, content: "断网写的", contentText: "断网写的" });
    online = true;
    server.mockImplementation(() => Response.json(cached("a", { version: 4, content: "别处写的", contentText: "别处写的" })));
    expect(await api.getNote("a")).toMatchObject({ content: "断网写的", version: 3 });
    await vi.waitFor(async () => expect(await getCachedNote("a")).toMatchObject({ content: "别处写的", version: 4 }));
  });

  it("DCC-002: 新建还没送到时，联网后接着写的内容并进同一条新建，不会先发一次注定 404 的保存", async () => {
    const created = await api.createNote({ notebookId: "book", title: "", contentFormat: "markdown" });
    online = true;
    server.mockImplementation(() => Response.json({ error: "missing" }, { status: 404 }));
    await save(created.id, { version: 1, title: "接着写", content: "接着写", contentText: "接着写", contentFormat: "markdown" });
    expect(server).not.toHaveBeenCalled();
    expect(getQueue()).toEqual([expect.objectContaining({ type: "createNote", body: expect.objectContaining({ title: "接着写", content: "接着写" }) })]);
  });

  it("DCC-002: 超时、限流和服务器出错的保存先留在本机，明确拒绝的不排队", async () => {
    online = true;
    for (const status of [408, 425, 429, 500, 503]) {
      clearQueue();
      server.mockImplementation(() => Response.json({ error: "later" }, { status }));
      await expect(api.updateNote("slow", { version: 3, content: `${status}` })).rejects.toMatchObject({ code: "OFFLINE_WRITE_QUEUED" });
      expect(getQueue().map((item) => item.body?.content)).toEqual([`${status}`]);
      expect(getQueue().some(isStoppedQueueItem)).toBe(false);
    }
    clearQueue();
    for (const status of [400, 403, 404, 413]) {
      server.mockImplementation(() => Response.json({ error: "no", code: "NO" }, { status }));
      await expect(api.updateNote("slow", { version: 3, content: `${status}` })).rejects.toMatchObject({ status });
    }
    expect(getQueue()).toEqual([]);
  });
});
