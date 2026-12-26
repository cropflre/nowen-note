import type { DiagramAttachment, MindMapNode, MindMapTextMark } from "@/types";
import { addNodeAttachment, resolveNodeAttachments } from "./attachments";

export const isNodeImage = (file: { mimeType: string }) => /^image\/(png|jpeg|webp|gif|avif|bmp)$/i.test(file.mimeType);
export function nodePicture(raw: unknown) {
  return resolveNodeAttachments(raw).find(file => file.previewWidth && isNodeImage(file));
}

export function pictureSize(raw: unknown) {
  const picture = nodePicture(raw);
  if (!picture?.previewWidth || picture.previewHidden) return undefined;
  return { width: picture.previewWidth, height: Math.round(picture.previewWidth * 0.7) };
}

/** 换图只改变展示位置，不会丢失备注和原附件。 */
export function pinPicture(raw: DiagramAttachment[] | undefined, file: DiagramAttachment) {
  const width = nodePicture(raw)?.previewWidth ?? 200;
  const list = addNodeAttachment(raw, file);
  return list?.map(item => {
    if (item?.id === file.id) return { ...item, previewWidth: width, previewHidden: false };
    if (item?.previewWidth) return { ...item, previewWidth: undefined, previewHidden: undefined };
    return item;
  }) ?? null;
}

export type MarkStyle = Omit<MindMapTextMark, "start" | "end">;
type Range = Pick<MindMapTextMark, "start" | "end">;
const flags = ["bold", "italic", "strike", "highlight"] as const;
export function readMarks(raw: unknown, length: number): MindMapTextMark[] {
  if (!Array.isArray(raw)) return [];
  const marks: MindMapTextMark[] = [];
  let previous = 0;
  for (const item of raw) {
    if (!Number.isInteger(item?.start) || !Number.isInteger(item.end) || item.start < previous || item.end <= item.start || item.start >= length) continue;
    const mark: MindMapTextMark = { start: item.start, end: Math.min(length, item.end) };
    for (const flag of flags) if (item[flag] === true) mark[flag] = true;
    if (typeof item.color === "string" && /^#[0-9a-f]{6}$/i.test(item.color)) mark.color = item.color;
    marks.push(mark);
    previous = mark.end;
  }
  return marks;
}

/** 下标与 input.selectionStart 同为 UTF-16。纯文本仍供查找、任务转换和旧客户端使用。 */
export function textRuns(text: string, raw: unknown, split?: Range) {
  const marks = readMarks(raw, text.length);
  const bounds = new Set([0, text.length]);
  for (const mark of marks) { bounds.add(mark.start); bounds.add(mark.end); }
  if (split) { bounds.add(split.start); bounds.add(split.end); }
  const points = [...bounds].sort((a, b) => a - b);
  let index = 0;
  return points.slice(1).map((end, i) => {
    const start = points[i];
    while (marks[index]?.end <= start) index++;
    const mark = marks[index]?.start <= start ? marks[index] : undefined;
    return { ...mark, start, end, text: text.slice(start, end) };
  });
}

export function applyMark(node: MindMapNode, range: Range, key: keyof MarkStyle | "clear", color?: string) {
  const runs = textRuns(node.text, node.textMarks, range);
  const selected = (run: Range) => run.start >= range.start && run.end <= range.end;
  const unset = key !== "clear" && runs.filter(selected).every(run => run[key] === (key === "color" ? color : true));
  const result: MindMapTextMark[] = [];
  for (const piece of runs) {
    const run: MindMapTextMark & { text?: string } = { ...piece };
    delete run.text;
    if (selected(run)) {
      if (key === "clear") continue;
      if (unset) delete run[key];
      else if (key === "color") run.color = color;
      else run[key] = true;
    }
    if (!run.color && !flags.some(flag => run[flag])) continue;
    const prev = result[result.length - 1];
    if (prev && prev.end === run.start && prev.color === run.color && flags.every(flag => prev[flag] === run[flag])) prev.end = run.end;
    else result.push(run);
  }
  return result.length ? result : undefined;
}

export function rebaseMarks(node: MindMapNode, next: string) {
  if (!node.textMarks || node.text === next) return node.textMarks;
  const old = node.text;
  let left = 0, right = old.length, tail = next.length;
  while (left < old.length && old[left] === next[left]) left++;
  while (right > left && tail > left && old[right - 1] === next[tail - 1]) { right--; tail--; }
  const delta = tail - right;
  return readMarks(node.textMarks, old.length).flatMap(mark => {
    const start = mark.start < left ? mark.start : mark.start >= right ? mark.start + delta : tail;
    const end = mark.end <= left ? mark.end : mark.end > right ? mark.end + delta : left;
    return start < end ? [{ ...mark, start, end }] : [];
  });
}
