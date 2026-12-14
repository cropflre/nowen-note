import type { NovelLine } from "@/lib/novelEngine";

/**
 * 编辑器正文的行模型：Markdown 与纯文本一行就是一个源文行；
 * 富文本一个文本块算一行，块内的硬换行再拆开。行号、列号都从 1 起，列按 UTF-16 单元计。
 */
export type EditorLine = NovelLine;

export interface EditorLineRange {
  startLine: number;
  endLine?: number;
  /** 起始行内的列；与 length 一起使用时只选中命中片段 */
  column?: number;
  length?: number;
}

/** 定位后让所在段落闪一下 */
export function flashBlock(element: HTMLElement): void {
  element.classList.add("block-link-highlight");
  window.setTimeout(() => element.classList.remove("block-link-highlight"), 2000);
}

/** 行内局部替换，replacement 不能含换行 */
export interface EditorTextEdit {
  type: "text";
  line: number;
  column: number;
  expected: string;
  replacement: string;
}

/** 从 startLine 起把 expected 这几行换成 insert；expected 为空表示在该行之前插入 */
export interface EditorLinesEdit {
  type: "lines";
  startLine: number;
  expected: string[];
  insert: string[];
}

export type EditorLineEdit = EditorTextEdit | EditorLinesEdit;

const startOf = (edit: EditorLineEdit) => (edit.type === "text" ? edit.line : edit.startLine);
const columnOf = (edit: EditorLineEdit) => (edit.type === "text" ? edit.column : 0);

/**
 * 逐处核对改动与当前正文一致且互不重叠，返回按位置排好序的改动。
 * 只要有一处对不上（例如等待 AI 时又改了正文）就返回 null，调用方应整体放弃，不做部分写入。
 */
export function checkLineEdits(
  lines: readonly string[],
  edits: readonly EditorLineEdit[],
): EditorLineEdit[] | null {
  const ordered = edits.slice().sort((a, b) => startOf(a) - startOf(b) || columnOf(a) - columnOf(b));
  let nextLine = 1;
  let nextColumn = 1;
  for (const edit of ordered) {
    if (edit.type === "text") {
      const text = lines[edit.line - 1];
      if (text === undefined || edit.column < 1 || edit.replacement.indexOf("\n") >= 0) return null;
      if (edit.line < nextLine || (edit.line === nextLine && edit.column < nextColumn)) return null;
      const end = edit.column - 1 + edit.expected.length;
      if (end > text.length || text.slice(edit.column - 1, end) !== edit.expected) return null;
      nextLine = edit.line;
      nextColumn = end + 1;
    } else {
      const { startLine, expected } = edit;
      if (startLine < 1 || startLine - 1 + expected.length > lines.length) return null;
      if (startLine < nextLine || (startLine === nextLine && nextColumn > 1)) return null;
      if (expected.some((text, index) => lines[startLine - 1 + index] !== text)) return null;
      nextLine = startLine + expected.length;
      nextColumn = 1;
    }
  }
  return ordered;
}

/** 源文的一行及其字符偏移，to 不含换行符 */
export interface SourceLine {
  from: number;
  to: number;
  text: string;
  /** Markdown 行尾看不见的块编号，紧跟在 to 之后；它不属于 text，整行改写时要留住 */
  anchor?: string;
}

export interface SourceChange {
  from: number;
  to: number;
  insert: string;
}

export function splitSourceLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  const breaks = /\r\n|\r|\n/g;
  let from = 0;
  for (let match = breaks.exec(source); match; match = breaks.exec(source)) {
    lines.push({ from, to: match.index, text: source.slice(from, match.index) });
    from = match.index + match[0].length;
  }
  lines.push({ from, to: source.length, text: source.slice(from) });
  return lines;
}

const endOf = (line: SourceLine) => line.to + (line.anchor || "").length;

/** 把行编辑换算成源文偏移；各处互不重叠且按位置升序。 */
export function lineEditsToSourceChanges(
  lines: readonly SourceLine[],
  edits: readonly EditorLineEdit[],
  lineBreak = "\n",
): SourceChange[] | null {
  const ordered = checkLineEdits(lines.map((line) => line.text), edits);
  return ordered && ordered.map((edit): SourceChange => {
    if (edit.type === "text") {
      const from = lines[edit.line - 1].from + edit.column - 1;
      return { from, to: from + edit.expected.length, insert: edit.replacement };
    }
    const first = edit.startLine - 1;
    const after = first + edit.expected.length;
    // 改写后的段落依次接过原来的块编号，指向它们的块引用才不会失效
    const anchors = lines.slice(first, after).map((line) => line.anchor).filter(Boolean);
    const insert = edit.insert.map((text) => (text.trim() ? text + (anchors.shift() || "") : text)).join(lineBreak);
    if (edit.expected.length > 0) {
      if (edit.insert.length > 0) return { from: lines[first].from, to: endOf(lines[after - 1]), insert };
      // 删除整行时连同一个换行：优先带走后面的，末行则带走前面的
      if (after < lines.length) return { from: lines[first].from, to: lines[after].from, insert: "" };
      return { from: first > 0 ? endOf(lines[first - 1]) : 0, to: endOf(lines[after - 1]), insert: "" };
    }
    if (edit.insert.length === 0) return { from: 0, to: 0, insert: "" };
    if (first < lines.length) return { from: lines[first].from, to: lines[first].from, insert: insert + lineBreak };
    const end = endOf(lines[lines.length - 1]);
    return { from: end, to: end, insert: lineBreak + insert };
  });
}

/** 不经过编辑器引擎、直接改写整段文本；任何一处对不上都返回 null。 */
export function applyLineEditsToText(source: string, edits: readonly EditorLineEdit[]): string | null {
  const changes = lineEditsToSourceChanges(
    splitSourceLines(source),
    edits,
    source.indexOf("\r\n") >= 0 ? "\r\n" : "\n",
  );
  if (!changes) return null;
  let result = "";
  let cursor = 0;
  for (const change of changes) {
    result += source.slice(cursor, change.from) + change.insert;
    cursor = change.to;
  }
  return result + source.slice(cursor);
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * 去掉两段文本的公共首尾，只留下真正变化的中段，改写时才不会动到没变的行内样式。
 * 不会从代理对中间切开，否则协同编辑会把半个字符存成乱码。
 */
export function changedMiddle(before: string, after: string): { start: number; removed: string; inserted: string } {
  const shared = Math.min(before.length, after.length);
  let start = 0;
  while (start < shared && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  if (start > 0 && isHighSurrogate(before.charCodeAt(start - 1))) start -= 1;
  let tail = 0;
  while (
    tail < shared - start
    && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  ) tail += 1;
  if (tail > 0 && isLowSurrogate(before.charCodeAt(before.length - tail))) tail -= 1;
  return {
    start,
    removed: before.slice(start, before.length - tail),
    inserted: after.slice(start, after.length - tail),
  };
}
