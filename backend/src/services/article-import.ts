import { Readability } from "@mozilla/readability";
import JSDOMParser from "@mozilla/readability/JSDOMParser.js";
import sanitize from "sanitize-html";
import { getDb } from "../db/schema.js";
import { hasPermission, resolveNotebookPermission } from "../middleware/acl.js";
import { sanitizeForImport } from "../lib/sanitizeHtml.js";
import { sniffRemoteImageMime } from "../lib/remote-image-security.js";
import { securePublicFetch } from "../plugins/secureRegistryFetch.js";
import type { PluginExecutionContext } from "../plugins/types.js";
import { ApplicationCommandGateway } from "./applicationCommandGateway.js";
import { saveDownloadedRemoteImageForNote } from "./remote-image-import.js";
import { cleanWeixinHtml, extractWeixinAuthor, extractWeixinContent, extractWeixinTitle, isWeixinVerificationPage, wechatArticleUrl } from "./wechat-article-extractor.js";

const MAX_ARTICLE_BYTES = 512 * 1024;
const WECHAT_HOST = "mp.weixin.qq.com";
const WECHAT_SESSION_PARAMETERS = new Set([
  "key", "uin", "pass_ticket", "appmsg_token", "poc_sid", "poc_token", "wap_sid2", "wxtoken", "sessionid",
]);
const ARTICLE_ERROR_STATUS: Record<string, number> = {
  CAPTURE_FETCH_FAILED: 502,
  CAPTURE_TOO_LARGE: 413,
  RESOURCE_FORBIDDEN: 403,
};

interface PreparedArticle { title: string; content: string }
interface WechatAccount { accountName: string | null; accountId: string | null }

function invalid(message: string, code = "INVALID_ARGUMENT"): never {
  throw Object.assign(new Error(message), { code, status: ARTICLE_ERROR_STATUS[code] ?? 400 });
}

async function fetchCapture(url: string, maxBytes: number, timeoutMs: number) {
  try { return await securePublicFetch(url, maxBytes, { timeoutMs }); }
  catch (error) {
    const code = (error as { code?: string }).code;
    invalid("网页采集请求失败", code === "REGISTRY_URL_DENIED" ? "CAPTURE_URL_DENIED" : code === "REGISTRY_PAYLOAD_TOO_LARGE" ? "CAPTURE_TOO_LARGE" : "CAPTURE_FETCH_FAILED");
  }
}

