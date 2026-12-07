import { generateHTML } from "@tiptap/core";
import {
  getTiptapExtensions,
  markdownToPlainText,
  markdownToTiptapJSON,
  normalizeToMarkdown,
  detectFormat,
} from "@/lib/contentFormat";
import { assertEncryptedBlocksPreserved } from "./encryptedNotes/blockDocument";

/** `html` 为纯展示格式：只读预览，编辑前须转回富文本。 */
export type NoteFormatConversionTarget = "markdown" | "tiptap-json" | "html";

export const REQUEST_NOTE_FORMAT_CONVERSION_EVENT =
  "nowen:request-note-format-conversion";

export interface NoteFormatConversionRequest {
  noteId: string;
  targetFormat: NoteFormatConversionTarget;
}

const GENERATED_BLOCK_MARKER_RE =
  /[ \t]*(?:\^blk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{8,12}[ \t]*)+$/gim;

function stripFrontMatter(markdown: string): string {
  const lines = markdown.split("\n");
  if (lines[0]?.trim() === "---") {
    const closing = lines.slice(1, 80).findIndex((line) => line.trim() === "---");
    if (closing >= 0) return lines.slice(closing + 2).join("\n").replace(/^\n+/, "");
  }

  // 修复旧转换器把 YAML 头部错误转成“分隔线 + 单段文本”的历史结果。
  if (/^(?:\*\s*){3}$/.test(lines[0]?.trim() || "")) {
    const metadataIndex = lines.findIndex((line, index) => index > 0 && line.trim());
    const metadata = metadataIndex >= 0 ? lines[metadataIndex].trim() : "";
    if (/\btitle:\s*/i.test(metadata) && /\bcreated:\s*/i.test(metadata) && /\bupdated:\s*/i.test(metadata)) {
      return lines.slice(metadataIndex + 1).join("\n").replace(/^\n+/, "");
    }
  }

  return markdown;
}

function repairLegacyUnbalancedFence(markdown: string, removedMarkerCount: number): string {
  if (removedMarkerCount === 0) return markdown;
  const lines = markdown.split("\n");
  const fences = lines
    .map((line, index) => ({ index, match: line.match(/^[ \t]{0,3}(`{3,}|~{3,})(?:[ \t]*|[^`~].*)$/) }))
    .filter((entry) => entry.match) as Array<{ index: number; match: RegExpMatchArray }>;
  if (fences.length % 2 === 0 || fences.length === 0) return markdown;

  // 旧版富文本转回 Markdown 时会漏掉首个代码块的开始围栏，只留下结束围栏。
  // 仅在存在系统块标识且围栏数量为奇数时修复，避免改写用户主动输入的未闭合代码块。
  const firstFence = fences[0];
  let insertAt = firstFence.index;
  while (insertAt > 0 && lines[insertAt - 1].trim()) insertAt--;
  lines.splice(insertAt, 0, firstFence.match[1]);
  return lines.join("\n");
}

/** 转换时只保留用户内容，内部块标识由后端按内容重新复用或生成。 */
export function prepareMarkdownForFormatConversion(markdown: string): string {
  const normalized = (markdown || "").replace(/\r\n?/g, "\n");
  const removedMarkerCount = normalized.match(GENERATED_BLOCK_MARKER_RE)?.length || 0;
  GENERATED_BLOCK_MARKER_RE.lastIndex = 0;
  const withoutMarkers = normalized
    .replace(GENERATED_BLOCK_MARKER_RE, "")
    .replace(/[ \t]+$/gm, "");
  GENERATED_BLOCK_MARKER_RE.lastIndex = 0;
  return stripFrontMatter(
    repairLegacyUnbalancedFence(withoutMarkers, removedMarkerCount),
  ).trim();
}

export function getNoteFormatConversionTarget(
  contentFormat: string | null | undefined,
): NoteFormatConversionTarget {
  return contentFormat === "markdown" ? "tiptap-json" : "markdown";
}

export function convertNoteContent(
  content: string,
  contentText: string,
  targetFormat: NoteFormatConversionTarget,
  title = "",
) {
  const markdown = prepareMarkdownForFormatConversion(
    normalizeToMarkdown(content || "", contentText || ""),
  );
  const plainText = markdownToPlainText(markdown) || contentText || "";

  if (targetFormat === "markdown") {
    assertEncryptedBlocksPreserved(content, detectFormat(content) === "md" ? "markdown" : detectFormat(content), markdown, "markdown");
    return {
      content: markdown,
      contentText: plainText,
      contentFormat: "markdown" as const,
    };
  }

  if (targetFormat === "html") {
    // 富文本直接按编辑器 schema 生成 HTML，保留块 ID、任务列表、表格与附件图片；Markdown 先转成富文本文档。
    const sourceFormat = detectFormat(content) === "md" ? "markdown" : detectFormat(content);
    const doc = sourceFormat === "tiptap-json" ? JSON.parse(content) : markdownToTiptapJSON(markdown);
    const html = wrapNoteHtmlDocument(generateHTML(doc, getTiptapExtensions()), title);
    // HTML 存不下加密块：含加密块时这里抛 EncryptedContentError，拒绝转换。
    assertEncryptedBlocksPreserved(content, sourceFormat, html, "html");
    return {
      content: html,
      contentText: plainText,
      contentFormat: "html" as const,
    };
  }

  const converted = JSON.stringify(markdownToTiptapJSON(markdown));
  assertEncryptedBlocksPreserved(content, detectFormat(content) === "md" ? "markdown" : detectFormat(content), converted, "tiptap-json");
  return {
    content: converted,
    contentText: plainText,
    contentFormat: "tiptap-json" as const,
  };
}

const NOTE_HTML_STYLE = [
  "body{max-width:820px;margin:0 auto;padding:24px 20px;font:16px/1.7 -apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif;color:#1f2328;overflow-wrap:break-word}",
  "img,video{max-width:100%;height:auto}",
  "table{border-collapse:collapse;margin:1em 0}th,td{border:1px solid #d0d7de;padding:6px 12px;vertical-align:top}th{background:#f6f8fa}",
  "pre{background:#f6f8fa;padding:12px 16px;border-radius:6px;overflow:auto}code{font-family:SFMono-Regular,Consolas,\"Liberation Mono\",Menlo,monospace;font-size:.9em}",
  "blockquote{margin:1em 0;padding:0 1em;color:#57606a;border-left:4px solid #d0d7de}",
  "ul[data-type=taskList]{list-style:none;padding-left:0}ul[data-type=taskList] li{display:flex;gap:.5em}",
].join("");

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => (
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&quot;"
  ));
}

/** 把编辑器导出的正文片段包成带 UTF-8 声明、标题和基础样式的完整 HTML 文档。 */
export function wrapNoteHtmlDocument(bodyHtml: string, title: string): string {
  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    "<meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
    `<title>${escapeHtml(title)}</title>`,
    `<style>${NOTE_HTML_STYLE}</style>`,
    "</head>",
    "<body>",
    bodyHtml,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export function requestActiveNoteFormatConversion(
  detail: NoteFormatConversionRequest,
) {
  window.dispatchEvent(new CustomEvent(REQUEST_NOTE_FORMAT_CONVERSION_EVENT, { detail }));
}
