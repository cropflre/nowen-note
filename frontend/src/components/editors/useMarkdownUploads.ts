import { useCallback, type MutableRefObject } from "react";
import type { ChangeDesc } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { TFunction } from "i18next";
import { api } from "@/lib/api";
import {
  attachmentContent,
  chooseFiles,
  photoContents,
  uploadFilesInto,
  uploadInto,
  type NoteScope,
  type UploadPlace,
} from "@/lib/editorUpload";
import { markdownFileSnippet, markdownVideoSnippet } from "@/lib/existingAttachmentInsert";
import { uploadFailureMessage, type InsertionSpot, type UploadedContent } from "@/lib/failedUploads";
import { uploadPhotoSelection } from "@/lib/imageUploadService";
import { imageSnippet, insertImage, replaceSelection } from "@/lib/markdownCommands";
import { isVideoFile, uploadMediaAttachment } from "@/lib/mediaUploadService";
import { toast } from "@/lib/toast";

/** 等上传完再插入内容的位置，随正文改动一起移动。 */
export interface MarkdownInsertAnchor {
  from: number;
  to: number;
  /** 给没传上去的文件留的位置：之后在同一处输入的内容排在它后面。 */
  held?: boolean;
}

export function mapMarkdownAnchors(anchors: Iterable<MarkdownInsertAnchor>, changes: ChangeDesc): void {
  for (const anchor of anchors) {
    const collapsed = anchor.from === anchor.to;
    anchor.from = changes.mapPos(anchor.from, collapsed && !anchor.held ? 1 : -1);
    anchor.to = changes.mapPos(anchor.to, anchor.held ? -1 : 1);
  }
}

type FileContent = Exclude<UploadedContent, { kind: "image" }>;
const altText = (filename: string) => filename.replace(/\.[^.]+$/, "");
const fileSnippet = (content: FileContent) => content.kind === "video"
  ? markdownVideoSnippet(content.video.url, content.video.filename)
  : markdownFileSnippet(content);

/** 刚传好的内容放到 `anchor` 处，光标跟到后面。 */
function insertAtAnchor(view: EditorView, anchor: MarkdownInsertAnchor, contents: UploadedContent[]): void {
  const { length } = view.state.doc;
  const from = Math.min(anchor.from, length);
  view.dispatch({ selection: { anchor: from, head: Math.min(Math.max(from, anchor.to), length) } });
  for (const content of contents) {
    if (content.kind === "image") insertImage(view, content.url, altText(content.filename));
    else replaceSelection(view, fileSnippet(content));
  }
  anchor.from = anchor.to = view.state.selection.main.to;
}

/** 重传时用户可能正在别处打字：只在留好的位置放内容，不抢焦点，也不滚动。 */
function insertUploaded(view: EditorView, anchors: Set<MarkdownInsertAnchor>, anchor: MarkdownInsertAnchor, contents: UploadedContent[]): void {
  const start = Math.min(anchor.from, view.state.doc.length);
  // 同一处还等着的后面几个文件，要排在这一份之后。
  const waiting = [...anchors];
  const following = waiting.slice(waiting.indexOf(anchor) + 1).filter((other) => other.held && other.from === start);
  let at = start;
  for (const content of contents) {
    const insert = content.kind === "image"
      ? imageSnippet(view.state.doc, { from: at, to: at }, content.url, altText(content.filename))
      : fileSnippet(content);
    const { main } = view.state.selection;
    const end = at + insert.length;
    view.dispatch({
      changes: { from: at, insert },
      // 光标还停在原处的话，接着往后写。
      ...(main.empty && main.from === at ? { selection: { anchor: end } } : {}),
    });
    at = end;
  }
  for (const other of following) other.from = other.to = at;
}

function captureAnchor(view: EditorView, anchors: Set<MarkdownInsertAnchor>): MarkdownInsertAnchor {
  const { from, to } = view.state.selection.main;
  const anchor = { from, to };
  anchors.add(anchor);
  return anchor;
}

interface MarkdownUploadOptions {
  viewRef: MutableRefObject<EditorView | null>;
  scopeRef: MutableRefObject<NoteScope>;
  anchorsRef: MutableRefObject<Set<MarkdownInsertAnchor>>;
  enqueue: (task: () => Promise<void>) => Promise<void>;
  isGuest: boolean;
  t: TFunction;
}

