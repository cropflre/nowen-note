import type Database from "better-sqlite3";
import { createUserAttachmentAccessUrls } from "./attachment-signed-url.js";
import { isEncryptedBlockLanguage, isEncryptedNoteFormat } from "./encryptedNotes.js";
import type { NoteBlockIndexRow } from "./noteBlocks.js";
import { resolveFileAttachmentAccess, type FileAttachmentAccessRow } from "../services/fileAttachmentAccess.js";

export type BlockEmbedScope = "block" | "section";

export interface BlockEmbedContent {
  markdown: string;
  scope: BlockEmbedScope;
  headingLevel?: number;
  truncated?: boolean;
  isEncrypted?: boolean;
}

export interface BlockEmbedSliceResult {
  embed: BlockEmbedContent;
  accessUrls?: Record<string, string>;
}

const MAX_EMBED_CHARS = 24_000;
const ENCRYPTED_PLACEHOLDER = "> 🔒 此处包含加密内容，请前往源笔记解锁查看";
const FENCE_OPEN_RE = /^[ \t]*([`~]{3,})([^\n]*)$/;
const ATX_HEADING_RE = /^[ \t]{0,3}(#{1,6})(?:[ \t]+|$)/;
const SETEXT_H1_RE = /^[ \t]{0,3}=+[ \t]*$/;
const SETEXT_H2_RE = /^[ \t]{0,3}-+[ \t]*$/;
const TRAILING_BLOCK_ID_RE = /[ \t]*\^blk_[A-Za-z0-9_-]{6,}[ \t]*$/;
const STANDALONE_BLOCK_ID_LINE_RE = /^[ \t]*\^blk_[A-Za-z0-9_-]{6,}[ \t]*$/;
const ATTACHMENT_URL_RE = /\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

function detectMarkdownHeadingLevel(lines: string[], lineIndex: number): number | null {
  const line = lines[lineIndex];
  if (line == null) return null;
  const atx = line.match(ATX_HEADING_RE);
  if (atx) return atx[1].length;
  const next = lines[lineIndex + 1];
  if (line.trim() && next != null) {
    if (SETEXT_H1_RE.test(next)) return 1;
    if (SETEXT_H2_RE.test(next)) return 2;
  }
  return null;
}

/**
 * Strip internal `^blk_...` markers and redact any `nowen-encrypted*` fenced blocks
 * so embedded previews render cleanly and never leak encrypted payloads.
 */
function sanitizeMarkdownEmbedSlice(raw: string): {
  markdown: string;
  isFullyEncrypted: boolean;
} {
  const lines = raw.split("\n");
  const output: string[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  let inEncryptedFence = false;
  let sawEncryptedFence = false;
  let sawPlainContent = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (fenceChar) {
      const closeRe = new RegExp(`^[ \\t>]*${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        if (!inEncryptedFence) output.push(line);
        fenceChar = "";
        fenceLen = 0;
        inEncryptedFence = false;
        continue;
      }
      if (!inEncryptedFence) output.push(line);
      continue;
    }

    if (STANDALONE_BLOCK_ID_LINE_RE.test(line)) {
      continue;
    }

    const fence = line.match(FENCE_OPEN_RE);
    if (fence) {
      fenceChar = fence[1][0];
      fenceLen = fence[1].length;
      const info = (fence[2] || "").trim().split(/\s+/)[0] || "";
      if (isEncryptedBlockLanguage(info)) {
        inEncryptedFence = true;
        sawEncryptedFence = true;
        output.push(ENCRYPTED_PLACEHOLDER);
      } else {
        sawPlainContent = true;
        output.push(line);
      }
      continue;
    }

    const cleaned = line.replace(TRAILING_BLOCK_ID_RE, "");
    if (cleaned.trim()) sawPlainContent = true;
    output.push(cleaned);
  }

  const trimmed = output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const isFullyEncrypted = sawEncryptedFence && !sawPlainContent;
  return {
    markdown: isFullyEncrypted ? "" : trimmed,
    isFullyEncrypted,
  };
}

