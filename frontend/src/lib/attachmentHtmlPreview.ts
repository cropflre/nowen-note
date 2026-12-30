import { hasInlineInteraction } from "./htmlLesson";
const REMOVED_TAGS = [
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
].join(",");

const URL_ATTRS = new Set([
  "href",
  "src",
  "xlink:href",
  "action",
  "formaction",
  "poster",
]);

const CSP_META_CONTENT = "script-src 'none'; object-src 'none'; base-uri 'none';";
const LAZY_IMAGE_ATTRS = ["data-src", "data-original", "data-lazy-src", "data-actualsrc"];
// 公众号正文 #js_content 默认 visibility:hidden，靠脚本显示；沙箱禁用脚本后整页空白。
const REVEAL_CSS = [
  "html,body{visibility:visible!important;opacity:1!important}",
  "#js_content,.rich_media_content,#page-content,.rich_media_area_primary{visibility:visible!important;opacity:1!important}",
].join("");
const HIDDEN_ROOT_STYLE_RE = /^(?:display:none|visibility:hidden|opacity:0(?:\.0+)?)(?:!important)?$/i;

function tryDecode(bytes: Uint8Array, label: string, fatal = false): string | null {
  try {
    // stream: true 让 Range 截断在多字节字符中间时不被误判为非法 UTF-8。
    return new TextDecoder(label, { fatal }).decode(bytes, { stream: fatal });
  } catch {
    return null;
  }
}

function declaredCharset(bytes: Uint8Array, contentType?: string | null): string | null {
  // <meta charset> 与 http-equiv Content-Type 都写在文件开头；按 ASCII 兼容方式嗅探。
  const head = new TextDecoder("windows-1252").decode(bytes.subarray(0, 4096));
  const meta = head.match(/<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9._:-]+)/i);
  if (meta) return meta[1].toLowerCase();
  const header = String(contentType || "").match(/charset\s*=\s*["']?([A-Za-z0-9._:-]+)/i);
  return header ? header[1].toLowerCase() : null;
}

/**
 * 按 BOM → 合法 UTF-8 → `<meta charset>` / Content-Type → GB18030 的顺序解码 HTML 附件。
 *
 * 合法 UTF-8 优先，兼容转码后忘改 meta 的导出文件；未声明且非 UTF-8 时按 GBK 超集兜底。
 */
export function decodeHtmlAttachmentBytes(
  input: ArrayBuffer | Uint8Array,
  contentType?: string | null,
): { text: string; charset: string } {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes), charset: "utf-8" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes), charset: "utf-16le" };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes), charset: "utf-16be" };
  }
  const utf8 = tryDecode(bytes, "utf-8", true);
  if (utf8 !== null) return { text: utf8, charset: "utf-8" };
  const declared = declaredCharset(bytes, contentType);
  if (declared && !/^utf-?8$/i.test(declared)) {
    const text = tryDecode(bytes, declared);
    if (text !== null) return { text, charset: declared };
  }
  const gb = tryDecode(bytes, "gb18030");
  if (gb !== null) return { text: gb, charset: "gb18030" };
  return { text: new TextDecoder("utf-8").decode(bytes), charset: "utf-8" };
}

export function isDangerousUrl(raw: string): boolean {
  // 去除 ASCII 空白与控制字符，防止 `java\nscript:` 等绕过。
  // eslint-disable-next-line no-control-regex -- URL 预览协议检查必须过滤这些字符。
  const normalized = raw.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  return (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:text/html") ||
    normalized.startsWith("data:application/xhtml+xml")
  );
}

function isExternalLink(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("mailto:");
}

/** 懒加载图片只有 data-src，没有脚本时补成真实地址。 */
function resolveLazyImages(doc: Document): void {
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const current = (img.getAttribute("src") || "").trim();
    const placeholder = !current
      || /^data:image\/svg\+xml/i.test(current)
      || (/^data:image\/gif/i.test(current) && current.length < 512);
    if (!placeholder) continue;
    for (const attr of LAZY_IMAGE_ATTRS) {
      const value = (img.getAttribute(attr) || "").trim();
      if (/^(?:https?:)?\/\//i.test(value)) {
        img.setAttribute("src", value.startsWith("//") ? `https:${value}` : value);
        break;
      }
    }
  }
}

