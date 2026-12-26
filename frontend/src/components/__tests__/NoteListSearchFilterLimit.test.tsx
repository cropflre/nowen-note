// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import React, { act, useMemo, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { setLocalRepository } from "@/lib/localRepository";
import { installMobileLocalFirstBridge } from "@/lib/mobileLocalFirstBridge";
import type { NativeDatabase } from "@/lib/nativeDatabase";
import { NativeLocalRepository } from "@/lib/nativeLocalRepository";
import { ensureFileLibraryNote } from "@/lib/mobileLocalModuleBridge";
import type { NoteListItem } from "@/types";
import { EMPTY_SEARCH_FILTERS, type MobileSearchFilters } from "../noteList/mobileSearchFilters";
import { useNoteListQuery } from "../noteList/useNoteListQuery";

interface SqliteDatabase {
  run(sql: string, values?: unknown[]): void;
  getRowsModified(): number;
  prepare(sql: string): { bind(values: unknown[]): void; step(): boolean; getAsObject(): Record<string, unknown>; free(): void };
  close(): void;
}
const require = createRequire(import.meta.url);
const initSqlJs = require("sql.js") as (options: { wasmBinary: Uint8Array }) => Promise<{ Database: new () => SqliteDatabase }>;
let SQLite: Awaited<ReturnType<typeof initSqlJs>>;
let sqlite: SqliteDatabase;
let db: NativeDatabase;
let install: () => void;
let repository: NativeLocalRepository;
let restore: (() => void) | undefined;
let nodes: KnowledgeTreeNode[];
let root: Root;

const node = (id: string, parentId: string | null, resourceId: string, resourceType = "note", extra: Partial<KnowledgeTreeNode> = {}) => ({
  id, parentId, resourceId, resourceType, title: resourceId, nodeType: resourceType === "note" ? "note" : "folder", workspaceId: null,
  isDeleted: 0, isPasswordProtected: 0, access: { capabilities: { canView: true } }, ...extra,
}) as KnowledgeTreeNode;

const FOLDERS: Record<string, string> = { folder: "book", other: "other-book", contract: "contract-book", locked: "locked-book" };
/** 手机本机库一页 500 篇，这里准备 600 篇更新的笔记。 */
const NEWER = 600;
async function add(id: string, text: string, updatedAt: string, options: { favorite?: boolean; tags?: string[]; parent?: string } = {}) {
  await db.run(`INSERT INTO notes (id,userId,notebookId,title,content,contentText,createdAt,updatedAt)
    VALUES (?,'user',?,?,'{}',?,'2024',?)`, [id, FOLDERS[options.parent ?? "folder"], id, text, updatedAt]);
  if (options.favorite) await db.run("INSERT INTO favorites (userId,noteId,createdAt) VALUES ('user',?,'now')", [id]);
  for (const tag of options.tags ?? []) await db.run("INSERT INTO note_tags (noteId,tagId,createdAt) VALUES (?,?,'now')", [id, tag]);
  nodes.push(node(`node:${id}`, options.parent ?? "folder", id));
}