/** Markdown 编辑器里图片、视频和其他文件的上传。 */
export function useMarkdownUploads({ viewRef, scopeRef, anchorsRef, enqueue, isGuest, t }: MarkdownUploadOptions) {
  const holdSpot = useCallback((view: EditorView, position: number, scope: NoteScope): InsertionSpot => {
    const anchors = anchorsRef.current;
    const anchor: MarkdownInsertAnchor = { from: position, to: position, held: true };
    anchors.add(anchor);
    const available = () => viewRef.current === view && scopeRef.current === scope && view.state.facet(EditorView.editable);
    return {
      available,
      insert: async (contents) => {
        // 输入法还没组完字时改动正文会打断输入。
        while (available() && view.composing) await new Promise((resolve) => setTimeout(resolve, 100));
        if (!available()) return false;
        insertUploaded(view, anchors, anchor, contents);
        return true;
      },
      release: () => { anchors.delete(anchor); },
    };
  }, [anchorsRef, scopeRef, viewRef]);

  const placeAt = useCallback((view: EditorView, anchor: MarkdownInsertAnchor, keepFailures = true): UploadPlace => {
    const scope = scopeRef.current;
    const current = () => viewRef.current === view && scopeRef.current === scope;
    return {
      noteId: scope.id,
      current,
      insert: (contents) => {
        if (!current()) return false;
        insertAtAnchor(view, anchor, contents);
        return true;
      },
      hold: keepFailures && !isGuest ? () => holdSpot(view, anchor.from, scope) : undefined,
    };
  }, [holdSpot, isGuest, scopeRef, viewRef]);

  /**
   * 粘贴和拖进来的文件：依次上传，按顺序放到光标处；`anchor` 是提前记下的位置。
   * `keepFailures` 为 false 时，没传上去的不留在正文下方。
   */
  const insertFiles = useCallback((
    view: EditorView,
    files: File[],
    { anchor = captureAnchor(view, anchorsRef.current), keepFailures = true }: { anchor?: MarkdownInsertAnchor; keepFailures?: boolean } = {},
  ) => {
    const place = placeAt(view, anchor, keepFailures);
    const imagesOnly = files.every((file) => file.type.startsWith("image/"));
    if (!imagesOnly) toast.info(t("tiptap.attachmentUploading"));
    void enqueue(async () => {
      const { failure, announced } = await uploadFilesInto(place, files, "markdown")
        .finally(() => { anchorsRef.current.delete(anchor); });
      if (!place.current()) return;
      if (failure) toast.error(uploadFailureMessage(failure, place.noteId));
      else if (!announced && !imagesOnly) toast.success(t("tiptap.attachmentUploaded"));
    });
  }, [anchorsRef, enqueue, placeAt, t]);

  /** 打开文件选择器，选中的文件放回打开时的光标位置。 */
  const pickFiles = useCallback((
    options: Parameters<typeof chooseFiles>[0],
    onFiles: (files: File[], place: UploadPlace) => Promise<unknown>,
  ) => {
    const view = viewRef.current;
    if (!view?.state.facet(EditorView.editable)) return;
    const anchor = captureAnchor(view, anchorsRef.current);
    const place = placeAt(view, anchor);
    chooseFiles(options, (files) => onFiles(files, place), () => { anchorsRef.current.delete(anchor); });
  }, [anchorsRef, placeAt, viewRef]);

  const triggerImagePicker = useCallback(() => pickFiles(
    { accept: "image/*,.heic,.heif,.mov", multiple: true },
    (files, place) => {
      toast.info(t("tiptap.imageUploading"));
      return enqueue(async () => {
        try {
          const inserted = await uploadInto(place, files, async (signal) => (
            photoContents(await uploadPhotoSelection(place.noteId, files, "markdown", signal))
          ));
          if (inserted) toast.success(t("tiptap.imageUploadSuccess"));
        } catch (error) {
          toast.error(uploadFailureMessage(error, place.noteId));
        }
      });
    },
  ), [enqueue, pickFiles, t]);

  const triggerVideoPicker = useCallback(() => pickFiles({ accept: "video/*" }, async ([file], place) => {
    if (!isVideoFile(file)) {
      toast.error(t("tiptap.videoUrlInvalid"));
      return;
    }
    toast.info(t("tiptap.attachmentUploading"));
    try {
      await uploadInto(place, [file], async (signal) => (
        [{ kind: "video", video: await uploadMediaAttachment({ noteId: place.noteId, file, source: "markdown", signal }) }]
      ));
    } catch (error) {
      console.error("Video upload failed:", error);
      toast.error(uploadFailureMessage(error, place.noteId));
    }
  }), [pickFiles, t]);

  const triggerAttachmentPicker = useCallback(() => pickFiles({}, async ([file], place) => {
    toast.info(t("tiptap.attachmentUploading"));
    try {
      const inserted = await uploadInto(place, [file], async (signal) => (
        [attachmentContent(await api.attachments.upload(place.noteId, file, ...(signal ? [{ signal }] : [])))]
      ));
      if (inserted) toast.success(t("tiptap.attachmentUploaded"));
    } catch (error) {
      console.error("Attachment upload failed:", error);
      toast.error(uploadFailureMessage(error, place.noteId));
    }
  }), [pickFiles, t]);

  const spotAtCursor = useCallback(() => {
    const view = viewRef.current;
    return view ? holdSpot(view, view.state.selection.main.to, scopeRef.current) : null;
  }, [holdSpot, scopeRef, viewRef]);

  return { insertFiles, spotAtCursor, triggerImagePicker, triggerVideoPicker, triggerAttachmentPicker };
}
