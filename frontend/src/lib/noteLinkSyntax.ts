export type NoteTitleMode = "auto" | "alias";

export interface ParsedNoteLinkQuery {
  searchText: string;
  alias: string;
  blockFilter?: string;
}

export interface ParsedInternalNoteHref {
  noteId: string;
  blockId: string | null;
}

const INTERNAL_HREF_RE = /^note:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:#blk:([A-Za-z0-9_-]+))?$/i;
const WIKI_LINK_RE = /(!?)\[\[(note:[0-9a-f-]{36}(?:#blk:[A-Za-z0-9_-]+)?)(?:\|((?:\\\]|[^\]])*))?\]\]/gi;
const MINDMAP_EMBED_RE = /!\[\[(mindmap:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/gi;
const WIKI_LINK_INPUT_TRIGGERS = ["[[", "【【"] as const;
const WIKI_LINK_INPUT_CLOSERS = ["]]", "】】"] as const;

export function parseNoteLinkQuery(query: string): ParsedNoteLinkQuery {
  const pipe = query.indexOf("|");
  const main = pipe < 0 ? query : query.slice(0, pipe);
  const alias = pipe < 0 ? "" : query.slice(pipe + 1).trim();
  const hash = main.indexOf("#");
  if (hash < 0) {
    return { searchText: main.trim(), alias };
  }
  const searchText = main.slice(0, hash).trim();
  const blockFilter = main.slice(hash + 1).trim();
  return blockFilter
    ? { searchText, alias, blockFilter }
    : { searchText, alias };
}

export function parseInternalNoteHref(href: string): ParsedInternalNoteHref | null {
  const match = href.match(INTERNAL_HREF_RE);
  return match ? { noteId: match[1].toLowerCase(), blockId: match[2] || null } : null;
}

export function buildInternalNoteHref(noteId: string, blockId?: string | null): string {
  return blockId ? `note:${noteId}#blk:${blockId}` : `note:${noteId}`;
}

export function buildWikiNoteLink(
  noteId: string,
  blockId?: string | null,
  alias?: string | null,
): string {
  const href = buildInternalNoteHref(noteId, blockId);
  const escapedAlias = String(alias || "").replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
  return escapedAlias ? `[[${href}|${escapedAlias}]]` : `[[${href}]]`;
}

export function buildWikiNoteEmbed(
  noteId: string,
  blockId?: string | null,
): string {
  return `![[${buildInternalNoteHref(noteId, blockId)}]]`;
}

export function titleModeFromAlias(alias?: string | null): NoteTitleMode {
  return alias && alias.trim() ? "alias" : "auto";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Convert internal wiki links and native mind map references to sanitized HTML placeholders. */
export function preprocessInternalNoteLinks(markdown: string): string {
  const fenced: string[] = [];
  let source = markdown.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (match) => {
    const index = fenced.push(match) - 1;
    return `\u0000NOWEN_NOTE_CODE_${index}\u0000`;
  });
  // Keep the source in the document as ![[mindmap:<uuid>]]; only the preview/converter
  // sees this placeholder. No title, source data, API address, or access token is stored.
  source = source.replace(MINDMAP_EMBED_RE, (_match, href) =>
    `<div data-nowen-block-embed="${escapeHtml(href.toLowerCase())}"></div>`,
  );
  source = source.replace(WIKI_LINK_RE, (_match, embedPrefix, href, rawAlias) => {
    const alias = String(rawAlias || "").replace(/\\\]/g, "]");
    if (embedPrefix) {
      return `<div data-nowen-block-embed="${escapeHtml(href)}"></div>`;
    }
    const mode = titleModeFromAlias(alias);
    const label = alias || "关联笔记";
    return `<a href="${escapeHtml(href)}" data-nowen-title-mode="${mode}" rel="noopener noreferrer nofollow nowen-title-${mode}">${escapeHtml(label)}</a>`;
  });
  return source.replace(/\u0000NOWEN_NOTE_CODE_(\d+)\u0000/g, (_match, index) => fenced[Number(index)] || "");
}

export function detectActiveWikiNoteQuery(
  lineTextBeforeCursor: string,
  absoluteCursor: number,
  lineStart: number,
): { query: string; from: number; to: number; embed?: boolean } | null {
  let trigger = -1;
  let triggerLength = 0;
  for (const candidate of WIKI_LINK_INPUT_TRIGGERS) {
    const candidateIndex = lineTextBeforeCursor.lastIndexOf(candidate);
    if (candidateIndex > trigger) {
      trigger = candidateIndex;
      triggerLength = candidate.length;
    }
  }
  if (trigger < 0) return null;
  const tail = lineTextBeforeCursor.slice(trigger + triggerLength);
  if (WIKI_LINK_INPUT_CLOSERS.some((closer) => tail.includes(closer))) return null;
  const charBefore = trigger > 0 ? lineTextBeforeCursor[trigger - 1] : "";
  const isEmbed = charBefore === "!" || charBefore === "！";
  const effectiveTrigger = isEmbed ? trigger - 1 : trigger;
  return {
    query: tail,
    from: lineStart + effectiveTrigger,
    to: absoluteCursor,
    ...(isEmbed ? { embed: true } : {}),
  };
}
