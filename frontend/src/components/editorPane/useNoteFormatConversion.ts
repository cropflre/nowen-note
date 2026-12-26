import React, { useCallback, useEffect } from "react";
import { confirm } from "@/components/ui/confirm";
import type { NoteEditorHandle } from "@/components/editors/types";
import type { useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import type { Note } from "@/types";
import { toast } from "@/lib/toast";
import { persistEditorMode, clearForcedModeFromUrl, type EditorMode } from "@/lib/editorMode";
import { saveDraft, clearDraft } from "@/lib/draftStorage";
import {
  convertNoteContent,
  REQUEST_NOTE_FORMAT_CONVERSION_EVENT,
  type NoteFormatConversionRequest,
} from "@/lib/noteFormatConversion";
import { isProtectedNotePayload } from "@/lib/encryptedNotes/blockDocument";
import { isOfficeNote } from "@/lib/noteTypeIcon";
import type { TFunction } from "i18next";
import type { Setter } from "./types";

interface NoteFormatConversionOptions {
  activeNoteRef: React.MutableRefObject<Note | null>;
  modeSwitchInflightRef: React.MutableRefObject<boolean>;
  viewLockedIdsRef: React.MutableRefObject<Set<string>>;
  t: TFunction;
  setModeSwitching: Setter<boolean>;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
  saveInflightRef: React.MutableRefObject<Promise<void> | null>;
  actions: ReturnType<typeof useAppActions>;
  setEditorMode: Setter<EditorMode>;
  editorModeRef: React.MutableRefObject<EditorMode>;
  setHtmlPreviewMode: Setter<boolean>;
  setNoteIsHtml: Setter<boolean>;
  setNoteIsFullHtmlDoc: Setter<boolean>;
}

export function useNoteFormatConversion({
  activeNoteRef,
  modeSwitchInflightRef,
  viewLockedIdsRef,
  t,
  setModeSwitching,
  editorHandleRef,
  saveInflightRef,
  actions,
  setEditorMode,
  editorModeRef,
  setHtmlPreviewMode,
  setNoteIsHtml,
  setNoteIsFullHtmlDoc,
}: NoteFormatConversionOptions) {
  const convertActiveNoteFormat = useCallback(async ({
    noteId,
    targetFormat,
  }: NoteFormatConversionRequest) => {
    const initialNote = activeNoteRef.current;
    if (!initialNote || initialNote.id !== noteId || initialNote.contentFormat === "plaintext" || isOfficeNote(initialNote) || modeSwitchInflightRef.current) return;
    if (initialNote.isLocked || viewLockedIdsRef.current.has(noteId)) {
      toast.warning(t("editorOps.convertLocked"));
      return;
    }

    modeSwitchInflightRef.current = true;
    setModeSwitching(true);
    let snapshot: { content: string; contentText: string } | null = null;

    try {
      snapshot = editorHandleRef.current?.getSnapshot?.() ?? {
        content: initialNote.content,
        contentText: initialNote.contentText,
      };
      if (targetFormat === "html" && isProtectedNotePayload({ content: snapshot.content, contentFormat: initialNote.contentFormat })) {
        toast.warning(t("htmlNoteFormat.encryptedBlocks"));
        return;
      }
      editorHandleRef.current?.discardPending?.();

      if (saveInflightRef.current) {
        try { await saveInflightRef.current; } catch { /* 使用当前编辑器快照继续转换 */ }
      }
      if (activeNoteRef.current?.id !== noteId) return;

      const persisted = await api.getNote(noteId);
      const converted = convertNoteContent(
        snapshot.content,
        snapshot.contentText,
        targetFormat,
        initialNote.title,
        initialNote.contentFormat,
      );
      actions.setSyncStatus("saving");
      const updated = await api.updateNoteConfirmed(noteId, {
        ...converted,
        version: persisted.version,
        ...(targetFormat === "markdown" ? { syncToYjs: true } : {}),
        writeSource: "manual-save",
      } as any);

      activeNoteRef.current = updated;
      actions.updateActiveNote(updated);
      actions.updateNoteInList({
        id: updated.id,
        contentText: updated.contentText,
        contentFormat: updated.contentFormat,
        updatedAt: updated.updatedAt,
        version: updated.version,
      });
      actions.updateNoteTab({
        id: updated.id,
        contentFormat: updated.contentFormat,
        updatedAt: updated.updatedAt,
      });

      const nextMode: EditorMode = targetFormat === "markdown" ? "md" : "tiptap";
      persistEditorMode(nextMode);
      clearForcedModeFromUrl();
      setEditorMode(nextMode);
      editorModeRef.current = nextMode;
      try { clearDraft(noteId); } catch { /* ignore */ }

      if (targetFormat !== "markdown") {
        try { await api.releaseYjsRoom(noteId); } catch { /* 下次打开时会重新建立房间 */ }
      }

      actions.setSyncStatus("saved");
      actions.setLastSynced(new Date().toISOString());
      actions.refreshNotes();
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
        detail: { reason: "note-format-converted", noteId },
      }));
      toast.success(targetFormat === "html"
        ? t("htmlNoteFormat.convertedToHtml")
        : targetFormat === "markdown" ? t("editorOps.convertedMarkdown") : t("editorOps.convertedRichText"));
    } catch (error) {
      console.error("[EditorPane] convert note format failed:", error);
      const current = activeNoteRef.current;
      if (snapshot && current?.id === noteId) {
        const restored = {
          ...current,
          content: snapshot.content,
          contentText: snapshot.contentText,
        };
        activeNoteRef.current = restored;
        actions.updateActiveNote(restored);
        try {
          saveDraft({
            noteId,
            editorMode: editorModeRef.current,
            content: snapshot.content,
            contentText: snapshot.contentText,
            title: restored.title,
            baseVersion: restored.version,
            savedAt: Date.now(),
          });
        } catch { /* ignore */ }
      }
      actions.setSyncStatus("error");
      toast.error(t("editorOps.convertFailed"));
    } finally {
      modeSwitchInflightRef.current = false;
      setModeSwitching(false);
    }
  }, [
    actions,
    t,
    activeNoteRef,
    editorHandleRef,
    editorModeRef,
    modeSwitchInflightRef,
    saveInflightRef,
    setEditorMode,
    setModeSwitching,
    viewLockedIdsRef,
  ]);

  useEffect(() => {
    const handleRequest = (event: Event) => {
      const detail = (event as CustomEvent<NoteFormatConversionRequest>).detail;
      if (!detail?.noteId || !detail.targetFormat) return;
      void convertActiveNoteFormat(detail);
    };
    window.addEventListener(REQUEST_NOTE_FORMAT_CONVERSION_EVENT, handleRequest);
    return () => window.removeEventListener(REQUEST_NOTE_FORMAT_CONVERSION_EVENT, handleRequest);
  }, [convertActiveNoteFormat]);

  const requestConvertToHtml = async () => {
    const note = activeNoteRef.current;
    if (!note) return;
    const ok = await confirm({
      title: t("htmlNoteFormat.convertToHtmlTitle"),
      description: t("htmlNoteFormat.convertToHtmlDesc"),
      confirmText: t("htmlNoteFormat.convertToHtmlConfirm"),
    });
    if (ok) await convertActiveNoteFormat({ noteId: note.id, targetFormat: "html" });
  };

  // HTML 笔记（含历史剪藏的整页网页）转为富文本：按服务端当前正文与版本整篇转换并保存，成功后才交给富文本编辑器。
  const convertHtmlNoteToRichText = useCallback(async () => {
    const initialNote = activeNoteRef.current;
    if (!initialNote || modeSwitchInflightRef.current) return;
    const noteId = initialNote.id;
    if (initialNote.isLocked || viewLockedIdsRef.current.has(noteId)) {
      toast.warning(t("editorOps.convertLocked"));
      return;
    }

    modeSwitchInflightRef.current = true;
    setModeSwitching(true);
    try {
      if (saveInflightRef.current) {
        try { await saveInflightRef.current; } catch { /* 以服务端当前版本为准 */ }
      }
      const persisted = await api.getNote(noteId);
      if (activeNoteRef.current?.id !== noteId) return;
      const { htmlNoteRichTextPayload } = await import("@/lib/htmlNoteFormat");
      const payload = htmlNoteRichTextPayload(persisted);
      if (!payload) {
        // 正文已是富文本（旧剪藏在编辑器里保存过，或别处已转换）：按服务端版本回到编辑器，不再转换。
        activeNoteRef.current = persisted;
        setHtmlPreviewMode(false);
        if (persisted.contentFormat !== "markdown") {
          persistEditorMode("tiptap");
          clearForcedModeFromUrl();
          setEditorMode("tiptap");
          editorModeRef.current = "tiptap";
        }
        actions.updateActiveNote(persisted);
        return;
      }
      actions.setSyncStatus("saving");
      const updated = await api.updateNoteConfirmed(noteId, payload);

      activeNoteRef.current = updated;
      setNoteIsHtml(false);
      setNoteIsFullHtmlDoc(false);
      setHtmlPreviewMode(false);
      // 转为 tiptap-json 后必须切到富文本编辑器，避免沿用全局 md 模式把内联样式与合并表格吐成原始 HTML 标签。
      persistEditorMode("tiptap");
      clearForcedModeFromUrl();
      setEditorMode("tiptap");
      editorModeRef.current = "tiptap";
      actions.updateActiveNote(updated);
      actions.updateNoteInList({
        id: updated.id,
        contentText: updated.contentText,
        contentFormat: updated.contentFormat,
        updatedAt: updated.updatedAt,
        version: updated.version,
      });
      actions.updateNoteTab({
        id: updated.id,
        contentFormat: updated.contentFormat,
        updatedAt: updated.updatedAt,
      });
      try { clearDraft(noteId); } catch { /* ignore */ }
      actions.setSyncStatus("saved");
      actions.setLastSynced(new Date().toISOString());
      actions.refreshNotes();
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
        detail: { reason: "note-format-converted", noteId },
      }));
      toast.success(t("htmlNoteFormat.convertedToRichText"));
    } catch (error) {
      console.error("[EditorPane] convert HTML note to rich text failed:", error);
      actions.setSyncStatus("error");
      toast.error(t("editorOps.convertFailed"));
    } finally {
      modeSwitchInflightRef.current = false;
      setModeSwitching(false);
    }
  }, [
    actions,
    t,
    activeNoteRef,
    editorModeRef,
    modeSwitchInflightRef,
    saveInflightRef,
    setEditorMode,
    setHtmlPreviewMode,
    setModeSwitching,
    setNoteIsFullHtmlDoc,
    setNoteIsHtml,
    viewLockedIdsRef,
  ]);

  return {
    requestConvertToHtml,
    convertActiveNoteFormat,
    convertHtmlNoteToRichText,
  };
}