export function extractArticle(html: string, url: string): PreparedArticle & Partial<WechatAccount> {
  const source = new URL(url);
  let article: { title?: string | null; content?: string | null } | null;
  let account: WechatAccount | undefined;
  if (source.hostname === WECHAT_HOST) {
    if (isWeixinVerificationPage(html, url)) invalid("微信要求完成访问验证，当前请求未取得文章正文。请在本人微信内打开文章并完成验证", "CAPTURE_EXTRACTION_FAILED");
    const content = extractWeixinContent(html);
    if (!content.trim()) invalid("微信未返回文章正文，请确认文章可打开且未被删除", "CAPTURE_EXTRACTION_FAILED");
    article = { title: extractWeixinTitle(html), content };
    const pageAccountId = html.match(/\b(?:var\s+)?(?:biz|__biz)\s*=\s*["']([A-Za-z0-9+/=]+)["']/)?.[1];
    account = wechatAccount(source, extractWeixinAuthor(html), pageAccountId);
  } else {
    // Normalize HTML void tags for Readability's inert, standalone DOM parser.
    const normalized = sanitize(html, { allowedTags: false, allowedAttributes: false, allowVulnerableTags: true, exclusiveFilter: (frame) => ["script", "style", "noscript", "iframe", "object", "embed", "form", "base"].includes(frame.tag) });
    const document = new JSDOMParser().parse(normalized, url);
    article = new Readability(document, { maxElemsToParse: 25000 }).parse();
  }
  if (!article?.content) invalid("未找到可导入的文章正文", "CAPTURE_EXTRACTION_FAILED");
  return { title: String(article.title || source.hostname).slice(0, 300), content: prepareArticleContent(article.content, url), ...account };
}

function wechatAccount(url: URL, name: unknown, id: unknown): WechatAccount {
  const rawId = url.searchParams.get("__biz") || id;
  const rawName = typeof name === "string" ? name.replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() : "";
  return {
    accountName: rawName.slice(0, 100) || null,
    accountId: typeof rawId === "string" && /^[A-Za-z0-9+/_=-]{8,128}$/.test(rawId) ? rawId : null,
  };
}

function publicWeChatLink(address: URL): string {
  if (address.hostname !== WECHAT_HOST && !address.hostname.endsWith(".weixin.qq.com")) return address.href;
  if (address.hostname === WECHAT_HOST && /^\/s(?:\/|$)/.test(address.pathname)) return wechatArticleUrl(address.href).href;
  for (const key of address.searchParams.keys()) {
    if (WECHAT_SESSION_PARAMETERS.has(key.toLowerCase())) invalid("微信链接含有阅读会话参数");
  }
  return address.href;
}

function hasArticleText(content: string): boolean {
  return Boolean(sanitize(content, { allowedTags: [], allowedAttributes: {} }).trim());
}

function articleImageSources(content: string): Set<string> {
  const sources = new Set<string>();
  sanitize(content, {
    allowedTags: ["img"], allowedAttributes: { img: ["src"] },
    transformTags: {
      img: (tagName, attribs) => {
        if (attribs.src?.startsWith("https://")) sources.add(attribs.src);
        return { tagName, attribs };
      },
    },
  });
  return sources;
}

function prepareArticleContent(raw: string, url: string, allowImageOnly = false): string {
  const content = sanitizeForImport(sanitize(raw, {
    allowedTags: false, allowedAttributes: false, allowVulnerableTags: true,
    transformTags: {
      img: (tagName, attribs) => {
        const source = attribs["data-src"] || attribs.src;
        try { if (source) attribs.src = publicWeChatLink(new URL(source, url)); else delete attribs.src; } catch { delete attribs.src; }
        return { tagName, attribs };
      },
      a: (tagName, attribs) => {
        if (attribs.href) { try { attribs.href = publicWeChatLink(new URL(attribs.href, url)); } catch { delete attribs.href; } }
        return { tagName, attribs };
      },
    },
  }));
  if (!hasArticleText(content) && (!allowImageOnly || !articleImageSources(content).size)) invalid("文章正文为空", "CAPTURE_EXTRACTION_FAILED");
  if (Buffer.byteLength(content) > MAX_ARTICLE_BYTES) invalid("提取后的正文超过 512KB", "CAPTURE_TOO_LARGE");
  return content;
}

export function prepareWechatArticleSnapshot(input: { url: string; title: unknown; html: unknown; accountName?: unknown; accountId?: unknown }) {
  if (typeof input.title !== "string" || !input.title.trim() || typeof input.html !== "string") invalid("当前网页没有可剪藏的微信文章");
  if (Buffer.byteLength(input.html) > MAX_ARTICLE_BYTES) invalid("文章正文超过 512KB", "CAPTURE_TOO_LARGE");
  const url = wechatArticleUrl(input.url);
  if (isWeixinVerificationPage(input.html, url.href)) invalid("请先在原网页完成微信访问验证", "CAPTURE_EXTRACTION_FAILED");
  return {
    url: url.href,
    title: input.title.trim().slice(0, 300),
    content: prepareArticleContent(cleanWeixinHtml(input.html), url.href, true),
    ...wechatAccount(url, input.accountName, input.accountId),
  };
}

function requireWritableNotebook(notebookId: string, userId: string) {
  const access = resolveNotebookPermission(notebookId, userId);
  const notebook = getDb().prepare("SELECT workspaceId FROM notebooks WHERE id=? AND isDeleted=0").get(notebookId) as { workspaceId: string | null } | undefined;
  if (!notebook || !hasPermission(access.permission, "write")) invalid("无权在目标笔记本创建笔记", "RESOURCE_FORBIDDEN");
  return notebook;
}

export async function importArticleUrl(context: PluginExecutionContext, input: Record<string, unknown>) {
  if (typeof input.url !== "string" || typeof input.notebookId !== "string") invalid("url / notebookId 必须是字符串");
  requireWritableNotebook(input.notebookId, context.userId);
  const tags = input.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 20 || tags.some((tag) => typeof tag !== "string" || !tag.trim() || tag.length > 100)) invalid("tags 必须是最多 20 个标签名称");
  if (input.comment !== undefined && (typeof input.comment !== "string" || input.comment.length > 5000)) invalid("comment 最多 5000 字符");
  const response = await fetchCapture(input.url, 2 * 1024 * 1024, 10000);
  if (response.contentType && !/^text\/html\b|^application\/xhtml\+xml\b/i.test(response.contentType)) invalid("URL 不是 HTML 网页", "CAPTURE_EXTRACTION_FAILED");
  const article = extractArticle(response.body.toString("utf8"), response.finalUrl);
  const sourceUrl = publicWeChatLink(new URL(response.finalUrl));
  const note = await savePreparedArticle(context, article, sourceUrl, input.notebookId, {
    tags, comment: typeof input.comment === "string" ? input.comment : undefined,
  });
  const { notebookId: _notebookId, ...saved } = note;
  return article.accountName === undefined ? saved : { ...saved, accountName: article.accountName, accountId: article.accountId };
}

export async function saveWechatArticleSnapshot(
  context: PluginExecutionContext,
  article: ReturnType<typeof prepareWechatArticleSnapshot>,
  notebookId: string,
  noteId: string,
  requireAuthorization?: () => void,
) {
  return savePreparedArticle(context, article, article.url, notebookId, { noteId, requireAuthorization });
}

async function savePreparedArticle(
  context: PluginExecutionContext,
  article: PreparedArticle,
  sourceUrl: string,
  notebookId: string,
  options: { tags?: string[]; comment?: string; noteId?: string; requireAuthorization?: () => void },
) {
  requireWritableNotebook(notebookId, context.userId);
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const escapedUrl = escape(sourceUrl);
  const footer = `<p><a href="${escapedUrl}">${escapedUrl}</a></p>${options.comment ? `<p>${escape(options.comment)}</p>` : ""}`;
  const sources = articleImageSources(article.content);
  // Fetch every image through the same pinned public transport. No DOM/network loader.
  const images = new Map<string, { buffer: Buffer; mimeType: string; filename: string; finalUrl: string }>();
  const candidates = [...sources].slice(0, 10);
  await Promise.all(candidates.map(async (url) => {
    try {
      const result = await fetchCapture(url, 2 * 1024 * 1024, 3000);
      const mimeType = sniffRemoteImageMime(result.body);
      if (mimeType) images.set(url, { buffer: result.body, mimeType, filename: "article-image", finalUrl: result.finalUrl });
    } catch { /* Keep readable text if a remote image is unavailable or denied. */ }
  }));
  const imageOnly = options.noteId && !hasArticleText(article.content);
  if (imageOnly && !images.size) invalid("当前文章的图片无法读取，请检查原文后重试", "CAPTURE_EXTRACTION_FAILED");
  const commands = new ApplicationCommandGateway();
  const user = getDb().prepare("SELECT isDisabled FROM users WHERE id=?").get(context.userId) as { isDisabled: number } | undefined;
  if (!user || user.isDisabled) invalid("用户已禁用或不存在", "RESOURCE_FORBIDDEN");
  options.requireAuthorization?.();
  const notebook = requireWritableNotebook(notebookId, context.userId);
  const withoutRemoteImages = (content: string, replacements = new Map<string, string>()) => sanitizeForImport(sanitize(content, {
    allowedTags: false, allowedAttributes: false, allowVulnerableTags: true,
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    transformTags: { "*": (tagName, attribs) => { delete attribs.style; for (const key of Object.keys(attribs)) if (key.startsWith("data-")) delete attribs[key]; return { tagName, attribs }; },
      img: (tagName, attribs) => ({ tagName, attribs: { alt: attribs.alt || "", ...(replacements.has(attribs.src) ? { src: replacements.get(attribs.src)! } : {}) } }),
      video: () => ({ tagName: "span", attribs: {} }), audio: () => ({ tagName: "span", attribs: {} }), source: () => ({ tagName: "span", attribs: {} }) },
  }));
  // 纯图片正文随首次写入保存，避免附件写入失败时只留下一个原文链接。
  const embeddedImages = imageOnly ? new Map(Array.from(images, ([url, image]) => [
    url, `data:${image.mimeType};base64,${image.buffer.toString("base64")}`,
  ] as const)) : undefined;
  const note = await commands.createNote(context.userId, {
    ...(options.noteId ? { id: options.noteId } : {}),
    notebookId, title: article.title, contentFormat: "html", content: withoutRemoteImages(article.content, embeddedImages) + footer,
  }, context);
  if (embeddedImages) {
    return { id: String(note.id), notebookId, title: article.title, imagesImported: embeddedImages.size, imagesSkipped: sources.size - embeddedImages.size };
  }
  const replacements = new Map<string, string>();
  for (const [url, downloaded] of images) {
    options.requireAuthorization?.();
    try {
      const image = await saveDownloadedRemoteImageForNote({ downloaded, sourceUrl: url, noteId: note.id, userId: context.userId, workspaceId: notebook.workspaceId, uploadSource: "capture" });
      replacements.set(url, image.url);
    } catch { /* A failed image must not lose the captured text. */ }
  }
  if (replacements.size) {
    options.requireAuthorization?.();
    try {
      await commands.updateNote(context.userId, note.id, { content: withoutRemoteImages(article.content, replacements) + footer, contentFormat: "html", version: note.version, writeSource: "plugin-capture" }, context);
    } catch (error) {
      // 浏览器已剪藏的正文可能被另一端打开编辑；旧版本的图片更新不覆盖新正文。
      if (!options.noteId || (error as { code?: string })?.code !== "VERSION_CONFLICT") throw error;
      replacements.clear();
    }
  }
  for (const name of new Set(options.tags?.map((tag) => tag.trim()))) {
    const tag = getDb().prepare("SELECT id FROM tags WHERE userId=? AND workspaceId IS ? AND name=?").get(context.userId, notebook.workspaceId, name) as { id: string } | undefined;
    const created = tag || await commands.createTag(context.userId, { name, workspaceId: notebook.workspaceId }, context);
    await commands.setNoteTag(context.userId, note.id, created.id, true, context);
  }
  return { id: String(note.id), notebookId, title: article.title, imagesImported: replacements.size, imagesSkipped: sources.size - replacements.size };
}
