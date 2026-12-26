// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MindMapListItem, Notebook, NoteListItem } from "@/types";

const mocks = vi.hoisted(() => ({
  workspaceId: "personal",
  state: {
    notesRefreshToken: 0,
    activeNote: null as null | { id: string; isFavorite: number },
    notebooks: [
      { id: "nb-fe", name: "前端笔记", parentId: null } as Notebook,
    ],
  },
  actions: {
    setActiveNote: vi.fn(),
    updateNoteInList: vi.fn(),
    refreshNotes: vi.fn(),
    setSelectedNotebook: vi.fn(),
    clearSelectedTags: vi.fn(),
    setSearchQuery: vi.fn(),
    setViewMode: vi.fn(),
    setMobileView: vi.fn(),
  },
  api: {
    getNotes: vi.fn(),
    getMindMaps: vi.fn(),
    getWorkspaceFeatures: vi.fn(),
    updateNote: vi.fn(),
    toggleStarMindMap: vi.fn(),
  },
  knowledgeTreeApi: {
    list: vi.fn(),
    listShared: vi.fn(),
  },
  openNoteAppPath: vi.fn(),
  pushSheetAppPath: vi.fn(),
  pushExcelAppPath: vi.fn(),
  pushMindMapAppPath: vi.fn(),
  revealKnowledgeTreeNote: vi.fn(),
  emitKnowledgeTreeRefresh: vi.fn(),
  confirm: vi.fn(async () => true),
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts && "count" in opts) return `${key}:${opts.count}`;
      if (opts && "title" in opts) return `${key}:${opts.title}`;
      return key;
    },
  }),
}));
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: mocks.state }),
  useAppActions: () => mocks.actions,
}));
vi.mock("@/lib/api", () => ({
  api: mocks.api,
  getCurrentWorkspace: () => mocks.workspaceId,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({
  knowledgeTreeApi: mocks.knowledgeTreeApi,
}));
vi.mock("@/lib/knowledgeTreePassword", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/knowledgeTreePassword")>();
  return {
    ...actual,
    loadUnlockedFolderIds: () => new Set<string>(),
  };
});
vi.mock("@/lib/mobileLocalMode", () => ({
  isMobileLocalMode: () => false,
}));
vi.mock("@/lib/offlineScope", () => ({
  getOfflineQueueStorageKey: () => "scope-user",
}));
vi.mock("@/lib/noteDeepLink", () => ({
  openNoteAppPath: mocks.openNoteAppPath,
}));
vi.mock("@/lib/sheetDeepLink", () => ({
  pushSheetAppPath: mocks.pushSheetAppPath,
}));
vi.mock("@/lib/excelDeepLink", () => ({
  pushExcelAppPath: mocks.pushExcelAppPath,
}));
vi.mock("@/lib/mindMapDeepLink", () => ({
  pushMindMapAppPath: mocks.pushMindMapAppPath,
}));
vi.mock("@/lib/knowledgeTreeCreateVisibility", () => ({
  revealKnowledgeTreeNote: mocks.revealKnowledgeTreeNote,
}));
vi.mock("@/lib/workspaceRefreshBridge", () => ({
  emitKnowledgeTreeRefresh: mocks.emitKnowledgeTreeRefresh,
}));
vi.mock("@/lib/realtime", () => ({
  realtime: { on: () => () => {} },
}));
vi.mock("@/components/noteList/LegacyFavoritesNotice", () => ({
  LegacyFavoritesNotice: () => null,
}));
vi.mock("@/components/ui/confirm", () => ({
  confirm: mocks.confirm,
}));
vi.mock("@/lib/toast", () => ({
  toast: mocks.toast,
  readableError: (text: string) => (text === "Failed to fetch" ? "auth.serverUnreachable" : text),
}));

import FavoritesPage from "../FavoritesPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function sampleNotes(): NoteListItem[] {
  return [
    {
      id: "note-1",
      userId: "u-1",
      notebookId: "nb-fe",
      workspaceId: null,
      title: "Tiptap 编辑器集成指南",
      contentText: "Tiptap 快速开始指南",
      contentFormat: "tiptap-json",
      noteType: "normal",
      isPinned: 1,
      isFavorite: 1,
      isLocked: 0,
      isArchived: 0,
      isTrashed: 0,
      version: 1,
      createdAt: "2026-10-01T10:00:00Z",
      updatedAt: "2026-10-05T10:00:00Z",
    },
    {
      id: "sheet-1",
      userId: "u-1",
      notebookId: "nb-fe",
      workspaceId: null,
      title: "季度排期表",
      contentText: "",
      contentFormat: "tiptap-json",
      noteType: "sheet",
      isPinned: 0,
      isFavorite: 1,
      isLocked: 0,
      isArchived: 0,
      isTrashed: 0,
      version: 1,
      createdAt: "2026-10-02T10:00:00Z",
      updatedAt: "2026-10-04T10:00:00Z",
    },
    {
      id: "excel-1",
      userId: "u-1",
      notebookId: "nb-fe",
      workspaceId: null,
      title: "预算明细表",
      contentText: "",
      contentFormat: "tiptap-json",
      noteType: "excel",
      isPinned: 0,
      isFavorite: 1,
      isLocked: 0,
      isArchived: 0,
      isTrashed: 0,
      version: 1,
      createdAt: "2026-10-02T11:00:00Z",
      updatedAt: "2026-10-03T11:00:00Z",
    },
  ];
}

