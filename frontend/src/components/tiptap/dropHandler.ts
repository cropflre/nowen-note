import React from "react";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { api } from "@/lib/api";
import { uploadAndInsertImage } from "@/lib/imageUploadService";
import { resolvePhotoUploadMime } from "@/lib/photoUploadMime";
import { isVideoFile, uploadMediaAttachment, type MediaUploadResult } from "@/lib/mediaUploadService";
import { uploadFailureText } from "@/lib/deviceStorage";
import { Note } from "@/types";
import { createVideoFileAttrs } from "@/components/VideoExtension";
import {
  advanceAsyncInsertAnchor,
  captureAsyncInsertAnchor,
  releaseAsyncInsertAnchor,
  restoreAsyncInsertAnchor,
  type AsyncInsertAnchor,
} from "@/lib/asyncEditorInsert";
import { isPreserveSelectionMediaDrop } from "@/lib/mediaExperience";
import type { TFunction } from "i18next";
import type { EditorProps } from "@tiptap/pm/view";
import { buildAttachmentLinkHtml } from "./attachmentLink";

interface DropOptions {
  noteRef: React.MutableRefObject<Note>;
  mediaPickerAnchorRef: React.MutableRefObject<AsyncInsertAnchor | null>;
  asyncInsertAnchorsRef: React.MutableRefObject<Set<AsyncInsertAnchor>>;
  showPasteToast: (type: "converting" | "success" | "error", message: string, duration?: number) => void;
  t: TFunction;
  enqueueMediaInsert: (task: () => Promise<void>) => Promise<void>;
}

/**
 * 拖拽文件到编辑器：任意类型都走 /api/attachments 上传。
 *   - 图片 → setImage；
 *   - 非图片 → 插入附件链接。
 * 只在有 dataTransfer.files 时接管；其它情况（从编辑器内拖动节点）让 Tiptap/PM 默认处理。
 *
 * 注意：ProseMirror 会在拖拽过程中把当前光标放到鼠标释放位置，所以这里直接
 * replaceSelection 就会落在期望位置。
 */
export function createDropHandler({
  noteRef,
  mediaPickerAnchorRef,
  asyncInsertAnchorsRef,
  showPasteToast,
  t,
  enqueueMediaInsert,
}: DropOptions): NonNullable<EditorProps["handleDrop"]> {
  return (view, event, _slice, moved) => {
    if (moved) return false; // 编辑器内部移动节点，不拦截
    const dt = (event as DragEvent).dataTransfer;
    const files = dt ? Array.from(dt.files || []) : [];
    if (files.length === 0) return false;
    event.preventDefault();

    const currentNote = noteRef.current;
    if (!currentNote?.id) return true;
    const targetNoteId = currentNote.id;

    const preserveSelection = isPreserveSelectionMediaDrop(event);
    if (!preserveSelection) {
      // 真实拖放文件：把落点换算到 PM 坐标，用 TextSelection.near 兼容块边界位置。
      try {
        const coords = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY });
        if (coords) {
          const clamped = Math.max(0, Math.min(view.state.doc.content.size, coords.pos));
          const selection = TextSelection.near(view.state.doc.resolve(clamped));
          const tr = view.state.tr.setSelection(selection);
          view.dispatch(tr);
        }
      } catch {
        /* ignore */
      }
    }

    let dropInsertAnchor: AsyncInsertAnchor;
    if (preserveSelection && mediaPickerAnchorRef.current?.active) {
      dropInsertAnchor = mediaPickerAnchorRef.current;
      mediaPickerAnchorRef.current = null;
    } else {
      dropInsertAnchor = captureAsyncInsertAnchor(view);
      asyncInsertAnchorsRef.current.add(dropInsertAnchor);
    }

    const insertAttachmentToView = (filename: string, url: string, size: number) => {
      if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
      if (!restoreAsyncInsertAnchor(view, dropInsertAnchor)) return;
      const html = buildAttachmentLinkHtml(filename, url, size);
      const dom = document.createElement("div");
      dom.innerHTML = html;
      const slice = ProseMirrorDOMParser
        .fromSchema(view.state.schema)
        .parseSlice(dom);
      view.dispatch(view.state.tr.replaceSelection(slice));
      advanceAsyncInsertAnchor(view, dropInsertAnchor);
    };
    const insertImageToView = (src: string) => {
      if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
      if (!restoreAsyncInsertAnchor(view, dropInsertAnchor)) return;
      const node = view.state.schema.nodes.image?.create({ src });
      if (node) {
        view.dispatch(view.state.tr.replaceSelectionWith(node));
        advanceAsyncInsertAnchor(view, dropInsertAnchor);
      }
    };
    const insertVideoToView = (result: MediaUploadResult) => {
      if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
      if (!restoreAsyncInsertAnchor(view, dropInsertAnchor)) return;
      const node = view.state.schema.nodes.video?.create(
        createVideoFileAttrs({
          previewUrl: result.previewUrl,
          url: result.url,
          attachmentId: result.attachmentId,
          filename: result.filename,
          mimeType: result.mimeType,
          size: result.size,
        }),
      );
      if (node) {
        view.dispatch(view.state.tr.replaceSelectionWith(node));
        advanceAsyncInsertAnchor(view, dropInsertAnchor);
      }
    };

    showPasteToast("converting", t("tiptap.attachmentUploading"));
    void enqueueMediaInsert(async () => {
      try {
        let failed = false;
        let failure: unknown;
        for (const file of files) {
          if (view.isDestroyed || noteRef.current?.id !== targetNoteId) break;
          try {
            const isImage = (await resolvePhotoUploadMime(file)).startsWith("image/");
            if (isImage) {
              // 图片文件：优先走图床
              await uploadAndInsertImage(
                file,
                file.name,
                targetNoteId,
                (url) => insertImageToView(url),
                "drag-drop",
              );
            } else if (isVideoFile(file)) {
              const res = await uploadMediaAttachment({ noteId: targetNoteId, file, source: "drag-drop" });
              insertVideoToView(res);
            } else {
              // 非图片文件：走本地附件
              const res = await api.attachments.upload(targetNoteId, file);
              insertAttachmentToView(res.filename, res.url, res.size);
            }
          } catch (err) {
            failed = true;
            failure = err;
            console.error("Drop attachment upload failed:", err);
          }
        }
        if (failed) showPasteToast("error", uploadFailureText(failure, t("tiptap.attachmentUploadFailed")));
        else if (files.every((file) => !isVideoFile(file))) showPasteToast("success", t("tiptap.attachmentUploaded"));
      } finally {
        releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, dropInsertAnchor);
      }
    });
    return true;
  };
}