/** 去掉 html/body 上靠脚本才撤销的隐藏样式（display:none、visibility:hidden、opacity:0）。 */
function unhideRootElements(doc: Document): void {
  for (const el of [doc.documentElement, doc.body]) {
    if (!el) continue;
    el.removeAttribute("hidden");
    const style = el.getAttribute("style");
    if (!style) continue;
    const kept = style.split(";").filter((rule) => !HIDDEN_ROOT_STYLE_RE.test(rule.replace(/\s+/g, "")));
    if (kept.join(";") !== style) el.setAttribute("style", kept.join(";"));
  }
}

function hasVisibleContent(doc: Document): boolean {
  const body = doc.body;
  if (!body) return false;
  if (body.querySelector("img[src],svg,video,canvas,picture,table,hr,input,textarea")) return true;
  // <style> / <noscript> 等节点的文字不会显示，不能算作正文。
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node.textContent || "").trim() && !node.parentElement?.closest("style,noscript,template,title")) return true;
  }
  return false;
}

export interface AttachmentHtmlPreview {
  srcDoc: string;
  /** 没有任何静态正文（通常是完全依赖脚本渲染的页面）。 */
  hasVisibleContent: boolean;
  interactive: boolean;
}

/**
 * 剥离脚本、内嵌框架、内联事件与危险协议，保留 `<style>` 与原排版 DOM。
 * 附件预览与 HTML 笔记导入共用；显示时仍须放进禁用脚本的沙箱 iframe。
 */
export function stripActiveHtmlContent(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll(REMOVED_TAGS))) {
    el.remove();
  }

  for (const meta of Array.from(doc.querySelectorAll("meta[http-equiv]"))) {
    const equiv = (meta.getAttribute("http-equiv") || "").trim().toLowerCase();
    if (equiv === "refresh" || equiv === "content-security-policy") {
      meta.remove();
    }
  }

  for (const el of Array.from(doc.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc") {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRS.has(name) && isDangerousUrl(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }

    if (el.tagName === "A") {
      const href = el.getAttribute("href");
      if (href && isExternalLink(href)) {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
    }
  }
}

/**
 * 为附件 HTML 预览生成隔离的 `srcDoc` 文档。
 *
 * 与 `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` 配合使用：
 * 保留 `<style>` 与完整排版，同时剥离脚本、内联事件与危险协议作为纵深防御；
 * 并撤销「靠脚本才显示」的隐藏样式、补全懒加载图片，避免禁用脚本后整页空白。
 */
export function prepareAttachmentHtmlPreview(rawHtml: string): AttachmentHtmlPreview {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");
  const interactive = hasInlineInteraction(doc);
  stripActiveHtmlContent(doc);

  resolveLazyImages(doc);
  unhideRootElements(doc);
  const visible = hasVisibleContent(doc);

  const head = doc.head || doc.documentElement.insertBefore(doc.createElement("head"), doc.body);
  const cspMeta = doc.createElement("meta");
  cspMeta.setAttribute("http-equiv", "Content-Security-Policy");
  cspMeta.setAttribute("content", CSP_META_CONTENT);
  head.insertBefore(cspMeta, head.firstChild);
  // 公众号等图床拒绝带外站 Referer 的请求。
  const referrerMeta = doc.createElement("meta");
  referrerMeta.setAttribute("name", "referrer");
  referrerMeta.setAttribute("content", "no-referrer");
  head.insertBefore(referrerMeta, cspMeta.nextSibling);

  const reveal = doc.createElement("style");
  reveal.setAttribute("data-nowen-preview-reveal", "");
  reveal.textContent = REVEAL_CSS;
  (doc.body || doc.documentElement).appendChild(reveal);

  return {
    srcDoc: `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`,
    hasVisibleContent: visible,
    interactive,
  };
}

export function sanitizeAttachmentHtmlForPreview(rawHtml: string): string {
  return prepareAttachmentHtmlPreview(rawHtml).srcDoc;
}
