import type { Editor } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";

/**
 * 富文本正文的 Tab 缩进（Issue #915：Tab 键 = 4 个空格）。
 *
 * 插入的是不间断空格（U+00A0）而不是普通空格：笔记每次打开都会经过
 * JSON → HTML → JSON 的 schema 修复，HTML 导出和 Markdown 转换也会折叠普通空格，
 * 普通空格的缩进在重新打开后就消失了；不间断空格在这些路径中原样保留，
 * Markdown 也不会把它识别成缩进代码块。
 */
export const TAB_SPACE_COUNT = 4;
export const TAB_SPACES = "\u00a0".repeat(TAB_SPACE_COUNT);

type Dispatch = ((tr: Transaction) => void) | undefined;

/** 每个行内叶子节点（图片、公式等）占 1 个位置，用 1 个占位字符保证偏移与文档位置一致。 */
const LEAF_PLACEHOLDER = "\ufffc";

function editableTextblock(state: EditorState) {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  // 代码块有自己的缩进规则（插入普通空格），不在这里处理。
  if (!parent.isTextblock || parent.type.spec.code) return null;
  return $from;
}

/** 没有选区且光标在正文文本块内时，在光标处插入 4 个空格。 */
export function insertTabSpaces(state: EditorState, dispatch?: Dispatch): boolean {
  if (!editableTextblock(state)) return false;
  dispatch?.(state.tr.insertText(TAB_SPACES).scrollIntoView());
  return true;
}

/**
 * Shift+Tab：优先删除光标前连续的不间断空格（最多 4 个，即撤回一次 Tab）；
 * 否则删除段首最多 4 个空格。都没有时返回 false，由调用方决定后续行为。
 */
export function removeTabSpaces(state: EditorState, dispatch?: Dispatch): boolean {
  const $from = editableTextblock(state);
  if (!$from) return false;
  const parent = $from.parent;
  const offset = $from.parentOffset;

  const before = parent.textBetween(Math.max(0, offset - TAB_SPACE_COUNT), offset, undefined, LEAF_PLACEHOLDER);
  const trailing = /\u00a0+$/.exec(before)?.[0].length ?? 0;
  if (trailing > 0) {
    dispatch?.(state.tr.delete($from.pos - trailing, $from.pos).scrollIntoView());
    return true;
  }

  const head = parent.textBetween(0, Math.min(TAB_SPACE_COUNT, parent.content.size), undefined, LEAF_PLACEHOLDER);
  const leading = /^[\u00a0 ]+/.exec(head)?.[0].length ?? 0;
  if (leading > 0) {
    const start = $from.start();
    dispatch?.(state.tr.delete(start, start + leading).scrollIntoView());
    return true;
  }
  return false;
}

/**
 * Backspace 整体删除 Tab 缩进（Issue #953，参考 Vim softtabstop=4）：
 * - 光标前紧邻 4 个不间断空格（一次 Tab 插入）→ 一次删除整组 4 格；
 * - 光标前连续 2~3 个不间断空格（且更前面不是不间断空格）→ 作为一次残余 Tab 整体删除；
 * - 从段首到光标处全由空格（普通空格或不间断空格）组成且长度 >= 2 → 按 4 格制表位对齐回退；
 * - 普通正文中的单个空格返回 false，仍按常规单字符删除。
 */
export function backspaceTabSpaces(state: EditorState, dispatch?: Dispatch): boolean {
  const $from = editableTextblock(state);
  if (!$from) return false;
  const offset = $from.parentOffset;
  if (offset === 0) return false;

  const parent = $from.parent;
  const before = parent.textBetween(Math.max(0, offset - TAB_SPACE_COUNT), offset, undefined, LEAF_PLACEHOLDER);

  // 1) 光标前正好是一个完整的 4 格 Tab（不间断空格）
  if (before === TAB_SPACES) {
    dispatch?.(state.tr.delete($from.pos - TAB_SPACE_COUNT, $from.pos).scrollIntoView());
    return true;
  }

  // 2) 段首纯空白缩进区：按 4 格制表位对齐回删（参考 Vim softtabstop=4）
  const lineHead = parent.textBetween(0, offset, undefined, LEAF_PLACEHOLDER);
  if (lineHead.length >= 2 && /^[\u00a0 ]+$/.test(lineHead)) {
    const rem = lineHead.length % TAB_SPACE_COUNT;
    const strip = rem === 0 ? TAB_SPACE_COUNT : rem;
    if (strip >= 2 || lineHead.endsWith("\u00a0")) {
      dispatch?.(state.tr.delete($from.pos - strip, $from.pos).scrollIntoView());
      return true;
    }
  }

  // 3) 行中紧邻 2~3 个不间断空格：整体删除这组残余 Tab 空格
  const trailingNbsp = /\u00a0+$/.exec(before)?.[0].length ?? 0;
  if (trailingNbsp >= 2) {
    dispatch?.(state.tr.delete($from.pos - trailingNbsp, $from.pos).scrollIntoView());
    return true;
  }

  return false;
}

/** Opt-in Tab formatting for an ordinary, unselected note paragraph only. */
export function handleFirstLineTab(editor: Editor, delta: 1 | -1): boolean {
  const { $from, empty } = editor.state.selection;
  if (!editor.isEditable || !empty || $from.depth !== 1 || $from.parent.type.name !== "paragraph") return false;
  const root = editor.view.dom;
  if (!root.ownerDocument.documentElement.hasAttribute("data-note-tab-indent") || !root.closest(".note-theme-surface")) return false;
  const indent = delta === 1 ? 2 : 0;
  if ($from.parent.attrs.firstLineIndent === indent) return delta === 1;
  return editor.commands.setFirstLineIndent(indent);
}
