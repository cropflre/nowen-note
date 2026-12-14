import sanitize from "sanitize-html";

const WEIXIN_WIDGET_TAGS = new Set([
  "svg",
  "mp-common-profile",
  "mp-common-product",
  "mp-common-cps",
  "mp-common-ad",
  "mpcpc",
  "mp-style-type",
]);

const WEIXIN_AD_CLASS_RE =
  /(?:^|\s)(?:mp_profile_iframe_wrp|wx_profile_card|js_ad_area|ad_area|rich_media_ad|wx_ad_area|mp_ad_area|mpcpc)(?:\s|$)/i;

const WEIXIN_AD_PLUGINS = new Set([
  "mpprofile",
  "mpcpc",
  "mpproduct",
  "mpcps",
  "mpad",
]);

const INLINE_WATERMARK_TAGS = new Set([
  "span", "font", "b", "strong", "i", "em", "u", "s", "small", "sub", "sup", "mark",
]);

// 零宽空格 / 零宽非连接符 / 双向控制字符（常见文本盲水印），保留 \u200D 以免破坏复合 emoji。
const INVISIBLE_WATERMARK_CHARS_RE = /[\u200B\u200C\u200E\u200F\u2060\uFEFF\u202A-\u202E\u2066-\u2069]+/g;

function parseInlineStyle(style: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!style) return map;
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

function isHiddenWatermarkElement(tag: string, attribs: Record<string, string>, hasMedia: boolean): boolean {
  const styles = parseInlineStyle(attribs.style);
  if (styles.size === 0) return false;

  // CSS display:none / opacity:0 无法被后代恢复可见，整棵子树都是不可见噪音或盲水印
  if (styles.get("display") === "none") return true;
  const opacity = styles.get("opacity");
  if (opacity !== undefined && Number.parseFloat(opacity) === 0) return true;

  // 0x0 + overflow:hidden 裁切容器（常见隐藏水印盒子）
  const overflow = styles.get("overflow");
  if (
    !hasMedia &&
    overflow === "hidden" &&
    (isZeroDimension(styles.get("height")) ||
      isZeroDimension(styles.get("max-height")) ||
      isZeroDimension(styles.get("width")) ||
      isZeroDimension(styles.get("max-width")))
  ) {
    return true;
  }

  // font-size:0 / color:transparent 仅作用于无媒体的内联文字节点，
  // 避免误删微信排版模板里用 font-size:0 消间隙的外层容器（内部含 <img> 或重置字号的子块）。
  if (!hasMedia && INLINE_WATERMARK_TAGS.has(tag)) {
    if (isZeroDimension(styles.get("font-size"))) return true;
    if (isTransparentColor(styles.get("color"))) return true;
  }

  return false;
}

function stripSvgWatermarkBackground(style: string): string {
  const kept: string[] = [];
  for (const decl of style.split(";")) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const val = trimmed.slice(colon + 1).trim();
    if ((prop === "background-image" || prop === "background") && /data:image\/svg\+xml/i.test(val)) {
      continue;
    }
    kept.push(trimmed);
  }
  return kept.join(";");
}

/**
 * 清理微信公众号正文中的结构化非正文噪音：
 * - 平台广告位、公众号名片、返佣商品、隐藏样式元数据等自定义组件
 * - 不可见盲水印 / 防抄袭隐藏文字节点（display:none、opacity:0、内联 font-size:0 / color:transparent、0×0 overflow:hidden）
 * - SVG 内联文本泄漏与 CSS data:image/svg+xml 背景水印
 * - 零宽/双向控制字符盲水印
 *
 * 保守策略：不按启发式关键词删作者手写的正文段落，避免误伤真实内容。
 */