beforeAll(async () => { SQLite = await initSqlJs({ wasmBinary: readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")) }); });
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android" });
  localStorage.clear();
  localStorage.setItem("nowen-token", "test");
  sqlite = new SQLite.Database();
  db = {
    async run(sql, values = []) { sqlite.run(sql, values); return { changes: sqlite.getRowsModified() }; },
    async query<T>(sql: string, values: unknown[] = []) {
      const statement = sqlite.prepare(sql);
      try { statement.bind(values); const rows: T[] = []; while (statement.step()) rows.push(statement.getAsObject() as T); return rows; }
      finally { statement.free(); }
    },
    async transaction(work) { return work(db); },
    async close() { sqlite.close(); },
  };
  const source = readFileSync(require.resolve("../../lib/nativeDatabase.ts"), "utf8");
  const scopeCheck = source.match(/const SCOPE_CHECK = `([\s\S]*?)`;/)![1];
  const entityTypes = source.match(/const ENTITY_TYPE_CHECK = `([\s\S]*?)`;/)![1];
  for (const [, sql] of source.matchAll(/`(CREATE TABLE IF NOT EXISTS [\s\S]*?)`/g)) {
    sqlite.run(sql.replaceAll("${SCOPE_CHECK}", scopeCheck).replaceAll("${ENTITY_TYPE_CHECK}", entityTypes));
  }
  for (const book of Object.values(FOLDERS)) await db.run("INSERT INTO notebooks (id,userId,name,createdAt,updatedAt) VALUES (?,'user',?,'now','now')", [book, book]);
  for (const tag of ["t1", "t2"]) await db.run("INSERT INTO tags (id,userId,name,color,createdAt,updatedAt) VALUES (?,'user',?,'#000','now','now')", [tag, tag]);
  nodes = [node("folder", null, "book", "notebook"), node("other", null, "other-book", "notebook")];
  repository = new NativeLocalRepository({ db, attachments: {} as never, accountId: "account", userId: "user", getScopeKey: () => "personal" });
  vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockImplementation(async () => ({ nodes }));
  vi.spyOn(knowledgeTreeApi, "list").mockImplementation(async () => ({ nodes }));
  vi.spyOn(knowledgeTreeApi, "listShared").mockResolvedValue({ nodes: [] });
  vi.spyOn(api, "getSharedNoteIds").mockResolvedValue([]);
  setLocalRepository(repository);
  install = () => { restore = installMobileLocalFirstBridge(repository, db, "user"); };
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  restore?.(); restore = undefined; setLocalRepository(null); await db.close();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear();
});

/** 走列表真正用的查询流程，返回最后显示的笔记编号。 */
async function shown(searchQuery: string, filters: Partial<MobileSearchFilters>, folder = "folder"): Promise<string[]> {
  let latest: NoteListItem[] = [], loading = true;
  const actions = { setNotes: (notes: NoteListItem[]) => { latest = notes; }, setLoading: (value: boolean) => { loading = value; } };
  const state = {
    viewMode: "search", searchQuery, selectedNotebookId: "book", selectedTagIds: [], notes: [], activeNote: null, notesRefreshToken: 0, isLoading: false,
  };
  const searchFilters = { ...EMPTY_SEARCH_FILTERS, ...filters };
  function List() {
    const query = useNoteListQuery({
      contextShareNote: null, state, actions, searchFilters, dateFilter: null, pinnedFirst: false, selectedKnowledgeTreeParentId: folder,
      effectiveSortPref: useMemo(() => ({ by: "updatedAt", dir: "desc" }), []), currentFolderOnly: false,
      unlockedFolderIds: useMemo(() => new Set<string>(), []), folderPasswordSessionRevision: 0,
      notesRef: useRef<NoteListItem[]>([]), visibleFolderTreeNodesRef: useRef<KnowledgeTreeNode[]>([]), t: useMemo(() => (key: string) => key, []),
    } as unknown as Parameters<typeof useNoteListQuery>[0]);
    expect(query.notesLoadError).toBeNull();
    return null;
  }
  await act(async () => root.render(<List key={JSON.stringify([searchQuery, filters])} />));
  await vi.waitFor(() => expect(loading).toBe(false), { timeout: 10_000 });
  return latest.map((note) => note.id);
}

describe("手机本机库的搜索筛选", () => {
  beforeEach(() => install());

  it("目录、收藏、标签里有 500 篇以上更新的笔记时，较旧的匹配仍然找得到", async () => {
    for (let index = 0; index < NEWER; index++) await add(`new${index}`, "普通内容", `2026-12-${String(1 + (index % 28)).padStart(2, "0")}`, { favorite: true, tags: ["t1", "t2"] });
    await add("old", "合同正文", "2024-01-01", { favorite: true, tags: ["t1", "t2"] });

    expect(await shown("合同", { currentFolder: true })).toEqual(["old"]);
    expect(await shown("合同", { favorite: true })).toEqual(["old"]);
    expect(await shown("合同", { tagIds: ["t1"] })).toEqual(["old"]);
    expect(await shown("合同", { tagIds: ["t1", "t2"] })).toEqual(["old"]);
    expect(await shown("合同", { currentFolder: true, favorite: true, tagIds: ["t1", "t2"] })).toEqual(["old"]);
  });

  it("匹配太多时先按条件筛选再限制条数，不会只在最近 1000 条匹配里找", async () => {
    for (let index = 0; index < 1100; index++) await add(`new${index}`, "合同正文", "2026-12-01", { parent: "other" });
    await add("old", "合同正文", "2024-01-01", { favorite: true, tags: ["t1"] });
    expect(await shown("合同", { currentFolder: true })).toEqual(["old"]);
    expect(await shown("合同", { favorite: true, tagIds: ["t1"] })).toEqual(["old"]);
  });

  it("没有关键字只按条件筛选时，不局限于最近 500 篇", async () => {
    for (let index = 0; index < NEWER; index++) await add(`new${index}`, "普通内容", "2026-12-01", { parent: "other" });
    await add("old", "合同正文", "2024-01-01", { favorite: true, tags: ["t1"] });
    expect(await shown("", { favorite: true })).toEqual(["old"]);
    expect(await shown("", { tagIds: ["t1"] })).toEqual(["old"]);
    expect(await shown("", { currentFolder: true })).toEqual(["old"]);
  });

  it("DCC-009: 按目录名找到的笔记也要符合筛选条件，锁着的目录里的笔记不出现", async () => {
    nodes.push(
      node("contract", "folder", "contract-book", "notebook", { title: "合同归档" }),
      node("locked", "folder", "locked-book", "notebook", { title: "保密", isPasswordProtected: 1 }),
    );
    await add("inside-star", "别的内容", "2026-01-02", { favorite: true, parent: "contract" });
    await add("inside-plain", "别的内容", "2026-01-01", { parent: "contract" });
    await add("text-star", "合同正文", "2026-01-03", { favorite: true });
    await add("text-plain", "合同正文", "2026-01-04");
    await add("secret", "合同正文", "2026-01-05", { favorite: true, tags: ["t1"], parent: "locked" });
    expect((await shown("合同", {})).sort()).toEqual(["inside-plain", "inside-star", "text-plain", "text-star"]);
    expect((await shown("合同", { favorite: true })).sort()).toEqual(["inside-star", "text-star"]);
    expect(await shown("合同", { tagIds: ["t1"] })).toEqual([]);
    expect(await shown("", { favorite: true, currentFolder: true })).not.toContain("secret");
  });

  it("手机本机搜索也能一页页读完，修改时间相同的不重复也不漏", async () => {
    for (let index = 0; index < 400; index++) {
      await add(`n${String(index).padStart(3, "0")}`, "合同正文", `2026-01-0${1 + (index % 2)}`, { parent: index % 5 === 0 ? "locked" : "folder" });
    }
    nodes.push(node("locked", "folder", "locked-book", "notebook", { title: "保密", isPasswordProtected: 1 }));
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await api.searchPage("合同", { cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(seen.length);
    // 锁着的目录里的 80 篇不出现，也不会让后面的页提前结束。
    expect([...seen].sort()).toEqual(Array.from({ length: 400 }, (_, index) => index).filter((index) => index % 5 !== 0).map((index) => `n${String(index).padStart(3, "0")}`));
  });

  it("只选“笔记”类型、没有别的条件时，归档的笔记和不筛选时一样能搜到", async () => {
    await add("archived", "合同正文", "2026-01-01");
    await db.run("UPDATE notes SET isArchived=1");
    expect(await shown("合同", { resource: "note" })).toEqual(await shown("合同", {}));
    expect(await shown("合同", { resource: "note" })).toEqual(["archived"]);
    expect(await shown("合同", { resource: "diagram" })).toEqual([]);
  });
});

describe("手机本机库的笔记列表", () => {
  beforeEach(async () => {
    install();
    for (let index = 0; index < NEWER; index++) {
      await add(`n${String(index).padStart(3, "0")}`, "普通内容", `2026-12-${String(1 + (index % 28)).padStart(2, "0")}`, { favorite: true, tags: ["t1", "t2"] });
    }
    await add("old", "合同正文", "2024-01-01", { favorite: true, tags: ["t1", "t2"] });
  });

  it("超过 500 篇时标明后面还有，继续往下能读到最旧的一篇，刷新后仍停在读到的位置", async () => {
    let query!: ReturnType<typeof useNoteListQuery>, notes: NoteListItem[] = [];
    const notesRef = { current: notes };
    const actions = { setNotes: (next: NoteListItem[]) => { notes = notesRef.current = next; }, setLoading: () => undefined };
    const base = { viewMode: "all", searchQuery: "", selectedNotebookId: null, selectedTagIds: [], notes: [], activeNote: null, isLoading: false };
    const pref = { by: "updatedAt", dir: "desc" }, none = new Set<string>(), treeRef = { current: [] }, t = (key: string) => key;
    function List({ token }: { token: number }) {
      query = useNoteListQuery({
        contextShareNote: null, state: useMemo(() => ({ ...base, notesRefreshToken: token }), [token]), actions, searchFilters: EMPTY_SEARCH_FILTERS,
        dateFilter: null, pinnedFirst: true, selectedKnowledgeTreeParentId: undefined, effectiveSortPref: pref, currentFolderOnly: false,
        unlockedFolderIds: none, folderPasswordSessionRevision: 0, notesRef, visibleFolderTreeNodesRef: treeRef, t,
      } as unknown as Parameters<typeof useNoteListQuery>[0]);
      return null;
    }
    await act(async () => root.render(<List token={0} />));
    await vi.waitFor(() => expect(notes).toHaveLength(500));
    expect(query.pageCursor).not.toBeNull();
    await act(async () => query.loadMore());
    expect(notes).toHaveLength(NEWER + 1);
    expect(notes[NEWER].id).toBe("old");
    expect(query.pageCursor).toBeNull();

    const reads = vi.spyOn(repository, "listNotesPage");
    await act(async () => root.render(<List token={1} />));
    await vi.waitFor(() => expect(reads).toHaveBeenCalled());
    await vi.waitFor(() => expect(notes).toHaveLength(NEWER + 1));
    // 已经滑到很后面时一次读完，不用一页页重新核对目录密码。
    expect(reads).toHaveBeenCalledTimes(1);
    expect(query.pageCursor).toBeNull();
  });

  it("DCC-009: 各种排序下一页页读出来的顺序都和一次读完相同，锁着的目录里的笔记不出现", async () => {
    await db.run("UPDATE notes SET isPinned=1 WHERE id IN ('old','n007','n300')");
    await db.run("UPDATE notes SET createdAt=CASE WHEN rowid%2 THEN '2025-01-01' ELSE '2025-02-01' END");
    nodes.push(node("locked", "folder", "locked-book", "notebook", { title: "保密", isPasswordProtected: 1 }));
    for (let index = 0; index < 30; index++) await add(`secret${index}`, "普通内容", "2026-12-15", { parent: "locked" });
    const all = await api.getNotes();
    expect(all).toHaveLength(NEWER + 1);
    for (const sortBy of ["updatedAt", "createdAt"] as const) for (const sortOrder of ["desc", "asc"]) for (const pinnedFirst of [true, false]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.getNotesPage({ sortBy, sortOrder, pinnedFirst }, cursor);
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor && seen.length <= NEWER + 1);
      const direction = sortOrder === "asc" ? 1 : -1;
      const expected = [...all].sort((a, b) => (pinnedFirst ? Number(b.isPinned) - Number(a.isPinned) : 0)
        || (a[sortBy] < b[sortBy] ? -1 : a[sortBy] > b[sortBy] ? 1 : 0) * direction || (a.id < b.id ? -1 : 1));
      expect(seen, `${sortBy} ${sortOrder} ${pinnedFirst}`).toEqual(expected.map((item) => item.id));
    }
  });

  it("目录、收藏、标签和日历用的列表不会悄悄少掉 500 篇以外的笔记", async () => {
    for (const params of [{ notebookId: "book" }, { treeParentId: "folder" }, { isFavorite: "1" }, { projection: "metadata" }] as Record<string, string>[]) {
      expect((await api.getNotes(params)).map((item) => item.id), JSON.stringify(params)).toContain("old");
    }
    expect((await api.getNotesWithTag("t1")).map((item) => item.id)).toContain("old");
    expect((await api.getNotesWithTags(["t1", "t2"])).map((item) => item.id)).toContain("old");
    expect(await api.getNotes({ limit: "10" })).toHaveLength(10);
  });

  it("DCC-007: 笔记很多时，存放本机文件的隐藏笔记也只建一篇", async () => {
    const holder = await ensureFileLibraryNote(repository);
    await db.run("UPDATE notes SET updatedAt='2020-01-01' WHERE id=?", [holder]);
    expect(await ensureFileLibraryNote(repository)).toBe(holder);
    expect(await db.query("SELECT id,isArchived FROM notes WHERE title='本地文件'")).toEqual([{ id: holder, isArchived: 1 }]);
  });
});

it("浏览器和桌面端把条件交给服务器，旧服务器不认条件时也不显示没筛过的结果", async () => {
  setLocalRepository(null);
  const requests: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    requests.push(url);
    const ids = url.pathname.endsWith("/search") ? ["old", "outside", "unstarred"]
      : url.searchParams.has("treeParentId") ? ["old", "unstarred"]
      : url.searchParams.has("isFavorite") ? ["old", "outside"] : ["old", "outside", "unstarred"];
    return Response.json(ids.map((id) => ({ id, title: id, notebookId: "book", updatedAt: "2026-01-01" })));
  }));
  expect(await shown("合同", { currentFolder: true, favorite: true, tagIds: ["t2", "t1"] })).toEqual(["old"]);
  const search = requests.filter((url) => url.pathname.endsWith("/search"));
  expect(search.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { q: "合同", treeParentId: "folder", isFavorite: "1", tagIds: "t1,t2", listPageSize: "150", pinnedFirst: "1" },
  ]);
});

