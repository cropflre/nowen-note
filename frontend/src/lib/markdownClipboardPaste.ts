import TurndownService from "turndown";
import { preparePastedImages, type RescueStats } from "./pastedImages";
import { classifyClipboardHtml, hasRichRtfContent, extractClipboardVisibleText } from "./pasteRouting";
import { replaceRemoteUrlsInHtml } from "./remoteImageLocalizer";
import { dataUrlToFile } from "./rtfImageUploader";

export interface MarkdownClipboardRoutingInput {
  html: string;
  text: string;
  rtf?: string;
  types?: readonly string[];
  inCodeContext?: boolean;
}

export interface PreparedClipboardHtml {
  html: string;
  imageStats: RescueStats;
  isWordSource: boolean;
}

const BOLD_STYLE_RE = /font-weight\s*:\s*(?:bold|bolder|[6-9]00)\b/i;
const ITALIC_STYLE_RE = /font-style\s*:\s*(?:italic|oblique)\b/i;
const STRIKE_STYLE_RE = /text-decoration(?:-line)?\s*:[^;]*line-through/i;
const WORD_HTML_RE = /(?:urn:schemas-microsoft-com:office|class\s*=\s*["']?Mso|ProgId[^>]*Word\.Document|schemas-microsoft-com:office:word|name=["']?Generator["']?\s+content=["']?[^"']*(?:Microsoft Word|WPS))/i;
const DATA_IMAGE_SRC_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp|avif)(?:;|$)/i;
const RAW_MARKDOWN_HINT_RE = /(?:^|\n)(?:#{1,6}\s+\S|```|~~~|[-*+]\s+\[[ xX]\]\s+|\|.+\|\s*\n\|?\s*:?-{3,}:?\s*\|)|!\[[^\]]*\]\([^)\s]+\)/;

export function isWordLikeClipboardHtml(html: string): boolean {
  return WORD_HTML_RE.test(html || "");
}

/**
 * Determine whether clipboard HTML/RTF represents a rich document (article with text + images,
 * multiple images, or Word/WPS RTF) that should take precedence over a single companion image/*
 * item/file put on the clipboard by Word, Tencent Docs, or some browsers.
 *
 * Single-image "Copy Image" (only 1 <img>, no visible text) and screenshots (no HTML) return
 * false so the direct clipboard image bytes can be uploaded without re-fetching remotely.
 */
export function shouldPreferRichHtmlOverClipboardImages(input: {
  html: string;
  text: string;
  rtf?: string;
}): boolean {
  if (hasRichRtfContent(input.rtf)) return true;
  const html = input.html || "";
  if (!html.trim() || !/<(?:img|picture)\b/i.test(html)) return false;

  if ((input.text || "").trim().length > 0) return true;

  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const imgCount = doc.body.querySelectorAll("img").length;
      if (imgCount >= 2) return true;
      return extractClipboardVisibleText(html).length > 0;
    } catch {
      return false;
    }
  }
  return false;
}

function hasMarkdownConvertibleInlineStyle(html: string): boolean {
  if (typeof DOMParser === "undefined") {
    return BOLD_STYLE_RE.test(html) || ITALIC_STYLE_RE.test(html) || STRIKE_STYLE_RE.test(html);
  }
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return Array.from(doc.body.querySelectorAll("[style]")).some((el) => {
      const style = el.getAttribute("style") || "";
      return BOLD_STYLE_RE.test(style) || ITALIC_STYLE_RE.test(style) || STRIKE_STYLE_RE.test(style);
    });
  } catch {
    return false;
  }
}

/**
 * Decide whether a paste event in the Markdown editor should convert clipboard HTML/RTF
 * into Markdown rather than falling back to plain text.
 */
export function shouldConvertClipboardHtmlToMarkdown(input: MarkdownClipboardRoutingInput): boolean {
  if (input.inCodeContext) return false;
  if (input.types?.includes("vscode-editor-data")) return false;
  if (hasRichRtfContent(input.rtf)) return true;

  const html = input.html || "";
  if (!html.trim()) return false;

  const text = input.text || "";
  const analysis = classifyClipboardHtml({ html, text });

  if (analysis.kind === "empty" || analysis.kind === "text-shell") return false;
  if (analysis.hasEmbeddedContent) return true;
  if (analysis.reason === "nowen-or-prosemirror-content") return true;
  if (analysis.reason === "semantic-rich-html") return true;

  if (analysis.reason === "rich-inline-style") {
    // Plain Markdown or code syntax-highlighted with only color/background/font-size
    // should paste verbatim from text/plain rather than being escaped by Turndown.
    if (RAW_MARKDOWN_HINT_RE.test(text)) return false;
    return hasMarkdownConvertibleInlineStyle(html);
  }

  // Ambiguous HTML (e.g. custom wrapper tags without semantic/embedded content):
  // only convert when text/plain is empty and HTML actually carries visible text.
  return !text.trim() && analysis.visibleText.trim().length > 0;
}

