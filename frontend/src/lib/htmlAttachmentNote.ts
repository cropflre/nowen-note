import type { JSONContent } from "@tiptap/core";
import { isDangerousUrl } from "./attachmentHtmlPreview";
import { htmlToTiptapJsonString } from "./importService.base";
import { normalizeImportedHtmlContent } from "./singleFileHtmlImport";

/**
 * HTML 附件 → 可编辑 tiptap-json 笔记的纯转换逻辑（无网络、无 UI）。
 *
 * - 正文提取复用导入链路的 normalizeImportedHtmlContent（公众号 #js_content、article、main、body）。
 * - data:image 保留在 JSON 里，由服务端写入时落成目标笔记的附件。
 * - 解析不到的本地相对路径图片直接丢弃，避免新笔记里出现裂图。
 */

const ATTACHMENT_HREF_RE =
  /^(?:https?:\/\/[^/\s]+)?\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[/?#]|$)/i;
const MARKDOWN_LINK_RE = /(!?)\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i;
const LAZY_IMAGE_ATTRIBUTES = ["data-src", "data-original", "data-lazy-src", "data-actualsrc"];
const REMOVED_ELEMENTS =
  "script,noscript,iframe,frame,frameset,object,embed,applet,base,template,svg," +
  "mp-common-profile,mp-common-product,mp-common-cps,mp-common-ad,mpcpc,mp-style-type," +
  ".mp_profile_iframe_wrp,.wx_profile_card,.js_ad_area,.ad_area,.rich_media_ad,.wx_ad_area,.mp_ad_area," +
  '[data-pluginname="mpprofile"],[data-pluginname="mpcpc"],[data-pluginname="mpproduct"],' +
  '[data-pluginname="mpcps"],[data-pluginname="mpad"]';

const INLINE_WATERMARK_TAGS = new Set([
  "SPAN", "FONT", "B", "STRONG", "I", "EM", "U", "S", "SMALL", "SUB", "SUP", "MARK",
]);

// 零宽空格 / 零宽非连接符 / 双向控制字符（常见文本盲水印），保留 \u200D 以免破坏复合 emoji。
const INVISIBLE_WATERMARK_CHARS_RE = /[\u200B\u200C\u200E\u200F\u2060\uFEFF\u202A-\u202E\u2066-\u2069]+/g;

function parseInlineStyle(style: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const decl of style.split(";")) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).replace(/!important\s*$/i, "").trim().toLowerCase();
    if (prop) map.set(prop, val);
  }
  return map;
}

function isZeroDimension(val: string | undefined): boolean {
  return !!val && /^0(?:\.0+)?(?:px|em|rem|pt|%|vh|vw)?$/.test(val);
}

function isTransparentColor(val: string | undefined): boolean {
  if (!val) return false;
  if (val === "transparent") return true;
  const alphaMatch = /^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([0-9.]+%?)\s*\)$/.exec(val);
  return !!alphaMatch && Number.parseFloat(alphaMatch[1]) === 0;
}

function isHiddenWatermarkElement(element: Element): boolean {
  // 公众号离线保存页的外层容器自带 visibility:hidden，绝不能误删。
  if (element.id === "js_content" || element.classList.contains("rich_media_content")) return false;
  const styleAttr = element.getAttribute("style");
  if (!styleAttr) return false;
  const styles = parseInlineStyle(styleAttr);
  if (styles.size === 0) return false;

  if (styles.get("display") === "none") return true;
  const opacity = styles.get("opacity");
  if (opacity !== undefined && Number.parseFloat(opacity) === 0) return true;

  const hasMediaOrTable = Boolean(element.querySelector("img,table,video,audio"));
  const overflow = styles.get("overflow");
  if (
    !hasMediaOrTable &&
    overflow === "hidden" &&
    (isZeroDimension(styles.get("height")) ||
      isZeroDimension(styles.get("max-height")) ||
      isZeroDimension(styles.get("width")) ||
      isZeroDimension(styles.get("max-width")))
  ) {
    return true;
  }

  if (!hasMediaOrTable && INLINE_WATERMARK_TAGS.has(element.tagName)) {
    if (isZeroDimension(styles.get("font-size"))) return true;
    if (isTransparentColor(styles.get("color"))) return true;
  }

  return false;
}

