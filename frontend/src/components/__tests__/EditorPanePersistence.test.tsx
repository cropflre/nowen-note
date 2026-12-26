import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import * as Y from "yjs";
import type { Note } from "@/types";
import type { SyncStatus } from "@/store/AppContext";
import type { NoteDraft } from "@/lib/draftStorage";
import type { NoteEditorHandle, NoteEditorUpdatePayload } from "../editors/types";
import { useEditorSave } from "../editorPane/useEditorSave";
import { useQueuedStatus } from "../editorPane/queuedStatus";
import { useDraftRecovery } from "../editorPane/useDraftRecovery";
import { useNoteAI } from "../editorPane/useNoteAI";
import { useNoteFormatConversion } from "../editorPane/useNoteFormatConversion";
import { useRenamedNoteRefresh } from "../editorPane/useRenamedNoteRefresh";
import { toast } from "@/lib/toast";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { isLargeRichTextSafeNote, prepareLargeRichTextNoteForDisplay } from "@/lib/largeRichTextSafeMode";
import { captureEditorCleanBaseline, hasUnsavedEditorChanges, type EditorCleanBaseline } from "@/lib/editorSyncGuards";

const api = vi.hoisted(() => ({
  updateNote: vi.fn(), updateNoteConfirmed: vi.fn(), getNote: vi.fn(), aiChat: vi.fn(),
}));
const drafts = vi.hoisted(() => ({
  saveDraft: vi.fn(), clearDraft: vi.fn(), reviewDraftsOnOpen: vi.fn(), newestKeptDraft: vi.fn(), removeKeptDraft: vi.fn(), discardDraft: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api }));