function stripNonContentElements(html: string): string {
  if (!html.trim() || typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.body.querySelectorAll("script, style, noscript, template").forEach((el) => el.remove());
  return doc.body.innerHTML;
}

function unwrapSelfLinkingImages(root: Element): void {
  root.querySelectorAll("a[href]").forEach((anchor) => {
    const href = (anchor.getAttribute("href") || "").trim();
    if (!href) return;
    const imgs = anchor.querySelectorAll("img[src]");
    if (imgs.length !== 1) return;
    const text = (anchor.textContent || "").trim();
    if (text.length > 0) return;
    const imgSrc = (imgs[0].getAttribute("src") || "").trim();
    if (imgSrc && imgSrc === href) {
      const parent = anchor.parentNode;
      if (!parent) return;
      while (anchor.firstChild) parent.insertBefore(anchor.firstChild, anchor);
      anchor.remove();
    }
  });
}

/**
 * Clean clipboard HTML, rescue lazy-loaded / relative / srcset / Discuz images,
 * and unwrap redundant lightbox links (<a href="X"><img src="X"></a>) prior to
 * remote image localization.
 */
export function prepareClipboardHtmlForMarkdown(rawHtml: string): PreparedClipboardHtml {
  const isWordSource = isWordLikeClipboardHtml(rawHtml);
  const stripped = stripNonContentElements(rawHtml);
  const prepared = preparePastedImages(stripped);
  if (typeof DOMParser === "undefined") {
    return { html: prepared.html, imageStats: prepared.imageStats, isWordSource };
  }
  const root = new DOMParser().parseFromString(prepared.html, "text/html").body;
  unwrapSelfLinkingImages(root);
  return {
    html: root.innerHTML,
    imageStats: prepared.imageStats,
    isWordSource,
  };
}

/**
 * Remove <img> elements that still lack a usable src (e.g. unrescuable lazy-load placeholders
 * or file:// images after RTF merge was absent or incomplete).
 */
export function stripUnavailableImagesFromHtml(html: string): { html: string; removedCount: number } {
  if (!html.trim() || typeof DOMParser === "undefined") {
    return { html, removedCount: 0 };
  }
  const root = new DOMParser().parseFromString(html, "text/html").body;
  let removedCount = 0;
  root.querySelectorAll("img").forEach((img) => {
    const src = (img.getAttribute("src") || "").trim();
    const usable =
      /^https?:\/\//i.test(src) ||
      /^\/api\/attachments\//.test(src) ||
      DATA_IMAGE_SRC_RE.test(src);
    if (!usable) {
      img.remove();
      removedCount += 1;
    }
  });
  return { html: root.innerHTML, removedCount };
}

/** Fallback HTML builder when Chromium returns empty text/html for large Word/WPS RTF clipboards. */
export function buildRtfFallbackHtml(text: string, rtfImages: string[]): string {
  const textHtml = (text || "")
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return "";
      const safe = trimmed
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      return `<p>${safe}</p>`;
    })
    .filter(Boolean)
    .join("");
  const imgHtml = rtfImages.map((src) => `<p><img src="${src}" /></p>`).join("");
  return textHtml + imgHtml;
}

/** Extract unique inline data:image/* sources from HTML. */
export function extractDataImageUrlsFromHtml(html: string): string[] {
  if (!html.trim() || typeof DOMParser === "undefined") return [];
  const seen = new Set<string>();
  const urls: string[] = [];
  const root = new DOMParser().parseFromString(html, "text/html").body;
  root.querySelectorAll("img[src]").forEach((img) => {
    const src = (img.getAttribute("src") || "").trim();
    if (DATA_IMAGE_SRC_RE.test(src) && !seen.has(src)) {
      seen.add(src);
      urls.push(src);
    }
  });
  return urls;
}

/**
 * Upload inline data:image/* images from pasted HTML into note attachments and rewrite their
 * src attributes so Markdown notes receive clean `/api/attachments/...` links instead of huge
 * base64 strings. Failed uploads keep their original data URL.
 */
export async function uploadDataImagesInHtml(
  html: string,
  noteId: string,
  upload: (noteId: string, file: File) => Promise<{ url: string }>,
  options?: { concurrency?: number; isCurrent?: () => boolean },
): Promise<{ html: string; total: number; uploaded: number; failed: number }> {
  const dataUrls = extractDataImageUrlsFromHtml(html);
  const total = dataUrls.length;
  if (total === 0 || !noteId) {
    return { html, total: 0, uploaded: 0, failed: 0 };
  }

  const concurrency = Math.max(1, options?.concurrency ?? 3);
  const replacements = new Map<string, string>();
  let uploaded = 0;
  let failed = 0;
  let cursor = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, total) }, async () => {
      while (cursor < total) {
        if (options?.isCurrent && !options.isCurrent()) return;
        const idx = cursor++;
        const dataUrl = dataUrls[idx];
        const file = dataUrlToFile(dataUrl, idx);
        if (!file) {
          failed += 1;
          continue;
        }
        try {
          const res = await upload(noteId, file);
          if (res?.url) {
            replacements.set(dataUrl, res.url);
            uploaded += 1;
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }
    }),
  );

  return {
    html: replaceRemoteUrlsInHtml(html, replacements),
    total,
    uploaded,
    failed,
  };
}