function stripInvisibleWatermarkChars(root: Node | null): void {
  if (!root) return;
  const walker = root.ownerDocument?.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  if (!walker) return;
  let current = walker.nextNode();
  while (current) {
    if (current.nodeValue) {
      const next = current.nodeValue.replace(INVISIBLE_WATERMARK_CHARS_RE, "");
      if (next !== current.nodeValue) current.nodeValue = next;
    }
    current = walker.nextNode();
  }
}

export interface HtmlAttachmentLinkRef {
  attachmentId: string;
  /** 正文里的链接文字，如「📎 0001-国际法的渊源.html (12 KB)」。 */
  label: string;
  /** 从链接文字解析出的文件名。 */
  filename: string;
}

export interface ConvertedHtmlAttachment {
  title: string;
  /** 序列化后的 tiptap-json 文档。 */
  content: string;
  contentText: string;
}

export function attachmentIdFromHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  return href.trim().match(ATTACHMENT_HREF_RE)?.[1]?.toLowerCase() || null;
}

export function isHtmlAttachmentName(name: string): boolean {
  return /\.html?$/i.test(name.trim());
}

/** 「📎 name.html (12 KB)」→「name.html」。 */
export function filenameFromAttachmentLabel(label: string): string {
  return label
    .replace(/^\s*📎\s*/u, "")
    .replace(/\s*\([^()]*\)\s*$/, "")
    .trim();
}

export function titleFromFilename(filename: string): string {
  return filename.replace(/\.[^./\\]+$/, "").trim();
}

function collectTiptapAttachmentLinks(node: JSONContent | null | undefined, found: Map<string, HtmlAttachmentLinkRef>): void {
  if (!node || typeof node !== "object") return;
  const children: JSONContent[] = Array.isArray(node.content) ? node.content : [];
  let runId: string | null = null;
  let runLabel = "";
  const flush = () => {
    if (runId && !found.has(runId)) {
      found.set(runId, { attachmentId: runId, label: runLabel, filename: filenameFromAttachmentLabel(runLabel) });
    }
    runId = null;
    runLabel = "";
  };
  for (const child of children) {
    if (child?.type === "text") {
      const link = Array.isArray(child.marks) ? child.marks.find((mark) => mark?.type === "link") : null;
      const id = attachmentIdFromHref(link?.attrs?.href);
      if (id && id === runId) {
        runLabel += String(child.text || "");
        continue;
      }
      flush();
      if (id) {
        runId = id;
        runLabel = String(child.text || "");
      }
      continue;
    }
    flush();
    collectTiptapAttachmentLinks(child, found);
  }
  flush();
}

/** 找出笔记正文里指向 .html/.htm 附件的链接（按出现顺序去重）。 */
export function findHtmlAttachmentLinks(content: string, contentFormat: string): HtmlAttachmentLinkRef[] {
  const found = new Map<string, HtmlAttachmentLinkRef>();
  if (contentFormat === "tiptap-json") {
    try {
      collectTiptapAttachmentLinks(JSON.parse(content || "{}"), found);
    } catch {
      return [];
    }
  } else if (contentFormat === "markdown") {
    for (const match of String(content || "").matchAll(MARKDOWN_LINK_RE)) {
      if (match[1]) continue;
      const id = attachmentIdFromHref(match[3]);
      if (!id || found.has(id)) continue;
      found.set(id, { attachmentId: id, label: match[2], filename: filenameFromAttachmentLabel(match[2]) });
    }
  }
  return Array.from(found.values()).filter((link) => isHtmlAttachmentName(link.filename));
}

export function pickTitle(doc: Document, filename: string): string {
  const candidates = [
    doc.querySelector("head > title")?.textContent,
    doc.querySelector('meta[property="og:title"]')?.getAttribute("content"),
    doc.querySelector("#activity-name, .rich_media_title")?.textContent,
  ];
  for (const candidate of candidates) {
    const title = String(candidate || "").replace(/\s+/g, " ").trim();
    if (title) return title.slice(0, 200);
  }
  return titleFromFilename(filename) || filename || "Untitled";
}

function resolveLazyImage(image: HTMLImageElement): void {
  const current = String(image.getAttribute("src") || "").trim();
  const isPlaceholder = !current
    || /^data:image\/svg\+xml/i.test(current)
    || (/^data:image\/gif/i.test(current) && current.length < 512);
  if (!isPlaceholder) return;
  for (const attribute of LAZY_IMAGE_ATTRIBUTES) {
    const value = String(image.getAttribute(attribute) || "").trim();
    if (/^(?:https?:)?\/\//i.test(value)) {
      image.setAttribute("src", value.startsWith("//") ? `https:${value}` : value);
      return;
    }
  }
}

