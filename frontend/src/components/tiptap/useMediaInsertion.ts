import { addBlockBelow } from "../blockMenuActions";
import { getSlashEditorId } from "../extensions/SlashCommandExtension";
import React, { useCallback, useEffect } from "react";
import { Editor } from "@tiptap/react";
import { requestVoiceMemo } from "@/lib/voiceMemo";
import { api } from "@/lib/api";
import { attachmentContent, chooseFiles, photoContents, uploadInto, type NoteScope, type UploadPlace } from "@/lib/editorUpload";
import { uploadFailureMessage, type UploadedContent } from "@/lib/failedUploads";
import { uploadPhotoSelection } from "@/lib/imageUploadService";
import { isInlineImageAttachment, isInlineVideoAttachment, isInlineAudioAttachment } from "@/lib/existingAttachmentInsert";
import { isVideoFile, toInlineAttachmentUrl, uploadMediaAttachment } from "@/lib/mediaUploadService";
import { toast } from "@/lib/toast";
import { prompt as promptDialog } from "@/components/ui/confirm";
import { Note, type FileItem } from "@/types";
import { isAllowedRemoteImageUrl } from "@/lib/tiptapEditorCommands";
import {
  captureAsyncInsertAnchor,
  releaseAsyncInsertAnchor,
  restoreAsyncInsertAnchor,
  type AsyncInsertAnchor,
} from "@/lib/asyncEditorInsert";
import { MEDIA_PICKER_ANCHOR_EVENT, type MediaPickerAnchorEventDetail } from "@/lib/mediaExperience";
import { uploadErrorMetadata } from "@/lib/uploadRequest";
import type { TFunction } from "i18next";
import { buildAttachmentLinkHtml } from "./attachmentLink";
import type { Setter } from "./bubbleTypes";
import { holdUploadSpot, uploadPlaceAt } from "./uploadSpot";

/**
 * 连不上服务器时，小图直接写进正文，随笔记一起保存，关掉页面也不会丢。
 * 大图会撑满本机的待同步队列，留在正文下方等重传。
 */
const INLINE_IMAGE_BYTES = 256 * 1024;

const readAsDataUrl = (file: File) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
  reader.onerror = () => resolve("");
  reader.readAsDataURL(file);
});

interface MediaInsertionOptions {
  editor: Editor | null;
  asyncInsertAnchorsRef: React.MutableRefObject<Set<AsyncInsertAnchor>>;
  pasteNoteScopeRef: React.MutableRefObject<NoteScope>;
  setAttachmentLibraryOpen: Setter<boolean>;
  attachmentLibraryAnchorRef: React.MutableRefObject<AsyncInsertAnchor | null>;
  isGuest: boolean;
  /** 没传上去的文件留在正文下方重传。 */
  keepsFailedUploads: boolean;
  noteRef: React.MutableRefObject<Note>;
  mediaPickerAnchorRef: React.MutableRefObject<AsyncInsertAnchor | null>;
  note: Note;
  t: TFunction;
  enqueueMediaInsert: (task: () => Promise<void>) => Promise<void>;
}

