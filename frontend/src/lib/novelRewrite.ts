import { computeInlineDiffSegments, unwrapAssistantContentForInsert, type InlineDiffSegment } from "@/lib/editorCopilot";
import { changedMiddle, checkLineEdits, type EditorLineEdit } from "@/lib/editorLineModel";
import { countWords, INLINE_ATOM, stripLineNumbers, type LineRange, type NovelLine } from "@/lib/novelEngine";

/**
 * 毒舌清洗的落稿逻辑：把长章节按段落切批，再把模型返回的整段文字与原文逐段对齐，
 * 拆成互不影响的改动块。每块可以单独取舍，且一块之内的拆段、并段同进同退，不会丢字。
 */

/** 单批送入模型的字数；再长容易被输出上限截断 */
export const REWRITE_BATCH_CHARS = 3500;

/** 按段落边界切批，只覆盖第一段到最后一段叙述之间的内容。 */
export function splitRewriteRanges(
  lines: readonly NovelLine[],
  range?: LineRange | null,
  limit = REWRITE_BATCH_CHARS,
): LineRange[] {
  const ranges: LineRange[] = [];
  let current: LineRange | null = null;
  let size = 0;
  const from = range ? range.startLine : 1;
  const to = range ? Math.min(range.endLine, lines.length) : lines.length;
  for (let line = from; line <= to; line += 1) {
    const { text, kind } = lines[line - 1];
    if (kind !== "prose") continue;
    if (current && size + text.length <= limit) {
      current.endLine = line;
      size += text.length;
    } else {
      current = { startLine: line, endLine: line };
      size = text.length;
      ranges.push(current);
    }
  }
  return ranges;
}

export function cleanModelText(output: string): string {
  return stripLineNumbers(unwrapAssistantContentForInsert(output)).trim();
}

/* ------------------------------------------------------------------ 对齐 */

interface Paragraph {
  text: string;
  /** 相邻两字的出现次数与总数，用来衡量两段文字有多像 */
  grams: Map<string, number>;
  size: number;
}

function toParagraph(text: string): Paragraph {
  const grams = new Map<string, number>();
  const compact = text.replace(/\s+/g, "");
  const size = Math.max(1, compact.length - 1);
  for (let index = 0; index < size; index += 1) {
    const key = compact.slice(index, index + 2);
    grams.set(key, (grams.get(key) || 0) + 1);
  }
  return { text, grams, size };
}

function sharedCount(left: Paragraph, right: Paragraph): number {
  let shared = 0;
  left.grams.forEach((count, key) => { shared += Math.min(count, right.grams.get(key) || 0); });
  return shared;
}

/** part 有多大比例能在 whole 里找到 */
const containment = (part: Paragraph, whole: Paragraph) => sharedCount(part, whole) / part.size;

interface SourceParagraph extends Paragraph {
  line: number;
  /** 标题、分场线等不允许改写的行 */
  fixed: boolean;
}

type Op =
  | { type: "keep"; source: SourceParagraph }
  | { type: "pair"; source: SourceParagraph; target: Paragraph }
  | { type: "remove"; source: SourceParagraph }
  /** after：插在这一行之后 */
  | { type: "insert"; target: Paragraph; after: number };

const MIN_SIMILARITY = 0.3;
const GAP_COST = 0.55;

