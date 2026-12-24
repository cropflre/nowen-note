import { DOMParser as ProseMirrorDOMParser, Slice, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { createVideoFileAttrs } from "@/components/VideoExtension";
import {
  advanceAsyncInsertAnchor,
  releaseAsyncInsertAnchor,
  restoreAsyncInsertAnchor,
  type AsyncInsertAnchor,
} from "@/lib/asyncEditorInsert";
import type { NoteScope, UploadPlace } from "@/lib/editorUpload";
import type { InsertionSpot, UploadedContent } from "@/lib/failedUploads";
import { buildAttachmentLinkHtml } from "./attachmentLink";

/** 图片和视频是节点，其他文件是带下载链接的一段文字。 */
function uploadedToEditor(schema: Schema, content: UploadedContent): ProseMirrorNode | Slice | undefined {
  if (content.kind === "image") return schema.nodes.image?.create({ src: content.url, alt: content.alt ?? null });
  if (content.kind === "video") return schema.nodes.video?.create(createVideoFileAttrs(content.video));
  const dom = document.createElement("div");
  dom.innerHTML = buildAttachmentLinkHtml(content.filename, content.url, content.size);
  return ProseMirrorDOMParser.fromSchema(schema).parseSlice(dom);
}

/** 刚传好的内容放到 `anchor` 处，光标跟到后面。位置已经失效时返回 false。 */
function insertAtAnchor(view: EditorView, anchor: AsyncInsertAnchor, contents: UploadedContent[]): boolean {
  if (!restoreAsyncInsertAnchor(view, anchor)) return false;
  const { tr, schema } = view.state;
  for (const content of contents) {
    const body = uploadedToEditor(schema, content);
    if (body instanceof Slice) tr.replaceSelection(body);
    else if (body) tr.replaceSelectionWith(body);
  }
  if (!tr.docChanged) return false;
  view.dispatch(tr);
  advanceAsyncInsertAnchor(view, anchor);
  return true;
}

/** 最后一步插入的内容结束在哪里。 */
function endOfLastStep(tr: Transaction, fallback: number): number {
  let end = fallback;
  tr.mapping.maps[tr.mapping.maps.length - 1]?.forEach((_from, _to, _newFrom, newTo) => { end = newTo; });
  return end;
}

/** 重传时用户可能正在别处打字：只在留好的位置放内容，不动光标，也不滚动。 */
function insertUploaded(view: EditorView, anchors: Set<AsyncInsertAnchor>, anchor: AsyncInsertAnchor, contents: UploadedContent[]): boolean {
  const { state } = view;
  const tr = state.tr;
  const start = Math.max(0, Math.min(state.doc.content.size, anchor.from));
  let at = start;
  for (const content of contents) {
    const body = uploadedToEditor(state.schema, content);
    if (!body) continue;
    const steps = tr.steps.length;
    if (body instanceof Slice) tr.replaceRange(at, at, body);
    else tr.replaceRangeWith(at, at, body);
    if (tr.steps.length > steps) at = endOfLastStep(tr, at);
  }
  if (!tr.docChanged) return false;
  // 同一处还等着的后面几个文件，要排在这一份之后。
  const waiting = [...anchors];
  const following = waiting.slice(waiting.indexOf(anchor) + 1).filter((other) => other.held && other.from === start);
  view.dispatch(tr);
  for (const other of following) other.from = other.to = at;
  return true;
}

/**
 * 在正文里给一次上传留住位置，之后在别处编辑、在同一处继续输入都不影响。
 * `scope` 是开始上传时的笔记，换了笔记、关掉编辑器或切成只读后就放不进去了。
 */
export function holdUploadSpot({ view, anchors, position, scope, scopeRef }: {
  view: EditorView;
  anchors: Set<AsyncInsertAnchor>;
  position: number;
  scope: NoteScope;
  scopeRef: { readonly current: NoteScope };
}): InsertionSpot {
  const anchor: AsyncInsertAnchor = { from: position, to: position, bias: 1, active: true, held: true };
  anchors.add(anchor);
  const available = () => anchor.active && !view.isDestroyed && view.editable && scopeRef.current === scope;
  return {
    available,
    insert: async (contents) => {
      // 输入法还没组完字时改动正文会打断输入。
      while (available() && view.composing) await new Promise((resolve) => setTimeout(resolve, 100));
      return available() && insertUploaded(view, anchors, anchor, contents);
    },
    release: () => releaseAsyncInsertAnchor(anchors, anchor),
  };
}

/** 正文里 `anchor` 处，用来放接下来上传的文件。 */
export function uploadPlaceAt(view: EditorView, anchor: AsyncInsertAnchor, { anchors, scopeRef, keepFailures, focus = false }: {
  anchors: Set<AsyncInsertAnchor>;
  scopeRef: { readonly current: NoteScope };
  keepFailures: boolean;
  /** 从文件选择器回来，放好后把焦点还给正文。 */
  focus?: boolean;
}): UploadPlace {
  const scope = scopeRef.current;
  const current = () => !view.isDestroyed && scopeRef.current === scope;
  return {
    noteId: scope.id,
    current,
    insert: (contents) => {
      if (!current() || !insertAtAnchor(view, anchor, contents)) return false;
      if (focus) view.focus();
      return true;
    },
    hold: keepFailures ? () => holdUploadSpot({ view, anchors, position: anchor.from, scope, scopeRef }) : undefined,
  };
}
