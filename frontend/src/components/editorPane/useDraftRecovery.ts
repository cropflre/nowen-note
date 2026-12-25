import React, { useCallback, useEffect, useRef } from "react";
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
import { discardDraft, newestKeptDraft, removeKeptDraft, reviewDraftsOnOpen, type NoteDraft } from "@/lib/draftStorage";
import { getQueue } from "@/lib/offlineQueue";
import { copyText } from "@/lib/clipboard";
import { sameNoteBody } from "@/lib/noteBody";
import { preserveNoteSyncConflictSnapshot } from "@/lib/noteSyncSafety";
import {
  NOTE_CONFLICT_AUTO_RESOLVED_EVENT,
  shouldPersistPendingConflictSnapshot,
  watchOtherTabs,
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

interface SettledNoteOptions {
  noteRef: React.MutableRefObject<Note | null>;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
  show: (note: Note) => void;
  enabled?: boolean;
}

/** 冲突处理完，或者这里写的内容由另一个标签页送到之后，编辑器换上服务器的版本；还没存的字接着保留。 */
export function useSettledNote({ noteRef, editorHandleRef, show, enabled = true }: SettledNoteOptions): void {
  const showRef = useRef(show);
  showRef.current = show;

  useEffect(() => {
    if (!enabled) return;
    const showNote = (note: Note) => {
      noteRef.current = note;
      showRef.current(note);
    };
    const persistPendingConflictSnapshot = (detail: NoteConflictAutoResolvedDetail) => {
      const current = noteRef.current;
      if (!current || current.id !== detail.note.id) return;

      const editorHandle = editorHandleRef.current;
      if (editorHandle) {
        let snapshot: ReturnType<NonNullable<NoteEditorHandle["getSnapshot"]>> = null;
        try {
          snapshot = editorHandle.getSnapshot?.() ?? null;
        } catch {
          return;
        }
        if (!snapshot) return;

        const snapshotTitle = snapshot.title ?? current.title;
        const hasNewerText = shouldPersistPendingConflictSnapshot(snapshot, current.title, detail);
        if (hasNewerText && sameNoteBody(detail.note, { ...detail.resolvedLocal, contentFormat: detail.note.contentFormat })) {
          // 服务器上就是这台设备送去的内容，之后又写的字接着往下保存，不算冲突。
          showNote({ ...current, version: detail.note.version, updatedAt: detail.note.updatedAt });
          return;
        }
        if (hasNewerText) {
          preserveNoteSyncConflictSnapshot(current.id, {
            version: current.version,
            title: snapshotTitle,
            content: snapshot.content,
            contentText: snapshot.contentText,
            contentFormat: current.contentFormat,
          }, current.version, detail.note, detail.copy);
          editorHandle.discardPending?.();
          showNote({
            ...current,
            title: snapshotTitle,
            content: snapshot.content,
            contentText: snapshot.contentText,
          });
          return;
        }
        editorHandle.discardPending?.();
      }

      showNote(detail.note);
    };
    const handleAutoResolvedConflict = (event: Event) => {
      const detail = (event as CustomEvent<NoteConflictAutoResolvedDetail>).detail;
      if (!detail?.note || !detail.resolvedLocal) return;
      persistPendingConflictSnapshot(detail);
    };
    window.addEventListener(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, handleAutoResolvedConflict);
    const stopWatching = watchOtherTabs(() => noteRef.current?.id);
    return () => {
      window.removeEventListener(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, handleAutoResolvedConflict);
      stopWatching();
    };
  }, [editorHandleRef, enabled, noteRef]);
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
  useSettledNote({ noteRef: activeNoteRef, editorHandleRef, show: actions.updateActiveNote });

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
          actions.updateActiveNote(next);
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

  // Drafts are judged when a note opens. The editor writes one with every edit, so later ones belong to this session.
  const reviewedNoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeNote || activeNote.isLocked || viewLockedIdsRef.current.has(activeNote.id) || typeof activeNote.content !== "string") {
      reviewedNoteIdRef.current = null;
      setPendingDraft(null);
      return;
    }
    const opening = reviewedNoteIdRef.current !== activeNote.id;
    reviewedNoteIdRef.current = activeNote.id;
    try {
      setPendingDraft(opening
        ? reviewDraftsOnOpen(activeNote, getQueue().some((item) => item.noteId === activeNote.id))
        : newestKeptDraft(activeNote));
    } catch { setPendingDraft(null); }
  }, [activeNote?.id, activeNote?.version, activeNote?.updatedAt, setPendingDraft, viewLockedIdsRef]);

  /** The editor rewrites older bodies in its own form; a draft that is just that form of the note holds no edits. */
  const dismissDraftWithoutEdits = useCallback((noteId: string, rendered: { title: string; content: string }) => {
    setPendingDraft((draft) => {
      if (!draft || draft.noteId !== noteId || draft.content !== rendered.content || draft.title !== rendered.title) return draft;
      removeKeptDraft(draft);
      return null;
    });
  }, [setPendingDraft]);

  /** 恢复本地草稿。 */
  const handleRestoreDraft = useCallback(async () => {
    const draft = pendingDraft;
    const note = activeNoteRef.current;
    if (!draft || !note || draft.noteId !== note.id) return;
    setPendingDraft(null);
    actions.updateActiveNote({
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
      removeKeptDraft(draft); // The save flow has it now, as a draft of its own until the server confirms.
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
    try { discardDraft(draft); } catch { /* ignore */ }
    const note = activeNoteRef.current;
    if (note?.id === draft.noteId) setPendingDraft(newestKeptDraft(note));
  }, [activeNoteRef, pendingDraft, setPendingDraft]);

  /** 复制草稿文字；格式与笔记不同的草稿不能直接恢复。 */
  const handleCopyDraft = useCallback(async () => {
    if (!pendingDraft) return;
    if (await copyText(pendingDraft.contentText || pendingDraft.content)) toast.success(t("common.copied"));
    else toast.error(t("common.copyFailed"));
  }, [pendingDraft, t]);

  const isRichText = (format: string | undefined) => !format || format === "tiptap-json";
  const canRestoreDraft = !!pendingDraft && !!activeNote
    && isRichText(activeNote.contentFormat) === (pendingDraft.contentFormat !== "plaintext" && pendingDraft.editorMode === "tiptap")
    && (activeNote.contentFormat === "plaintext") === (pendingDraft.contentFormat === "plaintext");

  return { handleRestoreDraft, handleDiscardDraft, handleCopyDraft, canRestoreDraft, dismissDraftWithoutEdits };
}
