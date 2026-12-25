// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

const stubs = vi.hoisted(() => ({ update: vi.fn(), patch: vi.fn(), state: null as unknown, actions: null as unknown }));

// 分屏加载副栏的 effect 依赖 t，必须像真实实现一样保持同一个引用。
vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue || key,
    i18n: { language: "zh-CN", on() {}, off() {} },
  };
  return { initReactI18next: { type: "3rdParty", init() {} }, useTranslation: () => translation };
});
vi.mock("@/lib/blockPatchApi", () => ({ createBlockPatchOperationId: () => "operation", patchMarkdownBlocks: stubs.patch }));
vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: stubs.state }), useAppActions: () => stubs.actions }));
vi.mock("@/lib/api", () => ({
  api: { getNote: async () => secondaryNote, updateNote: stubs.update },
  getServerUrl: () => "",
  getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/noteLoadSource", () => ({
  loadNoteCacheFirst: ({ fetchRemote }: { fetchRemote: () => Promise<Note> }) => fetchRemote(),
  canApplyRevalidatedNote: () => false,
}));
vi.mock("@/hooks/useNoteLoader", () => ({ useNoteLoader: () => ({ loadNote: vi.fn() }) }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { markdownDefaultViewMode: "source" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/FormatAwareEditorPane", () => ({ default: () => null }));
vi.mock("@/components/NoteTabsBar", () => ({ default: () => null }));
vi.mock("@/components/TiptapEditor", () => ({ default: () => null }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
vi.mock("@/components/NoteLinkExtension", () => ({ NoteLinkMenu: () => null }));
vi.mock("@/lib/markdownAnalysisClient", () => ({
  createMarkdownAnalysisController: () => ({ analyze: () => 1, destroy() {} }),
}));

import EditorSplitView from "../EditorSplitView";
import { isPageBody } from "@/lib/noteBody";

const makeNote = (id: string): Note => ({
  id, userId: "owner", notebookId: "book", workspaceId: null,
  title: id, content: "", contentText: "", contentFormat: "markdown",
  version: 1, tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
  trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "",
} as unknown as Note);
const secondaryNote = makeNote("secondary");

describe("分屏副栏自动保存的回声不覆盖新输入", () => {
  let container: HTMLDivElement;
  let root: Root;
  let finishSave: (note: Note) => void;

  const view = () => EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const type = (value: string) => act(async () => {
    view().dispatch({ changes: { from: view().state.doc.length, insert: value } });
  });
  const autosave = () => act(async () => { vi.advanceTimersByTime(500); });

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    stubs.state = { editorSplit: { noteId: "secondary", direction: "right" }, activeNote: makeNote("primary"), openNoteTabs: [], searchQuery: "" };
    stubs.actions = { setActiveNote: vi.fn(), updateActiveNote: vi.fn(), updateNoteInList: vi.fn(), updateNoteTab: vi.fn(), openNoteTab: vi.fn(), setSyncStatus: vi.fn(), setLastSynced: vi.fn() };
    stubs.patch.mockReset();
    stubs.update.mockReset();
    stubs.update.mockImplementation(() => new Promise((resolve) => { finishSave = resolve; }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<EditorSplitView />); });
    for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("保存请求期间输入的字不被返回的正文盖掉", async () => {
    await type("甲");
    await autosave();
    expect(stubs.update).toHaveBeenCalledTimes(1);
    await type("乙");

    await act(async () => {
      finishSave({ ...secondaryNote, content: "甲 ^blk_00000000-0000-4000-8000-000000000000", contentText: "甲", version: 2 });
    });
    expect(view().state.doc.toString()).toBe("甲乙");

    await autosave();
    expect(stubs.update).toHaveBeenLastCalledWith("secondary", expect.objectContaining({ content: "甲乙", version: 2 }));
  });

  it("DCC-004: 副栏的冲突处理完换上服务器的版本，接着写不会每存一次多一篇副本", async () => {
    await type("甲");
    await autosave();
    await act(async () => { finishSave({ ...secondaryNote, content: "甲", contentText: "甲", __syncPending: true } as Note); });
    await act(async () => {
      window.dispatchEvent(new CustomEvent("nowen:note-conflict-auto-resolved", { detail: {
        note: { ...secondaryNote, content: "别处写的", contentText: "别处写的", version: 5 },
        resolvedLocal: { title: "secondary", content: "甲", contentText: "甲" },
      } }));
    });
    expect(view().state.doc.toString()).toBe("别处写的");
    expect(isPageBody("secondary", "别处写的")).toBe(true);
    await type("乙");
    await autosave();
    expect(stubs.update).toHaveBeenLastCalledWith("secondary", expect.objectContaining({ content: "别处写的乙", version: 5 }));
  });

  it("正文带上块 ID 后仍由副栏自己保存，不写进主栏的 activeNote", async () => {
    const saved = "甲 ^blk_00000000-0000-4000-8000-000000000000";
    stubs.patch.mockResolvedValue({ content: saved, contentText: "甲乙", title: "secondary", version: 3, updatedAt: "" });
    await type("甲");
    await autosave();
    await act(async () => { finishSave({ ...secondaryNote, content: saved, contentText: "甲", version: 2 }); });

    await act(async () => { view().dispatch({ changes: { from: 1, insert: "乙" } }); });
    await autosave();

    const { setActiveNote, updateActiveNote } = stubs.actions as Record<string, ReturnType<typeof vi.fn>>;
    expect(setActiveNote).not.toHaveBeenCalled();
    expect(updateActiveNote.mock.calls.filter(([patch]) => patch.id !== "secondary")).toEqual([]);
    expect(stubs.patch).not.toHaveBeenCalled();
    expect(stubs.update).toHaveBeenLastCalledWith("secondary", expect.objectContaining({ content: saved.replace("甲", "甲乙"), version: 2 }));
  });
});
