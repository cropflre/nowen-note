import { NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

export interface AsyncInsertAnchor {
  from: number;
  to: number;
  bias: -1 | 1;
  active: boolean;
  /** 给没传上去的文件留的位置：之后在同一处输入的内容排在它后面。 */
  held?: boolean;
}

function clampPosition(position: number, max: number): number {
  return Math.max(0, Math.min(max, position));
}

/** Capture the logical insertion point before a native picker or modal blurs the editor. */
export function captureAsyncInsertAnchor(view: Pick<EditorView, "state">): AsyncInsertAnchor {
  const { selection } = view.state;
  if (selection instanceof NodeSelection) {
    return {
      from: selection.to,
      to: selection.to,
      bias: 1,
      active: true,
    };
  }

  return {
    from: selection.from,
    to: selection.to,
    bias: selection.head >= selection.anchor ? 1 : -1,
    active: true,
  };
}

/**
 * 整篇被换成别的设备改过的正文时，位置没法按步骤推算（会落到全文开头或末尾），
 * 改按前后没变的部分找回来。不是整篇替换时返回 null。
 */
function mapThroughReplacement({ before, doc, steps, mapping }: Transaction): ((position: number) => number) | null {
  let whole = false;
  if (steps.length === 1) mapping.maps[0].forEach((from, to) => { whole = from === 0 && to === before.content.size; });
  if (!whole) return null;
  const start = before.content.findDiffStart(doc.content);
  const end = before.content.findDiffEnd(doc.content);
  if (start === null || !end) return (position) => position;
  // 改动两侧的内容相同时，从前往后和从后往前找到的边界会交叉。
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  const oldEnd = end.a + overlap;
  const newEnd = end.b + overlap;
  return (position) => position <= start ? position : Math.max(position - oldEnd, 0) + newEnd;
}

/** Keep pending insertion points aligned with edits that happen while an upload is running. */
export function mapAsyncInsertAnchors(
  anchors: Iterable<AsyncInsertAnchor>,
  transaction: Transaction,
): void {
  if (!transaction.docChanged) return;

  const waiting = Array.from(anchors).filter((anchor) => anchor.active);
  const replaced = waiting.length ? mapThroughReplacement(transaction) : null;
  for (const anchor of waiting) {
    const collapsed = anchor.from === anchor.to;
    const mappedFrom = replaced?.(anchor.from) ?? transaction.mapping.map(anchor.from, collapsed && !anchor.held ? 1 : -1);
    const mappedTo = replaced?.(anchor.to) ?? transaction.mapping.map(anchor.to, anchor.held ? -1 : 1);
    anchor.from = Math.min(mappedFrom, mappedTo);
    anchor.to = Math.max(mappedFrom, mappedTo);
  }
}

/** Restore a text-capable selection close to the captured point (biasing after atom nodes). */
export function restoreAsyncInsertAnchor(view: EditorView, anchor: AsyncInsertAnchor): boolean {
  if (!anchor.active) return false;

  const { doc } = view.state;
  const max = doc.content.size;
  const from = clampPosition(anchor.from, max);
  const to = clampPosition(anchor.to, max);

  try {
    const selection = TextSelection.between(
      doc.resolve(Math.min(from, to)),
      doc.resolve(Math.max(from, to)),
      anchor.bias,
    );
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
    // Align the anchor with the resolved text position so subsequent mapping tracks
    // insertions that actually land here (e.g. when the anchor snapped across a block boundary).
    anchor.from = selection.from;
    anchor.to = selection.to;
    if (selection.empty) {
      anchor.bias = 1;
    }
    return true;
  } catch (error) {
    console.warn("Failed to restore async editor insert anchor:", error);
    return false;
  }
}

/**
 * Collapse and advance an active anchor right after an item is inserted into it.
 * Prevents multi-file loops from overwriting the first item (when the original selection
 * was non-empty) or inserting subsequent items before the first one.
 */
export function advanceAsyncInsertAnchor(
  view: Pick<EditorView, "state">,
  anchor: AsyncInsertAnchor,
): void {
  if (!anchor.active) return;
  const { selection, doc } = view.state;
  const end = clampPosition(selection.to, doc.content.size);
  anchor.from = end;
  anchor.to = end;
  anchor.bias = 1;
}

export function releaseAsyncInsertAnchor(
  anchors: Set<AsyncInsertAnchor>,
  anchor: AsyncInsertAnchor,
): void {
  anchor.active = false;
  anchors.delete(anchor);
}