function sliceMarkdownBlock(
  content: string,
  block: NoteBlockIndexRow,
  requestedScope?: BlockEmbedScope,
): BlockEmbedContent {
  if (typeof block.startOffset !== "number" || typeof block.endOffset !== "number") {
    return {
      markdown: (block.plainText || "").trim(),
      scope: "block",
    };
  }

  const safeStart = Math.max(0, Math.min(block.startOffset, content.length));
  let safeEnd = Math.max(safeStart, Math.min(block.endOffset, content.length));
  let actualScope: BlockEmbedScope = "block";
  let headingLevel: number | undefined;

  if (block.blockType === "heading" && requestedScope !== "block") {
    // Compute line boundaries across the whole document so fence state & headings are accurate.
    const rawLines = content.split("\n");
    const lineStarts: number[] = [];
    let offset = 0;
    for (let i = 0; i < rawLines.length; i += 1) {
      lineStarts.push(offset);
      offset += rawLines[i].length + 1;
    }

    let startLineIndex = 0;
    for (let i = 0; i < lineStarts.length; i += 1) {
      if (lineStarts[i] <= safeStart) startLineIndex = i;
      else break;
    }

    const detectedLevel = detectMarkdownHeadingLevel(rawLines, startLineIndex);
    if (detectedLevel !== null) {
      headingLevel = detectedLevel;
      actualScope = "section";
      let scanIndex = startLineIndex + 1;
      // Skip Setext underline line if present
      if (!ATX_HEADING_RE.test(rawLines[startLineIndex]) && scanIndex < rawLines.length) {
        if (SETEXT_H1_RE.test(rawLines[scanIndex]) || SETEXT_H2_RE.test(rawLines[scanIndex])) {
          scanIndex += 1;
        }
      }

      let fenceChar = "";
      let fenceLen = 0;
      let endLineIndex = rawLines.length;

      for (let i = scanIndex; i < rawLines.length; i += 1) {
        const line = rawLines[i];
        if (fenceChar) {
          const closeRe = new RegExp(`^[ \\t>]*${fenceChar}{${fenceLen},}[ \\t]*$`);
          if (closeRe.test(line)) {
            fenceChar = "";
            fenceLen = 0;
          }
          continue;
        }
        const fence = line.match(FENCE_OPEN_RE);
        if (fence) {
          fenceChar = fence[1][0];
          fenceLen = fence[1].length;
          continue;
        }
        const nextLevel = detectMarkdownHeadingLevel(rawLines, i);
        if (nextLevel !== null && nextLevel <= detectedLevel) {
          endLineIndex = i;
          break;
        }
      }

      safeEnd = endLineIndex < lineStarts.length ? lineStarts[endLineIndex] : content.length;
    }
  }

  const rawSlice = content.slice(safeStart, safeEnd);
  const { markdown, isFullyEncrypted } = sanitizeMarkdownEmbedSlice(rawSlice);
  if (isFullyEncrypted) {
    return {
      markdown: "",
      scope: actualScope,
      ...(headingLevel ? { headingLevel } : {}),
      isEncrypted: true,
    };
  }

  const truncated = markdown.length > MAX_EMBED_CHARS;
  return {
    markdown: truncated ? `${markdown.slice(0, MAX_EMBED_CHARS).trimEnd()}\n\n…` : markdown,
    scope: actualScope,
    ...(headingLevel ? { headingLevel } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

function tiptapInlineToMarkdown(nodes: any[] | undefined): string {
  if (!Array.isArray(nodes)) return "";
  return nodes.map((node) => {
    if (!node || typeof node !== "object") return "";
    if (node.type === "hardBreak") return "  \n";
    if (node.type === "image") {
      const src = String(node.attrs?.src || "");
      const alt = String(node.attrs?.alt || "").replace(/\]/g, "\\]");
      return src ? `![${alt}](${src})` : "";
    }
    if (node.type === "text") {
      let text = String(node.text || "");
      const marks = Array.isArray(node.marks) ? node.marks : [];
      for (const mark of marks) {
        if (!mark?.type) continue;
        if (mark.type === "code") text = `\`${text.replace(/`/g, "\\`")}\``;
        else if (mark.type === "bold") text = `**${text}**`;
        else if (mark.type === "italic") text = `*${text}*`;
        else if (mark.type === "strike") text = `~~${text}~~`;
        else if (mark.type === "link" && mark.attrs?.href) {
          text = `[${text}](${String(mark.attrs.href)})`;
        }
      }
      return text;
    }
    return tiptapInlineToMarkdown(node.content);
  }).join("");
}