export function useMediaInsertion({
  editor,
  asyncInsertAnchorsRef,
  pasteNoteScopeRef,
  setAttachmentLibraryOpen,
  attachmentLibraryAnchorRef,
  isGuest,
  keepsFailedUploads,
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

  /** 打开文件选择器，选中的文件放回打开时的光标位置。 */
  const pickFiles = useCallback((
    options: Parameters<typeof chooseFiles>[0],
    onFiles: (files: File[], place: UploadPlace) => Promise<unknown>,
  ) => {
    const anchor = captureEditorInsertAnchor();
    if (!editor || !anchor) return;
    const place = uploadPlaceAt(editor.view, anchor, {
      anchors: asyncInsertAnchorsRef.current,
      scopeRef: pasteNoteScopeRef,
      keepFailures: keepsFailedUploads,
      focus: true,
    });
    chooseFiles(options, (files) => onFiles(files, place), () => releaseEditorInsertAnchor(anchor));
  }, [asyncInsertAnchorsRef, captureEditorInsertAnchor, editor, keepsFailedUploads, pasteNoteScopeRef, releaseEditorInsertAnchor]);

  /** 当前光标处，给原来位置已经不在的文件用。 */
  const uploadSpotAtCursor = useCallback(() => (editor && !editor.isDestroyed ? holdUploadSpot({
    view: editor.view,
    anchors: asyncInsertAnchorsRef.current,
    position: captureAsyncInsertAnchor(editor.view).to,
    scope: pasteNoteScopeRef.current,
    scopeRef: pasteNoteScopeRef,
  }) : null), [asyncInsertAnchorsRef, editor, pasteNoteScopeRef]);

  const handleImageUpload = useCallback(() => {
    const uploadPhotos = async (files: File[], place: UploadPlace) => {
      toast.info(t("tiptap.imageUploading"));
      try {
        const inserted = await uploadInto(place, files, async (signal) => (
          photoContents(await uploadPhotoSelection(place.noteId, files, "editor", signal))
        ));
        if (inserted) toast.success(t("tiptap.imageUploadSuccess"));
      } catch (error: unknown) {
        toast.error(uploadFailureMessage(error, place.noteId));
      }
    };
    const uploadImage = async (file: File, place: UploadPlace) => {
      const upload = async (signal?: AbortSignal): Promise<UploadedContent[]> => {
        const { url, filename } = await api.attachments.upload(place.noteId, file, ...(signal ? [{ signal }] : []));
        return [{ kind: "image", url, filename }];
      };
      let inline = false;
      const uploadOrInline = () => upload().catch(async (error): Promise<UploadedContent[]> => {
        const allowed = isGuest || (file.size <= INLINE_IMAGE_BYTES && uploadErrorMetadata(error).retryable);
        const url = allowed && place.current() ? await readAsDataUrl(file) : "";
        if (!url) throw error;
        inline = true;
        return [{ kind: "image", url, filename: file.name }];
      });
      toast.info(t("tiptap.imageUploading"));
      try {
        const inserted = await uploadInto(place, [file], upload, uploadOrInline);
        if (inserted && inline) toast.info(t("failedUploads.inlined"));
        else if (inserted) toast.success(t("tiptap.imageUploadSuccess"));
      } catch (error) {
        console.error("Attachment upload failed:", error);
        toast.error(uploadFailureMessage(error, place.noteId));
      }
    };
    pickFiles({ accept: "image/*,.heic,.heif,.mov", multiple: true }, (files, place) => enqueueMediaInsert(() => (
      files.length > 1 || /\.mov$/i.test(files[0].name) ? uploadPhotos(files, place) : uploadImage(files[0], place)
    )));
  }, [enqueueMediaInsert, isGuest, pickFiles, t]);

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

  const handleVideoUpload = useCallback(() => pickFiles({ accept: "video/*" }, async ([file], place) => {
    if (!isVideoFile(file)) {
      toast.error(t("tiptap.videoFileInvalid") || "请选择视频文件");
      return;
    }
    toast.info(t("tiptap.videoUploading") || "Uploading video...");
    try {
      await uploadInto(place, [file], async (signal) => (
        [{ kind: "video", video: await uploadMediaAttachment({ noteId: place.noteId, file, source: "editor", signal }) }]
      ));
    } catch (error) {
      console.error("Video upload failed:", error);
      toast.error(uploadFailureMessage(error, place.noteId));
    }
  }), [pickFiles, t]);

  /**
   * 任意格式附件上传 → 在编辑器当前位置插入。
   * Native picker 打开前先保存插入锚点，上传完成后显式恢复，避免 selection
   * 在 horizontalRule 等原子块节点附近 blur 后回退到前面的段落。
   */
  const handleAttachmentUpload = useCallback(() => pickFiles({}, async ([file], place) => {
    toast.info(t("tiptap.attachmentUploading") || "Uploading attachment...");
    try {
      const inserted = await uploadInto(place, [file], async (signal) => {
        const saved = await api.attachments.upload(place.noteId, file, ...(signal ? [{ signal }] : []));
        if (saved.category === "image" || !isVideoFile(file)) return [attachmentContent(saved)];
        const { id: attachmentId, url, filename, mimeType, size } = saved;
        return [{ kind: "video", video: { attachmentId, url, previewUrl: toInlineAttachmentUrl(url), filename, mimeType, size } }];
      });
      if (inserted) toast.success(t("tiptap.attachmentUploaded") || "Attachment uploaded");
    } catch (error) {
      console.error("Attachment upload failed:", error);
      toast.error(uploadFailureMessage(error, place.noteId));
    }
  }), [pickFiles, t]);

  return {
    uploadSpotAtCursor,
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
