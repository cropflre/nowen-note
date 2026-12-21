import React, { useCallback, useEffect } from "react";
import type { NoteEditorUpdatePayload, NoteEditorHandle } from "@/components/editors/types";
import type { useAppActions } from "@/store/AppContext";
import {
  PREPARE_EDITOR_SPLIT_CLOSE_EVENT,
  publishEditorSplitMirrorUpdate,
  readEditorSplitCloseNoteId,
  REQUEST_EDITOR_SPLIT_MIRROR_EVENT,
} from "@/lib/editorSplitMirror";
import type { Note } from "@/types";
import { toast } from "@/lib/toast";
import { loadDraft, clearDraft, shouldOfferRestore, type NoteDraft } from "@/lib/draftStorage";
import { preserveNoteSyncConflictSnapshot } from "@/lib/noteSyncSafety";
import {
  NOTE_CONFLICT_AUTO_RESOLVED_EVENT,
  shouldPersistPendingConflictSnapshot,
  type NoteConflictAutoResolvedDetail,
} from "@/lib/conflictResolution";
import type { TFunction } from "i18next";
import type { Setter } from "./types";

interface DraftRecoveryOptions {
  activeNoteRef: React.MutableRefObject<Note | null>;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
  actions: ReturnType<typeof useAppActions>;
  persistCurrentEditorSnapshotDraft: () => void;
  setPendingDraft: Setter<NoteDraft | null>;
  activeNote: Note | null;
  viewLockedIdsRef: React.MutableRefObject<Set<string>>;
  pendingDraft: NoteDraft | null;
  handleUpdateRef: React.MutableRefObject<((data: NoteEditorUpdatePayload) => Promise<void>) | null>;
  t: TFunction;
}

