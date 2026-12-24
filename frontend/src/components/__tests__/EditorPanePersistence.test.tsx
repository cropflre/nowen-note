import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import type { Note } from "@/types";
import type { SyncStatus } from "@/store/AppContext";
import type { NoteDraft } from "@/lib/draftStorage";
import type { NoteEditorHandle, NoteEditorUpdatePayload } from "../editors/types";
import { useEditorSave } from "../editorPane/useEditorSave";
import { useDraftRecovery } from "../editorPane/useDraftRecovery";
import { useNoteAI } from "../editorPane/useNoteAI";
import { useNoteFormatConversion } from "../editorPane/useNoteFormatConversion";
import { useRenamedNoteRefresh } from "../editorPane/useRenamedNoteRefresh";
import { toast } from "@/lib/toast";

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
  liveDocument: object | null = null,
) {
  dispose?.();
  const activeNoteRef = { current: note };
  const editor = { getSnapshot: vi.fn(() => edit), acknowledgeSave: vi.fn(), discardPending: vi.fn(), flushSave: vi.fn() };
  const actions = {
    setActiveNote: vi.fn(), setSyncStatus: vi.fn(), updateNoteInList: vi.fn(),
    updateNoteTab: vi.fn(), setLastSynced: vi.fn(),
  };
  const handleUpdateRef = { current: null as null | ((data: NoteEditorUpdatePayload) => Promise<void>) };
  const savedTimerRef = { current: null as ReturnType<typeof setTimeout> | null };
  const setEditorMode = vi.fn();
  const reconcile = vi.fn();
  const options = {
    activeNoteRef, handleUpdateRef, savedTimerRef,
    actions: actions as unknown as Parameters<typeof useEditorSave>[0]["actions"],
    editorHandleRef: { current: editor as unknown as NoteEditorHandle },
    editorModeRef: { current: "md" as "md" | "tiptap" },
    saveInflightRef: { current: null },
    collabYDocRef: { current: liveDocument },
    viewLockedIdsRef: { current: new Set<string>() },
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
  const show = (nextView: Partial<typeof view>) => {
    view = { ...view, ...nextView };
    act(() => root.render(<Pane />));
  };
  return {
    activeNoteRef, actions, editor, save: handleUpdateRef.current!, restore, convert,
    manualSync, aiTitle, setEditorMode, editorModeRef: options.editorModeRef, reconcile, show,
  };
}

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  queue.items = [];
  queue.listeners.clear();
  phone.repository = null;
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
    expect(pane.actions.setActiveNote).not.toHaveBeenCalled();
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
    expect(pane.actions.setActiveNote).toHaveBeenCalledTimes(1);
    expect(pane.actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ version: 7, content: "edited" }));
    expect(pane.editor.acknowledgeSave).not.toHaveBeenCalled();
    expect(pane.activeNoteRef.current).toBe(next);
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
    const sentPayload = async (data: NoteEditorUpdatePayload, liveDocument: object | null) => {
      const pane = mountPane(initial, null, "idle", liveDocument);
      api.updateNote.mockResolvedValueOnce({ ...initial, ...data, version: 9 });
      await pane.save(data);
      return api.updateNote.mock.lastCall![1];
    };

    expect(await sentPayload(titleOnly, {})).toMatchObject({ title: "Renamed", baseTitle: "Title", version: 7 });
    // 正文没绑定协同文档时，采用新版本号会让本机旧正文盖掉别处的新正文，必须保留完整的版本检查。
    expect(await sentPayload(titleOnly, null)).not.toHaveProperty("baseTitle");
    expect(await sentPayload(edit, {})).not.toHaveProperty("baseTitle");
  });

  it("DCC-004: an AI title on a live document also states the title it replaced", async () => {
    const sentPayload = async (liveDocument: object | null) => {
      const pane = mountPane(initial, null, "idle", liveDocument);
      api.aiChat.mockResolvedValueOnce("生成的标题");
      api.updateNote.mockResolvedValueOnce({ ...initial, title: "生成的标题", version: 9 });
      await act(() => pane.aiTitle());
      return api.updateNote.mock.lastCall![1];
    };

    expect(await sentPayload({})).toMatchObject({ title: expect.stringContaining("生成的标题"), baseTitle: "Title", version: 7 });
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
    expect(queue.enqueue).toHaveBeenCalledWith(expect.objectContaining({ noteId: initial.id, type: "updateNote" }), { sent: true });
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
    const pane = mountPane(initial, null, "error");
    expect(pane.actions.setSyncStatus).not.toHaveBeenCalled();
    pane.show({ noteId: next.id });
    expect(pane.actions.setSyncStatus).toHaveBeenLastCalledWith("idle");
    expect(pane.actions.setLastSynced).not.toHaveBeenCalled();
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
    const pane = mountPane();
    pane.editorModeRef.current = "tiptap";
    api.getNote.mockResolvedValueOnce({ ...initial, version: 8, content: "remote", contentText: "remote" });
    safety.isServerBodyUntouched.mockReturnValue(false);
    await pane.manualSync();
    expect(safety.isServerBodyUntouched).toHaveBeenCalledWith(initial.id, 7, expect.objectContaining({ version: 8, content: "remote" }));
    expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
    expect(safety.preserveNoteSyncConflictSnapshot).toHaveBeenCalledTimes(1);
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
    expect(pane.actions.setActiveNote).not.toHaveBeenCalled();
  });
});