function tiptapNodeToMarkdown(node: any, listIndent = ""): { markdown: string; encrypted: boolean } {
  if (!node || typeof node !== "object") return { markdown: "", encrypted: false };
  switch (node.type) {
    case "heading": {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level) || 2));
      return { markdown: `${"#".repeat(level)} ${tiptapInlineToMarkdown(node.content)}`.trim(), encrypted: false };
    }
    case "paragraph":
      return { markdown: tiptapInlineToMarkdown(node.content), encrypted: false };
    case "codeBlock": {
      const lang = String(node.attrs?.language || "").trim();
      if (isEncryptedBlockLanguage(lang)) {
        return { markdown: ENCRYPTED_PLACEHOLDER, encrypted: true };
      }
      const code = Array.isArray(node.content)
        ? node.content.map((c: any) => String(c?.text || "")).join("")
        : "";
      return { markdown: `\`\`\`${lang}\n${code}\n\`\`\``, encrypted: false };
    }
    case "blockquote": {
      const inner = tiptapNodesToMarkdown(node.content || []);
      const quoted = inner.markdown
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
      return { markdown: quoted, encrypted: inner.allEncrypted };
    }
    case "bulletList": {
      const items = (node.content || []).map((item: any) => tiptapListItemToMarkdown(item, listIndent, "- "));
      return { markdown: items.join("\n"), encrypted: false };
    }
    case "orderedList": {
      const start = Number(node.attrs?.start) || 1;
      const items = (node.content || []).map((item: any, idx: number) => tiptapListItemToMarkdown(item, listIndent, `${start + idx}. `));
      return { markdown: items.join("\n"), encrypted: false };
    }
    case "taskList": {
      const items = (node.content || []).map((item: any) => {
        const checked = item?.attrs?.checked ? "x" : " ";
        return tiptapListItemToMarkdown(item, listIndent, `- [${checked}] `);
      });
      return { markdown: items.join("\n"), encrypted: false };
    }
    case "listItem":
      return { markdown: tiptapListItemToMarkdown(node, listIndent, "- "), encrypted: false };
    case "taskItem": {
      const checked = node?.attrs?.checked ? "x" : " ";
      return { markdown: tiptapListItemToMarkdown(node, listIndent, `- [${checked}] `), encrypted: false };
    }
    case "horizontalRule":
      return { markdown: "---", encrypted: false };
    case "image": {
      const src = String(node.attrs?.src || "");
      const alt = String(node.attrs?.alt || "").replace(/\]/g, "\\]");
      return { markdown: src ? `![${alt}](${src})` : "", encrypted: false };
    }
    case "mathBlock": {
      const latex = String(node.attrs?.latex || node.attrs?.content || "").trim();
      return { markdown: latex ? `$$\n${latex}\n$$` : "", encrypted: false };
    }
    case "blockEmbed": {
      const href = String(node.attrs?.href || "").trim();
      return { markdown: href ? `![[${href}]]` : "", encrypted: false };
    }
    case "table": {
      const rows = (node.content || []).filter((r: any) => r?.type === "tableRow");
      if (!rows.length) return { markdown: "", encrypted: false };
      const renderedRows = rows.map((row: any) => {
        const cells = (row.content || []).map((cell: any) =>
          tiptapNodesToMarkdown(cell.content || []).markdown.replace(/\n+/g, " ").replace(/\|/g, "\\|").trim(),
        );
        return `| ${cells.join(" | ")} |`;
      });
      const colCount = Math.max(1, (rows[0].content || []).length);
      const separator = `| ${Array(colCount).fill("---").join(" | ")} |`;
      return { markdown: [renderedRows[0], separator, ...renderedRows.slice(1)].join("\n"), encrypted: false };
    }
    default: {
      if (Array.isArray(node.content)) {
        const nested = tiptapNodesToMarkdown(node.content);
        return { markdown: nested.markdown, encrypted: nested.allEncrypted };
      }
      return { markdown: "", encrypted: false };
    }
  }
}

function tiptapListItemToMarkdown(item: any, indent: string, prefix: string): string {
  const children = Array.isArray(item?.content) ? item.content : [];
  const parts: string[] = [];
  children.forEach((child: any, idx: number) => {
    if (child?.type === "bulletList" || child?.type === "orderedList" || child?.type === "taskList") {
      const nested = tiptapNodeToMarkdown(child, `${indent}  `).markdown;
      if (nested) parts.push(nested);
    } else {
      const rendered = tiptapNodeToMarkdown(child, `${indent}  `).markdown;
      if (idx === 0) parts.push(`${indent}${prefix}${rendered}`);
      else if (rendered) parts.push(`${indent}  ${rendered}`);
    }
  });
  return parts.join("\n");
}

function tiptapNodesToMarkdown(nodes: any[]): { markdown: string; allEncrypted: boolean } {
  const chunks: string[] = [];
  let sawEncrypted = false;
  let sawPlain = false;
  for (const node of nodes) {
    const res = tiptapNodeToMarkdown(node);
    if (res.encrypted) {
      sawEncrypted = true;
      chunks.push(res.markdown);
    } else if (res.markdown.trim()) {
      sawPlain = true;
      chunks.push(res.markdown);
    }
  }
  return {
    markdown: chunks.join("\n\n").trim(),
    allEncrypted: sawEncrypted && !sawPlain,
  };
}

function findTiptapNodeByBlockId(nodes: any[], blockId: string): any | null {
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    if (node.attrs?.blockId === blockId) return node;
    if (Array.isArray(node.content)) {
      const found = findTiptapNodeByBlockId(node.content, blockId);
      if (found) return found;
    }
  }
  return null;
}

