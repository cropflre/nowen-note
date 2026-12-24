// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginNoteListPull, deleteNote, endNoteListPull, getAllNotes, getMeta, getNote, putNote, putNoteListItems, setCurrentUser,
} from "@/lib/localStore";
import { setLocalRepository, setLocalRepositoryStarting, type LocalRepository } from "@/lib/localRepository";
import { NOTE_LIST_BUCKETS, noteListBucket } from "@/lib/noteListBuckets";
import { getSyncSummary, syncNow } from "@/lib/syncEngine";
import type { Note, NoteListItem } from "@/types";

const token = (userId: string) => `x.${btoa(JSON.stringify({ userId }))}.x`;
const item = (index: number, extra: Partial<Note> & { treeParentId?: string } = {}) => ({
  id: `note-${index}`, userId: "alice", notebookId: "nb", workspaceId: null, title: `标题 ${index}`, contentText: `正文 ${index}`,
  isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0, version: 1, sortOrder: 0,
  createdAt: "2026-01-01 00:00:00", updatedAt: "2026-01-01 00:00:00", contentFormat: "markdown", treeParentId: "notebook:nb", creatorName: "alice", ...extra,
}) as unknown as NoteListItem;
/** 正文接口不返回目录位置和创建者。 */
const detail = (index: number, extra: Partial<Note> = {}) => ({
  ...Object.fromEntries(Object.entries(item(index)).filter(([key]) => key !== "treeParentId" && key !== "creatorName")),
  content: `完整正文 ${index}`, trashedAt: null, permission: "owner", ...extra, __detailCached: true,
}) as unknown as Note;

/** 按与真实服务端相同的规则回答：标记随内容变化，只回标记不同的组。 */
const server = {
  notes: [] as NoteListItem[],
  legacy: false,
  requests: [] as URL[],
  sentRows: 0,
  hold: null as Promise<void> | null,
  down: false,
  tag(rows: NoteListItem[]): string {
    let hash = 7;
    for (const char of JSON.stringify(rows)) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
    return hash.toString(36).padStart(8, "0").slice(-8);
  },
  async answer(input: RequestInfo | URL): Promise<Response> {
    const url = new URL(input instanceof Request ? input.url : String(input), "https://sync.test");
    this.requests.push(url);
    if (this.down) throw new TypeError("Failed to fetch");
    if (!url.pathname.endsWith("/notes")) return Response.json([]);
    const rows = this.notes.map((row) => ({ ...row }));
    if (this.hold) await this.hold;
    if (this.legacy) return Response.json(rows);
    const known = url.searchParams.get("listTags") ?? "";
    const groups = Array.from({ length: NOTE_LIST_BUCKETS }, (_, bucket) => rows.filter((row) => noteListBucket(row.id) === bucket));
    const tags = groups.map((group) => this.tag(group));
    const items = groups.filter((_, bucket) => known.slice(bucket * 8, bucket * 8 + 8) !== tags[bucket]).flat();
    this.sentRows += items.length;
    return Response.json({ tags: tags.join(""), items });
  },
  lists() { return this.requests.filter((url) => url.pathname.endsWith("/notes")); },
};

const sameGroup = (index: number) => server.notes.filter((row) => noteListBucket(row.id) === noteListBucket(`note-${index}`)).length;
async function pull(): Promise<number> {
  server.sentRows = 0;
  const result = await syncNow();
  expect(result.error).toBeUndefined();
  return server.sentRows;
}