it("新服务器已经筛过，不再逐个条件读整个列表核对", async () => {
  setLocalRepository(null);
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    requests.push(new URL(String(input), "http://localhost").pathname);
    return Response.json({ items: [{ id: "old", title: "old", notebookId: "book", updatedAt: "2026-01-01" }], nextCursor: null });
  }));
  expect(await shown("合同", { currentFolder: true, favorite: true, tagIds: ["t2", "t1"] })).toEqual(["old"]);
  expect(requests).toEqual(["/api/search"]);
});

it("只选条件不输关键字时，只读这几个条件的列表，不读全部笔记", async () => {
  setLocalRepository(null);
  const requests: URL[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    requests.push(url);
    const ids = url.searchParams.has("isFavorite") ? ["old", "unstarred-elsewhere"] : ["newer", "old"];
    return Response.json(ids.map((id) => ({ id, title: id, notebookId: "book", updatedAt: "2026-01-01" })));
  }));
  expect(await shown("", { currentFolder: true, favorite: true })).toEqual(["old"]);
  expect(requests.map((url) => [url.searchParams.get("treeParentId"), url.searchParams.get("isFavorite"), url.searchParams.get("sortBy")]))
    .toEqual([["folder", null, "updatedAt"], [null, "1", "updatedAt"]]);
});

it("仅此设备模式按本机目录筛选，同样不受条数上限影响", async () => {
  localStorage.clear();
  install();
  for (let index = 0; index < NEWER; index++) await add(`new${index}`, "合同正文", "2026-12-01", { parent: "other" });
  await add("old", "合同正文", "2024-01-01", { favorite: true });
  for (const text of ["合同", ""]) {
    expect(await shown(text, { currentFolder: true }, "notebook:book")).toEqual(["old"]);
    expect(await shown(text, { currentFolder: true, favorite: true }, "notebook:book")).toEqual(["old"]);
    expect(await shown(text, { currentFolder: true, favorite: true }, "notebook:other-book")).toEqual([]);
  }
});