export function useDraftRecovery({
  activeNoteRef,
  editorHandleRef,
  actions,
  persistCurrentEditorSnapshotDraft,
  setPendingDraft,
  activeNote,
  viewLockedIdsRef,
  pendingDraft,
  handleUpdateRef,
  t,
}: DraftRecoveryOptions) {
  const persistPendingConflictSnapshot = useCallback((detail: NoteConflictAutoResolvedDetail): boolean => {
    const current = activeNoteRef.current;
    if (!current || current.id !== detail.note.id) return false;

    const editorHandle = editorHandleRef.current;
    if (editorHandle) {
      let snapshot: ReturnType<NonNullable<NoteEditorHandle["getSnapshot"]>> = null;
      try {
        snapshot = editorHandle.getSnapshot?.() ?? null;
      } catch {
        return false;
      }
      if (!snapshot) return false;

      const snapshotTitle = snapshot.title ?? current.title;
      if (shouldPersistPendingConflictSnapshot(snapshot, current.title, detail)) {
        preserveNoteSyncConflictSnapshot(current.id, {
          version: current.version,
          title: snapshotTitle,
          content: snapshot.content,
          contentText: snapshot.contentText,
          contentFormat: current.contentFormat,
        }, current.version, detail.note);
        editorHandle.discardPending?.();
        const localNote = {
          ...current,
          title: snapshotTitle,
          content: snapshot.content,
          contentText: snapshot.contentText,
        };
        activeNoteRef.current = localNote;
        actions.setActiveNote(localNote);
        return false;
      }
      editorHandle.discardPending?.();
    }

    activeNoteRef.current = detail.note;
    actions.setActiveNote(detail.note);
    return true;
  }, [actions, activeNoteRef, editorHandleRef]);

  useEffect(() => {
    const handleAutoResolvedConflict = (event: Event) => {
      const detail = (event as CustomEvent<NoteConflictAutoResolvedDetail>).detail;
      if (!detail?.note || !detail.resolvedLocal) return;
      persistPendingConflictSnapshot(detail);
    };
    window.addEventListener(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, handleAutoResolvedConflict);
    return () => window.removeEventListener(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, handleAutoResolvedConflict);
  }, [persistPendingConflictSnapshot]);

  useEffect(() => {
    const prepareSplitClose = (event: Event) => {
      const noteId = readEditorSplitCloseNoteId(event);
      const current = activeNoteRef.current;
      if (!current || (noteId && current.id !== noteId)) return;

      persistCurrentEditorSnapshotDraft();
      try {
        const snapshot = editorHandleRef.current?.getSnapshot?.();
        if (snapshot && typeof snapshot.content === "string") {
          const next = {
            ...current,
            title: snapshot.title ?? current.title,
            content: snapshot.content,
            contentText: snapshot.contentText,
          };
          activeNoteRef.current = next;
          actions.setActiveNote(next);
        }
      } catch {
        /* flushSave below remains the fallback when a snapshot is unavailable. */
      }

      try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }
    };

    const publishRequestedMirror = (event: Event) => {
      const noteId = readEditorSplitCloseNoteId(event);
      const current = activeNoteRef.current;
      if (!noteId || !current || current.id !== noteId) return;
      const snapshot = editorHandleRef.current?.getSnapshot?.();
      if (!snapshot) return;
      publishEditorSplitMirrorUpdate(noteId, {
        title: snapshot.title ?? current.title,
        content: snapshot.content,
        contentText: snapshot.contentText,
        _noteId: noteId,
      });
    };

    window.addEventListener(PREPARE_EDITOR_SPLIT_CLOSE_EVENT, prepareSplitClose);
    window.addEventListener(REQUEST_EDITOR_SPLIT_MIRROR_EVENT, publishRequestedMirror);
    return () => {
      window.removeEventListener(PREPARE_EDITOR_SPLIT_CLOSE_EVENT, prepareSplitClose);
      window.removeEventListener(REQUEST_EDITOR_SPLIT_MIRROR_EVENT, publishRequestedMirror);
    };
  }, [actions, activeNoteRef, editorHandleRef]);

  useEffect(() => {
    setPendingDraft(null);
    if (!activeNote || activeNote.isLocked || viewLockedIdsRef.current.has(activeNote.id)) return;
    let draft: NoteDraft | null = null;
    try { draft = loadDraft(activeNote.id); } catch { draft = null; }
    if (!draft) return;
    if (
      shouldOfferRestore(
        draft,
        activeNote.version,
        activeNote.updatedAt,
        activeNote.content,
        activeNote.title,
      )
    ) {
      setPendingDraft(draft);
    } else {
      try { clearDraft(activeNote.id); } catch { /* ignore */ }
    }
  }, [activeNote?.id, activeNote?.version, activeNote?.updatedAt, setPendingDraft, viewLockedIdsRef]);

  /** 恢复本地草稿。 */
  const handleRestoreDraft = useCallback(async () => {
    const draft = pendingDraft;
    const note = activeNoteRef.current;
    if (!draft || !note || draft.noteId !== note.id) return;
    setPendingDraft(null);
    actions.setActiveNote({
      ...note,
      content: draft.content,
      contentText: draft.contentText,
      title: draft.title,
    });
    try {
      await handleUpdateRef.current?.({
        title: draft.title,
        content: draft.content,
        contentText: draft.contentText,
      });
      try { toast.success(t("editor.draftRestored") || "已恢复未保存的修改"); } catch {}
    } catch {
      // 恢复写入失败时保留草稿，由保存流程处理错误。
    }
  }, [pendingDraft, actions, t, activeNoteRef, setPendingDraft, handleUpdateRef]);

  /** 丢弃当前笔记的草稿。 */
  const handleDiscardDraft = useCallback(() => {
    const draft = pendingDraft;
    if (!draft) return;
    setPendingDraft(null);
    try { clearDraft(draft.noteId); } catch { /* ignore */ }
  }, [pendingDraft, setPendingDraft]);

  return { handleRestoreDraft, handleDiscardDraft };
}