function isKeepableImageSource(src: string): boolean {
  return RASTER_DATA_IMAGE_RE.test(src) || /^https?:\/\//i.test(src) || src.startsWith("//") || attachmentIdFromHref(src) !== null;
}

/** 代码块里的 <br> 与「一行一个 <code>」（公众号代码片段）都还原成换行。 */
function normalizeCodeBlock(pre: HTMLElement): void {
  pre.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  const codes = Array.from(pre.children).filter((child) => child.tagName === "CODE");
  if (codes.length <= 1) return;
  const merged = pre.ownerDocument.createElement("code");
  merged.textContent = codes.map((code) => code.textContent || "").join("\n");
  pre.replaceChildren(merged);
}

function prepareDocument(doc: Document): void {
  doc.querySelectorAll(REMOVED_ELEMENTS).forEach((element) => element.remove());
  // 清理已导入历史 HTML 中残留的隐藏盲水印/防抄袭节点，避免转为富文本后隐藏字符显露成乱码。
  for (const element of Array.from(doc.querySelectorAll("[style]"))) {
    if (!element.isConnected) continue;
    if (isHiddenWatermarkElement(element)) element.remove();
  }
  stripInvisibleWatermarkChars(doc.body);
  // 公众号代码片段左侧的行号列表，保留会变成代码块前的一串空列表项。
  doc.querySelectorAll(".code-snippet__line-index").forEach((element) => element.remove());
  doc.querySelectorAll("img").forEach((image) => {
    resolveLazyImage(image);
    const src = String(image.getAttribute("src") || "").trim();
    if (!isKeepableImageSource(src)) image.remove();
  });
  doc.querySelectorAll<HTMLElement>("pre").forEach(normalizeCodeBlock);
  doc.querySelectorAll("*").forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc") {
        element.removeAttribute(attribute.name);
      } else if ((name === "href" || name === "src" || name === "xlink:href") && isDangerousUrl(attribute.value)) {
        element.removeAttribute(attribute.name);
      }
    }
  });
}

/** tiptap JSON → 纯文本（段落间换行），用于摘要与空内容判断。 */
export function tiptapPlainText(doc: unknown): string {
  const lines: string[] = [];
  const visit = (node: JSONContent | null | undefined) => {
    if (!node || typeof node !== "object" || !Array.isArray(node.content)) return;
    if (node.content.some((child) => child?.type === "text" || child?.type === "hardBreak")) {
      lines.push(node.content.map((child) => (
        child?.type === "text" ? String(child.text || "") : child?.type === "hardBreak" ? "\n" : ""
      )).join(""));
      return;
    }
    node.content.forEach(visit);
  };
  visit(doc as JSONContent | null | undefined);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 把一份 HTML 文档转换为与编辑器 schema 对齐的 tiptap-json 笔记。
 *
 * `wholeDocument`：转换整个 `<body>`，不裁剪到 article/main，也不剥掉任务列表、对齐、代码语言等
 * 结构属性。用户把 HTML 笔记转回富文本时用它，避免页眉页脚被裁掉、往返转换丢结构。
 */
export function convertHtmlToTiptapNote(
  rawHtml: string,
  options: { filename?: string; wholeDocument?: boolean } = {},
): ConvertedHtmlAttachment {
  const filename = options.filename || "";
  const doc = new DOMParser().parseFromString(rawHtml || "", "text/html");
  const title = pickTitle(doc, filename);
  prepareDocument(doc);
  if (options.wholeDocument) doc.body.querySelectorAll("style,link,meta").forEach((element) => element.remove());
  const articleHtml = options.wholeDocument
    ? doc.body.innerHTML
    : normalizeImportedHtmlContent(doc.documentElement.outerHTML, { preferRemoteImages: false });
  const json = htmlToTiptapJsonString(articleHtml);
  let parsed: JSONContent | null;
  try {
    parsed = JSON.parse(json);
  } catch {
    parsed = null;
  }
  if (!parsed || parsed.type !== "doc" || !Array.isArray(parsed.content)) {
    throw new Error("HTML_CONVERT_FAILED");
  }
  return { title, content: JSON.stringify(parsed), contentText: tiptapPlainText(parsed) };
}
