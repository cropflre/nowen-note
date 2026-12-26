// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

const stubs = vi.hoisted(() => ({
  update: vi.fn(), patch: vi.fn(), getNote: vi.fn(), state: null as unknown, actions: null as unknown,
  receive: (() => {}) as (message: unknown) => void,
}));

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
  api: { getNote: stubs.getNote, updateNote: stubs.update },
  getServerUrl: () => "",
  getBaseUrl: () => "",
  getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/realtime", () => ({ realtime: {
  on: (type: string, handler: (message: unknown) => void) => {
    if (type === "note:list-updated") stubs.receive = handler;
    return () => {};
  },
  getConnectionId: () => "this-page",
} }));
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
import { keptDrafts, loadDraft, saveDraft } from "@/lib/draftStorage";
import { isPageBody } from "@/lib/noteBody";
import { clearQueue, getQueue } from "@/lib/offlineQueue";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";

const makeNote = (id: string): Note => ({
  id, userId: "owner", notebookId: "book", workspaceId: null,
  title: id, content: "", contentText: "", contentFormat: "markdown",
  version: 1, tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
  trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "",
} as unknown as Note);
const secondaryNote = makeNote("secondary");

describe("分屏副栏的保存", () => {
  let container: HTMLDivElement;
  let root: Root;
  let finishSave: (note: Note) => void;
  let failSave: (error: Error) => void;

  const view = () => EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const type = (value: string) => act(async () => {
    view().dispatch({ changes: { from: view().state.doc.length, insert: value } });
  });
  const autosave = () => act(async () => { vi.advanceTimersByTime(500); });
  const press = (title: string) => act(async () => { container.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!.click(); });
  const signIn = (userId: string) => localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId }))}.x`);
  const actions = () => stubs.actions as Record<string, ReturnType<typeof vi.fn>>;
  async function open() {
    root = createRoot(container);
    await act(async () => { root.render(<EditorSplitView />); });
    for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  }

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    stubs.state = { editorSplit: { noteId: "secondary", direction: "right" }, activeNote: makeNote("primary"), openNoteTabs: [], searchQuery: "" };
    stubs.actions = {
      setActiveNote: vi.fn(), updateActiveNote: vi.fn(), updateNoteInList: vi.fn(), updateNoteTab: vi.fn(), openNoteTab: vi.fn(),
      setSyncStatus: vi.fn(), setLastSynced: vi.fn(), splitEditor: vi.fn(), closeEditorSplit: vi.fn(),
    };
    localStorage.clear();
    signIn("alice");
    stubs.patch.mockReset();
    stubs.getNote.mockReset().mockResolvedValue(secondaryNote);
    stubs.update.mockReset();
    stubs.update.mockImplementation(() => new Promise((resolve, reject) => { finishSave = resolve; failSave = reject; }));
    container = document.createElement("div");
    document.body.appendChild(container);
    await open();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
    clearQueue();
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

  it("DCC-004: 副栏开着的笔记在别处改了就换上新的；手里还有没存的字时照常保存，两边都不悄悄盖掉", async () => {
    const changed = (content: string, version: number, actorConnectionId: string) => act(async () => {
      stubs.getNote.mockResolvedValue({ ...secondaryNote, content, contentText: content, version });
      stubs.receive({ note: { id: "secondary", version }, actorConnectionId });
    });
    await changed("这一页自己存的", 2, "this-page");
    expect(view().state.doc.toString()).toBe("");
    await changed("手机上写的", 3, "phone");
    expect(view().state.doc.toString()).toBe("手机上写的");

    await type("，接着写");
    await changed("手机又改了", 4, "phone");
    expect(view().state.doc.toString()).toBe("手机上写的，接着写");
    expect(stubs.update).toHaveBeenLastCalledWith("secondary", expect.objectContaining({ content: "手机上写的，接着写", version: 3 }));
  });

  it("DCC-003: 副栏没保存成功，内容留在待发队列里再送，草稿也还在", async () => {
    await type("甲");
    await autosave();
    await act(async () => { failSave(Object.assign(new Error("服务器出错"), { status: 500 })); });
    expect(getQueue()).toMatchObject([{ noteId: "secondary", type: "updateNote", body: { content: "甲", contentFormat: "markdown", version: 1 } }]);
    expect(loadDraft("secondary")).toMatchObject({ content: "甲", editorMode: "md" });
  });

  it("没有写权限、已锁定或在回收站的笔记，副栏只能看；没有写权限时迟来的改动也不发", async () => {
    const editable = () => view().state.facet(EditorView.editable);
    expect(editable()).toBe(true);
    for (const extra of [{ permission: "read" }, { permission: "comment" }, { isLocked: 1 }, { isTrashed: 1 }]) {
      vi.useRealTimers();
      await act(async () => root.unmount());
      stubs.getNote.mockResolvedValue({ ...secondaryNote, ...extra });
      await open();
      expect(editable()).toBe(false);
      if (!("permission" in extra)) continue;
      await type("迟来的字");
      await autosave();
    }
    expect(stubs.update).not.toHaveBeenCalled();
  });

  it("DCC-002: 副栏换成只读参考时，刚写的字先交出去", async () => {
    await type("甲");
    await press("切换为只读参考");
    expect(stubs.update).toHaveBeenCalledWith("secondary", expect.objectContaining({ content: "甲" }));
  });

  it("DCC-002: 关掉页面、主栏要打开副栏这篇之前，副栏先交出刚写的字", async () => {
    await type("甲");
    await act(async () => { window.dispatchEvent(new CustomEvent("nowen:before-note-switch", { detail: { noteId: "third" } })); });
    expect(stubs.update).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new CustomEvent("nowen:before-note-switch", { detail: { noteId: "secondary" } })); });
    expect(stubs.update).toHaveBeenLastCalledWith("secondary", expect.objectContaining({ content: "甲" }));
    await act(async () => { finishSave({ ...secondaryNote, content: "甲", contentText: "甲", version: 2 }); });

    await type("乙");
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    expect(stubs.update).toHaveBeenLastCalledWith("secondary", expect.objectContaining({ content: "甲乙", version: 2 }));
    expect(loadDraft("secondary")).toMatchObject({ content: "甲乙" });
  });

  it("DCC-002: 设为主编辑文档时等保存有了结果，带着刚写的字换过去", async () => {
    await type("甲");
    await press("设为主编辑文档并交换主副屏");
    expect(stubs.update).toHaveBeenCalledWith("secondary", expect.objectContaining({ content: "甲" }));
    expect(actions().setActiveNote).not.toHaveBeenCalled();
    await act(async () => { finishSave({ ...secondaryNote, content: "甲", contentText: "甲", version: 2 }); });
    expect(actions().setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "secondary", content: "甲", version: 2 }));
    expect(actions().splitEditor).toHaveBeenCalledWith({ noteId: "primary", direction: "right" });
  });

  it("DCC-002: 服务器一直没有回音，设为主编辑文档也不会一直等，刚写的字照样带过去", async () => {
    await type("甲");
    await press("设为主编辑文档并交换主副屏");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(actions().setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "secondary", content: "甲" }));
  });

  it("DCC-006: 换了账号才关副栏，刚写的字留给原来的账号，不用新账号送出去", async () => {
    const alice = getOfflineQueueStorageKey();
    await type("甲");
    signIn("bob");
    await act(async () => root.unmount());
    expect(stubs.update).not.toHaveBeenCalled();
    expect(getQueue()).toEqual([]);
    expect(getQueue(alice)).toMatchObject([{ noteId: "secondary", body: { content: "甲" } }]);
    signIn("alice");
    root = createRoot(container);
  });

  it("DCC-002: 关副栏以后保存才失败，内容照样留在待发队列里", async () => {
    await type("甲");
    await act(async () => root.unmount());
    expect(stubs.update).toHaveBeenCalledWith("secondary", expect.objectContaining({ content: "甲" }));
    await act(async () => { failSave(new TypeError("Failed to fetch")); });
    expect(getQueue()).toMatchObject([{ noteId: "secondary", body: { content: "甲" } }]);
    root = createRoot(container);
  });

  it("DCC-002: 上次没存好的草稿先放到一边，副栏写的新草稿不会盖掉它", async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    saveDraft({ noteId: "secondary", editorMode: "md", content: "上次没存好的", contentText: "上次没存好的", title: "secondary", baseVersion: 1, savedAt: 1 });
    await open();
    await type("甲");
    await autosave();
    expect(loadDraft("secondary")).toMatchObject({ content: "甲" });
    expect(keptDrafts("secondary").map((draft) => draft.content)).toEqual(["上次没存好的"]);
  });
});
