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
import { useNoteFormatConversion } from "../editorPane/useNoteFormatConversion";

const api = vi.hoisted(() => ({
  updateNote: vi.fn(), updateNoteConfirmed: vi.fn(), getNote: vi.fn(),
}));
const drafts = vi.hoisted(() => ({
  saveDraft: vi.fn(), clearDraft: vi.fn(), reviewDraftsOnOpen: vi.fn(), newestKeptDraft: vi.fn(), removeKeptDraft: vi.fn(), discardDraft: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api }));
vi.mock("@/lib/draftStorage", () => drafts);
const safety = vi.hoisted(() => ({
  preserveNoteSyncConflictSnapshot: vi.fn(), hasPendingNoteSyncConflict: vi.fn(),
  getConfirmedServerNote: vi.fn(), noteBodiesEqual: vi.fn(),
  getQueuedNoteUpdates: vi.fn(() => []), discardSupersededNoteUpdates: vi.fn(),
}));
const syncNow = vi.hoisted(() => vi.fn());
const queue = vi.hoisted(() => ({ items: [] as Array<{ noteId: string }>, listeners: new Set<() => void>() }));
vi.mock("@/lib/noteSyncSafety", () => safety);
vi.mock("@/lib/syncEngine", () => ({ syncNow }));
vi.mock("@/lib/offlineQueue", () => ({
  enqueue: vi.fn(), getQueue: () => queue.items,
  subscribe: (listener: () => void) => { queue.listeners.add(listener); return () => queue.listeners.delete(listener); },
}));
vi.mock("@/lib/conflictResolution", () => ({
  NOTE_CONFLICT_AUTO_RESOLVED_EVENT: "test:conflict", shouldPersistPendingConflictSnapshot: vi.fn(),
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

function mountPane(note = initial, pendingDraft: NoteDraft | null = null, initialStatus: SyncStatus = "idle") {
  const activeNoteRef = { current: note };
  const editor = { getSnapshot: vi.fn(() => edit), acknowledgeSave: vi.fn(), discardPending: vi.fn(), flushSave: vi.fn() };
  const actions = {
    setActiveNote: vi.fn(), setSyncStatus: vi.fn(), updateNoteInList: vi.fn(),
    updateNoteTab: vi.fn(), setLastSynced: vi.fn(),
  };
  const handleUpdateRef = { current: null as null | ((data: NoteEditorUpdatePayload) => Promise<void>) };
  const savedTimerRef = { current: null as ReturnType<typeof setTimeout> | null };
  const setEditorMode = vi.fn();
  const options = {
    activeNoteRef, handleUpdateRef, savedTimerRef,
    actions: actions as unknown as Parameters<typeof useEditorSave>[0]["actions"],
    editorHandleRef: { current: editor as unknown as NoteEditorHandle },
    editorModeRef: { current: "md" as "md" | "tiptap" },
    saveInflightRef: { current: null },
    viewLockedIdsRef: { current: new Set<string>() },
    t: ((key: string) => key) as TFunction,
  };
  let restore!: () => Promise<void>;
  let convert!: () => Promise<void>;
  let manualSync!: () => Promise<void>;
  let view = { status: initialStatus, noteId: note.id };
  function Pane() {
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
  return { activeNoteRef, actions, editor, save: handleUpdateRef.current!, restore, convert, manualSync, setEditorMode, editorModeRef: options.editorModeRef, show };
}

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  queue.items = [];
  queue.listeners.clear();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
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
    safety.getConfirmedServerNote.mockReturnValue(initial);
    safety.noteBodiesEqual.mockReturnValue(false);
    await pane.manualSync();
    expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
    expect(safety.preserveNoteSyncConflictSnapshot).toHaveBeenCalledTimes(1);
  });

  it("manual save still writes when only the version moved on, and drops the superseded queue item", async () => {
    const pane = mountPane();
    pane.editorModeRef.current = "tiptap";
    api.getNote.mockResolvedValueOnce({ ...initial, version: 8 });
    safety.getConfirmedServerNote.mockReturnValue(initial);
    safety.noteBodiesEqual.mockReturnValue(true);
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
