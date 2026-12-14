import { isolateHistory } from "@codemirror/commands";
import type { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  flashBlock,
  lineEditsToSourceChanges,
  type EditorLineEdit,
  type EditorLineRange,
  type SourceLine,
} from "@/lib/editorLineModel";
import { scrollMarkdownPreviewToPosition } from "@/lib/markdownPreviewOutline";
import { projectMarkdownForUser } from "@/lib/markdownUserContent";
import { parseMarkdownLines } from "@/lib/novelEngine";

/** 与 getDocumentLines 同一套分行；行尾隐藏的块编号单独记下，不参与核对也不会被选中。 */
function sourceLines(doc: Text): SourceLine[] {
  return parseMarkdownLines(doc.toString()).map(({ text }, index) => {
    const line = doc.line(index + 1);
    return { from: line.from, to: line.from + text.length, text, anchor: line.text.slice(text.length) };
  });
}

/** 全部核对通过后用一次事务写入；协同模式下同时切断 Yjs 的撤销合并，保证一步撤回。 */
export function applyCodeMirrorLineEdits(
  view: EditorView,
  edits: readonly EditorLineEdit[],
  undoManager?: { stopCapturing: () => void } | null,
): boolean {
  if (view.state.readOnly || !view.state.facet(EditorView.editable)) return false;
  const changes = lineEditsToSourceChanges(sourceLines(view.state.doc), edits);
  if (!changes || changes.length === 0) return false;
  undoManager?.stopCapturing();
  view.dispatch({ changes, userEvent: "input.novel", annotations: isolateHistory.of("full") });
  undoManager?.stopCapturing();
  return true;
}

/** 选中命中片段（没有列信息时选中整段行）并滚动到视口中间。 */
export function revealCodeMirrorLines(view: EditorView, range: EditorLineRange): boolean {
  const lines = sourceLines(view.state.doc);
  const first = lines[range.startLine - 1];
  if (!first) return false;
  const last = lines[Math.min(Math.max(range.endLine ?? range.startLine, range.startLine), lines.length) - 1];
  const anchor = Math.min(first.from + Math.max((range.column ?? 1) - 1, 0), first.to);
  const head = range.length ? Math.min(anchor + range.length, last.to) : last.to;
  view.dispatch({
    selection: { anchor, head },
    effects: EditorView.scrollIntoView(anchor, { y: "center" }),
  });
  view.focus();
  return true;
}

/** 预览里没有光标：滚动到所在段落并闪一下，命中片段没被行内样式隔断时顺便选中。 */
export function revealPreviewLines(root: HTMLElement, view: EditorView, range: EditorLineRange): boolean {
  const line = sourceLines(view.state.doc)[range.startLine - 1];
  if (!line) return false;
  // 预览渲染的是去掉隐藏标记的正文，先折算出这一行在其中的位置
  const position = projectMarkdownForUser(view.state.sliceDoc(0, line.from)).length;
  // 很长的文档分段渲染，离得远的段还没有内容，先滚过去
  const segment = Array.from(root.querySelectorAll<HTMLElement>("[data-markdown-segment]"))
    .find((item) => position >= Number(item.dataset.mdSegmentStart) && position < Number(item.dataset.mdSegmentEnd));
  const blocks = Array.from((segment || root).querySelectorAll<HTMLElement>("p[data-md-pos], li[data-md-pos]"))
    .filter((item) => Number(item.dataset.mdPos) <= position);
  const block = blocks[blocks.length - 1];
  if (!block) return scrollMarkdownPreviewToPosition(root, position);
  block.scrollIntoView?.({ block: "center" });
  flashBlock(block);
  const column = (range.column ?? 1) - 1;
  const match = range.length ? line.text.slice(column, column + range.length) : "";
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let node = match ? walker.nextNode() : null; node; node = walker.nextNode()) {
    const start = (node as CharacterData).data.indexOf(match);
    if (start < 0) continue;
    window.getSelection()?.setBaseAndExtent(node, start, node, start + match.length);
    break;
  }
  return true;
}
