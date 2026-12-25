import { stripAiProvenanceComments } from "@/lib/aiContentProvenance";
export type InternalMarkdownMarkerKind = "inline" | "line";

export interface InternalMarkdownMarkerRange {
  from: number;
  to: number;
  kind: InternalMarkdownMarkerKind;
  blockId: string;
}

// 系统生成的块 ID 偶尔会在隐藏标记边界被误删尾部字符；仍按内部标记处理，
// 但保留严格的 UUID 结构，避免隐藏用户主动输入的 ^blk_example_text。
const GENERATED_BLOCK_ID = String.raw`blk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{8,12}`;
// v1.4.5 及更早版本、部分 Markdown 导入器使用过无下划线的 32 位块 ID。
const LEGACY_COMPACT_BLOCK_ID = String.raw`blk[0-9a-f]{32}`;
const INTERNAL_BLOCK_ID = String.raw`(?:${GENERATED_BLOCK_ID}|${LEGACY_COMPACT_BLOCK_ID})`;
const INLINE_MARKER_RE = new RegExp(String.raw`[ \t]*\^(${INTERNAL_BLOCK_ID})[ \t]*$`, "i");
const LINE_MARKER_RE = new RegExp(String.raw`^[ \t]*\^(${INTERNAL_BLOCK_ID})[ \t]*$`, "i");
const LEGACY_PREFIX_MARKER_RE = new RegExp(String.raw`^[ \t]*\^(${LEGACY_COMPACT_BLOCK_ID})[ \t]+`, "i");
const PASTED_MARKER_RE = new RegExp(
  String.raw`(^|[ \t]+)\^(${INTERNAL_BLOCK_ID})($|[ \t]+)`,
  "ig",
);
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const CONTAINER_FENCE_RE = /^((?:[ \t]*>)*[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*)(`{3,}(?=[^`]*$)|~{3,})/;

const indentWidth = (text: string) => text.match(/^[ \t]*/)![0].replace(/\t/g, "    ").length;

/**
 * 从第一行开始逐行传入，说明这一行和代码块的关系；普通的行返回 null。
 * `container`：列表项或引用的第一行直接就是代码块开头（- ```js）。旧版服务器会在这种代码里加编号，仍要认出来。
 */
