import { wechatCaptureApi, PLUGIN_CONTRIBUTIONS_CHANGED_EVENT } from "./pluginApi";
import { invalidateNotebooks } from "./notebookInvalidation";

export const WECHAT_CAPTURE_CHANGED_EVENT = "nowen:wechat-capture-changed";
export const WECHAT_CAPTURE_SETTINGS_EVENT = PLUGIN_CONTRIBUTIONS_CHANGED_EVENT;

export const WECHAT_ARTICLE_INPUT_LIMIT = 16384;

export function parseWechatArticleInput(text: string):
  { links: string[]; issue?: never } | { links?: never; issue: "linkMissing" | "tooManyLinks" | "textTooLong" } {
  if (text.length > WECHAT_ARTICLE_INPUT_LIMIT) return { issue: "textTooLong" };
  const found = new Set<string>();
  for (const match of text.matchAll(/https:\/\/[^\s<>"'，。；！？）】]+/gi)) {
    try {
      const url = new URL(match[0].replace(/[),.;!?]+$/, "").replace(/&amp;/g, "&"));
      if (url.hostname !== "mp.weixin.qq.com" || url.port || url.username || url.password || !/^\/s(?:\/[A-Za-z0-9_-]+)?$/.test(url.pathname)) continue;
      if (url.pathname === "/s" && !["__biz", "mid", "idx"].every((key) => url.searchParams.get(key))) continue;
      const clean = new URL(url.origin + url.pathname);
      for (const key of ["__biz", "mid", "idx", "sn", "chksm"]) if (url.searchParams.has(key)) clean.searchParams.set(key, url.searchParams.get(key)!);
      found.add(clean.href);
      if (found.size > 20) return { issue: "tooManyLinks" };
    } catch { /* A pasted message may include non-URL text. */ }
  }
  return found.size ? { links: [...found] } : { issue: "linkMissing" };
}

export function wechatArticleLinks(text: string): string[] {
  return parseWechatArticleInput(text).links ?? [];
}

export async function collectWechatArticles(text: string) {
  const result = await wechatCaptureApi.collect(text);
  notifyWechatCaptureChanged();
  return result;
}

export async function savePastedWechatArticle(url: string, title: string, body: string) {
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error("Article text is empty");
  const html = lines.map((line) => {
    const paragraph = document.createElement("p");
    paragraph.textContent = line;
    return paragraph.outerHTML;
  }).join("");
  const result = await wechatCaptureApi.clip({ url, title: title.trim() || Array.from(lines[0]).slice(0, 80).join(""), html });
  notifyWechatCaptureChanged();
  return result;
}

function notifyWechatCaptureChanged() {
  invalidateNotebooks("create");
  window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", { detail: { reason: "wechat-inbox" } }));
  window.dispatchEvent(new Event(WECHAT_CAPTURE_CHANGED_EVENT));
}

// Automatic reads never trigger a browser permission request. A paste event works
// even when clipboard-read is unavailable (HTTP LAN, Safari, mobile WebViews).
export async function readWechatClipboard(): Promise<string[]> {
  const desktop = (window as Window & { nowenDesktop?: { readWechatArticleClipboard?: () => Promise<string> } }).nowenDesktop;
  if (desktop?.readWechatArticleClipboard) return wechatArticleLinks(await desktop.readWechatArticleClipboard());
  if (!document.hasFocus() || !navigator.clipboard?.readText || !navigator.permissions?.query) return [];
  try {
    const permission = await navigator.permissions.query({ name: "clipboard-read" as PermissionName });
    if (permission.state !== "granted") return [];
    return wechatArticleLinks(await navigator.clipboard.readText());
  } catch { return []; }
}