describe("笔记列表增量补拉", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.clear();
    localStorage.setItem("nowen-server-url", "https://sync.test");
    localStorage.setItem("nowen-token", token("alice"));
    setCurrentUser("alice");
    Object.assign(server, { notes: Array.from({ length: 450 }, (_, index) => item(index)), legacy: false, requests: [], sentRows: 0, hold: null, down: false });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => server.answer(input)));
  });
  afterEach(() => {
    setCurrentUser(null);
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("分组编号与服务端固定一致，两端才能对上同一条笔记", () => {
    expect(NOTE_LIST_BUCKETS).toBe(64);
    expect(["", "a", "note-1", "0b336afc-0c9a-4c48-932c-9a4687393000", "local-笔记"].map(noteListBucket)).toEqual([5, 44, 19, 56, 19]);
  });

  it("DCC-005: 首次写入全部笔记，没有变化时不再下载也不改写缓存", async () => {
    expect(await pull()).toBe(450);
    expect((await getNote("note-449"))?.title).toBe("标题 449");
    const put = vi.spyOn(IDBObjectStore.prototype, "put");
    expect(await pull()).toBe(0);
    expect(put.mock.instances.filter((store) => (store as unknown as IDBObjectStore).name === "notes")).toHaveLength(0);
  });

  it("DCC-005: 一条笔记变化时只取它所在的一组，只改写这一条", async () => {
    await pull();
    server.notes[7] = item(7, { title: "新标题", version: 2 });
    const put = vi.spyOn(IDBObjectStore.prototype, "put");
    expect(await pull()).toBe(sameGroup(7));
    expect(put.mock.instances.filter((store) => (store as unknown as IDBObjectStore).name === "notes")).toHaveLength(1);
    expect((await getNote("note-7"))?.title).toBe("新标题");
    expect(await pull()).toBe(0);
  });

  it("DCC-010: 打开过的笔记保留正文和目录位置，也不会让列表重新下载", async () => {
    await pull();
    await putNote(detail(3));
    expect(await pull()).toBe(0);
    expect(await getNote("note-3")).toMatchObject({ content: "完整正文 3", treeParentId: "notebook:nb", creatorName: "alice" });
  });

  it("DCC-005: 本机改过或删过的笔记，下次补拉重新取所在的一组并恢复一致", async () => {
    await pull();
    await putNote(detail(5, { title: "只在本机改过的标题" }));
    expect(await pull()).toBe(sameGroup(5));
    expect((await getNote("note-5"))?.title).toBe("标题 5");
    await deleteNote("note-6");
    expect(await pull()).toBe(sameGroup(6));
    expect((await getNote("note-6"))?.title).toBe("标题 6");
    expect(await pull()).toBe(0);
  });

  it("DCC-004: 补拉期间本机写入或删除的笔记不会被更早的列表盖回去", async () => {
    let release = () => {};
    server.hold = new Promise((resolve) => { release = resolve; });
    const running = pull();
    await vi.waitFor(() => expect(server.lists()).toHaveLength(1));
    await putNote(detail(10, { title: "刚保存", version: 2, content: "刚保存的正文" }));
    await putNote(detail(11));
    await deleteNote("note-12");
    release();
    await running;
    server.hold = null;
    expect(await getNote("note-10")).toMatchObject({ title: "刚保存", version: 2, content: "刚保存的正文" });
    // 同一版本的正文与列表一致，照常补上列表才有的字段。
    expect(await getNote("note-11")).toMatchObject({ content: "完整正文 11", treeParentId: "notebook:nb" });
    expect(await getNote("note-12")).toBeUndefined();

    server.notes[10] = item(10, { title: "刚保存", version: 2 });
    server.notes = server.notes.filter((row) => row.id !== "note-12");
    await pull();
    expect(await getNote("note-10")).toMatchObject({ version: 2, content: "刚保存的正文", treeParentId: "notebook:nb" });
    expect(await getNote("note-12")).toBeUndefined();
    expect(await pull()).toBe(0);
  });

  it("DCC-005: 合并到一半失败时不记成已完成，下次重新取", async () => {
    const original = IDBObjectStore.prototype.put;
    let writes = 0;
    const broken = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function put(this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.name === "notes" && (writes += 1) > 250) throw new DOMException("quota", "QuotaExceededError");
      return original.call(this, value, key);
    });
    await syncNow();
    broken.mockRestore();
    expect((await getAllNotes()).length).toBeLessThan(450);
    expect(await pull()).toBe(450);
    expect(await getAllNotes()).toHaveLength(450);
    expect(await pull()).toBe(0);
  });

  it("DCC-005: 合并期间本机又改过的笔记，所在的一组不记成一致", async () => {
    const original = IDBObjectStore.prototype.put;
    let edited: Promise<void> | null = null;
    // 第二批写入时，第一批里的 note-20 已经合并完；这时本机把它改掉。
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function put(this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (!edited && this.name === "notes" && (value as Note).id === "note-300") edited = putNote(detail(20, { title: "合并期间改的标题" }));
      return original.call(this, value, key);
    });
    await pull();
    await edited;
    spy.mockRestore();
    expect((await getNote("note-20"))?.title).toBe("合并期间改的标题");
    expect(await pull()).toBe(sameGroup(20));
    expect((await getNote("note-20"))?.title).toBe("标题 20");
    expect(await pull()).toBe(0);
  });

  it("DCC-006: 等待期间换了账号，迟到的列表不写进新账号的缓存", async () => {
    let release = () => {};
    server.hold = new Promise((resolve) => { release = resolve; });
    const running = syncNow();
    await vi.waitFor(() => expect(server.lists()).toHaveLength(1));
    localStorage.setItem("nowen-token", token("bob"));
    setCurrentUser("bob");
    release();
    expect((await running).ok).toBe(false);
    expect(await getNote("note-1")).toBeUndefined();
    expect(await getMeta("lastSyncAt")).toBeUndefined();
    expect(getSyncSummary().state).not.toBe("error");
  });

  it("旧服务端返回完整数组时照常合并，每次都取完整列表", async () => {
    server.legacy = true;
    await pull();
    expect((await getNote("note-449"))?.title).toBe("标题 449");
    await pull();
    expect(server.lists().map((url) => url.searchParams.get("listTags"))).toEqual(["", ""]);
  });

  it("同时触发的多次补拉合并成先后两次，不会各拉一遍", async () => {
    await Promise.all([syncNow(), syncNow(), syncNow(), syncNow()]);
    expect(server.lists()).toHaveLength(2);
    expect(server.lists()[0].searchParams.get("listTags")).toBe("");
    expect(server.lists()[1].searchParams.get("listTags")).toHaveLength(NOTE_LIST_BUCKETS * 8);
    expect(server.sentRows).toBe(450);
  });

  it("DCC-001: 连不上服务器时如实报告失败，不更新同步时间", async () => {
    await pull();
    const before = getSyncSummary().lastSyncAt;
    server.down = true;
    const result = await syncNow();
    expect(result.ok).toBe(false);
    expect(getSyncSummary()).toMatchObject({ state: "error", lastSyncAt: before });
  });

  it("手机使用本机数据库时，不再把整份列表抄进浏览器缓存", async () => {
    setLocalRepository({} as LocalRepository);
    try {
      expect((await syncNow()).ok).toBe(true);
      expect(server.requests).toHaveLength(0);
    } finally {
      setLocalRepository(null);
    }
  });

  it("手机刚登录、本机数据库还在打开时先等它，打不开才改用浏览器缓存", async () => {
    let opened!: () => void, failed!: (error: Error) => void;
    setLocalRepositoryStarting(new Promise<void>((resolve) => { opened = resolve; }));
    const waiting = syncNow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.requests).toHaveLength(0);
    setLocalRepository({} as LocalRepository);
    opened();
    try {
      expect((await waiting).ok).toBe(true);
      expect(server.requests).toHaveLength(0);
    } finally { setLocalRepository(null); }

    setLocalRepositoryStarting(new Promise<void>((_resolve, reject) => { failed = reject; }));
    const fallback = syncNow();
    failed(new Error("数据库打不开"));
    expect((await fallback).ok).toBe(true);
    expect(server.sentRows).toBe(450);
  });

  it("合并几千条列表时，打开笔记不用等全部写完", async () => {
    await putNote(detail(1));
    const pending = await beginNoteListPull("personal");
    let merged = false;
    const merging = putNoteListItems(Array.from({ length: 4_000 }, (_, index) => item(index)), pending)
      .finally(() => { endNoteListPull(pending); merged = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await getNote("note-1"))?.content).toBe("完整正文 1");
    expect(merged).toBe(false);
    await merging;
    expect((await getNote("note-3999"))?.title).toBe("标题 3999");
  });
});
