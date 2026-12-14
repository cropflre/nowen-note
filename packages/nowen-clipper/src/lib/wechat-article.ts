import type { WechatArticleSnapshot } from "./protocol";

const ARTICLE_PATH = /^\/s(?:\/[A-Za-z0-9_-]+)?$/;
const ARTICLE_PARAMS = ["__biz", "mid", "idx", "sn", "chksm"];
const SESSION_PARAMS = /^(?:key|uin|pass_?ticket|wxtoken|appmsg_token|exportkey|session(?:id)?|token|cookie|poc_sid|wap_sid2)$/i;
const CONTENT_ATTRS = new Set(["title", "alt", "colspan", "rowspan", "width", "height"]);
const NON_ARTICLE_CONTENT = "script,style,noscript,iframe,frame,object,embed,template,form,input,button,video,audio,mpvoice,mpvideo,meta,link,svg,[hidden],[aria-hidden='true']";
const MAX_HTML_BYTES = 512 * 1024;

function publicArticleUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.origin !== "https://mp.weixin.qq.com" || url.username || url.password || !ARTICLE_PATH.test(url.pathname)) return null;
    if (url.pathname === "/s" && !ARTICLE_PARAMS.slice(0, 3).every((key) => url.searchParams.get(key))) return null;
    const result = new URL(url.pathname, url.origin);
    for (const key of ARTICLE_PARAMS) {
      const value = url.searchParams.get(key);
      if (value) result.searchParams.set(key, value);
    }
    return result;
  } catch { return null; }
}

function isHidden(element: Element, style?: CSSStyleDeclaration) {
  return element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true"
    || style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
}

function articleBody(doc: Document): HTMLElement | null {
  const body = doc.querySelector<HTMLElement>("#js_content");
  if (!body || doc.querySelector("#js_verify_page, #js_wx_verify, form[action*='secitptpage']")) return null;
  for (let element: HTMLElement | null = body; element; element = element.parentElement) {
    if (isHidden(element, doc.defaultView?.getComputedStyle(element))) return null;
  }
  return body;
}

function articleTitle(doc: Document): string {
  return (doc.querySelector("#activity-name")?.textContent?.trim() ||
    doc.querySelector("meta[property='og:title']")?.getAttribute("content")?.trim() ||
    doc.title.trim()).replace(/\s+/g, " ").slice(0, 300);
}

export function canClipWechatArticle(doc: Document): boolean {
  const body = articleBody(doc);
  return Boolean(publicArticleUrl(doc.URL) && body && articleTitle(doc)
    && (body.textContent?.trim() || body.querySelector("img[src], img[data-src]")));
}

function publicContentUrl(value: string | null, base: URL): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value, base);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    if (url.hostname === "mp.weixin.qq.com" && ARTICLE_PATH.test(url.pathname)) return publicArticleUrl(url.href)?.href ?? null;
    for (const key of Array.from(url.searchParams.keys())) {
      if (SESSION_PARAMS.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch { return null; }
}

export function extractWechatArticle(doc: Document): WechatArticleSnapshot | null {
  const currentUrl = publicArticleUrl(doc.URL);
  const body = articleBody(doc);
  const title = articleTitle(doc);
  if (!currentUrl || !body || !title) return null;

  // 仅接受源页面 head 声明的规范地址；正文中的链接不参与文章身份判断。
  const canonicalUrl = publicArticleUrl(doc.head.querySelector<HTMLLinkElement>("link[rel='canonical']")?.href ?? "");
  const url = currentUrl.pathname !== "/s" && canonicalUrl?.pathname === "/s" ? canonicalUrl : currentUrl;
  const clone = body.cloneNode(true) as HTMLElement;
  const originals = Array.from(body.querySelectorAll("*"));
  const elements = Array.from(clone.querySelectorAll("*"));
  for (const [index, element] of elements.entries()) {
    if (!clone.contains(element)) continue;
    if (element.matches(NON_ARTICLE_CONTENT) || isHidden(element, doc.defaultView?.getComputedStyle(originals[index]))) {
      element.remove();
      continue;
    }
    let link = null;
    const attribute = element.localName === "img" ? "src" : element.localName === "a" ? "href" : null;
    if (attribute) {
      const value = attribute === "src" ? element.getAttribute("data-src") || element.getAttribute("src") : element.getAttribute("href");
      link = publicContentUrl(value, url);
    }
    for (const name of element.getAttributeNames()) {
      if (!CONTENT_ATTRS.has(name)) element.removeAttribute(name);
    }
    if (attribute && link) element.setAttribute(attribute, link);
  }
  const comments = doc.createTreeWalker(clone, 128);
  const skipped: Node[] = [];
  while (comments.nextNode()) skipped.push(comments.currentNode);
  for (const comment of skipped) comment.parentNode?.removeChild(comment);

  if (!clone.textContent?.trim() && !clone.querySelector("img[src]")) return null;
  const html = clone.innerHTML;
  if (new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES) {
    throw new Error("当前公众号正文超过 512 KB，无法保存到微信收件箱。");
  }
  const accountName = doc.querySelector("#js_name")?.textContent?.trim().replace(/\s+/g, " ").slice(0, 100);
  const accountId = url.searchParams.get("__biz");
  return {
    url: url.href,
    ...(url === canonicalUrl ? { shortUrl: currentUrl.href } : {}),
    title,
    html,
    ...(accountName ? { accountName } : {}),
    ...(accountId && /^[A-Za-z0-9+/=]{8,128}$/.test(accountId) ? { accountId } : {}),
  };
}