function sliceTiptapBlock(
  content: string,
  block: NoteBlockIndexRow,
  requestedScope?: BlockEmbedScope,
): BlockEmbedContent {
  let doc: any;
  try {
    doc = JSON.parse(content || "{}");
  } catch {
    return { markdown: (block.plainText || "").trim(), scope: "block" };
  }
  const topNodes: any[] = Array.isArray(doc?.content) ? doc.content : [];
  const topIndex = topNodes.findIndex((n) => n?.attrs?.blockId === block.blockId);

  if (topIndex >= 0 && topNodes[topIndex]?.type === "heading" && requestedScope !== "block") {
    const headingLevel = Math.max(1, Math.min(6, Number(topNodes[topIndex].attrs?.level) || 2));
    const sectionNodes: any[] = [topNodes[topIndex]];
    for (let i = topIndex + 1; i < topNodes.length; i += 1) {
      const candidate = topNodes[i];
      if (candidate?.type === "heading") {
        const nextLevel = Math.max(1, Math.min(6, Number(candidate.attrs?.level) || 2));
        if (nextLevel <= headingLevel) break;
      }
      sectionNodes.push(candidate);
    }
    const { markdown, allEncrypted } = tiptapNodesToMarkdown(sectionNodes);
    if (allEncrypted) return { markdown: "", scope: "section", headingLevel, isEncrypted: true };
    const truncated = markdown.length > MAX_EMBED_CHARS;
    return {
      markdown: truncated ? `${markdown.slice(0, MAX_EMBED_CHARS).trimEnd()}\n\n…` : markdown,
      scope: "section",
      headingLevel,
      ...(truncated ? { truncated: true } : {}),
    };
  }

  const target = topIndex >= 0 ? topNodes[topIndex] : findTiptapNodeByBlockId(topNodes, block.blockId);
  if (!target) {
    return { markdown: (block.plainText || "").trim(), scope: "block" };
  }
  const rendered = tiptapNodeToMarkdown(target);
  if (rendered.encrypted) {
    return { markdown: "", scope: "block", isEncrypted: true };
  }
  const truncated = rendered.markdown.length > MAX_EMBED_CHARS;
  return {
    markdown: truncated ? `${rendered.markdown.slice(0, MAX_EMBED_CHARS).trimEnd()}\n\n…` : rendered.markdown,
    scope: "block",
    ...(truncated ? { truncated: true } : {}),
  };
}

function resolveSliceAttachmentAccessUrls(
  db: Database.Database,
  noteId: string,
  userId: string,
  markdown: string,
): Record<string, string> | undefined {
  if (!markdown || !userId) return undefined;
  const ids = new Set<string>();
  ATTACHMENT_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTACHMENT_URL_RE.exec(markdown)) !== null) {
    ids.add(match[1].toLowerCase());
    if (ids.size >= 32) break;
  }
  if (ids.size === 0) return undefined;

  const allowedRows: Array<{ id: string; noteId: string }> = [];
  const stmt = db.prepare(
    "SELECT id, noteId, userId, workspaceId, uploadSource FROM attachments WHERE id = ?",
  );
  for (const id of ids) {
    const row = stmt.get(id) as (FileAttachmentAccessRow & { id: string }) | undefined;
    if (!row) continue;
    if (row.noteId === noteId || resolveFileAttachmentAccess(row, userId).canView) {
      allowedRows.push({ id: row.id, noteId: row.noteId });
    }
  }
  if (allowedRows.length === 0) return undefined;
  const urls = createUserAttachmentAccessUrls(userId, allowedRows);
  return Object.keys(urls).length > 0 ? urls : undefined;
}

/**
 * Extract embeddable Markdown content for a resolved note block (or heading section),
 * enforcing encryption guards and issuing attachment access URLs for any referenced media.
 */
export function buildBlockEmbedSlice(
  db: Database.Database,
  note: { id: string; content: string; contentFormat: string },
  block: NoteBlockIndexRow,
  userId: string,
  requestedScope?: BlockEmbedScope,
): BlockEmbedSliceResult {
  if (isEncryptedNoteFormat(note.contentFormat)) {
    return {
      embed: {
        markdown: "",
        scope: "block",
        isEncrypted: true,
      },
    };
  }

  const embed = note.contentFormat === "tiptap-json"
    ? sliceTiptapBlock(note.content || "", block, requestedScope)
    : sliceMarkdownBlock(note.content || "", block, requestedScope);

  const accessUrls = embed.isEncrypted
    ? undefined
    : resolveSliceAttachmentAccessUrls(db, note.id, userId, embed.markdown);

  return {
    embed,
    ...(accessUrls ? { accessUrls } : {}),
  };
}
