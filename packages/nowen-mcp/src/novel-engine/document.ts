// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import type { NovelLine, NovelLineKind } from "./types.js";
import { countWords, INLINE_ATOM, maskRanges, type TextRange } from "./text-utils.js";

/** 纯文本与富文本里没有 # 标记的章节标题行 */
const CHAPTER_TITLE = /^\s*(?:第\s*[0-9０-９零〇一二两三四五六七八九十百千]+\s*[章回卷节](?:\s*$|[\s:：·、—-].*$)|(?:序章|楔子|番外|尾声|终章|引子)(?:\s*$|[\s:：·、—-].*$))/;
const SYMBOL_ONLY = /^[\s*＊=＝\-—_~～◇◆☆★·•※#＃.]+$/;
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const SETEXT_EQUALS = /^ {0,3}=+[ \t]*$/;
const SETEXT_DASHES = /^ {0,3}-+[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const SENTENCE_FINISHED = /[。！？!?…”」』"]\s*$/;
const YAML_KEY = /^[^\s:#][^:]{0,60}:(?:\s|$)/;
/** 系统写在行尾、编辑器里看不见的块编号；只认系统生成的格式，作者自己写的 ^blk_xxx 仍是正文 */
const BLOCK_ANCHOR = /[ \t]*\^(?:blk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{8,12}|blk[0-9a-f]{32})[ \t]*$/i;

export function splitLines(source: string): string[] {
  return source.split(/\r\n|\r|\n/);
}

/** 不含 Markdown 语义的一行该如何归类 */
export function classifyPlainLine(text: string): NovelLineKind {
  if (!text.trim()) return "blank";
  if (text.length <= 60 && CHAPTER_TITLE.test(text)) return "heading";
  if (SYMBOL_ONLY.test(text)) return "divider";
  return "prose";
}

/** 只有首段真的像 YAML 才算 Frontmatter（trim 会顺带去掉 BOM），避免把开头的分割线到下一条分割线之间的正文误删。 */
function frontmatterEnd(lines: readonly string[]): number {
  if (lines.length < 2 || lines[0].trim() !== "---") return -1;
  let sawKey = false;
  for (let index = 1; index < lines.length && index <= 300; index += 1) {
    const line = lines[index];
    if (/^(?:---|\.\.\.)\s*$/.test(line)) return sawKey ? index : -1;
    if (!sawKey && line.trim() && !/^\s*#/.test(line)) {
      if (!YAML_KEY.test(line)) return -1;
      sawKey = true;
    }
  }
  return -1;
}

const INLINE_NOISE = /(`+)(?:[^`]|(?!\1)`)*?\1(?!`)|!\[[^\]]*\]\([^)]*\)|\]\([^)\s]*(?:\s+"[^"]*")?\)|<\/?[a-zA-Z][^<>]*>|https?:\/\/[^\s<>()，。！？、；：“”「」『』]+/g;

