import React, { useCallback } from "react";
import type { NoteEditorHandle } from "@/components/editors/types";
import type { Note } from "@/types";
import { haptic } from "@/hooks/useCapacitor";
import { toast } from "@/lib/toast";
import { exportNoteAsImage, printNote } from "@/lib/exportServiceLazy";
import type { TFunction } from "i18next";

interface NoteExportOptions {
  activeNote: Note | null;
  t: TFunction;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
}

export function useNoteExport({ activeNote, t, editorHandleRef }: NoteExportOptions) {
    // NOTE-IMAGE-EXPORT-01: 导出笔记为图片
  const handleExportNoteImage = useCallback(async (format: "png" | "jpg") => {
    if (!activeNote) return;
    const toastId = toast.info(t("note.exportImageExporting"), 0);
    try {
      const snapshot = editorHandleRef.current?.getSnapshot?.();
      const ok = await exportNoteAsImage(
        {
          id: activeNote.id,
          title: activeNote.title,
          content: snapshot?.content ?? activeNote.content,
          contentText: snapshot?.contentText ?? activeNote.contentText,
          contentFormat: activeNote.contentFormat,
          updatedAt: activeNote.updatedAt,
        },
        { format }
      );
      toast.dismiss(toastId);
      ok ? toast.success(t("note.exportImageSuccess")) : toast.error(t("note.exportImageFailed"));
    } catch {
      toast.dismiss(toastId);
      toast.error(t("note.exportImageFailed"));
    }
  }, [activeNote, t, editorHandleRef]);

  const handlePrintNote = useCallback(async () => {
    if (!activeNote) return;
    haptic.medium();
    try {
      const snapshot = editorHandleRef.current?.getSnapshot?.();
      const result = await printNote({
        title: activeNote.title,
        content: snapshot?.content ?? activeNote.content,
        contentText: snapshot?.contentText ?? activeNote.contentText,
        contentFormat: activeNote.contentFormat,
        createdAt: activeNote.createdAt,
        updatedAt: activeNote.updatedAt,
      });
      if (!result.ok) toast.error(t("note.printFailed"));
    } catch {
      toast.error(t("note.printFailed"));
    }
  }, [activeNote, t, editorHandleRef]);

  return { handlePrintNote, handleExportNoteImage };
}
