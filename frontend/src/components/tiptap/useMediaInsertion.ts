import { addBlockBelow } from "../blockMenuActions";
import { getSlashEditorId } from "../extensions/SlashCommandExtension";
import React, { useCallback, useEffect } from "react";
import { Editor } from "@tiptap/react";
import { requestVoiceMemo } from "@/lib/voiceMemo";
import { api } from "@/lib/api";
import { uploadPhotoSelection } from "@/lib/imageUploadService";
import { isInlineImageAttachment, isInlineVideoAttachment, isInlineAudioAttachment } from "@/lib/existingAttachmentInsert";
import { isVideoFile, toInlineAttachmentUrl, uploadMediaAttachment } from "@/lib/mediaUploadService";
import { toast } from "@/lib/toast";
import { prompt as promptDialog } from "@/components/ui/confirm";
import { Note, type FileItem } from "@/types";
import { isAllowedRemoteImageUrl } from "@/lib/tiptapEditorCommands";
import {
  advanceAsyncInsertAnchor,
  captureAsyncInsertAnchor,
  releaseAsyncInsertAnchor,
  restoreAsyncInsertAnchor,
  type AsyncInsertAnchor,
} from "@/lib/asyncEditorInsert";
import { MEDIA_PICKER_ANCHOR_EVENT, type MediaPickerAnchorEventDetail } from "@/lib/mediaExperience";
import { uploadFailureText } from "@/lib/deviceStorage";
import type { TFunction } from "i18next";
import { buildAttachmentLinkHtml } from "./attachmentLink";
import type { Setter } from "./bubbleTypes";

interface MediaInsertionOptions {
  editor: Editor | null;
  asyncInsertAnchorsRef: React.MutableRefObject<Set<AsyncInsertAnchor>>;
  setAttachmentLibraryOpen: Setter<boolean>;
  attachmentLibraryAnchorRef: React.MutableRefObject<AsyncInsertAnchor | null>;
  isGuest: boolean;
  noteRef: React.MutableRefObject<Note>;
  mediaPickerAnchorRef: React.MutableRefObject<AsyncInsertAnchor | null>;
  note: Note;
  t: TFunction;
  enqueueMediaInsert: (task: () => Promise<void>) => Promise<void>;
}

