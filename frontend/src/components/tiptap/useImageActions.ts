import React, { useCallback, useEffect } from "react";
import { Editor } from "@tiptap/react";
import { type FullscreenImageItem } from "@/components/FullscreenImageViewer";
import { editedImageBlobToFile, isSvgImageSource } from "@/components/image-editor/imageEditService";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import { api, getServerUrl, resolveAttachmentUrl } from "@/lib/api";
import { isNativeClientRuntime } from "@/lib/serverUrl";
import { resolvePhotoUploadMime } from "@/lib/photoUploadMime";
import {
  buildEditedImageAttrs,
  buildReplacedImageAttrs,
  getImageCopyOrigin,
  getImageCopySource,
  getImageDownloadFilename,
  isImageReplaceTargetNode,
  type ImageNodeAttrs,
} from "@/lib/imageToolbar";
import { shouldLocalizeUrl } from "@/lib/remoteImageLocalizer";
import { dataUrlToBlob } from "@/lib/dataUrl";
import { downloadAttachment } from "@/lib/downloadFile";
import { saveImageToGallery, isAndroidNative } from "@/lib/nativeImageSave";
import { toast } from "@/lib/toast";
import { copyText } from "@/lib/clipboard";
import { saveAs } from "file-saver";
import { normalizeImageFlipX, normalizeImageRotation, type ImageRotation } from "@/lib/imageNodeTransformBootstrap";
import { Note } from "@/types";
import type { TFunction } from "i18next";
import type { Setter, BubblePosition } from "./bubbleTypes";

type EditorImageTarget = {
  imagePos: number;
  originalSrc: string;
  filename: string;
  rotation: ImageRotation;
  flipX: boolean;
};

export type ImageViewerState = {
  noteId: string;
  document: ProseMirrorNode;
  images: FullscreenImageItem[];
  targets: Array<EditorImageTarget | null>;
  initialIndex: number;
};

export function resolveEditorImageTargetPosition(
  editor: Editor,
  target: Pick<EditorImageTarget, "imagePos" | "originalSrc">,
): number | null {
  const preferred = editor.state.doc.nodeAt(target.imagePos);
  if (
    isImageReplaceTargetNode(preferred)
    && String(preferred.attrs.src || "") === target.originalSrc
  ) return target.imagePos;

  const matches: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "image" && String(node.attrs.src || "") === target.originalSrc) {
      matches.push(pos);
    }
  });
  return matches.length === 1 ? matches[0] : null;
}

export type ImageEditDialogState = {
  open: boolean;
  src: string;
  originalSrc: string;
  filename: string;
  imagePos: number;
  initialRotation: ImageRotation;
  initialFlipX: boolean;
};

function appendImageExtension(filename: string, mimeType: string): string {
  if (/\.[a-z0-9]{2,5}$/i.test(filename)) return filename;
  const ext = mimeType.includes("jpeg") || mimeType.includes("jpg")
    ? "jpg"
    : mimeType.includes("webp") ? "webp" : "png";
  return `${filename}.${ext}`;
}

async function readImage(src: string): Promise<Blob> {
  if (src.startsWith("data:")) return dataUrlToBlob(src);
  const resp = await fetch(src);
  if (!resp.ok) throw new Error(`fetch failed: ${resp.status}`);
  return resp.blob();
}

async function saveImageBlobSource(src: string, filename: string): Promise<void> {
  const blob = await readImage(src);
  const mimeType = blob.type || "image/png";
  const fileName = appendImageExtension(filename, mimeType);
  if (isAndroidNative()) {
    await saveImageToGallery({ blob, fileName, mimeType });
    return;
  }
  saveAs(blob, fileName);
}