/** 经典的最小代价对齐：相同段落零代价，相近段落按差异计价，其余算增删。 */
function align(source: readonly SourceParagraph[], target: readonly Paragraph[]): Op[] {
  const rows = source.length;
  const columns = target.length;
  const cost: Float32Array[] = [];
  const pairCost = (row: number, column: number): number => {
    const left = source[row];
    const right = target[column];
    if (left.text === right.text) return 0;
    const similarity = (2 * sharedCount(left, right)) / (left.size + right.size);
    return similarity >= MIN_SIMILARITY ? 1 - similarity : Infinity;
  };
  for (let row = rows; row >= 0; row -= 1) {
    cost[row] = new Float32Array(columns + 1);
    for (let column = columns; column >= 0; column -= 1) {
      if (row === rows && column === columns) continue;
      const matched = row < rows && column < columns ? pairCost(row, column) + cost[row + 1][column + 1] : Infinity;
      const removed = row < rows ? GAP_COST + cost[row + 1][column] : Infinity;
      const inserted = column < columns ? GAP_COST + cost[row][column + 1] : Infinity;
      cost[row][column] = Math.min(matched, removed, inserted);
    }
  }

  const ops: Op[] = [];
  let row = 0;
  let column = 0;
  let after = source.length > 0 ? source[0].line - 1 : 0;
  const near = (left: number, right: number) => Math.abs(left - right) < 1e-3;
  while (row < rows || column < columns) {
    const here = cost[row][column];
    if (row < rows && column < columns && near(here, pairCost(row, column) + cost[row + 1][column + 1])) {
      const left = source[row];
      const right = target[column];
      after = left.line;
      ops.push(left.fixed || left.text === right.text
        ? { type: "keep", source: left }
        : { type: "pair", source: left, target: right });
      row += 1;
      column += 1;
    } else if (row < rows && near(here, GAP_COST + cost[row + 1][column])) {
      after = source[row].line;
      ops.push({ type: source[row].fixed ? "keep" : "remove", source: source[row] });
      row += 1;
    } else {
      ops.push({ type: "insert", target: target[column], after });
      column += 1;
    }
  }
  return ops;
}

/* ------------------------------------------------------------------ 改动块 */

export interface RewriteHunk {
  id: string;
  /** 点击定位用的原文行 */
  line: number;
  before: string;
  after: string;
  /** 原文可能是被模型漏抄，或者是模型凭空加的（before 为空），默认不勾选 */
  risky: boolean;
  replace: Array<{ line: number; text: string }>;
  remove: number[];
  insert: Array<{ after: number; text: string }>;
}

/** 把一串连续改动按“谁的文字来自谁”归组：拆段、并段归到对应的改写段，无关的增删各自成块。 */
function groupOps(run: readonly Op[]): Op[][] {
  const owners: number[] = run.map((op, index) => (op.type === "pair" ? index : -1));
  run.forEach((op, index) => {
    if (op.type !== "insert" && op.type !== "remove") return;
    let best = 0.5;
    for (const step of [-1, 1]) {
      let cursor = index + step;
      while (run[cursor] && run[cursor].type !== "pair") cursor += step;
      const pair = run[cursor];
      if (!pair || pair.type !== "pair") continue;
      const score = op.type === "insert"
        ? containment(op.target, pair.source)
        : containment(op.source, pair.target);
      if (score >= best) {
        best = score;
        owners[index] = cursor;
        // 从后一段拆出来的文字要紧贴着后一段，而不是跟在前一段后面
        if (op.type === "insert" && step > 0) op.after = pair.source.line - 1;
      }
    }
  });
  const groups: Op[][] = [];
  const byOwner = new Map<number, Op[]>();
  let loose: Op[] | null = null;
  run.forEach((op, index) => {
    const owner = owners[index];
    if (owner < 0) {
      if (!loose) groups.push((loose = []));
      loose.push(op);
      return;
    }
    loose = null;
    let group = byOwner.get(owner);
    if (!group) {
      group = [];
      byOwner.set(owner, group);
      groups.push(group);
    }
    group.push(op);
  });
  return groups;
}

function atomCount(text: string): number {
  return text.split(INLINE_ATOM).length - 1;
}

