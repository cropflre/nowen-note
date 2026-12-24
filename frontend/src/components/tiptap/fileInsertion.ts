import type React from "react";
import type { EditorView } from "@tiptap/pm/view";
import type { TFunction } from "i18next";
import { releaseAsyncInsertAnchor, type AsyncInsertAnchor } from "@/lib/asyncEditorInsert";
import { uploadFilesInto, type NoteScope } from "@/lib/editorUpload";
import { uploadFailureMessage } from "@/lib/failedUploads";
import { toast } from "@/lib/toast";
import type { Note } from "@/types";
import { uploadPlaceAt } from "./uploadSpot";

export interface FileInsertionContext {
  noteRef: React.MutableRefObject<Note>;
  asyncInsertAnchorsRef: React.MutableRefObject<Set<AsyncInsertAnchor>>;
  pasteNoteScopeRef: React.MutableRefObject<NoteScope>;
  keepsFailedUploadsRef: React.MutableRefObject<boolean>;
  enqueueMediaInsert: (task: () => Promise<void>) => Promise<void>;
  showPasteToast: (type: "converting" | "success" | "error", message: string, duration?: number) => void;
  dismissPasteToast: () => void;
  t: TFunction;
}

/**
 * 粘贴和拖进来的文件：依次上传，按顺序放进 `anchor` 处。
 * `keepFailures` 为 false 时，没传上去的不留在正文下方：手机的媒体面板自己有失败重试。
 */
export function insertFiles(
  view: EditorView,
  files: File[],
  { anchor, source, keepFailures = true, context }: {
    anchor: AsyncInsertAnchor;
    source: "paste" | "drag-drop";
    keepFailures?: boolean;
    context: FileInsertionContext;
  },
): void {
  const { asyncInsertAnchorsRef, pasteNoteScopeRef, showPasteToast, dismissPasteToast, t } = context;
  const place = uploadPlaceAt(view, anchor, {
    anchors: asyncInsertAnchorsRef.current,
    scopeRef: pasteNoteScopeRef,
    keepFailures: keepFailures && context.keepsFailedUploadsRef.current,
  });
  const imagesOnly = source === "paste" && files.every((file) => file.type.startsWith("image/"));

  showPasteToast("converting", t(imagesOnly ? "tiptap.imageUploading" : "tiptap.attachmentUploading"));
  void context.enqueueMediaInsert(async () => {
    const { failure, announced } = await uploadFilesInto(place, files, source)
      .finally(() => releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor));
    if (!place.current()) return;
    // 底部的气泡会盖住正文下方的重传列表，失败原因和图片一样放在顶部。
    if (failure) toast.error(uploadFailureMessage(failure, place.noteId));
    if (failure || announced) dismissPasteToast();
    else showPasteToast("success", t(imagesOnly ? "tiptap.imageUploadSuccess" : "tiptap.attachmentUploaded"));
  });
}