interface ImageActionsOptions {
  editor: Editor | null;
  setImageViewer: Setter<ImageViewerState | null>;
  note: Note;
  editable: boolean;
  t: TFunction;
  localizingSelectedImage: boolean;
  noteRef: React.MutableRefObject<Note>;
  setLocalizingSelectedImage: Setter<boolean>;
  setReplacingImage: Setter<boolean>;
  setImageBubble: Setter<BubblePosition>;
  setImageEditDialog: Setter<ImageEditDialogState | null>;
  imageEditDialog: ImageEditDialogState | null;
  setImageSizeMenuOpen: Setter<boolean>;
}

export function useImageActions({
  editor,
  setImageViewer,
  note,
  editable,
  t,
  localizingSelectedImage,
  noteRef,
  setLocalizingSelectedImage,
  setReplacingImage,
  setImageBubble,
  setImageEditDialog,
  imageEditDialog,
  setImageSizeMenuOpen,
}: ImageActionsOptions) {
  const openImageViewer = useCallback((targetSrc: string, targetAlt = "", targetPos?: number) => {
    if (!editor || !targetSrc) return;
    const images: FullscreenImageItem[] = [];
    const targets: EditorImageTarget[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== "image") return;
      const imageSrc = typeof node.attrs.src === "string" ? node.attrs.src : "";
      if (!imageSrc) return;
      const attrs = node.attrs as ImageNodeAttrs;
      const filename = getImageDownloadFilename(attrs);
      images.push({
        src: resolveAttachmentUrl(imageSrc),
        alt: typeof node.attrs.alt === "string" ? node.attrs.alt : "",
        filename,
        rotation: normalizeImageRotation(attrs.rotation),
        flipX: normalizeImageFlipX(attrs.flipX),
      });
      targets.push({
        imagePos: pos,
        originalSrc: imageSrc,
        filename,
        rotation: normalizeImageRotation(attrs.rotation),
        flipX: normalizeImageFlipX(attrs.flipX),
      });
    });
    const resolvedTarget = resolveAttachmentUrl(targetSrc);
    const positionIndex = typeof targetPos === "number"
      ? targets.findIndex((target) => target.imagePos === targetPos)
      : -1;
    const sourceIndex = images.findIndex((item) => item.src === targetSrc || item.src === resolvedTarget);
    const initialIndex = Math.max(0, positionIndex >= 0 ? positionIndex : sourceIndex);
    setImageViewer({
      noteId: note.id,
      document: editor.state.doc,
      images: images.length ? images : [{ src: resolvedTarget, alt: targetAlt }],
      targets: images.length ? targets : [null],
      initialIndex,
    });
  }, [editor, note.id, setImageViewer]);

  useEffect(() => { setImageViewer(null); }, [note.id, setImageViewer]);

  // 编辑态单击只选中图片，双击直达 Viewer；只读态单击直接查看。
  // 四角 resize handle 会拦截事件，不会误触发预览。
  useEffect(() => {
    if (!editor) return;

    const isEditorImage = (el: EventTarget | null): el is HTMLImageElement => {
      const node = el as HTMLElement | null;
      return !!node && node.tagName === "IMG" && !!node.closest(".ProseMirror");
    };

    const openPreview = (img: HTMLImageElement) => {
      const src = img.currentSrc || img.src || img.getAttribute("src") || "";
      if (!src) return;
      let pos: number | undefined;
      try { pos = editor.view.posAtDOM(img, 0); } catch { /* 使用 URL 匹配兜底 */ }
      openImageViewer(src, img.alt || "", pos);
    };

    const handleClick = (e: MouseEvent) => {
      if (!isEditorImage(e.target)) return;
      if (editable) return;
      openPreview(e.target as HTMLImageElement);
    };

    const handleDoubleClick = (e: MouseEvent) => {
      if (!isEditorImage(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      openPreview(e.target as HTMLImageElement);
    };

    const editorDom = editor.view.dom;
    editorDom.addEventListener("click", handleClick);
    editorDom.addEventListener("dblclick", handleDoubleClick);
    return () => {
      editorDom.removeEventListener("click", handleClick);
      editorDom.removeEventListener("dblclick", handleDoubleClick);
    };
  }, [editor, editable, openImageViewer]);

  const getSelectedImageAttrs = useCallback((): ImageNodeAttrs | null => {
    if (!editor || !editor.isActive("image")) return null;
    return editor.getAttributes("image") as ImageNodeAttrs;
  }, [editor]);

  const handlePreviewSelectedImage = useCallback(() => {
    const attrs = getSelectedImageAttrs();
    const src = typeof attrs?.src === "string" ? attrs.src : "";
    if (!src) return;
    openImageViewer(
      src,
      typeof attrs?.alt === "string" ? attrs.alt : "",
      editor?.state.selection.from,
    );
  }, [editor, getSelectedImageAttrs, openImageViewer]);

  const handleDownloadSelectedImage = useCallback(async () => {
    const attrs = getSelectedImageAttrs();
    const src = typeof attrs?.src === "string" ? attrs.src : "";
    if (!src) return;
    const resolvedSrc = resolveAttachmentUrl(src);
    const filename = getImageDownloadFilename(attrs ?? {});
    try {
      if (isAndroidNative() || src.startsWith("data:") || src.startsWith("blob:")) {
        await saveImageBlobSource(resolvedSrc, filename);
        toast.success(t("tiptap.imageDownloadSuccess", { defaultValue: "图片已保存" }));
      } else {
        await downloadAttachment(resolvedSrc, filename);
      }
    } catch (err) {
      console.error("Download image failed:", err);
      toast.error(t("tiptap.imageDownloadFailed", { defaultValue: "图片下载失败" }));
    }
  }, [getSelectedImageAttrs, t]);

  const handleViewerDownload = useCallback(async (item: FullscreenImageItem) => {
    const filename = item.filename || "nowen-image.png";
    if (isAndroidNative() || item.src.startsWith("data:") || item.src.startsWith("blob:")) {
      await saveImageBlobSource(item.src, filename);
      toast.success(t("tiptap.imageDownloadSuccess", { defaultValue: "图片已保存" }));
      return;
    }
    await downloadAttachment(item.src, filename);
  }, [t]);

  const handleLocalizeSelectedImage = useCallback(async () => {
    if (!editor || localizingSelectedImage) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageLocalizeFailed", { defaultValue: "网络图片转存失败" }));
      return;
    }
    const selection = editor.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== "image") return;
    const originalSrc = String(selection.node.attrs.src || "").trim();
    if (!shouldLocalizeUrl(originalSrc)) return;
    const preferredPos = selection.from;

    setLocalizingSelectedImage(true);
    toast.info(t("tiptap.imageLocalizing", { defaultValue: "正在转存网络图片..." }));
    try {
      const result = await api.attachments.importRemoteImage(currentNote.id, originalSrc, "image-action");
      if (editor.isDestroyed) return;
      let targetPos: number | null = null;
      const preferredNode = editor.state.doc.nodeAt(preferredPos);
      if (isImageReplaceTargetNode(preferredNode) && String(preferredNode.attrs.src || "") === originalSrc) {
        targetPos = preferredPos;
      } else {
        const matches: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "image" && String(node.attrs.src || "") === originalSrc) matches.push(pos);
        });
        if (matches.length === 1) targetPos = matches[0];
      }
      if (targetPos == null) {
        toast.error(t("tiptap.imageLocalizeTargetChanged", { defaultValue: "原图片位置已变化，请重新选择后转存" }));
        return;
      }
      const targetNode = editor.state.doc.nodeAt(targetPos);
      if (!isImageReplaceTargetNode(targetNode)) return;
      let transaction = editor.state.tr.setNodeMarkup(targetPos, undefined, { ...targetNode.attrs, src: result.url });
      try { transaction = transaction.setSelection(NodeSelection.create(transaction.doc, targetPos)); } catch {}
      editor.view.dispatch(transaction.scrollIntoView());
      toast.success(t("tiptap.imageLocalizeSuccess", { defaultValue: "网络图片已转存为本地附件" }));
    } catch (error) {
      console.error("Localize selected image failed:", error);
      const detail = (error as Error)?.message || "";
      toast.error(detail || t("tiptap.imageLocalizeFailed", { defaultValue: "网络图片转存失败" }));
    } finally {
      setLocalizingSelectedImage(false);
    }
  }, [editor, localizingSelectedImage, noteRef, setLocalizingSelectedImage, t]);

  const selectedImageCanLocalize = (() => {
    if (!editor) return false;
    const selection = editor.state.selection;
    return selection instanceof NodeSelection
      && selection.node.type.name === "image"
      && shouldLocalizeUrl(String(selection.node.attrs.src || ""));
  })();

  const handleCopySelectedImageSrc = useCallback(async () => {
    const attrs = getSelectedImageAttrs();
    const origin = getImageCopyOrigin(
      getServerUrl(),
      typeof window !== "undefined" ? window.location.origin : "",
      isNativeClientRuntime(),
    );
    const src = getImageCopySource(attrs ?? {}, origin);
    if (!src) return;
    const ok = await copyText(src);
    if (ok) {
      toast.success(t("tiptap.imageAddressCopied", { defaultValue: "已复制图片地址" }));
    } else {
      toast.error(t("tiptap.copySelectionFail"));
    }
  }, [getSelectedImageAttrs, t]);

  const handleReplaceSelectedImage = useCallback(() => {
    if (!editor) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageReplaceFailed", { defaultValue: "替换图片失败" }));
      return;
    }
    const attrs = getSelectedImageAttrs();
    if (!attrs?.src) return;
    const imagePos = editor.state.selection.from;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*,.heic,.heif";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!(await resolvePhotoUploadMime(file)).startsWith("image/")) {
        toast.error(t("tiptap.imageFileInvalid", { defaultValue: "请选择图片文件" }));
        return;
      }
      setReplacingImage(true);
      toast.info(t("tiptap.imageReplacing", { defaultValue: "正在替换图片..." }));
      api.attachments.upload(currentNote.id, file)
        .then((res) => {
          if (res.category !== "image") {
            throw new Error("uploaded file is not an image");
          }
          const targetNode = editor.state.doc.nodeAt(imagePos);
          if (!isImageReplaceTargetNode(targetNode)) {
            toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后替换" }));
            return;
          }
          editor
            .chain()
            .focus()
            .setNodeSelection(imagePos)
            .updateAttributes("image", buildReplacedImageAttrs(targetNode.attrs as ImageNodeAttrs, res.url))
            .run();
          toast.success(t("tiptap.imageReplaceSuccess", { defaultValue: "图片已替换" }));
        })
        .catch((err) => {
          console.error("Replace image failed:", err);
          toast.error(t("tiptap.imageReplaceFailed", { defaultValue: "替换图片失败" }));
        })
        .finally(() => setReplacingImage(false));
    };
    input.click();
  }, [editor, getSelectedImageAttrs, noteRef, setReplacingImage, t]);

  const handleDeleteSelectedImage = useCallback(() => {
    if (!editor) return;
    editor.chain().focus().deleteSelection().run();
    setImageBubble((b) => (b.open ? { ...b, open: false } : b));
  }, [editor, setImageBubble]);

  const openImageEditorTarget = useCallback((target: EditorImageTarget) => {
    if (!editor || !editable) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageEditOpenFailed", { defaultValue: "无法编辑图片" }));
      return;
    }
    const imagePos = resolveEditorImageTargetPosition(editor, target);
    if (imagePos == null) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后编辑" }));
      return;
    }
    const node = editor.state.doc.nodeAt(imagePos);
    if (!isImageReplaceTargetNode(node)) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后编辑" }));
      return;
    }
    const attrs = node.attrs as ImageNodeAttrs;
    const originalSrc = String(attrs.src || "");
    if (!originalSrc) return;
    if (isSvgImageSource(originalSrc)) {
      toast.info(t("tiptap.imageEditSvgUnsupported", { defaultValue: "SVG 暂不支持编辑" }));
      return;
    }
    setImageEditDialog({
      open: true,
      src: resolveAttachmentUrl(originalSrc),
      originalSrc,
      filename: getImageDownloadFilename(attrs),
      imagePos,
      initialRotation: normalizeImageRotation(attrs.rotation),
      initialFlipX: normalizeImageFlipX(attrs.flipX),
    });
    setImageBubble((b) => (b.open ? { ...b, open: false } : b));
  }, [editable, editor, noteRef, setImageBubble, setImageEditDialog, t]);

  const handleEditSelectedImage = useCallback(() => {
    if (!editor) return;
    const selection = editor.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== "image") return;
    const attrs = selection.node.attrs as ImageNodeAttrs;
    const originalSrc = String(attrs.src || "");
    if (!originalSrc) return;
    openImageEditorTarget({
      imagePos: selection.from,
      originalSrc,
      filename: getImageDownloadFilename(attrs),
      rotation: normalizeImageRotation(attrs.rotation),
      flipX: normalizeImageFlipX(attrs.flipX),
    });
  }, [editor, openImageEditorTarget]);

  const handleSaveEditedImage = useCallback(async (blob: Blob) => {
    if (!editor || !imageEditDialog) return false;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageEditSaveFailed", { defaultValue: "图片保存失败" }));
      throw new Error("missing note id");
    }
    const targetIdentity = {
      imagePos: imageEditDialog.imagePos,
      originalSrc: imageEditDialog.originalSrc,
    };
    if (resolveEditorImageTargetPosition(editor, targetIdentity) == null) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后编辑" }));
      return false;
    }
    toast.info(t("tiptap.imageEditUploading", { defaultValue: "正在保存编辑后的图片..." }));
    const file = editedImageBlobToFile(blob, imageEditDialog.filename);
    const res = await api.attachments.upload(currentNote.id, file);
    if (res.category !== "image") {
      throw new Error("uploaded file is not an image");
    }
    if (editor.isDestroyed) return false;
    const targetPos = resolveEditorImageTargetPosition(editor, targetIdentity);
    if (targetPos == null) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后替换" }));
      return false;
    }
    const targetNode = editor.state.doc.nodeAt(targetPos);
    if (!isImageReplaceTargetNode(targetNode)) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后替换" }));
      return false;
    }
    let transaction = editor.state.tr.setNodeMarkup(
      targetPos,
      undefined,
      buildEditedImageAttrs(targetNode.attrs as ImageNodeAttrs, res.url),
    );
    try { transaction = transaction.setSelection(NodeSelection.create(transaction.doc, targetPos)); } catch {}
    editor.view.dispatch(transaction.scrollIntoView());
    toast.success(t("tiptap.imageEditSaveSuccess", { defaultValue: "图片已保存" }));
    return true;
  }, [editor, imageEditDialog, noteRef, t]);

  const handleSetSelectedImageSize = useCallback((ratio: number | null) => {
    if (!editor) return;
    if (ratio == null) {
      editor.chain().focus().updateAttributes("image", { width: null, height: null }).run();
      setImageSizeMenuOpen(false);
      return;
    }
    const root = editor.view.dom as HTMLElement;
    const contentWidth = root.clientWidth || 640;
    const target = Math.round(contentWidth * ratio);
    editor.chain().focus().updateAttributes("image", { width: target }).run();
    setImageSizeMenuOpen(false);
  }, [editor, setImageSizeMenuOpen]);

  // 动态切换编辑器的可编辑状态

  return {
    handlePreviewSelectedImage,
    handleReplaceSelectedImage,
    handleEditSelectedImage,
    handleDownloadSelectedImage,
    handleSetSelectedImageSize,
    selectedImageCanLocalize,
    handleLocalizeSelectedImage,
    handleCopySelectedImageSrc,
    handleDeleteSelectedImage,
    handleSaveEditedImage,
    openImageEditorTarget,
    handleViewerDownload,
  };
}
