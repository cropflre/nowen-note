import type * as Y from "yjs";
import type { MarkdownTextChange } from "@/lib/markdownYTextSync";

/** 服务端给每段补的编号，编辑器里看不见；只差编号的两行算同一行。 */
const BLOCK_MARKER = /[ \t]\^blk_[\w-]+$/;

const splitsCharacter = (text: string, at: number) => /[\uD800-\uDBFF]/.test(text[at - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[at] ?? "");

interface Range { from: number; to: number }
/** 按先后顺序接起来的一串相同的行。 */
interface LineChain { pair: [Range, Range]; before: LineChain | null }

/** 去掉两段相同的开头和结尾，不拆开一个字符。 */
function trimmed(left: string, a: Range, right: string, b: Range): [Range, Range] {
  let [aFrom, bFrom, aTo, bTo] = [a.from, b.from, a.to, b.to];
  while (aFrom < aTo && bFrom < bTo && left[aFrom] === right[bFrom]) { aFrom += 1; bFrom += 1; }
  if (aFrom > a.from && (splitsCharacter(left, aFrom) || splitsCharacter(right, bFrom))) { aFrom -= 1; bFrom -= 1; }
  while (aTo > aFrom && bTo > bFrom && left[aTo - 1] === right[bTo - 1]) { aTo -= 1; bTo -= 1; }
  if (aTo < a.to && (splitsCharacter(left, aTo) || splitsCharacter(right, bTo))) { aTo += 1; bTo += 1; }
  return [{ from: aFrom, to: aTo }, { from: bFrom, to: bTo }];
}

/** 只出现过一次的行。 */
function distinctLines(text: string, range: Range): Map<string, Range> {
  const lines = new Map<string, Range>();
  const repeated = new Set<string>();
  for (let from = range.from; from <= range.to;) {
    const end = text.indexOf("\n", from);
    const to = end < 0 || end > range.to ? range.to : end;
    const key = text.slice(from, to).replace(BLOCK_MARKER, "");
    if (lines.has(key)) repeated.add(key);
    lines.set(key, { from, to });
    from = to + 1;
  }
  for (const key of repeated) lines.delete(key);
  return lines;
}

/** 两边都有、先后顺序也一致的行，取最多的一组。 */
function matchingLines(left: string, a: Range, right: string, b: Range): [Range, Range][] {
  const others = distinctLines(right, b);
  const tails: LineChain[] = [];
  for (const [key, line] of distinctLines(left, a)) {
    const other = others.get(key);
    if (!other) continue;
    let [low, high] = [0, tails.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle].pair[1].from < other.from) low = middle + 1; else high = middle;
    }
    tails[low] = { pair: [line, other], before: low ? tails[low - 1] : null };
  }
  const pairs: [Range, Range][] = [];
  for (let last: LineChain | null = tails[tails.length - 1] ?? null; last; last = last.before) pairs.push(last.pair);
  return pairs.reverse();
}

/** 从一份正文改成另一份的各处改动，互不相连，按先后排列。 */
export function textChanges(before: string, after: string): MarkdownTextChange[] {
  const changes: MarkdownTextChange[] = [];
  const compare = (outerA: Range, outerB: Range, byLine: boolean) => {
    const [a, b] = trimmed(before, outerA, after, outerB);
    if (a.from === a.to && b.from === b.to) return;
    const pairs = byLine && a.from < a.to && b.from < b.to ? matchingLines(before, a, after, b) : [];
    if (!pairs.length) {
      changes.push({ from: a.from, to: a.to, insert: after.slice(b.from, b.to) });
      return;
    }
    let [aFrom, bFrom] = [a.from, b.from];
    for (const [line, other] of pairs) {
      compare({ from: aFrom, to: line.from }, { from: bFrom, to: other.from }, true);
      compare(line, other, false);
      [aFrom, bFrom] = [line.to, other.to];
    }
    compare({ from: aFrom, to: a.to }, { from: bFrom, to: b.to }, true);
  };
  compare({ from: 0, to: before.length }, { from: 0, to: after.length }, true);
  return changes;
}

export const changedCharacters = (before: string, after: string) => (before === after ? 0
  : textChanges(before, after).reduce((sum, change) => sum + change.to - change.from + change.insert.length, 0));

/** 按算好的各处改动改共享文档，没有差别的地方不碰。 */
export function applyTextChanges(text: Y.Text, changes: readonly MarkdownTextChange[]): void {
  text.doc!.transact(() => {
    for (const { from, to, insert } of [...changes].reverse()) {
      if (to > from) text.delete(from, to - from);
      if (insert) text.insert(from, insert);
    }
  });
}

/** 把共享文档改成这份正文。整篇删掉重写会打乱别人的光标，他们同时写下的字也会落到别处。 */
export const replaceSharedText = (text: Y.Text, next: string): void => applyTextChanges(text, textChanges(text.toString(), next));
