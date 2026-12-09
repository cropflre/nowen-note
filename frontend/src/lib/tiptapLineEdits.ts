import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Mark, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import {
  changedMiddle,
  checkLineEdits,
  flashBlock,
  type EditorLine,
  type EditorLineEdit,
  type EditorLineRange,
  type EditorLinesEdit,
} from "@/lib/editorLineModel";
import { notifyEditorContentChanged } from "@/lib/editorContentEvents";
import { INLINE_ATOM, isRichTextBlock, richTextLineKind } from "@/lib/novelEngine";
import { scrollSearchMatchIntoView } from "@/lib/searchMatchScroll";

interface RichTextLine extends EditorLine {
  /** 所在文本块（分割线则是它自身）的节点范围 */
  blockFrom: number;
  blockTo: number;
  /** 本行文字的文档位置；行内原子节点各占一个位置，与行模型里的占位符一一对应 */
  from: number;
  to: number;
}

/** 与共享引擎的 parseRichTextLines 同一套分行规则，额外带上文档位置。 */
export function collectRichTextLines(doc: ProseMirrorNode): RichTextLine[] {
  const lines: RichTextLine[] = [];
  doc.descendants((node, pos) => {
    const blockTo = pos + node.nodeSize;
    if (node.type.name === "horizontalRule") {
      lines.push({ text: "", kind: "divider", blockFrom: pos, blockTo, from: pos, to: blockTo });
      return false;
    }
    let buffer = "";
    let hasText = false;
    node.forEach((child) => {
      const isBreak = child.type.name === "hardBreak";
      hasText = hasText || child.isText || isBreak;
      buffer += child.isText ? child.text : isBreak ? "\n" : INLINE_ATOM;
    });
    if (!isRichTextBlock(node.type.name, hasText)) return true;
    let from = pos + 1;
    for (const text of buffer.split("\n")) {
      lines.push({
        text,
        kind: richTextLineKind(node.type.name, text),
        blockFrom: pos,
        blockTo,
        from,
        to: from + text.length,
      });
      from += text.length + 1;
    }
    return false;
  });
  return lines;
}

export function readTiptapLines(editor: Editor): EditorLine[] {
  return collectRichTextLines(editor.state.doc).map(({ text, kind }) => ({ text, kind }));
}

/** 正文一变就广播；刚挂载时也通知一次，让已打开的面板重新读取。 */
export function watchTiptapContent(editor: Editor, noteId: () => string): () => void {
  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    if (transaction.docChanged) notifyEditorContentChanged(noteId());
  };
  editor.on("transaction", onTransaction);
  notifyEditorContentChanged(noteId());
  return () => { editor.off("transaction", onTransaction); };
}

function replaceInline(tr: Transaction, from: number, to: number, text: string): boolean {
  // 文字造不出图片、公式等原子节点
  if (text.indexOf(INLINE_ATOM) >= 0) return false;
  if (!text) {
    if (to > from) tr.delete(from, to);
    return true;
  }
  const start = tr.doc.resolve(from);
  const marks = to > from ? start.marksAcross(tr.doc.resolve(to)) || Mark.none : start.marks();
  tr.replaceWith(from, to, tr.doc.type.schema.text(text, marks));
  return true;
}

function deleteLines(tr: Transaction, lines: readonly RichTextLine[], first: number, last: number): void {
  let end = last;
  while (end >= first) {
    const block = lines[end].blockFrom;
    let start = end;
    while (start > first && lines[start - 1].blockFrom === block) start -= 1;
    const fromBlockStart = start === 0 || lines[start - 1].blockFrom !== block;
    const toBlockEnd = end === lines.length - 1 || lines[end + 1].blockFrom !== block;
    if (fromBlockStart && toBlockEnd) tr.deleteRange(block, lines[end].blockTo);
    else if (fromBlockStart) tr.delete(lines[start].from, lines[end].to + 1);
    else tr.delete(lines[start].from - 1, lines[end].to);
    end = start - 1;
  }
}