export function cleanWeixinHtml(html: string): string {
  if (!html) return "";
  const cleaned = sanitize(html, {
    allowedTags: false,
    allowedAttributes: false,
    allowVulnerableTags: true,
    transformTags: {
      "*": (tagName, attribs) => {
        if (attribs.style && /data:image\/svg\+xml/i.test(attribs.style)) {
          const nextStyle = stripSvgWatermarkBackground(attribs.style);
          if (nextStyle) attribs.style = nextStyle;
          else delete attribs.style;
        }
        return { tagName, attribs };
      },
    },
    exclusiveFilter: (frame) => {
      const tag = frame.tag.toLowerCase();
      if (WEIXIN_WIDGET_TAGS.has(tag)) return true;
      const cls = frame.attribs.class || "";
      if (cls && WEIXIN_AD_CLASS_RE.test(cls)) return true;
      const plugin = (frame.attribs["data-pluginname"] || "").trim().toLowerCase();
      if (plugin && WEIXIN_AD_PLUGINS.has(plugin)) return true;
      return isHiddenWatermarkElement(tag, frame.attribs, frame.mediaChildren.length > 0);
    },
  });
  return cleaned.replace(INVISIBLE_WATERMARK_CHARS_RE, "");
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

export function wechatArticleUrl(value: string): URL {
  const fail = (message: string): never => {
    throw Object.assign(new Error(message), { code: "INVALID_ARTICLE_URL", status: 400 });
  };
  let url: URL;
  try { url = new URL(value.replace(/&amp;/g, "&")); } catch { return fail("请填写公众号文章链接"); }
  if (url.protocol !== "https:" || url.hostname !== "mp.weixin.qq.com" || url.port || url.username || url.password || !/^\/s(?:\/[A-Za-z0-9_-]+)?$/.test(url.pathname)) fail("请填写 mp.weixin.qq.com 的 HTTPS 文章链接");
  if (url.pathname === "/s" && !["__biz", "mid", "idx"].every((key) => url.searchParams.get(key))) fail("文章链接不完整");
  const cleaned = new URL(url.origin + url.pathname);
  for (const key of ["__biz", "mid", "idx", "sn", "chksm"]) if (url.searchParams.has(key)) cleaned.searchParams.set(key, url.searchParams.get(key)!);
  return cleaned;
}

export function isWeixinVerificationPage(html: string, url: string): boolean {
  return new URL(url).pathname === "/mp/wappoc_appmsgcaptcha"
    || /<[^>]+\bid=["']js_verify["'][^>]*>/i.test(html);
}

export function extractWeixinTitle(html: string): string {
  const m = html.match(/<h[12][^>]*id=["']activity-name["'][^>]*>([\s\S]*?)<\/h[12]>/i);
  if (m && m[1]) return stripTags(m[1]) || "未命名文章";
  const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (t && t[1]) return stripTags(t[1]) || "未命名文章";
  return "未命名文章";
}

export function extractWeixinAuthor(html: string): string | undefined {
  const m = html.match(/<(a|span|strong)\b[^>]*\bid=["']js_name["'][^>]*>([\s\S]*?)<\/\1>/i);
  if (m?.[2]) {
    const v = stripTags(m[2]);
    return v || undefined;
  }
  return undefined;
}

export function extractWeixinPublishDate(html: string): string | undefined {
  // 新版微信：<em id="publish_time">；老版本：var ct = "1700000000"
  const m = html.match(/<em[^>]*id=["']publish_time["'][^>]*>([\s\S]*?)<\/em>/i);
  if (m && m[1]) {
    const v = stripTags(m[1]);
    if (v) return v;
  }
  const ct = html.match(/var\s+ct\s*=\s*["'](\d+)["']/);
  if (ct && ct[1]) {
    const sec = parseInt(ct[1], 10);
    if (!isNaN(sec)) return new Date(sec * 1000).toISOString().slice(0, 10);
  }
  return undefined;
}

/**
 * 抽取正文 div#js_content。
 * 微信正文嵌套很深，简单的 /<div id="js_content">(.*?)<\/div>/ 会在第一个内层 </div>
 * 处截断，必须做"匹配深度"的扫描。
 */
export function extractWeixinContent(html: string): string {
  const startRe = /<div[^>]*id=["']js_content["'][^>]*>/i;
  const startMatch = startRe.exec(html);
  if (!startMatch) return "";
  const startIdx = startMatch.index + startMatch[0].length;

  // 从 startIdx 开始，按 <div> / </div> 配对，找到与 js_content 对应的关闭标签
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = startIdx;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0][1] === "/") {
      depth--;
      if (depth === 0) {
        return cleanWeixinHtml(html.slice(startIdx, m.index));
      }
    } else {
      depth++;
    }
  }
  // 没找到闭合，兜底返回剩余
  return cleanWeixinHtml(html.slice(startIdx));
}