function toHunk(group: readonly Op[], id: string): RewriteHunk | null {
  const hunk: RewriteHunk = { id, line: 0, before: "", after: "", risky: false, replace: [], remove: [], insert: [] };
  const before: string[] = [];
  const after: string[] = [];
  for (const op of group) {
    if (op.type === "keep") continue;
    if (op.type === "insert") {
      hunk.insert.push({ after: op.after, text: op.target.text });
      hunk.line = hunk.line || Math.max(1, op.after);
    } else {
      before.push(op.source.text);
      hunk.line = before.length === 1 ? op.source.line : hunk.line;
      if (op.type === "remove") hunk.remove.push(op.source.line);
      else hunk.replace.push({ line: op.source.line, text: op.target.text });
    }
    if (op.type !== "remove") after.push(op.target.text);
  }
  hunk.before = before.join("\n");
  hunk.after = after.join("\n");
  // 图片、公式在正文里只是占位符，模型抄丢了就放弃这一处，不能把它们一起删掉
  return atomCount(hunk.before) === atomCount(hunk.after) ? hunk : null;
}

export interface RewriteResult {
  hunks: RewriteHunk[];
  /** 返回的字数明显少于原文，可能被截断 */
  incomplete: boolean;
}

const INCOMPLETE_RATIO = 0.6;
const SENTENCE_END = /[。！？!?….”"」』）)—～~]$/;
/** 章末连着少了这么多段，多半是没输出完，而不是在删升华 */
const TRAILING_REMOVALS = 3;

export function buildRewrite(lines: readonly NovelLine[], range: LineRange, output: string): RewriteResult {
  const source: SourceParagraph[] = [];
  for (let line = range.startLine; line <= range.endLine; line += 1) {
    const { text, kind } = lines[line - 1];
    if (text.trim()) source.push({ ...toParagraph(text.trim()), line, fixed: kind !== "prose" });
  }
  const target = cleanModelText(output).split("\n").map((text) => text.trim()).filter(Boolean).map(toParagraph);
  if (source.length === 0 || target.length === 0) return { hunks: [], incomplete: true };

  const words = (items: readonly Paragraph[]) => items.reduce((sum, item) => sum + countWords(item.text), 0);
  const ops = align(source, target);
  let trailing = 0;
  while (trailing < ops.length && ops[ops.length - 1 - trailing].type === "remove") trailing += 1;
  const lastTarget = target[target.length - 1];
  // 只改一段时删掉一半很正常，停在半句话上才像是被截断
  const incomplete = words(target) < words(source) * INCOMPLETE_RATIO
    && (source.length > 1 || !SENTENCE_END.test(lastTarget.text));
  const cutOff = incomplete || trailing >= TRAILING_REMOVALS;
  const tailOps = cutOff ? ops.slice(ops.length - trailing) : [];

  const hunks: RewriteHunk[] = [];
  let run: Op[] = [];
  const flush = () => {
    groupOps(run).forEach((group) => {
      const hunk = toHunk(group, `${range.startLine}-${hunks.length}`);
      if (!hunk) return;
      const onlyRemoves = hunk.replace.length === 0 && hunk.insert.length === 0;
      // 清洗只做减法，凭空多出来的段落不默认收；输出被截断时，末尾缺的段落和最后那半段都不可信
      hunk.risky = !hunk.before
        || (incomplete && onlyRemoves)
        || group.some((op) => tailOps.indexOf(op) >= 0)
        || (cutOff && group.some((op) => (op.type === "pair" || op.type === "insert") && op.target === lastTarget));
      hunks.push(hunk);
    });
    run = [];
  };
  for (const op of ops) {
    if (op.type === "keep") flush();
    else run.push(op);
  }
  flush();
  return { hunks, incomplete: cutOff };
}

/**
 * 等待生成期间正文可能又改过：改动块跟着前后未动的行平移到新行号，落在已改动区域里的作废。
 * 返回的改动块以 current 为准。
 */
export function rebaseHunks(
  basis: readonly NovelLine[],
  current: readonly NovelLine[],
  hunks: readonly RewriteHunk[],
): { hunks: RewriteHunk[]; dropped: number } {
  const same = (left: number, right: number) => basis[left].text === current[right].text;
  const shared = Math.min(basis.length, current.length);
  let head = 0;
  while (head < shared && same(head, head)) head += 1;
  if (head === basis.length && head === current.length) return { hunks: hunks.slice(), dropped: 0 };
  let tail = 0;
  while (tail < shared - head && same(basis.length - 1 - tail, current.length - 1 - tail)) tail += 1;

  const shift = current.length - basis.length;
  const move = (line: number): number | null => {
    if (line <= head) return line;
    return line > basis.length - tail ? line + shift : null;
  };
  const moved: RewriteHunk[] = [];
  for (const hunk of hunks) {
    const lines = hunk.replace.map((item) => item.line).concat(hunk.remove, hunk.insert.map((item) => item.after));
    if (lines.some((line) => move(line) === null)) continue;
    const to = (line: number) => move(line) as number;
    moved.push({
      ...hunk,
      line: move(hunk.line) ?? to(lines[0]),
      replace: hunk.replace.map((item) => ({ ...item, line: to(item.line) })),
      remove: hunk.remove.map(to),
      insert: hunk.insert.map((item) => ({ ...item, after: to(item.after) })),
    });
  }
  return { hunks: moved, dropped: hunks.length - moved.length };
}

/* ------------------------------------------------------------------ 写入 */

/** 多数相邻段落之间有空行时，新增段落也要带空行，Markdown 才不会粘成一段 */
function usesBlankSeparators(lines: readonly NovelLine[]): boolean {
  let separated = 0;
  let adjacent = 0;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].kind !== "prose") continue;
    if (lines[index - 1].kind === "prose") adjacent += 1;
    else if (lines[index - 1].kind === "blank") separated += 1;
  }
  return separated > adjacent;
}

