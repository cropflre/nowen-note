import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { getNote, putNote, putNoteListItems, setCurrentUser } from "@/lib/localStore";
import type { Note } from "@/types";

const sort = { sortBy: "updatedAt", sortOrder: "desc", pinnedFirst: true };
const body = "文".repeat(5000);
function note(i: number): Note {
  return {
    id: String(i).padStart(4, "0"), userId: "alice", notebookId: i === 1 ? "one" : "many",
    title: "test", content: body, contentText: body, version: 1,
    isTrashed: 0, isPinned: i < 154 ? 1 : 0, workspaceId: null,
    createdAt: String(i).padStart(4, "0"), updatedAt: "2026-12-01",
  } as Note;
}

describe("Web 离线列表", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    localStorage.setItem("nowen-server-url", "https://offline.test");
    setCurrentUser("alice");
  });
  afterEach(() => {
    setCurrentUser(null);
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("升级已有 v2 缓存后，索引能读取旧笔记且保留正文", async () => {
    const old = await openDB("nowen-cache-v2-https___offline_test-alice", 2, {
      upgrade(db) {
        const notes = db.createObjectStore("notes", { keyPath: "id" });
        notes.createIndex("by-notebook", "notebookId");
        notes.createIndex("by-trashed", "isTrashed");
        notes.createIndex("by-updated", "updatedAt");
      },
    });
    await old.put("notes", note(1));
    old.close();
    expect((await api.getNotesPage(sort)).items.map(item => item.id)).toEqual(["0001"]);
    expect((await getNote("0001"))?.content).toBe(body);
  });

  it("DCC-006: 本地分页按工作区隔离并拒绝跨账号续页", async () => {
    await putNoteListItems(Array.from({ length: 305 }, (_, i) => note(i)));
    await putNote({ ...note(900), workspaceId: "team" });
    await putNote({ ...note(901), isTrashed: 1 });
    const fullScan = vi.spyOn(IDBObjectStore.prototype, "getAll");
    const first = await api.getNotesPage(sort);
    expect(first.items).toHaveLength(150);
    expect(first.items.every(n => n.isPinned)).toBe(true);
    const second = await api.getNotesPage(sort, first.nextCursor!);
    const third = await api.getNotesPage(sort, second.nextCursor!);
    expect(third.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items, ...third.items].map(n => n.id);
    expect(ids.sort()).toEqual(Array.from({ length: 305 }, (_, i) => note(i).id));
    expect(fullScan).not.toHaveBeenCalled();
    setCurrentUser("bob");
    await expect(api.getNotesPage(sort, first.nextCursor!)).rejects.toThrow();
  });

  it("DCC-010: 摘要不覆盖完整正文，离线续页不会发送到服务端", async () => {
    await putNote(note(1));
    await putNoteListItems(Array.from({ length: 151 }, (_, i) => note(i)));
    const first = await api.getNotesPage({ ...sort, sortBy: "createdAt", sortOrder: "asc", pinnedFirst: false });
    expect(first.items[1].id).toBe("0001");
    expect(first.items[1].contentText).toHaveLength(2000);
    expect(first.items[1]).not.toHaveProperty("content");
    expect((await getNote("0001"))?.content).toBe(body);
    const scan = vi.spyOn(IDBObjectStore.prototype, "getAll");
    expect((await api.getNotes({ notebookId: "one" })).map(n => n.id)).toEqual(["0001"]);
    expect(scan).not.toHaveBeenCalled();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const last = await api.getNotesPage({ ...sort, sortBy: "createdAt", sortOrder: "asc", pinnedFirst: false }, first.nextCursor!);
    expect(last.items.map(n => n.id)).toEqual(["0150"]);
    expect(network).not.toHaveBeenCalled();
    await expect(api.getNotesPage(sort, "server-cursor")).rejects.toThrow();
  });
});
