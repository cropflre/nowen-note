import React, { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NoteList from "../NoteList";
import { useKnowledgeTreeReload } from "@/hooks/useKnowledgeTreeReload";
import { revealKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { MOBILE_LITE_SCROLL_LIST_TOP_EVENT } from "@/lib/mobileLiteMode";
import type { Note, NoteListItem } from "@/types";
import { installMobileWebStartupBridge } from "@/lib/mobileWebStartupBridge";
import { setLocalRepository, type LocalRepository } from "@/lib/localRepository";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mock = vi.hoisted(() => ({
  state: {} as ReturnType<typeof import("@/store/AppContext")["useApp"]>["state"],
  listeners: new Set<() => void>(),
  getNotes: vi.fn(),
  getNotesPage: vi.fn(),
  sharedIds: vi.fn(async () => []),
  tree: vi.fn(async () => ({ nodes: [] })),
  shared: vi.fn(async () => ({ nodes: [] })),
  searchPage: vi.fn(),
  t: (key: string) => key,
  native: false,
}));
function update(patch: Partial<typeof mock.state>) {
  mock.state = { ...mock.state, ...patch };
  mock.listeners.forEach((listener) => listener());
}
const actions = {
  setNotes: (notes: NoteListItem[]) => update({ notes }),
  setLoading: (isLoading: boolean) => update({ isLoading }),
  refreshNotes: vi.fn(), refreshNotebooks: vi.fn(), setMobileView: vi.fn(),
};
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: useSyncExternalStore(
    (listener) => { mock.listeners.add(listener); return () => { mock.listeners.delete(listener); }; },
    () => mock.state,
  ) }),
  useAppActions: () => actions,
}));
vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init: () => undefined }, useTranslation: () => ({ t: mock.t }) }));
vi.mock("@/lib/api", () => ({
  api: { getNotes: mock.getNotes, getNotesPage: mock.getNotesPage, searchPage: mock.searchPage, getSharedNoteIds: mock.sharedIds },
  getCurrentWorkspace: () => "personal", getServerUrl: () => "", getBaseUrl: () => "",
  isNativeCapacitor: () => mock.native, isAndroidInvalidServerUrl: () => false, broadcastLogout: vi.fn(),
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: {
  list: mock.tree, listShared: mock.shared,
} }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({
  prefs: { showNoteListUpdatedTime: true, showNoteListDividers: false, noteListTitleOnly: false }, setPref: vi.fn(),
}) }));
vi.mock("@/hooks/useNoteLoader", () => ({ useNoteLoader: () => ({ loadNote: vi.fn(), cancelNoteLoad: vi.fn() }) }));
vi.mock("@/lib/realtime", () => ({ realtime: { connect: vi.fn(), on: () => () => {} } }));
vi.mock("@/lib/exportService", () => ({}));
vi.mock("@/components/CreateNoteMenu", () => ({ default: () => null }));
vi.mock("@/components/ContextMenu", () => ({ default: () => null }));
vi.mock("@/components/ShareModal", () => ({ default: () => null }));
vi.mock("@/components/KnowledgeTreePermissionsDialog", () => ({ default: () => null }));
vi.mock("framer-motion", () => ({
  motion: { div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & {
    initial?: unknown; animate?: unknown; exit?: unknown; transition?: unknown; layout?: unknown; layoutDependency?: unknown;
  }>(({ initial, animate, exit, transition, layout, layoutDependency, ...props }, ref) => {
    void [initial, animate, exit, transition, layout, layoutDependency];
    return <div ref={ref} {...props} />;
  }) },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

function note(index: number): NoteListItem {
  return {
    id: `note-${index}`, userId: "owner", notebookId: "folder", workspaceId: null,
    title: `文档 ${index}`, contentText: "正文", sortOrder: index,
    isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
    version: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01",
  };
}

describe("three-column note list reveal", () => {
  let root: Root;
  let host: HTMLDivElement;
  let scrolled: string[];
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mock.native = false;
    mock.listeners.clear();
    mock.state = {
      viewMode: "notebook", selectedNotebookId: "folder", selectedKnowledgeTreeParentId: "parent",
      selectedTagIds: [], searchQuery: "", notes: [], notebooks: [], tags: [],
      activeNote: null, isLoading: false, noteListCollapsed: false, notesRefreshToken: 0,
      noteLoadingState: { pendingNoteId: null },
    } as unknown as typeof mock.state;
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    scrolled = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: function (this: HTMLElement) {
      scrolled.push(this.dataset.noteListNoteId || "");
    } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("loads all-notes pages near the viewport edge, preserving edits and sharing status", async () => {
    update({ viewMode: "all", selectedNotebookId: null, selectedKnowledgeTreeParentId: undefined });
    const items = Array.from({ length: 150 }, (_, i) => note(i));
    mock.getNotesPage.mockResolvedValueOnce({ items, nextCursor: "next" })
      .mockResolvedValueOnce({ items: [note(149), note(150)], nextCursor: null });
    await act(async () => root.render(<NoteList />));
    expect(mock.getNotesPage).toHaveBeenCalledTimes(1);
    expect(mock.state.notes).toHaveLength(150);
    await act(async () => update({ notes: [...items.slice(0, 149), { ...note(149), title: "edited" }] }));
    const viewport = host.querySelector<HTMLElement>('[data-note-list-scroll-viewport="virtual"]')!;
    await act(async () => {
      viewport.scrollTop = 11_390;
      viewport.dispatchEvent(new Event("scroll"));
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(mock.getNotesPage).toHaveBeenLastCalledWith(expect.objectContaining({ sortBy: "updatedAt" }), "next");
    expect(mock.getNotesPage).toHaveBeenCalledTimes(2);
    expect(mock.state.notes).toHaveLength(151);
    expect(mock.state.notes[149].title).toBe("edited");
    expect(mock.sharedIds).toHaveBeenCalledTimes(1);
  });

  it("列表还在读取时不显示「0 条笔记」，读完才报篇数", async () => {
    update({ viewMode: "all", selectedNotebookId: null, selectedKnowledgeTreeParentId: undefined });
    let finish!: (page: unknown) => void;
    mock.getNotesPage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<NoteList />));
    const count = () => host.querySelector('[role="status"]')!.textContent;
    expect(count()).toBe("common.loading");
    await act(async () => finish({ items: [note(0)], nextCursor: null }));
    expect(count()).toBe("common.noteCount");
  });

  it("手机浏览器也按页读取笔记列表，不会一次要回全部笔记", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 15) Mobile", onLine: true, maxTouchPoints: 5 });
    const uninstall = installMobileWebStartupBridge({ force: true });
    try {
      update({ viewMode: "all", selectedNotebookId: null, selectedKnowledgeTreeParentId: undefined });
      mock.getNotesPage.mockResolvedValueOnce({ items: [note(0)], nextCursor: null });
      await act(async () => root.render(<NoteList />));
      expect(mock.getNotesPage).toHaveBeenCalledTimes(1);
      expect(mock.getNotes).not.toHaveBeenCalled();
    } finally { uninstall?.(); }
  });

  it("手机登录后本机数据还没准备好时先向服务器要一页，准备好以后只读本机", async () => {
    mock.native = true;
    update({ viewMode: "all", selectedNotebookId: null, selectedKnowledgeTreeParentId: undefined });
    mock.getNotesPage.mockResolvedValueOnce({ items: [note(0)], nextCursor: "server-position" })
      .mockResolvedValue({ items: [note(1), note(2)], nextCursor: null });
    await act(async () => root.render(<NoteList />));
    expect(mock.getNotesPage).toHaveBeenCalledTimes(1);
    expect(mock.getNotes).not.toHaveBeenCalled();
    setLocalRepository({} as LocalRepository);
    try {
      await act(async () => update({ notesRefreshToken: 1 }));
      // 本机数据打开后这个函数换成读本机，服务器给的位置不能带过去。
      expect(mock.getNotesPage.mock.calls.map((call) => call[1])).toEqual([undefined, undefined]);
      expect(mock.state.notes.map((item) => item.id)).toEqual(["note-1", "note-2"]);
    } finally { setLocalRepository(null); }
  });

  it("keeps the loaded page on failure and discards a late retry after changing views", async () => {
    update({ viewMode: "all", selectedNotebookId: null, selectedKnowledgeTreeParentId: undefined });
    const items = Array.from({ length: 150 }, (_, i) => note(i));
    let resolve!: (page: unknown) => void;
    mock.getNotesPage.mockResolvedValueOnce({ items, nextCursor: "more" })
      .mockRejectedValueOnce(new Error("network"))
      .mockImplementationOnce(() => new Promise(finish => { resolve = finish; }));
    await act(async () => root.render(<NoteList />));
    const viewport = host.querySelector<HTMLElement>('[data-note-list-scroll-viewport="virtual"]')!;
    await act(async () => {
      viewport.scrollTop = 11_390;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(mock.state.notes).toHaveLength(150);
    const retry = [...host.querySelectorAll("button")].find(button => button.textContent === "noteList.retryLoad");
    await act(async () => retry!.click());
    mock.getNotes.mockResolvedValueOnce([note(550)]);
    await act(async () => update({ viewMode: "favorites" }));
    await act(async () => resolve({ items: [note(150)], nextCursor: null }));
    expect(mock.state.notes.map(item => item.id)).toEqual(["note-550"]);
  });

  it("shares tree reads with the mobile drawer but refreshes the note list independently", async () => {
    const loaded = vi.fn();
    function Drawer() {
      useKnowledgeTreeReload("mobile", true, loaded);
      return null;
    }
    mock.getNotes.mockResolvedValue([]);
    update({ folderTreeRefreshToken: 0 });
    await act(async () => root.render(<><NoteList /><Drawer /></>));
    expect(mock.tree).toHaveBeenCalledTimes(1);
    expect(mock.shared).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(new Event("nowen:knowledge-tree-changed")));
    expect(loaded).toHaveBeenCalledTimes(2);
    mock.getNotes.mockClear();
    await act(async () => update({ notesRefreshToken: 1 }));
    expect(mock.getNotes).toHaveBeenCalledOnce();
    expect(mock.tree).toHaveBeenCalledTimes(2);
    expect(mock.shared).toHaveBeenCalledTimes(2);
    await act(async () => update({ notesRefreshToken: 2, folderTreeRefreshToken: 1 }));
    expect(mock.tree).toHaveBeenCalledTimes(3);
    expect(mock.shared).toHaveBeenCalledTimes(3);
  });

  it("waits for the selected directory response, then reveals once and allows explicit repeat reveal", async () => {
    mock.getNotes.mockResolvedValueOnce([note(0)]);
    await act(async () => root.render(<NoteList />));
    let finish!: (notes: NoteListItem[]) => void;
    mock.getNotes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => {
      update({ activeNote: note(40) as Note, selectedKnowledgeTreeParentId: "another-parent" });
      revealKnowledgeTreeNote("note-40", false);
    });
    expect(mock.getNotes).toHaveBeenLastCalledWith(expect.objectContaining({ treeParentId: "another-parent", includeDescendants: "0" }));
    expect(scrolled).toEqual([]);
    await act(async () => finish([note(0), note(40)]));
    expect(scrolled).toEqual(["note-40"]);
    await act(async () => update({ activeNote: { ...note(40), version: 2 } as Note, notes: [note(0), { ...note(40), title: "保存后" }] }));
    expect(scrolled).toEqual(["note-40"]);
    await act(async () => revealKnowledgeTreeNote("note-40"));
    expect(scrolled).toEqual(["note-40", "note-40"]);
  });

  it.each([10_000, 50_000])("keeps rendering bounded while revealing the last of %i notes", async (count) => {
    const notes = Array.from({ length: count }, (_, index) => note(index));
    mock.getNotes.mockResolvedValue(notes);
    const renderedRows = () => host.querySelectorAll("[data-note-list-note-id]").length;
    await act(async () => root.render(<NoteList />));
    expect(mock.state.notes).toHaveLength(count);
    expect(host.querySelector('[data-note-list-note-id="note-0"]')).not.toBeNull();
    // A 600px viewport and the overscan rows should stay small regardless of collection size.
    expect(renderedRows()).toBeLessThanOrEqual(32);
    const last = notes[count - 1];
    await act(async () => update({ activeNote: last as Note }));
    expect(host.querySelector(`[data-note-list-note-id="${last.id}"]`)).not.toBeNull();
    expect(renderedRows()).toBeLessThanOrEqual(32);
    expect(mock.getNotes).toHaveBeenCalledTimes(1);
    expect(mock.sharedIds).toHaveBeenCalledTimes(1);
  });

  it("reveals an offscreen virtual row and preserves manual scroll during saves and refreshes", async () => {
    const notes = Array.from({ length: 200 }, (_, index) => note(index));
    mock.getNotes.mockResolvedValue(notes);
    await act(async () => root.render(<NoteList />));
    const viewport = host.querySelector<HTMLElement>('[data-note-list-scroll-viewport="virtual"]')!;
    expect(host.querySelector('[data-note-list-note-id="note-175"]')).toBeNull();
    await act(async () => update({ activeNote: note(175) as Note }));
    expect(viewport.scrollTop).toBe(13480);
    expect(host.querySelector('[data-note-list-note-id="note-175"]')).not.toBeNull();
    await act(async () => { viewport.scrollTop = 2000; viewport.dispatchEvent(new Event("scroll", { bubbles: true })); });
    await act(async () => update({ activeNote: { ...note(175), version: 2 } as Note, notes: [...notes] }));
    expect(viewport.scrollTop).toBe(2000);
    await act(async () => update({ notesRefreshToken: 1 }));
    expect(viewport.scrollTop).toBe(2000);
    await act(async () => revealKnowledgeTreeNote("note-175", false));
    expect(viewport.scrollTop).toBe(13480);
  });

  it("keeps mind map search hits out of the note list, where they could not be opened", async () => {
    const hit = { notebookId: "folder", updatedAt: "2026-01-01", isFavorite: 0, isPinned: 0, snippet: "" };
    mock.searchPage.mockResolvedValue({ filtered: true, nextCursor: null, items: [
      { ...hit, id: "note-1", title: "笔记结果", resourceType: "note" },
      { ...hit, id: "map-1", title: "流程图结果", resourceType: "mindmap", notebookId: "" },
      { ...hit, id: "note-2", title: "旧服务端结果" },
    ] });
    update({ viewMode: "search", searchQuery: "结果" });
    await act(async () => root.render(<NoteList />));
    expect(mock.state.notes.map((item) => item.id)).toEqual(["note-1", "note-2"]);
  });

  const hit = (index: number) => ({
    id: `note-${index}`, title: `结果 ${index}`, notebookId: "folder", updatedAt: "2026-01-01", isFavorite: 0, isPinned: 0, snippet: "",
  });
  const hits = (from: number, count: number) => Array.from({ length: count }, (_, index) => hit(from + index));

  it("搜索结果滚到底继续加载，读完后才附上按目录名找到的笔记，换关键字从头开始", async () => {
    mock.tree.mockResolvedValue({ nodes: [
      { id: "root", parentId: null, resourceType: "notebook", nodeType: "folder", title: "结果归档", resourceId: "archive" },
      { id: "child", parentId: "root", resourceType: "note", nodeType: "note", title: "只有目录名对得上", resourceId: "in-folder", access: { capabilities: { canView: true } } },
    ] } as never);
    mock.searchPage.mockResolvedValueOnce({ items: hits(0, 150), nextCursor: "0.150", filtered: true })
      .mockResolvedValueOnce({ items: hits(149, 151), nextCursor: "0.300", filtered: true })
      .mockResolvedValueOnce({ items: [], nextCursor: "1.0", filtered: true })
      .mockResolvedValueOnce({ items: hits(300, 5), nextCursor: null, filtered: true });
    update({ viewMode: "search", searchQuery: "结果" });
    await act(async () => root.render(<NoteList />));
    expect(host.querySelector('[role="status"]')?.textContent).toBe("noteList.matchCount+");
    expect(mock.state.notes).toHaveLength(150);

    const scroll = async (top: number) => act(async () => {
      const viewport = host.querySelector<HTMLElement>('[data-note-list-scroll-viewport="virtual"]')!;
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await scroll(18_500);
    expect(mock.searchPage).toHaveBeenLastCalledWith("结果", expect.objectContaining({ cursor: "0.150" }));
    // 第 149 篇跨页重复，只留一份。
    expect(mock.state.notes.map((item) => item.id)).toEqual(hits(0, 300).map((item) => item.id));

    // 中间一页是空的也要接着读，不能当成没有了。
    await scroll(40_000);
    expect(mock.searchPage).toHaveBeenCalledTimes(4);
    expect(mock.state.notes.map((item) => item.id)).toEqual([...hits(0, 305).map((item) => item.id), "in-folder"]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("noteList.matchCount");

    mock.searchPage.mockResolvedValueOnce({ items: hits(900, 1), nextCursor: null, filtered: true });
    await act(async () => update({ searchQuery: "别的" }));
    expect(mock.searchPage).toHaveBeenLastCalledWith("别的", expect.not.objectContaining({ cursor: expect.anything() }));
    expect(mock.state.notes.map((item) => item.id)).toEqual(["note-900"]);
  });

  it("从结果打开笔记再返回时，一次补齐到原来的深度，不回到第一页", async () => {
    const pages = (...args: unknown[]) => {
      const cursor = Number((args[1] as { cursor?: string }).cursor?.split(".")[1] ?? 0);
      return Promise.resolve({ items: hits(cursor, 150), nextCursor: cursor < 450 ? `0.${cursor + 150}` : null, filtered: true });
    };
    mock.searchPage.mockImplementation(pages);
    update({ viewMode: "search", searchQuery: "结果" });
    await act(async () => root.render(<NoteList />));
    await act(async () => {
      const viewport = host.querySelector<HTMLElement>('[data-note-list-scroll-viewport="virtual"]')!;
      viewport.scrollTop = 18_500;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(mock.state.notes).toHaveLength(300);
    await act(async () => update({ activeNote: note(151) as Note }));
    await act(async () => root.render(null));

    const lengths: number[] = [];
    const setNotes = actions.setNotes;
    actions.setNotes = (notes) => { lengths.push(notes.length); setNotes(notes); };
    await act(async () => root.render(<NoteList />));
    actions.setNotes = setNotes;
    expect(lengths).toEqual([300]);
    expect(host.querySelector<HTMLElement>('[data-note-list-scroll-viewport="virtual"]')!.scrollTop).toBe(18_500);
  });

  it("clears an incompatible date filter when explicitly locating a document", async () => {
    mock.getNotes.mockResolvedValue([note(0)]);
    await act(async () => root.render(<NoteList />));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="noteList.calendarTitle"]')!.click());
    const date = host.querySelector<HTMLButtonElement>('button[aria-label^="20"]')!;
    await act(async () => date.click());
    expect(host.querySelector('[data-note-list-note-id="note-0"]')).toBeNull();
    await act(async () => revealKnowledgeTreeNote("note-0", false));
    expect(host.querySelector('[data-note-list-note-id="note-0"]')).not.toBeNull();
    expect(scrolled).toEqual(["note-0"]);
  });

  it("scrolls to the explicitly located note when switching from all-notes view into notebook scope", async () => {
    mock.state.viewMode = "all";
    mock.state.activeNote = note(0) as Note;
    mock.getNotesPage.mockResolvedValueOnce({ items: [note(0), note(40)], nextCursor: null });
    mock.getNotes.mockResolvedValue([note(0), note(40)]);
    await act(async () => root.render(<NoteList />));
    scrolled = [];

    await act(async () => {
      revealKnowledgeTreeNote("note-40", true, "folder");
      update({ viewMode: "notebook", selectedNotebookId: "folder", selectedKnowledgeTreeParentId: "parent" });
    });

    expect(scrolled).toEqual(["note-40"]);
  });

  describe("手机上打开笔记会卸载整个列表", () => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => note(index));
    const viewport = () => host.querySelector<HTMLElement>(
      '[data-note-list-scroll-viewport="virtual"], [data-radix-scroll-area-viewport]',
    )!;
    const mountList = (props: React.ComponentProps<typeof NoteList> = {}) => act(async () => {
      root = createRoot(host);
      root.render(<NoteList {...props} />);
    });
    const scrollTo = (top: number) => act(async () => {
      viewport().scrollTop = top;
      viewport().dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    /** 点开一篇笔记：列表卸载，编辑器接管。 */
    const openNote = async (index: number) => {
      const card = host.querySelector<HTMLElement>(`[data-note-list-note-id="note-${index}"]`)!;
      await act(async () => { card.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
      await act(async () => root.unmount());
      update({ activeNote: note(index) as Note });
    };

    beforeEach(async () => {
      await act(async () => root.unmount());
      vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    });

    it.each([200, 60])("%i 篇的列表返回后停在原来的位置，后台刷新时不清空", async (count) => {
      mock.getNotes.mockResolvedValue(rows(count));
      await mountList();
      await scrollTo(1500);
      await openNote(20);

      let finish!: (notes: NoteListItem[]) => void;
      mock.getNotes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      await mountList();
      expect(viewport().scrollTop).toBe(1500);
      expect(host.querySelector('[data-note-list-note-id="note-20"]')).not.toBeNull();
      await act(async () => finish(rows(count)));
      expect(mock.state.notes).toHaveLength(count);
      expect(viewport().scrollTop).toBe(1500);
    });

    it("换了目录再返回，或在返回后切换目录，都从顶部开始", async () => {
      mock.getNotes.mockResolvedValue(rows(200));
      await mountList();
      await scrollTo(1500);
      await openNote(20);
      update({ selectedKnowledgeTreeParentId: "another" });
      await mountList();
      expect(viewport().scrollTop).toBe(0);

      await scrollTo(1500);
      await openNote(20);
      await mountList();
      expect(viewport().scrollTop).toBe(1500);
      for (const parent of ["parent", "another"]) {
        await act(async () => update({ selectedKnowledgeTreeParentId: parent }));
        expect(viewport().scrollTop).toBe(0);
      }
    });

    it.each([false, true])("刚新建的笔记返回后要看得到，从顶部开始（离开前已刷进列表：%s）", async (listed) => {
      mock.getNotes.mockResolvedValue(rows(200));
      await mountList();
      await scrollTo(1500);
      const created = { ...note(999), sortOrder: -1 };
      if (listed) await act(async () => update({ notes: [created, ...rows(200)] }));
      await act(async () => root.unmount());
      update({ activeNote: created as Note, notes: [created, ...rows(200)] });
      mock.getNotes.mockResolvedValue([created, ...rows(200)]);
      await mountList();
      expect(viewport().scrollTop).toBe(0);
      expect(host.querySelector('[data-note-list-note-id="note-999"]')).not.toBeNull();
    });

    it("当前笔记本来就不在这个列表里时，去别的页面再回来仍停在原处", async () => {
      update({ activeNote: note(999) as Note });
      mock.getNotes.mockResolvedValue(rows(200));
      await mountList();
      await scrollTo(1500);
      await act(async () => root.unmount());
      await mountList();
      expect(viewport().scrollTop).toBe(1500);
    });

    it("在笔记里跳到同一列表的另一篇，或删掉当前笔记再返回，仍停在原处", async () => {
      mock.getNotes.mockResolvedValue(rows(200));
      for (const activeNote of [note(150) as Note, null]) {
        await mountList();
        await scrollTo(1500);
        await openNote(20);
        update({ activeNote });
        await mountList();
        expect(viewport().scrollTop).toBe(1500);
        await act(async () => root.unmount());
      }
    });

    it("只剩本目录搜索结果，或列表还没加载完就离开，不沿用位置", async () => {
      mock.getNotes.mockResolvedValue(rows(200));
      await mountList({ directorySearchActive: true });
      await scrollTo(1500);
      await openNote(20);
      await mountList();
      expect(viewport().scrollTop).toBe(0);

      await scrollTo(1500);
      mock.getNotes.mockImplementationOnce(() => new Promise(() => undefined));
      await act(async () => update({ selectedKnowledgeTreeParentId: "slow" }));
      await act(async () => root.unmount());
      update({ notes: rows(200) });
      await mountList();
      expect(viewport().scrollTop).toBe(0);
    });

    it("精简模式点“笔记”时，长列表也能回到顶部", async () => {
      const scrollToTop = vi.fn();
      Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollToTop });
      for (const count of [200, 60]) {
        mock.getNotes.mockResolvedValue(rows(count));
        await mountList();
        window.dispatchEvent(new Event(MOBILE_LITE_SCROLL_LIST_TOP_EVENT));
        expect(scrollToTop.mock.instances.at(-1)).toBe(viewport());
        await act(async () => root.unmount());
        update({ notes: [] });
      }
      expect(scrollToTop).toHaveBeenCalledTimes(2);
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    });
  });
});