interface EditRegion {
  /** 覆盖的原文行 [start, stop)，纯插入时为空区间 */
  start: number;
  stop: number;
  texts: string[];
}

/** 合并中间只隔着空行的改动，使任意两处之间都留有一行未动的正文，互不干扰。 */
function collectRegions(lines: readonly NovelLine[], hunks: readonly RewriteHunk[]): EditRegion[] {
  const removed = new Set<number>();
  const inserted = new Map<number, string[]>();
  hunks.forEach((hunk) => {
    hunk.remove.forEach((line) => removed.add(line));
    hunk.insert.forEach(({ after, text }) => inserted.set(after, (inserted.get(after) || []).concat(text)));
  });
  const regions: EditRegion[] = [];
  let open: EditRegion | null = null;
  const extend = (line: number): EditRegion => {
    if (!open) regions.push((open = { start: line, stop: line, texts: [] }));
    open.stop = Math.max(open.stop, line);
    return open;
  };
  for (let line = 0; line <= lines.length; line += 1) {
    if (line > 0) {
      if (removed.has(line)) extend(line).stop = line + 1;
      else if (lines[line - 1].kind !== "blank") open = null;
    }
    const texts = inserted.get(line);
    if (texts) extend(line + 1).texts.push(...texts);
  }
  return regions;
}

