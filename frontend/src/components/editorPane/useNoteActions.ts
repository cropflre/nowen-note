import React, { useCallback } from "react";
import { Capacitor } from "@capacitor/core";
import { sameConversionContent } from "@/lib/encryptedNotes/noteDocument";
import type { NoteEditorHandle } from "@/components/editors/types";
import type { useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import type { Note } from "@/types";
import { haptic } from "@/hooks/useCapacitor";
import type { EditorMode } from "@/lib/editorMode";
import { saveDraft } from "@/lib/draftStorage";
import { canWriteNote } from "@/lib/notePermissions";
import type { NoteColorMark } from "@/types";
import type { Setter } from "./types";

interface NoteActionsOptions {
  activeNote: Note | null;
  actions: ReturnType<typeof useAppActions>;
  activeNoteRef: React.MutableRefObject<Note | null>;
  effectiveLocked: boolean;
  canEditActiveNote: boolean;
  saveInflightRef: React.MutableRefObject<Promise<void> | null>;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
  editorModeRef: React.MutableRefObject<EditorMode>;
  setShowMobileMenu: Setter<boolean>;
  setShowDesktopMoreMenu: Setter<boolean>;
  onEncryptNote: (note: Note) => void;
  viewLockedIds: Set<string>;
  setViewLockedIds: Setter<Set<string>>;
}

export function useNoteActions({
  activeNote,
  actions,
  activeNoteRef,
  effectiveLocked,
  canEditActiveNote,
  saveInflightRef,
  editorHandleRef,
  editorModeRef,
  setShowMobileMenu,
  setShowDesktopMoreMenu,
  onEncryptNote,
  viewLockedIds,
  setViewLockedIds,
}: NoteActionsOptions) {
  const toggleFavorite = useCallback(async () => {
    if (!activeNote || activeNote.isTrashed) return;
    haptic.light();
    const updated = await api.updateNote(activeNote.id, { isFavorite: activeNote.isFavorite ? 0 : 1 } as any);
    actions.updateActiveNote(updated);
    actions.updateNoteInList({ id: updated.id, isFavorite: updated.isFavorite });
  }, [activeNote, actions]);

  const beginEncryption = () => {
    const currentNote = activeNoteRef.current;
    if (!currentNote || effectiveLocked || !canEditActiveNote || Capacitor.isNativePlatform() || saveInflightRef.current) return;
    const snapshot = editorHandleRef.current?.getSnapshot?.();
    const source = { ...currentNote, content: snapshot?.content ?? currentNote.content, contentText: snapshot?.contentText ?? currentNote.contentText, title: snapshot?.title ?? currentNote.title };
    if (!sameConversionContent(source.content, currentNote.content, currentNote.contentFormat) || source.title !== currentNote.title) {
      saveDraft({ noteId: source.id, editorMode: editorModeRef.current, content: source.content, contentText: source.contentText, title: source.title, baseVersion: source.version, savedAt: Date.now() });
    }
    setShowMobileMenu(false); setShowDesktopMoreMenu(false);
    onEncryptNote(source);
  };

  const togglePin = useCallback(async () => {
    if (!activeNote || activeNote.isTrashed) return;
    haptic.light();
    const updated = await api.updateNote(activeNote.id, { isPinned: activeNote.isPinned ? 0 : 1 } as any);
    actions.updateActiveNote(updated);
    actions.updateNoteInList({ id: updated.id, isPinned: updated.isPinned });
  }, [activeNote, actions]);

  const setNoteColorMark = useCallback(async (colorMark: NoteColorMark | null) => {
    if (!activeNote || activeNote.isTrashed || !canWriteNote(activeNote)) return;
    haptic.light();
    const updated = await api.updateNote(activeNote.id, { colorMark });
    const nextColor = updated.colorMark ?? colorMark;
    const nextNote = { ...updated, colorMark: nextColor };
    activeNoteRef.current = nextNote;
    actions.updateActiveNote(nextNote);
    actions.updateNoteInList({ id: updated.id, colorMark: nextColor });
    actions.updateNoteTab({ id: updated.id, colorMark: nextColor } as unknown as Partial<import("@/store/AppContext").OpenNoteTab> & { id: string; });
    try {
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", { detail: { reason: "note-color-mark-changed" } }));
    } catch { /* A notification failure must not interrupt editing. */ }
  }, [activeNote, actions, activeNoteRef]);

  const toggleLock = useCallback(async () => {
    if (!activeNote || activeNote.isTrashed) return;
    haptic.medium();
    if (!activeNote.isLocked && viewLockedIds.has(activeNote.id)) {
      setViewLockedIds((prev) => {
        if (!prev.has(activeNote.id)) return prev;
        const next = new Set(prev);
        next.delete(activeNote.id);
        return next;
      });
      return;
    }
    const updated = await api.updateNote(activeNote.id, { isLocked: activeNote.isLocked ? 0 : 1 } as any);
    actions.updateActiveNote(updated);
    actions.updateNoteInList({ id: updated.id, isLocked: updated.isLocked });
    actions.updateNoteTab({ id: updated.id, isLocked: updated.isLocked, updatedAt: updated.updatedAt });
    if (!updated.isLocked) {
      setViewLockedIds((prev) => {
        if (!prev.has(activeNote.id)) return prev;
        const next = new Set(prev);
        next.delete(activeNote.id);
        return next;
      });
    }
  }, [activeNote, actions, viewLockedIds, setViewLockedIds]);

  return {
    beginEncryption,
    toggleFavorite,
    toggleLock,
    togglePin,
    setNoteColorMark,
  };
}