vi.mock("@/lib/draftStorage", () => drafts);
const safety = vi.hoisted(() => ({
  preserveNoteSyncConflictSnapshot: vi.fn(), hasPendingNoteSyncConflict: vi.fn(),
  isServerBodyUntouched: vi.fn(),
  getQueuedNoteUpdates: vi.fn(() => []), discardSupersededNoteUpdates: vi.fn(),
}));
const syncNow = vi.hoisted(() => vi.fn());
const queue = vi.hoisted(() => ({
  items: [] as Array<{ noteId: string }>, listeners: new Set<() => void>(), enqueue: vi.fn(), waitingForCreate: vi.fn(() => false),
}));
const phone = vi.hoisted(() => ({ repository: null as object | null }));
vi.mock("@/lib/localRepository", () => ({ getLocalRepository: () => phone.repository }));
vi.mock("@/lib/noteSyncSafety", () => safety);
vi.mock("@/lib/syncEngine", () => ({ syncNow }));
const collab = vi.hoisted(() => ({ deliver: vi.fn(), getDurabilityState: vi.fn() }));
vi.mock("@/lib/yjsProvider", () => ({ getYjsProvider: () => collab }));
vi.mock("@/lib/offlineQueue", () => ({
  enqueue: queue.enqueue, getQueue: () => queue.items, isWaitingForCreate: queue.waitingForCreate, isVersionConflict: () => false,
  subscribe: (listener: () => void) => { queue.listeners.add(listener); return () => queue.listeners.delete(listener); },
}));
vi.mock("@/lib/conflictResolution", () => ({
  NOTE_CONFLICT_AUTO_RESOLVED_EVENT: "test:conflict", shouldPersistPendingConflictSnapshot: vi.fn(), watchOtherTabs: () => () => undefined,
}));
vi.mock("@/lib/noteFormatConversion", () => ({
  REQUEST_NOTE_FORMAT_CONVERSION_EVENT: "test:convert", convertNoteContent: vi.fn(),
}));
vi.mock("@/lib/editorPluginRegistry", () => ({ emitEditorEvent: vi.fn() }));
vi.mock("@/lib/mediaInsertionCommit", () => ({ confirmMediaNotePersistence: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const initial = {
  id: "first", title: "Title", content: "before", contentText: "before", version: 7,
  contentFormat: "markdown", isLocked: false,
} as unknown as Note;
const next = { ...initial, id: "second", content: "other", contentText: "other" };
const edit = { title: "Title", content: "edited", contentText: "edited", _noteId: initial.id };

function mountPane(
  note = initial,
  pendingDraft: NoteDraft | null = null,
  initialStatus: SyncStatus = "idle",
  liveDocument: Y.Doc | null = null,
) {
  dispose?.();
  const activeNoteRef: { current: Note | null } = { current: note };
  const editor = { getSnapshot: vi.fn(() => edit), acknowledgeSave: vi.fn(), discardPending: vi.fn(), flushSave: vi.fn() };
  const editorHandleRef: { current: NoteEditorHandle | null } = { current: editor as unknown as NoteEditorHandle };
  const actions = {
    setActiveNote: vi.fn(), updateActiveNote: vi.fn(), setSyncStatus: vi.fn(), updateNoteInList: vi.fn(),
    updateNoteTab: vi.fn(), setLastSynced: vi.fn(),
  };
  const handleUpdateRef = { current: null as null | ((data: NoteEditorUpdatePayload) => Promise<void>) };
  const savedTimerRef = { current: null as ReturnType<typeof setTimeout> | null };
  const setEditorMode = vi.fn();
  const reconcile = vi.fn();
  const options = {
    activeNoteRef, handleUpdateRef, savedTimerRef,
    actions: actions as unknown as Parameters<typeof useEditorSave>[0]["actions"],
    editorHandleRef,
    editorModeRef: { current: "md" as "md" | "tiptap" },
    saveInflightRef: { current: null },
    collabYDocRef: { current: liveDocument },
    viewLockedIdsRef: { current: new Set<string>() },
    cleanBaselineRef: { current: null as EditorCleanBaseline | null },
    t: ((key: string) => key) as TFunction,
  };
  let restore!: () => Promise<void>;
  let convert!: () => Promise<void>;
  let manualSync!: () => Promise<void>;
  let aiTitle!: () => Promise<void>;
  let view = { status: initialStatus, noteId: note.id };
  function Pane() {
    useRenamedNoteRefresh(activeNoteRef, reconcile);
    manualSync = useEditorSave({
      ...options, activeNoteId: view.noteId, flagEditing: vi.fn(), syncStatus: view.status, reconcileActiveNoteFromStore: vi.fn(),
    }).handleManualSync;
    useQueuedStatus({ noteId: view.noteId, syncStatus: view.status, actions: options.actions });
    restore = useDraftRecovery({
      ...options, activeNote: note, pendingDraft, setPendingDraft: vi.fn(), persistCurrentEditorSnapshotDraft: vi.fn(),
    }).handleRestoreDraft;
    convert = useNoteFormatConversion({
      ...options, modeSwitchInflightRef: { current: false }, setModeSwitching: vi.fn(), setEditorMode,
      setHtmlPreviewMode: vi.fn(), setNoteIsHtml: vi.fn(), setNoteIsFullHtmlDoc: vi.fn(),
    }).convertHtmlNoteToRichText;
    aiTitle = useNoteAI({
      ...options, aiAvailable: true, activeNote: note, state: { tags: [] } as unknown as Parameters<typeof useNoteAI>[0]["state"],
    }).handleAITitle;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Pane />));
  dispose = () => {
    act(() => root.unmount());
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
  };
  // 换到别的笔记：编辑区连同编辑器一起拆掉。
  const leave = () => {
    act(() => root.unmount());
    editorHandleRef.current = null;
  };
  const show = (nextView: Partial<typeof view>) => {
    view = { ...view, ...nextView };
    act(() => root.render(<Pane />));
  };
  return {
    activeNoteRef, actions, editor, save: handleUpdateRef.current!, restore, convert,
    manualSync, aiTitle, setEditorMode, editorModeRef: options.editorModeRef, reconcile, show, leave,
    cleanBaselineRef: options.cleanBaselineRef,
  };
}

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  queue.items = [];
  queue.listeners.clear();
  phone.repository = null;
  localStorage.clear();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("EditorPane persistence", () => {
  it("ignores delayed input and draft restoration after a note switch", async () => {
    const pane = mountPane(initial, { ...edit, noteId: initial.id, savedAt: 10, baseVersion: 7, editorMode: "md" });
    pane.activeNoteRef.current = next;
    await pane.save(edit);
    await pane.restore();
    expect(api.updateNote).not.toHaveBeenCalled();
    expect(pane.actions.updateActiveNote).not.toHaveBeenCalled();
    expect(drafts.clearDraft).not.toHaveBeenCalled();
  });

  it("does not apply a late save acknowledgement to a different note", async () => {
    const pane = mountPane();
    api.updateNote.mockImplementationOnce(async () => {
      pane.activeNoteRef.current = next;
      return { ...initial, ...edit, version: 8 };
    });
    await pane.save({ ...edit, _saveGeneration: 1 });
    expect(api.updateNote).toHaveBeenCalledWith(initial.id, expect.objectContaining({ version: 7, contentFormat: "markdown" }));
    expect(pane.actions.updateActiveNote).toHaveBeenCalledTimes(1);
    expect(pane.actions.updateActiveNote).toHaveBeenCalledWith(expect.objectContaining({ version: 7, content: "edited" }));
    expect(pane.editor.acknowledgeSave).not.toHaveBeenCalled();
    expect(pane.activeNoteRef.current).toBe(next);
  });

  it("DCC-002: 关掉笔记时编辑器交出的最后几个字照样保存，不去动当前页面的状态", async () => {
    const pane = mountPane();
    // 关掉标签页或切到别的页面：编辑区还在，笔记已经是空的。
    pane.activeNoteRef.current = null;
    pane.show({});
    api.updateNote.mockResolvedValueOnce({ ...initial, ...edit, version: 8 });
    await pane.save(edit);
    expect(api.updateNote).toHaveBeenCalledWith(initial.id, expect.objectContaining({ content: "edited", version: 7 }));
    expect(pane.actions.updateNoteInList).toHaveBeenCalledWith(expect.objectContaining({ id: initial.id, contentText: "edited" }));
    expect(drafts.clearDraft).toHaveBeenCalledWith(initial.id);
    expect(pane.actions.setSyncStatus).not.toHaveBeenCalled();
    expect(pane.actions.setLastSynced).not.toHaveBeenCalled();
    // 交出来的不是刚关掉的那一篇，就还是不收。
    await pane.save({ ...edit, _noteId: "elsewhere" });
    expect(api.updateNote).toHaveBeenCalledTimes(1);
  });

  it("DCC-004: 离开以后保存才有结果，不把页面拉回旧笔记，也不改它的同步状态", async () => {
    const pane = mountPane();
    let answer!: (note: Note) => void;
    api.updateNote.mockReturnValueOnce(new Promise<Note>((resolve) => { answer = resolve; }));
    const saving = pane.save({ ...edit, _saveGeneration: 1 });
    pane.leave();
    pane.actions.updateActiveNote.mockClear();
    pane.actions.setSyncStatus.mockClear();
    answer({ ...initial, ...edit, version: 8 });
    await saving;
    expect(pane.actions.setActiveNote).not.toHaveBeenCalled();
    expect(pane.actions.updateActiveNote).not.toHaveBeenCalled();
    expect(pane.actions.setSyncStatus).not.toHaveBeenCalled();
    expect(pane.actions.updateNoteInList).toHaveBeenCalledWith(expect.objectContaining({ id: initial.id, contentText: "edited" }));
    expect(drafts.clearDraft).toHaveBeenCalledWith(initial.id);
  });

  it("DCC-003: 离开以后保存失败，送出的内容留在待发队列里再送", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const data of [edit, { title: "Renamed", _noteId: initial.id }]) {
      const pane = mountPane();
      let fail!: (reason: unknown) => void;
      api.updateNote.mockReturnValueOnce(new Promise<Note>((_, reject) => { fail = reject; }));
      const saving = pane.save(data);
      pane.leave();
      pane.actions.setSyncStatus.mockClear();
      fail(Object.assign(new Error("Payload too large"), { status: 413 }));
      await saving;
      const body = queue.enqueue.mock.lastCall![0].body;
      expect(body).toMatchObject({ title: data.title, version: 7, contentFormat: "markdown" });
      // 只改了标题就只送标题：手里没有正文，不能拿旧的去盖。
      expect("content" in body && body.content).toBe("content" in data && "edited");
      expect(pane.actions.setSyncStatus).not.toHaveBeenCalled();
    }
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
  });

  it("DCC-006: 退出登录后才交出的字，或者那时才失败的保存，都留给原来的账号", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const signIn = (userId: string) => localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId }))}.x`);
    signIn("alice");
    const alice = getOfflineQueueStorageKey();

    // 退出登录先清掉令牌，编辑区随后才拆掉。
    const closing = mountPane();
    localStorage.removeItem("nowen-token");
    closing.leave();
    await closing.save(edit);
    expect(api.updateNote).not.toHaveBeenCalled();
    expect(queue.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ noteId: initial.id, body: expect.objectContaining({ content: "edited", version: 7 }) }),
      { sent: false, scope: alice },
    );

    signIn("alice");
    const pane = mountPane();
    let fail!: (reason: unknown) => void;
    api.updateNote.mockReturnValueOnce(new Promise<Note>((_, reject) => { fail = reject; }));
    const saving = pane.save(edit);
    signIn("bob");
    fail(Object.assign(new Error("未授权"), { status: 401 }));
    await saving;
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
    expect(queue.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ noteId: initial.id }), { sent: true, scope: alice });

    // 手机的保存进本机库，不排进网页版的队列；文字已经留在草稿里。
    signIn("alice");
    phone.repository = {};
    const onPhone = mountPane();
    localStorage.removeItem("nowen-token");
    drafts.saveDraft.mockClear();
    await onPhone.save(edit);
    expect(api.updateNote).toHaveBeenCalledTimes(1);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
    expect(drafts.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ noteId: initial.id, content: "edited" }));
  });

  it("DCC-004: 正文走协同时，标题没保存成功也不把正文再排队送一遍", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pane = mountPane(initial, null, "idle", new Y.Doc());
    Object.assign(pane.editor, { isShared: () => true });
    api.updateNote.mockRejectedValueOnce(new Error("HTTP 500"));
    await pane.save({ title: "Renamed", _noteId: initial.id });
    const body = queue.enqueue.mock.lastCall![0].body;
    expect(body).toMatchObject({ title: "Renamed", baseTitle: "Title", version: 7 });
    expect(body).not.toHaveProperty("content");
  });

  it("DCC-004: preserves the latest editor snapshot instead of overwriting a conflicting body", async () => {
    const pane = mountPane();
    pane.editor.getSnapshot.mockReturnValue({ ...edit, content: "newer", contentText: "newer" });
    api.updateNote.mockRejectedValueOnce({ status: 409 });
    api.getNote.mockResolvedValueOnce({ ...initial, version: 9, content: "remote" });
    await pane.save(edit);
    expect(api.updateNote).toHaveBeenCalledTimes(1);
    expect(drafts.saveDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      noteId: initial.id, content: "newer", baseVersion: 9,
    }));
    expect(drafts.clearDraft).not.toHaveBeenCalled();
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("error");
  });

  it("DCC-004: only a title edit on a live document tells the server which title it replaced", async () => {
    const titleOnly = { title: "Renamed", _noteId: initial.id };
    const sentPayload = async (data: NoteEditorUpdatePayload, liveDocument: Y.Doc | null) => {
      const pane = mountPane(initial, null, "idle", liveDocument);
      api.updateNote.mockResolvedValueOnce({ ...initial, ...data, version: 9 });
      await pane.save(data);
      return api.updateNote.mock.lastCall![1];
    };

    expect(await sentPayload(titleOnly, new Y.Doc())).toMatchObject({ title: "Renamed", baseTitle: "Title", version: 7 });
    // 正文没绑定协同文档时，采用新版本号会让本机旧正文盖掉别处的新正文，必须保留完整的版本检查。
    expect(await sentPayload(titleOnly, null)).not.toHaveProperty("baseTitle");
    expect(await sentPayload(edit, new Y.Doc())).not.toHaveProperty("baseTitle");
  });

  it("DCC-004: an AI title on a live document also states the title it replaced", async () => {
    const sentPayload = async (liveDocument: Y.Doc | null) => {
      const pane = mountPane(initial, null, "idle", liveDocument);
      api.aiChat.mockResolvedValueOnce("生成的标题");
      api.updateNote.mockResolvedValueOnce({ ...initial, title: "生成的标题", version: 9 });
      await act(() => pane.aiTitle());
      return api.updateNote.mock.lastCall![1];
    };

    expect(await sentPayload(new Y.Doc())).toMatchObject({ title: expect.stringContaining("生成的标题"), baseTitle: "Title", version: 7 });
    expect(await sentPayload(null)).not.toHaveProperty("baseTitle");
  });

  it("DCC-004: renaming the open note in the directory re-reads it before the next save", () => {
    const { reconcile } = mountPane();
    const treeChanged = (reason: string, resourceId?: string) =>
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", { detail: { reason, resourceId } }));
    treeChanged("node-renamed", next.id);
    treeChanged("nodes-batch-moved");
    window.dispatchEvent(new Event("nowen:knowledge-tree-changed"));
    expect(reconcile).not.toHaveBeenCalled();

    treeChanged("node-renamed", initial.id);
    expect(reconcile).toHaveBeenCalledTimes(1);
    dispose!();
    dispose = undefined;
    treeChanged("node-renamed", initial.id);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("restores a matching draft through the normal save callback", async () => {
    const pane = mountPane(initial, { ...edit, noteId: initial.id, savedAt: 10, baseVersion: 7, editorMode: "md" });
    api.updateNote.mockResolvedValueOnce({ ...initial, ...edit, version: 8 });
    await pane.restore();
    expect(api.updateNote).toHaveBeenCalledWith(initial.id, expect.objectContaining({ content: "edited", version: 7 }));
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("saved");
    expect(drafts.clearDraft).toHaveBeenCalledWith(initial.id);
  });

  it("keeps the draft when the save was only queued on this device", async () => {
    const pane = mountPane();
    api.updateNote.mockResolvedValueOnce({ ...initial, ...edit, version: 7, __offlineQueued: true });
    await pane.save(edit);
    expect(drafts.clearDraft).not.toHaveBeenCalled();
  });

  it.each(["__offlineQueued", "__syncPending"])("DCC-004: never reports a %s save as synced", async (flag) => {
    const pane = mountPane();
    api.updateNote.mockResolvedValueOnce({ ...initial, ...edit, version: 7, [flag]: true });
    await pane.save(edit);
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("queued");
    expect(pane.actions.setSyncStatus).not.toHaveBeenCalledWith("saved");
    expect(pane.actions.setLastSynced).not.toHaveBeenCalled();
    expect(drafts.clearDraft).not.toHaveBeenCalled();
  });

  it("DCC-002: 手机存储空间不足存不进本机库时说明原因、保留文字，并自动再存，不另外排队发给服务器", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    phone.repository = {};
    const pane = mountPane();
    const full = new Error("Run: database or disk is full (code 13)");
    api.updateNote.mockRejectedValueOnce(full).mockRejectedValueOnce(full);
    await pane.save(edit);
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("error");
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(drafts.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ noteId: initial.id, content: "edited" }));
    expect(drafts.clearDraft).not.toHaveBeenCalled();

    // 期间又写了字：再存时带上编辑器里最新的内容。
    pane.editor.getSnapshot.mockReturnValue({ ...edit, content: "edited more", contentText: "edited more" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.updateNote).toHaveBeenCalledTimes(2);
    api.updateNote.mockResolvedValueOnce({ ...initial, content: "edited more", contentText: "edited more", version: 8 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.updateNote).toHaveBeenLastCalledWith(initial.id, expect.objectContaining({ content: "edited more" }));
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("saved");
    expect(toast.error).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledWith("editor.saveStorageFull", expect.anything());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.updateNote).toHaveBeenCalledTimes(3);
  });

  it("DCC-002: 手机上存不进本机库后换了笔记，不再自动重存，也不写到新打开的笔记里", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    phone.repository = {};
    const pane = mountPane();
    api.updateNote.mockRejectedValueOnce(new Error("Run: database is locked (code 5)"));
    await pane.save(edit);
    expect(toast.error).not.toHaveBeenCalled();
    pane.activeNoteRef.current = next;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.updateNote).toHaveBeenCalledOnce();
  });

  it("DCC-010: 网页版保存失败仍进离线队列，不走手机的自动重存", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pane = mountPane();
    api.updateNote.mockRejectedValueOnce(new Error("HTTP 500"));
    await pane.save(edit);
    // 请求可能已经送到，只是没有收到回应，所以要记下送出过的正文。
    expect(queue.enqueue).toHaveBeenCalledWith(expect.objectContaining({ noteId: initial.id, type: "updateNote" }), expect.objectContaining({ sent: true }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.updateNote).toHaveBeenCalledOnce();
  });

  it("shows the waiting state while this note is queued and leaves it once the upload is confirmed", () => {
    queue.items = [{ noteId: initial.id }];
    const pane = mountPane();
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("queued");
    pane.show({ status: "queued" });
    queue.items = [];
    act(() => queue.listeners.forEach((listener) => listener()));
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("idle");
    expect(pane.actions.setLastSynced).toHaveBeenCalledTimes(1);
  });

  it("does not carry a failure over to the next note", () => {
    const pane = mountPane();
    pane.show({ status: "error" });
    expect(pane.actions.setSyncStatus).not.toHaveBeenCalled();
    pane.show({ noteId: next.id });
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("idle");
    expect(pane.actions.setLastSynced).not.toHaveBeenCalled();
  });

  it("DCC-001: 换一篇笔记会换一个编辑区，上一篇的同步状态不留在新打开的这篇上", async () => {
    for (const status of ["error", "queued", "saving", "saved"] as const) {
      const pane = mountPane(next, null, status);
      expect(pane.actions.setSyncStatus.mock.calls, status).toEqual([["idle"]]);
    }

    // 上一篇刚存好，离开以后它的计时不能再把新一篇的状态改回去。
    vi.useFakeTimers();
    try {
      const left = mountPane();
      api.updateNote.mockResolvedValueOnce({ ...initial, ...edit, version: 8 });
      await left.save(edit);
      expect(left.actions.setSyncStatus).toHaveBeenLastCalledWith("saved");
      left.leave();
      left.actions.setSyncStatus.mockClear();
      vi.advanceTimersByTime(10_000);
      expect(left.actions.setSyncStatus).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("DCC-004: 服务器在正文里补了编号、编辑器照旧显示时，存好以后不再当成有修改没保存", async () => {
    const pane = mountPane();
    /** 页面上的笔记和编辑器比：还有没有没交出去的修改。 */
    const unsaved = (stored: Partial<Note>, shown: typeof edit) => hasUnsavedEditorChanges({
      note: { ...initial, ...stored }, snapshot: shown, baseline: pane.cleanBaselineRef.current, editorMode: "md",
    });
    const stored = { ...initial, ...edit, content: "edited ^blk_1", version: 8 };
    api.updateNote.mockResolvedValueOnce(stored);
    await pane.save({ ...edit, _saveGeneration: 1 });
    expect([unsaved(stored, edit), unsaved(stored, { ...edit, content: "edited more" })]).toEqual([false, true]);

    // 接着只改了标题：正文和编辑器里的对应关系没变。
    pane.activeNoteRef.current = stored;
    const renamed = { ...stored, title: "Renamed", version: 9 };
    api.updateNote.mockResolvedValueOnce(renamed);
    await pane.save({ title: "Renamed", _noteId: initial.id });
    expect(unsaved(renamed, { ...edit, title: "Renamed" })).toBe(false);

    // 点一下同步也一样。
    const synced = { ...stored, content: "edited ^blk_2", version: 10 };
    safety.isServerBodyUntouched.mockReturnValue(true);
    api.getNote.mockResolvedValue(stored);
    api.updateNoteConfirmed.mockResolvedValue(synced);
    pane.cleanBaselineRef.current = captureEditorCleanBaseline(stored, { content: "older", contentText: "older" }, "md");
    await pane.manualSync();
    expect(unsaved(synced, edit)).toBe(false);
  });

  it("DCC-004: manual save hands a conflict to conflict handling instead of overwriting the other device", async () => {
    const pane = mountPane();
    const remote = { ...initial, version: 8, content: "remote", contentText: "remote" };
    api.getNote.mockResolvedValueOnce(remote);
    safety.hasPendingNoteSyncConflict.mockReturnValueOnce(true).mockReturnValue(false);
    await pane.manualSync();
    expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
    expect(safety.preserveNoteSyncConflictSnapshot).toHaveBeenCalledWith(
      initial.id, expect.objectContaining({ content: "edited" }), 7, remote,
    );
    expect(syncNow).toHaveBeenCalledTimes(1);
  });

  it("DCC-004: manual save outside collaboration notices a newer remote body it never loaded", async () => {
    // Markdown 没连上协同时，和富文本一样要先看别处有没有改过正文。
    for (const editorMode of ["tiptap", "md"] as const) {
      safety.preserveNoteSyncConflictSnapshot.mockClear();
      const pane = mountPane();
      pane.editorModeRef.current = editorMode;
      api.getNote.mockResolvedValueOnce({ ...initial, version: 8, content: "remote", contentText: "remote" });
      safety.isServerBodyUntouched.mockReturnValue(false);
      await pane.manualSync();
      expect(safety.isServerBodyUntouched).toHaveBeenLastCalledWith(initial.id, 7, expect.objectContaining({ version: 8, content: "remote" }));
      expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
      expect(safety.preserveNoteSyncConflictSnapshot).toHaveBeenCalledTimes(1);
    }
  });

  it("DCC-002: 超长富文本点一下同步，或者没保存成功留着再送，存的都还是富文本格式", async () => {
    const content = `{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"${"字".repeat(1_000_000)}"}]}]}`;
    const note = prepareLargeRichTextNoteForDisplay({ ...initial, content, contentFormat: "tiptap-json" });
    expect(isLargeRichTextSafeNote(note)).toBe(true);
    const pane = mountPane(note);
    pane.editor.getSnapshot.mockReturnValue({ ...edit, content });

    api.getNote.mockResolvedValueOnce({ ...note, title: "改名之前", contentFormat: "tiptap-json" });
    api.updateNoteConfirmed.mockResolvedValueOnce({ ...note, contentFormat: "tiptap-json", version: 8 });
    await pane.manualSync();
    expect(api.updateNoteConfirmed.mock.calls[0][1].contentFormat).toBe("tiptap-json");

    pane.activeNoteRef.current = note;
    api.updateNote.mockRejectedValueOnce(Object.assign(new Error("bad gateway"), { status: 502 }));
    await pane.save({ ...edit, content, _noteId: note.id });
    expect(queue.enqueue.mock.calls[0][0].body.contentFormat).toBe("tiptap-json");
  });

  it("manual save still writes when only the version moved on, and drops the superseded queue item", async () => {
    const pane = mountPane();
    pane.editorModeRef.current = "tiptap";
    api.getNote.mockResolvedValueOnce({ ...initial, version: 8 });
    safety.isServerBodyUntouched.mockReturnValue(true);
    api.updateNoteConfirmed.mockResolvedValueOnce({ ...initial, ...edit, version: 9 });
    await pane.manualSync();
    expect(api.updateNoteConfirmed).toHaveBeenCalledWith(initial.id, expect.objectContaining({ version: 8, content: "edited" }));
    expect(safety.discardSupersededNoteUpdates).toHaveBeenCalledWith(undefined, expect.objectContaining({ content: "edited" }), 8);
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("saved");
  });

  it("DCC-004: 正文走协同时，手动同步等协同送达，不再用普通保存把正文送一遍", async () => {
    const pane = mountPane(initial, null, "idle", new Y.Doc());
    Object.assign(pane.editor, { isShared: () => true });
    collab.deliver.mockResolvedValueOnce(true);
    await pane.manualSync();
    expect(pane.editor.flushSave).toHaveBeenCalled();
    expect(pane.actions.setSyncStatus.mock.calls).toEqual([["saving"], ["saved"]]);

    // 连不上时修改还在本机，不能说成已经同步。
    collab.deliver.mockResolvedValueOnce(false);
    await pane.manualSync();
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("queued");
    expect(toast.info).toHaveBeenCalledWith("editor.queued");
    expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it("DCC-004: 正文走协同时，标题存好后换上的是服务器那一版的正文，不把旧正文配上新版本号", async () => {
    const pane = mountPane(initial, null, "idle", new Y.Doc());
    Object.assign(pane.editor, { isShared: () => true });
    api.updateNote.mockResolvedValueOnce({ ...initial, title: "Renamed", content: "协同写回的", contentText: "协同写回的", version: 9 });
    await pane.save({ title: "Renamed", _noteId: initial.id });
    expect(pane.actions.updateActiveNote).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Renamed", content: "协同写回的", contentText: "协同写回的", version: 9 }));
  });

  it("DCC-001: 标题存好了，协同的正文还没送到，就不说已经保存", async () => {
    const pane = mountPane(initial, null, "idle", new Y.Doc());
    for (const [durability, shown] of [
      [{ dirty: true, status: "local" }, "queued"], [{ dirty: true, status: "saving" }, "saving"], [{ dirty: false, status: "saved" }, "saved"],
    ] as const) {
      collab.getDurabilityState.mockReturnValue(durability);
      api.updateNote.mockResolvedValueOnce({ ...initial, title: "Renamed", version: 8 });
      await pane.save({ title: "Renamed", _noteId: initial.id });
      expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith(shown);
      pane.activeNoteRef.current = initial;
    }
    expect(pane.actions.setLastSynced).toHaveBeenCalledTimes(1);
  });

  it("DCC-002: 演示文稿和 Word 文档有自己的正文格式，不能当富文本转成 Markdown", async () => {
    for (const office of [{ noteType: "ppt", contentFormat: "ppt-json" }, { noteType: "word", contentFormat: "tiptap-json" }]) {
      mountPane({ ...initial, ...office } as Note);
      await act(async () => { window.dispatchEvent(new CustomEvent("test:convert", { detail: { noteId: initial.id, targetFormat: "markdown" } })); });
    }
    expect(api.getNote).not.toHaveBeenCalled();
    expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
  });

  it("abandons HTML conversion if a different note opens during the read", async () => {
    const html = { ...initial, contentFormat: "html" as const, content: "<p>before</p>" };
    const pane = mountPane(html);
    api.getNote.mockImplementationOnce(async () => {
      pane.activeNoteRef.current = next;
      return html;
    });
    await pane.convert();
    expect(api.getNote).toHaveBeenCalledWith(initial.id);
    expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
    expect(pane.setEditorMode).not.toHaveBeenCalled();
    expect(pane.actions.updateActiveNote).not.toHaveBeenCalled();
  });
});