/** 把勾选的改动块换算成行编辑；所有改动在一次事务里写入。 */
export function rewriteToEdits(lines: readonly NovelLine[], hunks: readonly RewriteHunk[]): EditorLineEdit[] {
  const edits: EditorLineEdit[] = [];
  for (const hunk of hunks) {
    for (const { line, text } of hunk.replace) {
      const original = lines[line - 1].text;
      // 首行缩进和 Markdown 行尾的换行空格都照旧
      const lead = original.slice(0, original.length - original.replace(/^\s+/, "").length);
      const tail = original.slice(original.replace(/\s+$/, "").length);
      const change = changedMiddle(original, lead + text + tail);
      edits.push({ type: "text", line, column: change.start + 1, expected: change.removed, replacement: change.inserted });
    }
  }

  const separated = usesBlankSeparators(lines);
  const exists = (line: number) => line >= 1 && line <= lines.length;
  const isBlank = (line: number) => exists(line) && lines[line - 1].kind === "blank";
  for (const region of collectRegions(lines, hunks)) {
    let { start, stop } = region;
    const insert: string[] = [];
    if (region.texts.length > 0) {
      if (separated && exists(start - 1) && !isBlank(start - 1)) insert.push("");
      region.texts.forEach((text, index) => {
        if (separated && index > 0) insert.push("");
        insert.push(text);
      });
      if (separated && exists(stop) && !isBlank(stop)) insert.push("");
    } else if (isBlank(start - 1) && (isBlank(stop) || !exists(stop))) {
      // 整段删掉后会留下两个连续空行，顺手带走一个
      start -= 1;
    } else if (!exists(start - 1) && isBlank(stop)) {
      stop += 1;
    }
    edits.push({
      type: "lines",
      startLine: start,
      expected: lines.slice(start - 1, stop - 1).map((line) => line.text),
      insert,
    });
  }
  return edits;
}

/** 在行模型上预演写入结果，用来在确认前估算清洗后的评分。 */
export function previewEdits(lines: readonly NovelLine[], edits: readonly EditorLineEdit[]): NovelLine[] {
  const ordered = checkLineEdits(lines.map((line) => line.text), edits) || [];
  const next = lines.slice();
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const edit = ordered[index];
    if (edit.type === "text") {
      const { text, kind } = next[edit.line - 1];
      const start = edit.column - 1;
      next[edit.line - 1] = {
        text: text.slice(0, start) + edit.replacement + text.slice(start + edit.expected.length),
        kind,
      };
    } else {
      const added = edit.insert.map((text): NovelLine => ({ text, kind: text.trim() ? "prose" : "blank" }));
      next.splice(edit.startLine - 1, edit.expected.length, ...added);
    }
  }
  return next;
}

/* ------------------------------------------------------------------ 展示 */

const LINE_BREAK = String.fromCharCode(0xe000);

/** 逐字对比一小段改动：让通用 Diff 把每个字当成一行；太短的巧合相同不算相同，免得满屏碎片。 */
function diffByCharacter(removed: string, added: string): InlineDiffSegment[] {
  const spread = (text: string) => Array.from(text.split("\n").join(LINE_BREAK)).join("\n");
  const result: InlineDiffSegment[] = [];
  let del = "";
  let add = "";
  const flush = () => {
    if (del) result.push({ type: "del", text: del });
    if (add) result.push({ type: "add", text: add });
    del = "";
    add = "";
  };
  for (const segment of computeInlineDiffSegments(spread(removed), spread(added))) {
    const text = segment.text.split("\n").join("").split(LINE_BREAK).join("\n");
    if (segment.type === "equal" && text.length > 1) {
      flush();
      result.push({ type: "equal", text });
      continue;
    }
    if (segment.type !== "add") del += text;
    if (segment.type !== "del") add += text;
  }
  flush();
  return result;
}

/** 在通用红绿 Diff 的基础上，把相邻的一删一增再收窄到真正变化的几个字。 */
export function rewriteDiffSegments(before: string, after: string): InlineDiffSegment[] {
  const segments = computeInlineDiffSegments(before, after);
  const result: InlineDiffSegment[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const next = segments[index + 1];
    if (!next || segment.type === "equal" || next.type === "equal" || segment.type === next.type) {
      result.push(segment);
      continue;
    }
    const removed = segment.type === "del" ? segment.text : next.text;
    const added = segment.type === "del" ? next.text : segment.text;
    const change = changedMiddle(removed, added);
    const lead = removed.slice(0, change.start);
    const tail = removed.slice(change.start + change.removed.length);
    if (lead) result.push({ type: "equal", text: lead });
    result.push(...diffByCharacter(change.removed, change.inserted));
    if (tail) result.push({ type: "equal", text: tail });
    index += 1;
  }
  return result;
}
