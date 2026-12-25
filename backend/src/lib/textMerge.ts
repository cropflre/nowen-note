/** 把一段文字改成另一段所需的一处替换。 */
export interface TextEdit {
  index: number;
  remove: number;
  insert: string;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * from → to 的最小一处替换；相同时返回 null。
 * 不会从 emoji 这类由两个字符拼成的字中间下刀：Yjs 会把切开的半个字换成乱码。
 */
export function editBetween(from: string, to: string): TextEdit | null {
  if (from === to) return null;
  const shared = Math.min(from.length, to.length);
  let start = 0;
  while (start < shared && from.charCodeAt(start) === to.charCodeAt(start)) start += 1;
  if (start > 0 && isHighSurrogate(from.charCodeAt(start - 1))) start -= 1;
  let end = 0;
  while (
    end < shared - start
    && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)
  ) end += 1;
  if (end > 0 && isLowSurrogate(from.charCodeAt(from.length - end))) end -= 1;
  return { index: start, remove: from.length - start - end, insert: to.slice(start, to.length - end) };
}

/**
 * ours 和 theirs 都从 base 改来，把两边的改动合在一起。
 * 改到了同一处就分不清该听谁的，返回 null，由调用方决定留哪份。
 */
export function mergeEdits(base: string, ours: string, theirs: string): string | null {
  const mine = editBetween(base, ours);
  const other = editBetween(base, theirs);
  if (!other || ours === theirs) return ours;
  if (!mine) return theirs;
  let index: number;
  if (other.index + other.remove <= mine.index) index = other.index;
  else if (mine.index + mine.remove <= other.index) index = other.index + mine.insert.length - mine.remove;
  else return null;
  return ours.slice(0, index) + other.insert + ours.slice(index + other.remove);
}