function sampleMaps(): MindMapListItem[] {
  return [
    {
      id: "map-1",
      userId: "u-1",
      workspaceId: null,
      title: "系统架构导图",
      starred: 1,
      kind: "mindmap",
      createdAt: "2026-10-01T08:00:00Z",
      updatedAt: "2026-10-06T08:00:00Z",
    },
    {
      id: "map-2",
      userId: "u-1",
      workspaceId: null,
      title: "未收藏草图",
      starred: 0,
      kind: "flowchart",
      createdAt: "2026-10-01T08:00:00Z",
      updatedAt: "2026-10-06T09:00:00Z",
    },
  ];
}

describe("FavoritesPage", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.workspaceId = "personal";
    mocks.state.notesRefreshToken = 0;
    mocks.state.activeNote = { id: "note-1", isFavorite: 1 };
    mocks.api.getNotes.mockResolvedValue(sampleNotes());
    mocks.api.getMindMaps.mockResolvedValue(sampleMaps());
    mocks.api.getWorkspaceFeatures.mockResolvedValue({ mindmaps: true, favorites: true });
    mocks.api.updateNote.mockResolvedValue({ id: "note-1", isFavorite: 0 });
    mocks.api.toggleStarMindMap.mockResolvedValue({ id: "map-1", starred: 0 });
    mocks.knowledgeTreeApi.list.mockResolvedValue({ nodes: [] });
    mocks.knowledgeTreeApi.listShared.mockResolvedValue({ nodes: [] });
    mocks.confirm.mockResolvedValue(true);

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  const renderPage = async () => {
    await act(async () => {
      root.render(<FavoritesPage />);
    });
  };

  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
  };

  it("aggregates starred notes, sheets, excel and mind maps, and opens each resource with its canonical route", async () => {
    await renderPage();
    await flush();

    expect(host.textContent).toContain("Tiptap 编辑器集成指南");
    expect(host.textContent).toContain("季度排期表");
    expect(host.textContent).toContain("预算明细表");
    expect(host.textContent).toContain("系统架构导图");
    expect(host.textContent).not.toContain("未收藏草图");

    const openButton = (title: string) =>
      [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes(title))!;

    await act(async () => { openButton("Tiptap 编辑器集成指南").click(); });
    expect(mocks.openNoteAppPath).toHaveBeenCalledWith("note-1");

    await act(async () => { openButton("季度排期表").click(); });
    expect(mocks.pushSheetAppPath).toHaveBeenCalledWith("sheet-1");

    await act(async () => { openButton("预算明细表").click(); });
    expect(mocks.pushExcelAppPath).toHaveBeenCalledWith("excel-1");

    await act(async () => { openButton("系统架构导图").click(); });
    expect(mocks.pushMindMapAppPath).toHaveBeenCalledWith("map-1");
  });

  it("filters by resource tab, searches with Escape reset, and persists grid/list layout", async () => {
    await renderPage();
    await flush();

    const mindmapTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes("favoritesCenter.filter.mindmap")) as HTMLButtonElement;
    await act(async () => { mindmapTab.click(); });
    expect(host.textContent).toContain("系统架构导图");
    expect(host.textContent).not.toContain("Tiptap 编辑器集成指南");

    const allTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes("favoritesCenter.filter.all")) as HTMLButtonElement;
    await act(async () => { allTab.click(); });

    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="favoritesCenter.search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "预算");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("预算明细表");
    expect(host.textContent).not.toContain("Tiptap 编辑器集成指南");

    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(searchInput.value).toBe("");
    expect(host.textContent).toContain("Tiptap 编辑器集成指南");

    const listBtn = host.querySelector<HTMLButtonElement>('button[aria-label="favoritesCenter.listView"]')!;
    await act(async () => { listBtn.click(); });
    expect(localStorage.getItem("nowen.favorites.viewLayout.v1")).toBe("list");
    expect(listBtn.getAttribute("aria-pressed")).toBe("true");
  });

  it("supports single unfavorite, batch unfavorite across notes and mind maps, and updates AppContext", async () => {
    await renderPage();
    await flush();

    const singleStar = host.querySelector<HTMLButtonElement>('button[aria-label="favoritesCenter.unfavoriteItem:Tiptap 编辑器集成指南"]')!;
    await act(async () => { singleStar.click(); });
    expect(mocks.api.updateNote).toHaveBeenCalledWith("note-1", { isFavorite: 0 });
    expect(mocks.actions.setActiveNote).toHaveBeenCalledWith({ id: "note-1", isFavorite: 0 });
    expect(mocks.actions.updateNoteInList).toHaveBeenCalledWith({ id: "note-1", isFavorite: 0 });
    expect(mocks.emitKnowledgeTreeRefresh).toHaveBeenCalledWith("favorites-changed");
    expect(host.textContent).not.toContain("Tiptap 编辑器集成指南");

    const checkSheet = host.querySelector<HTMLInputElement>('input[aria-label="favoritesCenter.selectItem:季度排期表"]')!;
    const checkMap = host.querySelector<HTMLInputElement>('input[aria-label="favoritesCenter.selectItem:系统架构导图"]')!;
    await act(async () => {
      checkSheet.click();
      checkMap.click();
    });

    const batchBtn = [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes("favoritesCenter.batchUnfavorite"))!;
    await act(async () => { batchBtn.click(); });
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.api.updateNote).toHaveBeenCalledWith("sheet-1", { isFavorite: 0 });
    expect(mocks.api.toggleStarMindMap).toHaveBeenCalledWith("map-1");
    expect(host.textContent).not.toContain("季度排期表");
    expect(host.textContent).not.toContain("系统架构导图");
  });

  it("shows empty state CTA and error retry cleanly", async () => {
    mocks.api.getNotes.mockResolvedValueOnce([]);
    mocks.api.getMindMaps.mockResolvedValueOnce([]);
    await renderPage();
    await flush();

    expect(host.textContent).toContain("favoritesCenter.emptyState");
    const browseBtn = [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes("favoritesCenter.browseAllNotes"))!;
    await act(async () => { browseBtn.click(); });
    expect(mocks.actions.setViewMode).toHaveBeenCalledWith("all");

    mocks.api.getNotes.mockRejectedValueOnce(new Error("offline error"));
    const refreshBtn = host.querySelector<HTMLButtonElement>('button[aria-label="favoritesCenter.refresh"]')!;
    await act(async () => { refreshBtn.click(); });
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("offline error");
    mocks.api.getNotes.mockResolvedValueOnce(sampleNotes());
    mocks.api.getMindMaps.mockResolvedValueOnce([]);
    const retryBtn = [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes("favoritesCenter.retry"))!;
    await act(async () => { retryBtn.click(); });
    await flush();

    expect(host.textContent).toContain("Tiptap 编辑器集成指南");
  });

  it("后台刷新时没连上服务器，已经列出的收藏留着；第一次就没加载出来才显示失败", async () => {
    const refreshInBackground = () => act(async () => { window.dispatchEvent(new Event("nowen:workspace-refresh-applied")); });
    mocks.api.getNotes.mockRejectedValue(new Error("Failed to fetch"));
    await renderPage();
    await flush();
    await refreshInBackground();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("auth.serverUnreachable");
    expect(host.textContent).not.toContain("Failed to fetch");

    mocks.api.getNotes.mockResolvedValue(sampleNotes());
    await refreshInBackground();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    mocks.api.getNotes.mockRejectedValue(new Error("Failed to fetch"));
    await refreshInBackground();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Tiptap 编辑器集成指南");
  });

  it("discards a slow old-workspace response when switching spaces", async () => {
    let resolvePersonal!: (notes: NoteListItem[]) => void;
    mocks.api.getNotes.mockImplementation(() => {
      if (mocks.workspaceId === "personal") {
        return new Promise<NoteListItem[]>((resolve) => { resolvePersonal = resolve; });
      }
      return Promise.resolve([{ ...sampleNotes()[0], id: "team-note", title: "团队收藏文档", workspaceId: "team-1" }]);
    });
    mocks.api.getMindMaps.mockResolvedValue([]);

    await renderPage();
    mocks.workspaceId = "team-1";
    await renderPage();
    await flush();

    await act(async () => {
      resolvePersonal([{ ...sampleNotes()[0], id: "old-personal", title: "旧空间文档" }]);
      await Promise.resolve();
    });

    expect(host.textContent).toContain("团队收藏文档");
    expect(host.textContent).not.toContain("旧空间文档");
  });
});