function inlineNoiseRanges(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  if (!/[`<\]!]|https?:/.test(text)) return ranges;
  INLINE_NOISE.lastIndex = 0;
  let match = INLINE_NOISE.exec(text);
  while (match) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
    match = INLINE_NOISE.exec(text);
  }
  return ranges;
}

function withoutBlockAnchor(line: string): string {
  return line.indexOf("^blk") < 0 ? line : line.replace(BLOCK_ANCHOR, "");
}

/** 解析 Markdown：一行对应编辑器里的一行，行号与列号都和原文一致；行尾看不见的块编号不算正文。 */
export function parseMarkdownLines(source: string): NovelLine[] {
  const raw = splitLines(source);
  const visible = raw.map(withoutBlockAnchor);
  const result: NovelLine[] = [];
  const metaEnd = frontmatterEnd(visible);
  let fence: { char: string; length: number } | null = null;
  let inComment = false;

  for (let index = 0; index < raw.length; index += 1) {
    if (fence) {
      result.push({ text: raw[index], kind: "code" });
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(raw[index]);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }
    const text = visible[index];
    if (index <= metaEnd) {
      result.push({ text, kind: "frontmatter" });
      continue;
    }
    if (!text && raw[index]) {
      // 独占一行的块编号属于上一个代码块或公式，不能当空行随段落一起删掉
      result.push({ text, kind: "comment" });
      continue;
    }

    const comments: TextRange[] = [];
    let cursor = 0;
    if (inComment) {
      const close = text.indexOf("-->");
      if (close < 0) {
        result.push({ text, kind: text.trim() ? "comment" : "blank" });
        continue;
      }
      cursor = close + 3;
      comments.push({ start: 0, end: cursor });
      inComment = false;
    }

    if (comments.length === 0) {
      const open = FENCE_OPEN.exec(text);
      if (open && !(open[1][0] === "`" && open[2].indexOf("`") >= 0)) {
        fence = { char: open[1][0], length: open[1].length };
        result.push({ text, kind: "code" });
        continue;
      }
    }

    for (let start = text.indexOf("<!--", cursor); start >= 0; start = text.indexOf("<!--", cursor)) {
      const close = text.indexOf("-->", start + 4);
      const end = close < 0 ? text.length : close + 3;
      comments.push({ start, end });
      cursor = end;
      if (close < 0) {
        inComment = true;
        break;
      }
    }

    const withoutComments = maskRanges(text, comments);
    if (comments.length > 0 && !withoutComments.trim()) {
      result.push({ text, kind: "comment" });
      continue;
    }
    if (ATX_HEADING.test(withoutComments)) {
      result.push({ text, kind: "heading" });
      continue;
    }

    const previous = result[result.length - 1];
    if (previous && previous.kind === "prose") {
      // 一行字下面紧跟 ---：有句末标点的多半是正文加分场线，而不是标题
      if (SETEXT_EQUALS.test(text)
        || (SETEXT_DASHES.test(text) && !SENTENCE_FINISHED.test(previous.text))) {
        previous.kind = "heading";
        result.push({ text, kind: "heading" });
        continue;
      }
    }

    const kind = classifyPlainLine(withoutComments);
    if (kind !== "prose") {
      result.push({ text, kind });
      continue;
    }
    const masked = maskRanges(withoutComments, inlineNoiseRanges(withoutComments));
    if (masked === text) result.push({ text, kind });
    else if (countWords(masked) === 0 && !/[“”「」『』"]/.test(masked)) result.push({ text, kind: "comment" });
    else result.push({ text, kind, masked });
  }
  return result;
}

export function parsePlainTextLines(source: string): NovelLine[] {
  return splitLines(source).map((text) => ({ text, kind: classifyPlainLine(text) }));
}

/* ------------------------------------------------------------------ 富文本 */

interface RichNode {
  type?: unknown;
  text?: unknown;
  content?: unknown;
}

const TEXT_BLOCK_KINDS: Record<string, "heading" | "code" | "auto"> = {
  paragraph: "auto",
  detailsSummary: "auto",
  heading: "heading",
  codeBlock: "code",
};

/** 这个节点是否按文本块分行；编辑器侧遍历文档时也用它，保证两边行号一致。 */
export function isRichTextBlock(type: string, hasInlineText: boolean): boolean {
  return hasInlineText || type in TEXT_BLOCK_KINDS;
}

/** 一个富文本文本块在行模型里的基础分类 */
export function richTextLineKind(blockType: string, text: string): NovelLineKind {
  const base = TEXT_BLOCK_KINDS[blockType] || "auto";
  if (base === "code") return "code";
  if (!text.trim()) return "blank";
  return base === "heading" ? "heading" : classifyPlainLine(text);
}

function richChildren(node: RichNode): RichNode[] {
  return Array.isArray(node.content)
    ? node.content.filter((child): child is RichNode => Boolean(child) && typeof child === "object")
    : [];
}

/**
 * 解析 Tiptap 文档：每个文本块为一行，块内硬换行（以及代码块里的换行）再拆成多行，
 * 水平分割线单独占一行。
 */
export function parseRichTextLines(doc: unknown): NovelLine[] {
  const lines: NovelLine[] = [];
  const visit = (node: RichNode) => {
    const type = typeof node.type === "string" ? node.type : "";
    if (type === "horizontalRule") {
      lines.push({ text: "", kind: "divider" });
      return;
    }
    const children = richChildren(node);
    if (!isRichTextBlock(type, children.some((child) => child.type === "text" || child.type === "hardBreak"))) {
      children.forEach(visit);
      return;
    }
    let buffer = "";
    for (const child of children) {
      if (child.type === "text") buffer += typeof child.text === "string" ? child.text : "";
      else if (child.type === "hardBreak") buffer += "\n";
      else buffer += INLINE_ATOM;
    }
    for (const text of buffer.split("\n")) {
      lines.push({ text, kind: richTextLineKind(type, text) });
    }
  };
  if (doc && typeof doc === "object") visit(doc as RichNode);
  return lines;
}

/** 行号的含义：源文行，或富文本的第几个文本块 */
export type NovelLineBasis = "source" | "block";

export interface ParsedNovelNote {
  lines: NovelLine[];
  lineBasis: NovelLineBasis;
}

/** 按笔记的存储格式取出可质检的正文；演示、表格、导图等非文章格式返回 null。 */
export function parseNoteLines(note: {
  content: string;
  contentFormat: string;
  contentText?: string | null;
}): ParsedNovelNote | null {
  const fallback = (): ParsedNovelNote => ({
    lines: parsePlainTextLines(note.contentText || ""),
    lineBasis: "block",
  });
  switch (note.contentFormat) {
    case "markdown":
    case "md":
      return { lines: parseMarkdownLines(note.content), lineBasis: "source" };
    case "plaintext":
    case "text":
      return { lines: parsePlainTextLines(note.content), lineBasis: "source" };
    case "html":
      return fallback();
    case "tiptap-json":
    case "richtext":
      try {
        const lines = parseRichTextLines(JSON.parse(note.content));
        return lines.length > 0 || !(note.contentText || "").trim() ? { lines, lineBasis: "block" } : fallback();
      } catch {
        return fallback();
      }
    default:
      return null;
  }
}

/** 还原成纯文本，供 AI 动作使用 */
export function linesToText(lines: readonly NovelLine[]): string {
  return lines.map((line) => line.text).join("\n");
}