function createFenceReader(): (line: string) => "open" | "code" | "close" | "container" | null {
  let closes: RegExp | null = null;
  let contains: ((line: string) => boolean) | null = null;
  return (line) => {
    if (contains) {
      if (contains(line)) {
        if (closes?.test(line)) contains = closes = null;
        return "container";
      }
      contains = closes = null;
    }
    if (closes) {
      if (!closes.test(line)) return "code";
      closes = null;
      return "close";
    }
    const container = line.match(CONTAINER_FENCE_RE);
    if (container?.[1].trim()) {
      const [, prefix, fence] = container;
      closes = new RegExp(`^[ \\t>]*${fence[0]}{${fence.length},}[ \\t]*$`);
      contains = (text) => (prefix.includes(">") ? /^[ \t]*>/.test(text) : !text.trim() || indentWidth(text) >= prefix.length);
      return "container";
    }
    const fence = line.match(FENCE_OPEN_RE)?.[1];
    if (!fence) return null;
    closes = new RegExp(`^[ \\t]{0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
    return "open";
  };
}

/**
 * Locate Nowen's reserved Markdown block markers while respecting fenced code blocks.
 * The returned offsets refer to the original internal Markdown string.
 */
export function findInternalMarkdownMarkerRanges(markdown: string): InternalMarkdownMarkerRange[] {
  if (!markdown || !markdown.includes("^blk")) return [];
  const ranges: InternalMarkdownMarkerRange[] = [];
  let offset = 0;
  const readFence = createFenceReader();

  while (offset <= markdown.length) {
    const newline = markdown.indexOf("\n", offset);
    const lineEnd = newline < 0 ? markdown.length : newline;
    const lineEndWithNewline = newline < 0 ? markdown.length : newline + 1;
    const line = markdown.slice(offset, lineEnd);
    const fence = readFence(line);

    if (!fence || fence === "container") {
      const standalone = line.match(LINE_MARKER_RE);
      if (standalone) {
        ranges.push({
          from: offset,
          to: lineEndWithNewline,
          kind: "line",
          blockId: standalone[1],
        });
      } else {
        const inline = line.match(INLINE_MARKER_RE);
        if (inline && inline.index != null) {
          ranges.push({
            from: offset + inline.index,
            to: lineEnd,
            kind: "inline",
            blockId: inline[1],
          });
        } else {
          const legacyPrefix = line.match(LEGACY_PREFIX_MARKER_RE);
          if (legacyPrefix) {
            ranges.push({
              from: offset,
              to: offset + legacyPrefix[0].length,
              kind: "inline",
              blockId: legacyPrefix[1],
            });
          }
        }
      }
    }

    if (newline < 0) break;
    offset = lineEndWithNewline;
  }

  return ranges;
}

/**
 * 去掉隐藏的块编号，其余一个字符不差：服务器补编号时行内加的是一个空格，独占一行时加的是前面那个换行。
 * 只用来比较两份正文；给用户看的用 `projectMarkdownForUser`。
 */
export function withoutInternalMarkdownMarkers(markdown: string): string {
  let text = "";
  let copied = 0;
  for (const { from, to, kind } of findInternalMarkdownMarkerRanges(markdown)) {
    const start = kind === "line" ? Math.max(0, from - 1) : Math.max(from, markdown.indexOf("^", from) - 1);
    if (start > copied) text += markdown.slice(copied, start);
    copied = kind === "line" && from > 0 && markdown[to - 1] === "\n" ? to - 1 : to;
  }
  return copied ? text + markdown.slice(copied) : markdown;
}

/** Project internal Markdown into user-visible Markdown without changing persisted block identity. */
export function projectMarkdownForUser(markdown: string): string {
  const ranges = findInternalMarkdownMarkerRanges(markdown);
  if (ranges.length === 0) return stripAiProvenanceComments(markdown);
  let output = markdown;
  for (const range of [...ranges].sort((a, b) => b.from - a.from)) {
    output = output.slice(0, range.from) + output.slice(range.to);
  }
  return stripAiProvenanceComments(output);
}

/**
 * CodeMirror may map a cursor to the far side of a newly inserted hidden marker.
 * Keep continued text input inside the user-visible block, while allowing Enter
 * to create a new block after the marker.
 */
export function resolveInternalMarkdownTypingPosition(
  markdown: string,
  from: number,
  to: number,
  text: string,
): number | null {
  if (from !== to || !text || /[\r\n]/.test(text)) return null;
  const marker = findInternalMarkdownMarkerRanges(markdown)
    .find((range) => range.kind === "inline" && range.to === from);
  return marker?.from ?? null;
}

export interface InternalMarkerSyncSelectionInput {
  currentMarkdown: string;
  nextMarkdown: string;
  from: number;
  currentTo: number;
  nextTo: number;
  anchor: number;
  head: number;
}

/** Keep a collapsed cursor before a marker-only insertion from server normalization. */
export function resolveInternalMarkerSyncSelection(
  input: InternalMarkerSyncSelectionInput,
): { anchor: number; head: number } | null {
  if (
    input.currentTo !== input.from
    || input.anchor !== input.from
    || input.head !== input.from
  ) {
    return null;
  }

  const inserted = input.nextMarkdown.slice(input.from, input.nextTo);
  if (!inserted || projectMarkdownForUser(inserted) !== "") return null;
  if (findInternalMarkdownMarkerRanges(inserted).length === 0) return null;

  return { anchor: input.from, head: input.from };
}

interface MarkdownReplacementAnchor {
  pos: number;
  separateLine: boolean;
}

function findMarkdownReplacementAnchors(markdown: string): MarkdownReplacementAnchor[] {
  const anchors: MarkdownReplacementAnchor[] = [];
  let offset = 0;
  const readFence = createFenceReader();

  while (offset <= markdown.length) {
    const newline = markdown.indexOf("\n", offset);
    const lineEnd = newline < 0 ? markdown.length : newline;
    const rawLine = markdown.slice(offset, lineEnd);
    const line = rawLine.replace(/\r$/, "");
    const contentEnd = rawLine.endsWith("\r") ? lineEnd - 1 : lineEnd;
    const fence = readFence(line);

    if (fence === "close") anchors.push({ pos: contentEnd, separateLine: true });
    else if (!fence && line.trim()) anchors.push({ pos: contentEnd, separateLine: false });

    if (newline < 0) break;
    offset = newline + 1;
  }
  return anchors;
}

/**
 * Put the original internal block identity back after AI rewrites user-visible
 * Markdown. Markers never leave the client, but replacing a selection still
 * keeps its existing block references stable.
 */
export function restoreInternalMarkdownMarkers(
  originalMarkdown: string,
  replacementMarkdown: string,
): string {
  const markers = findInternalMarkdownMarkerRanges(originalMarkdown);
  const visibleReplacement = projectMarkdownForUser(replacementMarkdown);
  if (markers.length === 0) return visibleReplacement;

  const anchors = findMarkdownReplacementAnchors(visibleReplacement);
  if (anchors.length === 0) {
    // 整段都是代码（没写完的，或列表项里的）时没有能放编号的地方
    return visibleReplacement.trim() ? visibleReplacement : markers.map((marker) => `^${marker.blockId}`).join("\n");
  }

  const attachedCount = Math.min(markers.length, anchors.length);
  let restored = visibleReplacement;
  for (let index = attachedCount - 1; index >= 0; index -= 1) {
    const marker = markers[index];
    const anchorIndex = attachedCount === 1
      ? anchors.length - 1
      : Math.round(index * (anchors.length - 1) / (attachedCount - 1));
    const anchor = anchors[anchorIndex];
    const insertion = marker.kind === "line" || anchor.separateLine
      ? `\n^${marker.blockId}`
      : ` ^${marker.blockId}`;
    restored = restored.slice(0, anchor.pos) + insertion + restored.slice(anchor.pos);
  }

  if (markers.length > attachedCount) {
    const remaining = markers
      .slice(attachedCount)
      .map((marker) => `^${marker.blockId}`)
      .join("\n\n");
    const separator = restored.endsWith("\n\n") ? "" : restored.endsWith("\n") ? "\n" : "\n\n";
    restored = `${restored}${separator}${remaining}`;
  }

  return restored;
}

/**
 * Remove reserved block identity from pasted text, including markers that were
 * moved into the middle of a line by a previous paste. Fenced code is preserved
 * verbatim so documentation and code samples can still contain marker-like text.
 */
export function sanitizeMarkdownClipboardText(markdown: string): string {
  if (!markdown || !markdown.includes("^blk")) return markdown;
  const lines = markdown.split("\n");
  const readFence = createFenceReader();

  return lines.map((line) => {
    const fence = readFence(line);
    if (fence && fence !== "container") return line;

    PASTED_MARKER_RE.lastIndex = 0;
    return line.replace(PASTED_MARKER_RE, (_match, left: string, _blockId: string, right: string) =>
      left && right ? " " : "",
    );
  }).join("\n");
}