function wrapInlineMarker(content: string, marker: string): string {
  if (!content.trim()) return content;
  const match = content.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!match || !match[2]) return content;
  return `${match[1]}${marker}${match[2]}${marker}${match[3]}`;
}

function formatMarkdownDestination(url: string): string {
  return /[\s()]/.test(url) ? `<${url}>` : url;
}

function escapeMarkdownAlt(alt: string): string {
  return alt.replace(/\r?\n/g, " ").replace(/([[\]])/g, "\\$1").trim();
}

function extractCodeLanguage(pre: Element, code: Element | null): string {
  const classes = `${code?.getAttribute("class") || ""} ${pre.getAttribute("class") || ""}`;
  const langMatch =
    classes.match(/(?:^|\s)(?:language|lang)-([a-z0-9_+#.-]+)/i) ||
    classes.match(/(?:^|\s)brush:\s*([a-z0-9_+#.-]+)/i);
  return langMatch?.[1] || pre.getAttribute("data-language") || code?.getAttribute("data-language") || "";
}

let clipboardTurndown: TurndownService | null = null;

function getClipboardTurndown(): TurndownService {
  if (clipboardTurndown) return clipboardTurndown;

  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    hr: "---",
    linkStyle: "inlined",
  });

  td.remove(["script", "style", "title", "noscript", "template"]);

  // Always emit clean Markdown image syntax ![alt](src) regardless of width/height/style attributes.
  td.addRule("cleanImage", {
    filter: "img",
    replacement: (_content, node) => {
      const el = node as Element;
      const src = (el.getAttribute("src") || "").trim();
      if (!src) return "";
      const alt = escapeMarkdownAlt(el.getAttribute("alt") || "");
      const title = (el.getAttribute("title") || "").replace(/\r?\n/g, " ").replace(/"/g, '\\"').trim();
      const dest = formatMarkdownDestination(src);
      return title ? `![${alt}](${dest} "${title}")` : `![${alt}](${dest})`;
    },
  });

  // Strikethrough
  td.addRule("strikethrough", {
    filter: ["del", "s", "strike" as keyof HTMLElementTagNameMap],
    replacement: (content) => wrapInlineMarker(content, "~~"),
  });

  // Highlight
  td.addRule("highlight", {
    filter: "mark",
    replacement: (content) => wrapInlineMarker(content, "=="),
  });

  // Nowen internal note links (when copying from Nowen Rich Text to Markdown)
  td.addRule("nowenNoteLink", {
    filter: (node) =>
      node.nodeName === "A" && ((node as Element).getAttribute("href") || "").startsWith("note:"),
    replacement: (content, node) => {
      const el = node as Element;
      const href = el.getAttribute("href") || "";
      const rel = el.getAttribute("rel") || "";
      const alias = /\bnowen-title-alias\b/.test(rel) ? content.trim() : "";
      return alias ? `[[${href}|${alias.replace(/\]/g, "\\]")}]]` : `[[${href}]]`;
    },
  });

  const isTaskListItemNode = (node: Node): boolean => {
    if (node.nodeName !== "LI") return false;
    const el = node as Element;
    if (el.getAttribute("data-type") === "taskItem") return true;
    const firstInput = el.querySelector(":scope > input[type='checkbox'], :scope > p > input[type='checkbox'], :scope > label > input[type='checkbox']");
    return Boolean(firstInput);
  };

  // Clean 1-space list markers (- item / 1. item) instead of Turndown's default 3-space padding
  td.addRule("cleanListItem", {
    filter: (node) => node.nodeName === "LI" && !isTaskListItemNode(node),
    replacement: (content, node) => {
      const el = node as Element;
      const parent = el.parentElement;
      const clean = content.replace(/^\n+/, "").replace(/\n+$/, "\n");
      let prefix = "- ";
      if (parent?.nodeName === "OL") {
        const start = Number.parseInt(parent.getAttribute("start") || "1", 10);
        const index = Array.from(parent.children).indexOf(el);
        prefix = `${(Number.isFinite(start) ? start : 1) + Math.max(0, index)}. `;
      }
      const indent = " ".repeat(prefix.length);
      const indented = clean.replace(/\n/gm, `\n${indent}`);
      return prefix + indented + (node.nextSibling && !/\n$/.test(indented) ? "\n" : "");
    },
  });

  // Task list items (Tiptap data-type="taskItem" or standard HTML <input type="checkbox">)
  // Added after cleanListItem so Turndown's unshift rule priority evaluates it first.
  td.addRule("taskListItem", {
    filter: isTaskListItemNode,
    replacement: (content, node) => {
      const el = node as Element;
      const checkbox = el.querySelector("input[type='checkbox']") as HTMLInputElement | null;
      const checked =
        el.getAttribute("data-checked") === "true" ||
        checkbox?.checked === true ||
        checkbox?.hasAttribute("checked") === true;
      const clean = content.replace(/^\n+|\n+$/g, "").replace(/\n(?=[^\n])/g, "\n  ");
      return `- [${checked ? "x" : " "}] ${clean}${node.nextSibling ? "\n" : ""}`;
    },
  });

  // Fenced code blocks (<pre> with or without <code>)
  td.addRule("fencedPreCode", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_content, node) => {
      const pre = node as Element;
      const code = pre.querySelector("code");
      const raw = (code?.textContent ?? pre.textContent ?? "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
      const language = extractCodeLanguage(pre, code);
      const longestTicks = Math.max(0, ...Array.from(raw.matchAll(/`+/g), (m) => m[0].length));
      const fence = "`".repeat(Math.max(3, longestTicks + 1));
      return `\n\n${fence}${language}\n${raw}\n${fence}\n\n`;
    },
  });

  // GFM pipe tables
  td.addRule("gfmTable", {
    filter: "table",
    replacement: (_content, node) => {
      const table = node as Element;
      const rows = Array.from(table.children).flatMap((child) =>
        child.nodeName === "TR"
          ? [child]
          : /^T(?:HEAD|BODY|FOOT)$/.test(child.nodeName)
            ? Array.from(child.children).filter((row) => row.nodeName === "TR")
            : [],
      );
      if (rows.length === 0) return "";

      const matrix = rows
        .map((row) =>
          Array.from(row.children)
            .filter((cell) => cell.nodeName === "TH" || cell.nodeName === "TD")
            .map((cell) => {
              const md = td.turndown(cell as HTMLElement);
              return md
                .replace(/\r\n?/g, "\n")
                .trim()
                .replace(/\n+/g, "<br>")
                .replace(/\|/g, "\\|");
            }),
        )
        .filter((cells) => cells.length > 0);

      if (matrix.length === 0) return "";
      const colCount = Math.max(...matrix.map((row) => row.length));
      const padRow = (cells: string[]) =>
        `| ${Array.from({ length: colCount }, (_, i) => cells[i] ?? "").join(" | ")} |`;
      const header = padRow(matrix[0]);
      const divider = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
      const body = matrix.slice(1).map(padRow);
      return `\n\n${[header, divider, ...body].join("\n")}\n\n`;
    },
  });

  // Semantic inline styles from Google Docs / Notion / Feishu / WeChat (bold, italic, strike)
  td.addRule("inlineStyledSpan", {
    filter: (node) => {
      if (node.nodeName !== "SPAN") return false;
      const el = node as Element;
      const style = el.getAttribute("style") || "";
      return BOLD_STYLE_RE.test(style) || ITALIC_STYLE_RE.test(style) || STRIKE_STYLE_RE.test(style);
    },
    replacement: (content, node) => {
      if (!content.trim()) return content;
      const el = node as Element;
      const style = el.getAttribute("style") || "";
      let result = content;
      if (STRIKE_STYLE_RE.test(style) && !el.closest("del, s, strike, code, pre")) {
        result = wrapInlineMarker(result, "~~");
      }
      if (ITALIC_STYLE_RE.test(style) && !el.closest("em, i, code, pre")) {
        result = wrapInlineMarker(result, "*");
      }
      if (BOLD_STYLE_RE.test(style) && !el.closest("strong, b, h1, h2, h3, h4, h5, h6, code, pre")) {
        result = wrapInlineMarker(result, "**");
      }
      return result;
    },
  });

  // Keep clean spacing around figures and captions
  td.addRule("figureBlock", {
    filter: "figure",
    replacement: (content) => {
      const clean = content.trim();
      return clean ? `\n\n${clean}\n\n` : "";
    },
  });

  td.addRule("figcaptionBlock", {
    filter: "figcaption",
    replacement: (content) => {
      const clean = content.trim();
      return clean ? `\n\n${clean}\n\n` : "";
    },
  });

  clipboardTurndown = td;
  return td;
}

/** Convert cleaned clipboard HTML into idiomatic Markdown. */
export function clipboardHtmlToMarkdown(html: string): string {
  if (!html || !html.trim()) return "";
  const raw = getClipboardTurndown().turndown(html);
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