export function useMediaInsertion({
  editor,
  asyncInsertAnchorsRef,
  setAttachmentLibraryOpen,
  attachmentLibraryAnchorRef,
  isGuest,
  noteRef,
  mediaPickerAnchorRef,
  note,
  t,
  enqueueMediaInsert,
}: MediaInsertionOptions) {
  const captureEditorInsertAnchor = useCallback(() => {
    if (!editor || editor.isDestroyed) return null;
    const anchor = captureAsyncInsertAnchor(editor.view);
    asyncInsertAnchorsRef.current.add(anchor);
    return anchor;
  }, [asyncInsertAnchorsRef, editor]);

  const restoreEditorInsertAnchor = useCallback((anchor: AsyncInsertAnchor | null) => {
    if (!editor || editor.isDestroyed || !anchor) return false;
    return restoreAsyncInsertAnchor(editor.view, anchor);
  }, [editor]);

  const releaseEditorInsertAnchor = useCallback((anchor: AsyncInsertAnchor | null) => {
    if (!anchor) return;
    releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor);
  }, [asyncInsertAnchorsRef]);

  const closeAttachmentLibrary = useCallback(() => {
    setAttachmentLibraryOpen(false);
    releaseEditorInsertAnchor(attachmentLibraryAnchorRef.current);
    attachmentLibraryAnchorRef.current = null;
  }, [attachmentLibraryAnchorRef, releaseEditorInsertAnchor, setAttachmentLibraryOpen]);

  const openAttachmentLibrary = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    releaseEditorInsertAnchor(attachmentLibraryAnchorRef.current);
    attachmentLibraryAnchorRef.current = captureEditorInsertAnchor();
    setAttachmentLibraryOpen(true);
  }, [attachmentLibraryAnchorRef, captureEditorInsertAnchor, editor, releaseEditorInsertAnchor, setAttachmentLibraryOpen]);

  const openVoiceRecorder = useCallback(() => {
    if (!editor || !editor.isEditable || isGuest || noteRef.current.isTrashed) return;
    const noteId = noteRef.current.id;
    const anchor = captureEditorInsertAnchor();
    requestVoiceMemo({
      noteId,
      release: () => releaseEditorInsertAnchor(anchor),
      insert: (attachment) => {
        if (noteRef.current.id !== noteId || noteRef.current.isTrashed || !editor.isEditable || editor.isDestroyed || !restoreEditorInsertAnchor(anchor)) return false;
        return editor.chain().focus().insertContent({ type: "voiceMemo", attrs: attachment }).run();
      },
    });
  }, [editor, isGuest, noteRef, captureEditorInsertAnchor, releaseEditorInsertAnchor, restoreEditorInsertAnchor]);

  useEffect(() => {
    closeAttachmentLibrary();
    releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
    mediaPickerAnchorRef.current = null;
  }, [note.id, closeAttachmentLibrary, releaseEditorInsertAnchor, mediaPickerAnchorRef]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const handlePickerAnchor = (event: Event) => {
      const detail = (event as CustomEvent<MediaPickerAnchorEventDetail>).detail;
      if (!detail) return;
      if (detail.action === "capture") {
        releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
        mediaPickerAnchorRef.current = captureEditorInsertAnchor();
      } else if (detail.action === "release") {
        releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
        mediaPickerAnchorRef.current = null;
      }
    };
    dom.addEventListener(MEDIA_PICKER_ANCHOR_EVENT, handlePickerAnchor);
    return () => {
      dom.removeEventListener(MEDIA_PICKER_ANCHOR_EVENT, handlePickerAnchor);
      releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
      mediaPickerAnchorRef.current = null;
    };
  }, [captureEditorInsertAnchor, editor, mediaPickerAnchorRef, releaseEditorInsertAnchor]);

  const insertExistingAttachment = useCallback((item: FileItem) => {
    if (!editor?.isEditable || noteRef.current.isTrashed) return;
    const anchor = attachmentLibraryAnchorRef.current;
    if (!editor || !restoreEditorInsertAnchor(anchor)) {
      closeAttachmentLibrary();
      toast.error(t("tiptap.attachmentInsertPositionLost", { defaultValue: "插入位置已失效，请重试" }));
      return;
    }

    const inlineImage = isInlineImageAttachment(item);
    const inlineVideo = !inlineImage && isInlineVideoAttachment(item);
    const chain = editor.chain().focus();
    if (inlineImage) {
      chain.setImage({
        src: item.url,
        alt: item.filename,
        title: item.filename,
      }).run();
    } else if (isInlineAudioAttachment(item)) {
      chain.insertContent({ type: "voiceMemo", attrs: { attachmentId: item.id, src: `/api/attachments/${item.id}`, filename: item.filename, mimeType: item.mimeType, size: item.size, durationMs: 0 } }).run();
    } else if (inlineVideo) {
      chain.setVideoFile({
        previewUrl: toInlineAttachmentUrl(item.url),
        url: item.url,
        attachmentId: item.id,
        filename: item.filename,
        mimeType: item.mimeType,
        size: item.size,
      }).run();
    } else {
      chain
        .insertContent(buildAttachmentLinkHtml(item.filename, item.url, item.size))
        .run();
    }

    closeAttachmentLibrary();
    toast.success(inlineImage
      ? t("tiptap.imageInsertedFromFileManager", { defaultValue: "图片已插入" })
      : inlineVideo
        ? t("tiptap.videoInsertedFromFileManager", { defaultValue: "视频已插入" })
        : t("tiptap.attachmentLinkInserted", { defaultValue: "附件链接已插入" }));
  }, [attachmentLibraryAnchorRef, closeAttachmentLibrary, editor, noteRef, restoreEditorInsertAnchor, t]);

  const handleImageUpload = useCallback(() => {
    if (!editor) return;
    const targetNoteId = noteRef.current?.id;
    const insertAnchor = captureEditorInsertAnchor();
    const releaseAnchor = () => releaseEditorInsertAnchor(insertAnchor);
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*,.heic,.heif,.mov";
    input.multiple = true;
    input.addEventListener("cancel", releaseAnchor, { once: true });
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (files.length > 1 || files.some((item) => /\.mov$/i.test(item.name))) {
        const noteId = targetNoteId;
        if (!noteId) { toast.error("请先创建笔记，再上传动态照片"); releaseAnchor(); return; }
        toast.info(t("tiptap.imageUploading"));
        void enqueueMediaInsert(async () => {
          try {
            const photos = await uploadPhotoSelection(noteId, files);
            if (editor.isDestroyed || noteRef.current?.id !== noteId) return;
            if (restoreEditorInsertAnchor(insertAnchor)) {
              editor.chain().insertContent(photos.map((photo) => ({ type: "image", attrs: { src: photo.url, alt: photo.filename } }))).run();
              if (insertAnchor) advanceAsyncInsertAnchor(editor.view, insertAnchor);
              editor.commands.focus();
            }
            toast.success(t("tiptap.imageUploadSuccess"));
          } catch (error: unknown) {
            toast.error(error instanceof Error ? error.message : "照片上传失败");
          } finally {
            releaseAnchor();
          }
        });
        return;
      }
      const file = input.files?.[0];
      if (!file) {
        releaseAnchor();
        return;
      }
      const insertAtSrc = (src: string) => {
        if (editor.isDestroyed || (targetNoteId && noteRef.current?.id !== targetNoteId)) return;
        if (restoreEditorInsertAnchor(insertAnchor)) {
          editor.chain().setImage({ src }).run();
          if (insertAnchor) advanceAsyncInsertAnchor(editor.view, insertAnchor);
          editor.commands.focus();
        }
      };
      const insertBase64Fallback = () => new Promise<void>((resolve) => {
        const reader = new FileReader();
        reader.onload = (event) => {
          const src = event.target?.result as string;
          if (src) insertAtSrc(src);
          resolve();
        };
        reader.onerror = () => resolve();
        reader.readAsDataURL(file);
      });
      void enqueueMediaInsert(async () => {
        try {
          if (targetNoteId) {
            toast.info(t("tiptap.imageUploading") || "Uploading image...");
            try {
              const { url } = await api.attachments.upload(targetNoteId, file);
              insertAtSrc(url);
              toast.success(t("tiptap.imageUploadSuccess") || "Image uploaded");
            } catch (err) {
              console.error("Attachment upload failed, falling back to base64:", err);
              toast.error(t("tiptap.imageUploadFailed") || "Image upload failed");
              await insertBase64Fallback();
            }
          } else {
            await insertBase64Fallback();
          }
        } finally {
          releaseAnchor();
        }
      });
    };
    input.click();
  }, [captureEditorInsertAnchor, editor, enqueueMediaInsert, noteRef, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  const insertTextBox = useCallback(() => {
    if (!editor || !editor.isEditable) return;
    addBlockBelow(editor, "textBox", editor.state.selection.from);
    editor.commands.focus();
  }, [editor]);

  // 响应文本框内部“插入图片”按钮（Issue #953）
  useEffect(() => {
    if (!editor) return;
    const onTextBoxInsertImage = (event: Event) => {
      if ((event as CustomEvent).detail?.editorId !== getSlashEditorId(editor)) return;
      if (!editor.isEditable) return;
      handleImageUpload();
    };
    window.addEventListener("nowen:textbox-insert-image", onTextBoxInsertImage);
    return () => window.removeEventListener("nowen:textbox-insert-image", onTextBoxInsertImage);
  }, [editor, handleImageUpload]);

  const handleImageUrlInsert = useCallback(async () => {
    if (!editor) return;
    const insertAnchor = captureEditorInsertAnchor();
    try {
      const url = await promptDialog({
        title: t("tiptap.insertImageUrl") || "Insert image URL",
        placeholder: t("tiptap.imageUrlPlaceholder") || "https://example.com/image.png",
        defaultValue: "",
        confirmText: t("common.confirm"),
        cancelText: t("common.cancel"),
        allowEmpty: false,
      });
      if (!url) return;

      const src = url.trim();
      if (!isAllowedRemoteImageUrl(src)) {
        toast.error(t("tiptap.invalidImageUrl") || "Only http and https image URLs are allowed");
        return;
      }

      if (restoreEditorInsertAnchor(insertAnchor)) {
        editor.chain().focus().setImage({ src }).run();
      }
    } finally {
      releaseEditorInsertAnchor(insertAnchor);
    }
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  const handleVideoUrlInsert = useCallback(async () => {
    if (!editor) return;
    const insertAnchor = captureEditorInsertAnchor();
    try {
      const url = await promptDialog({
        title: t("tiptap.insertVideoLink") || t("tiptap.insertVideo") || "Insert video link",
        placeholder: "https://www.bilibili.com/video/BV... or .mp4",
        defaultValue: "",
        confirmText: t("common.confirm"),
        cancelText: t("common.cancel"),
        allowEmpty: false,
      });
      if (!url) return;
      if (!restoreEditorInsertAnchor(insertAnchor)) return;
      const ok = (editor.commands as any).setVideo(url.trim());
      if (!ok) {
        toast.error(t("tiptap.videoUrlInvalid") || "Cannot recognize this video URL");
      }
    } finally {
      releaseEditorInsertAnchor(insertAnchor);
    }
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  const handleVideoUpload = useCallback(() => {
    if (!editor) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.videoUploadFailed") || "Video upload failed");
      return;
    }
    const insertAnchor = captureEditorInsertAnchor();
    const releaseAnchor = () => releaseEditorInsertAnchor(insertAnchor);
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "video/*";
    input.addEventListener("cancel", releaseAnchor, { once: true });
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        releaseAnchor();
        return;
      }
      if (!isVideoFile(file)) {
        releaseAnchor();
        toast.error(t("tiptap.videoFileInvalid") || "请选择视频文件");
        return;
      }
      toast.info(t("tiptap.videoUploading") || "Uploading video...");
      uploadMediaAttachment({ noteId: currentNote.id, file, source: "editor" })
        .then((res) => {
          if (!restoreEditorInsertAnchor(insertAnchor)) return;
          const ok = (editor.commands as any).setVideoFile({
            previewUrl: res.previewUrl,
            url: res.url,
            attachmentId: res.attachmentId,
            filename: res.filename,
            mimeType: res.mimeType,
            size: res.size,
          });
          if (!ok) {
            toast.error(t("tiptap.videoUploadFailed") || "Video upload failed");
          }
        })
        .catch((err: any) => {
          console.error("Video upload failed:", err);
          const msg = String(err?.message || "");
          if (/最大|max\s+\d+\s*MB/i.test(msg)) {
            toast.error(t("tiptap.attachmentTooLarge") || "File too large");
          } else {
            toast.error(t("tiptap.videoUploadFailed") || "Video upload failed");
          }
        })
        .finally(releaseAnchor);
    };
    input.click();
  }, [captureEditorInsertAnchor, editor, noteRef, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  /**
   * 任意格式附件上传 → 在编辑器当前位置插入。
   * Native picker 打开前先保存插入锚点，上传完成后显式恢复，避免 selection
   * 在 horizontalRule 等原子块节点附近 blur 后回退到前面的段落。
   */
  const handleAttachmentUpload = useCallback(() => {
    if (!editor) return;
    const insertAnchor = captureEditorInsertAnchor();
    const releaseAnchor = () => releaseEditorInsertAnchor(insertAnchor);
    const input = document.createElement("input");
    input.type = "file";
    input.addEventListener("cancel", releaseAnchor, { once: true });
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        releaseAnchor();
        return;
      }
      uploadAndInsertAttachment(file);
    };
    input.click();

    function uploadAndInsertAttachment(file: File) {
      const currentNote = noteRef.current;
      if (!currentNote?.id) {
        releaseAnchor();
        toast.error(t("tiptap.attachmentUploadFailed") || "Attachment upload failed");
        return;
      }
      toast.info(t("tiptap.attachmentUploading") || "Uploading attachment...");
      api.attachments
        .upload(currentNote.id, file)
        .then((res) => {
          if (!restoreEditorInsertAnchor(insertAnchor)) return;
          if (res.category === "image") {
            editor!.chain().focus().setImage({ src: res.url }).run();
          } else if (isVideoFile(file)) {
            const ok = (editor!.commands as any).setVideoFile({
              previewUrl: toInlineAttachmentUrl(res.url),
              url: res.url,
              attachmentId: res.id,
              filename: res.filename,
              mimeType: res.mimeType,
              size: res.size,
            });
            if (!ok) {
              const html = buildAttachmentLinkHtml(res.filename, res.url, res.size);
              editor!.chain().focus().insertContent(html).run();
            }
          } else {
            const html = buildAttachmentLinkHtml(res.filename, res.url, res.size);
            editor!.chain().focus().insertContent(html).run();
          }
          toast.success(t("tiptap.attachmentUploaded") || "Attachment uploaded");
        })
        .catch((err: any) => {
          console.error("Attachment upload failed:", err);
          const msg = String(err?.message || "");
          if (/最大|max\s+\d+\s*MB/i.test(msg)) {
            toast.error(t("tiptap.attachmentTooLarge") || "File too large");
          } else {
            toast.error(uploadFailureText(err, t("tiptap.attachmentUploadFailed") || "Attachment upload failed"));
          }
        })
        .finally(releaseAnchor);
    }
  }, [captureEditorInsertAnchor, editor, noteRef, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  return {
    handleImageUpload,
    handleVideoUpload,
    handleImageUrlInsert,
    handleVideoUrlInsert,
    handleAttachmentUpload,
    openVoiceRecorder,
    openAttachmentLibrary,
    insertTextBox,
    closeAttachmentLibrary,
    insertExistingAttachment,
  };
}