/** 在第 index 行（0 起）之后插入若干段；index 为 -1 表示插在最前面。 */
function insertLines(tr: Transaction, lines: readonly RichTextLine[], index: number, texts: readonly string[]): boolean {
  if (texts.some((text) => text.indexOf(INLINE_ATOM) >= 0)) return false;
  const { schema } = tr.doc.type;
  const paragraph = schema.nodes.paragraph;
  const previous = lines[index];
  if (previous && lines[index + 1]?.blockFrom === previous.blockFrom) {
    // 两行同属一个文本块，沿用它的换行方式
    const block = tr.doc.nodeAt(previous.blockFrom);
    const hardBreak = schema.nodes.hardBreak;
    const nodes = block?.type.name === "codeBlock" || !hardBreak
      ? [schema.text(`\n${texts.join("\n")}`)]
      : texts.reduce<ProseMirrorNode[]>(
        (result, text) => result.concat(hardBreak.create(), text ? schema.text(text) : []),
        [],
      );
    tr.insert(previous.to, nodes);
    return true;
  }
  const sibling = previous ? tr.doc.nodeAt(previous.blockFrom) : null;
  const attrs = sibling?.type === paragraph ? sibling.attrs : null;
  const nodes = texts.map((text) => paragraph.create(attrs, text ? schema.text(text) : null));
  const $pos = tr.doc.resolve(previous ? previous.blockTo : lines[0]?.blockFrom ?? tr.doc.content.size);
  for (let depth = $pos.depth; depth >= 0; depth -= 1) {
    const at = previous ? $pos.indexAfter(depth) : $pos.index(depth);
    if (!$pos.node(depth).canReplaceWith(at, at, paragraph)) continue;
    const position = depth === $pos.depth ? $pos.pos : previous ? $pos.after(depth + 1) : $pos.before(depth + 1);
    tr.insert(position, nodes);
    return true;
  }
  return false;
}

function replaceLines(tr: Transaction, lines: readonly RichTextLine[], edit: EditorLinesEdit): boolean {
  const first = edit.startLine - 1;
  const paired = Math.min(edit.expected.length, edit.insert.length);
  // 从后往前改，前面各行的位置始终有效
  if (edit.insert.length > paired) {
    if (!insertLines(tr, lines, first + paired - 1, edit.insert.slice(paired))) return false;
  } else if (edit.expected.length > paired) {
    deleteLines(tr, lines, first + paired, first + edit.expected.length - 1);
  }
  for (let offset = paired - 1; offset >= 0; offset -= 1) {
    const line = lines[first + offset];
    if (line.text === edit.insert[offset]) continue;
    if (line.kind === "divider" && !line.text) return false;
    const change = changedMiddle(line.text, edit.insert[offset]);
    const from = line.from + change.start;
    // 行内图片、公式不能随文字改写一起消失
    if (change.removed.indexOf(INLINE_ATOM) >= 0) return false;
    if (!replaceInline(tr, from, from + change.removed.length, change.inserted)) return false;
  }
  return true;
}

/** 全部核对通过后用一次可撤销事务写入，未改动的行内样式保持不变。 */
export function applyTiptapLineEdits(editor: Editor, edits: readonly EditorLineEdit[]): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  const lines = collectRichTextLines(editor.state.doc);
  const ordered = checkLineEdits(lines.map((line) => line.text), edits);
  if (!ordered) return false;
  const { tr } = editor.state;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const edit = ordered[index];
    if (edit.type === "lines") {
      if (!replaceLines(tr, lines, edit)) return false;
      continue;
    }
    const from = lines[edit.line - 1].from + edit.column - 1;
    if (!replaceInline(tr, from, from + edit.expected.length, edit.replacement)) return false;
  }
  if (!tr.docChanged) return false;
  editor.view.dispatch(closeHistory(tr));
  editor.view.dispatch(closeHistory(editor.state.tr));
  return true;
}

/** 选中命中片段、滚动到视口中间，并让所在段落闪一下。 */
export function revealTiptapLines(
  editor: Editor,
  range: EditorLineRange,
  container?: HTMLElement | null,
): boolean {
  if (editor.isDestroyed) return false;
  const { view, state } = editor;
  const lines = collectRichTextLines(state.doc);
  const first = lines[range.startLine - 1];
  if (!first) return false;
  const last = lines[Math.min(Math.max(range.endLine ?? range.startLine, range.startLine), lines.length) - 1];
  const from = Math.min(first.from + Math.max((range.column ?? 1) - 1, 0), first.to);
  const to = range.length ? Math.min(from + range.length, last.to) : last.to;
  view.dispatch(state.tr.setSelection(TextSelection.between(state.doc.resolve(from), state.doc.resolve(to))));
  if (view.editable) view.focus();
  else {
    // 只读时编辑器不接管浏览器选区，直接选中原文
    const start = view.domAtPos(from);
    const end = view.domAtPos(to);
    window.getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  }
  const block = view.nodeDOM(first.blockFrom);
  const element = block instanceof HTMLElement ? block : null;
  if (scrollSearchMatchIntoView({ view, match: { from, to }, container: container ?? undefined }) === null) {
    element?.scrollIntoView?.({ block: "center" });
  }
  if (element) flashBlock(element);
  return true;
}
