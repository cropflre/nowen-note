import { Hono } from "hono";
import { v4 as uuid } from "uuid";
import crypto from "crypto";
import dns from "dns";
import { promisify } from "util";
import { getDb } from "../db/schema";
import { createDeduplicatedAttachmentRow, ensureAttachmentsDir, findExistingDedupAttachment, MIME_TO_EXT } from "./attachments";
import { deleteAttachmentObject, writeAttachmentObject } from "../services/attachment-storage";
import { sanitizeForImport } from "../lib/sanitizeHtml";
import { createKnowledgeChild, KnowledgeTreeError } from "../services/knowledgeTree";
import { canViewNoteThroughFolderPasswords, resolveUnlockedFolderNodeIds } from "../lib/knowledgeTreePasswordAccess";
import { findAttachmentOutsideToken } from "../services/apiTokenAttachmentAccess";
import { isWeixinVerificationPage, wechatArticleUrl, extractWeixinTitle, extractWeixinAuthor, extractWeixinPublishDate, extractWeixinContent, stripTags } from "../services/wechat-article-extractor.js";

const app = new Hono();

// SEC-IMPORT-01: SSRF/DoS 防护
const DNS_TIMEOUT_MS = 3000;
const SAFE_FETCH_TIMEOUT_MS = 10_000;
// 微信整页内含大量脚本，解压后可超过 5 MiB，实际导入的正文仍单独限长。
const MAX_HTML_SIZE = 10 * 1024 * 1024;
const MAX_CONTENT_SIZE = 5 * 1024 * 1024;
const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const MAX_IMAGES_PER_ARTICLE = 50;
const resolve4 = promisify(dns.resolve4);
const resolve6 = promisify(dns.resolve6);

function isPrivateOrReservedIp(ip: string): boolean {
  if (/^127\./.test(ip)) return true;
  if (/^10\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^169\.254\./.test(ip)) return true;
  if (/^0\./.test(ip)) return true;
  if (ip === "::1") return true;
  if (/^[fF][cCdD]/.test(ip)) return true;
  if (/^[fF][eE][89abAB]/.test(ip)) return true;
  return false;
}

async function checkDnsSafety(hostname: string): Promise<{ safe: boolean; error?: string }> {
  try {
    const ips: string[] = [];
    try { ips.push(...(await Promise.race([resolve4(hostname), new Promise<never>((_, r) => setTimeout(() => r(new Error("timeout")), DNS_TIMEOUT_MS))]))); } catch {}
    try { ips.push(...(await Promise.race([resolve6(hostname), new Promise<never>((_, r) => setTimeout(() => r(new Error("timeout")), DNS_TIMEOUT_MS))]))); } catch {}
    if (ips.length === 0) return { safe: false, error: "DNS 解析失败" };
    for (const ip of ips) {
      if (isPrivateOrReservedIp(ip)) return { safe: false, error: `域名指向私有 IP: ${ip}` };
    }
    return { safe: true };
  } catch (err: any) {
    return { safe: false, error: `DNS 检查失败: ${err?.message || err}` };
  }
}

async function safeFetch(url: string, options: { deadline: number; maxBytes: number; headers: Record<string, string> }): Promise<Response> {
  const timeout = Math.min(SAFE_FETCH_TIMEOUT_MS, options.deadline - Date.now());
  if (timeout <= 0) throw new Error("导入超时");
  // 超时覆盖响应体读取，避免图片只返回响应头时拖住整个导入。
  const res = await fetch(url, { headers: options.headers, signal: AbortSignal.timeout(timeout), redirect: "follow" });
  if (Number(res.headers.get("content-length")) > options.maxBytes) {
    await res.body?.cancel();
    throw new Error("响应体过大");
  }
  return res;
}

async function safeReadBody(res: Response, maxSize: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalSize = 0;
  const reader = res.body?.getReader();
  if (!reader) throw new Error("无法读取响应体");
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      totalSize += chunk.length;
      if (totalSize > maxSize) {
        await reader.cancel();
        throw new Error("响应体过大");
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

interface UrlImportRequest {
  url: string;
  notebookId?: string;
  parentId?: string | null;
}

// ---------- 图片下载到附件库 ----------

ensureAttachmentsDir();

const EXT_BY_BUFFER_MAGIC: Array<[RegExp, string, string]> = [
  // [前缀魔数（hex）, mime, ext]
  [/^ffd8ff/i, "image/jpeg", "jpg"],
  [/^89504e47/i, "image/png", "png"],
  [/^47494638/i, "image/gif", "gif"],
  [/^52494646.{8}57454250/i, "image/webp", "webp"],
];

function detectMimeFromBuffer(buf: Buffer, fallbackMime?: string): { mime: string; ext: string } {
  const head = buf.slice(0, 12).toString("hex");
  for (const [re, mime, ext] of EXT_BY_BUFFER_MAGIC) {
    if (re.test(head)) return { mime, ext };
  }
  if (fallbackMime) {
    const m = fallbackMime.toLowerCase().split(";")[0].trim();
    const ext = MIME_TO_EXT[m];
    if (ext) return { mime: m, ext };
  }
  return { mime: "image/jpeg", ext: "jpg" };
}

/**
 * 真正下载图片并落到 attachments 目录 & DB。
 * 复用 attachments.ts 的"按内容 hash 去重"思路，命中已有附件则直接复用。
 * 失败抛出，由调用方决定是否回退到原 URL。
 */
// 微信"此图片来自微信公众平台 未经允许不可引用"占位图的内容 hash 黑名单。
// 命中则视作下载失败，避免把占位图当真实图存进附件库。
// 列表会随微信侧调整，新发现的 hash 直接追加即可。
const WEIXIN_PLACEHOLDER_HASHES = new Set<string>([
  // 中文版 470x349 占位图（最常见）
]);

async function downloadImageToAttachment(
  imageUrl: string,
  userId: string,
  noteId: string,
  workspaceId: string | null,
  deadline: number,
): Promise<string> {
  // SEC-IMPORT-01: 使用安全 fetch（带超时和大小限制）
  const res = await safeFetch(imageUrl, {
    deadline,
    maxBytes: MAX_IMAGE_SIZE,
    headers: {
      Referer: "https://mp.weixin.qq.com/",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await safeReadBody(res, MAX_IMAGE_SIZE);
  if (buf.length === 0) throw new Error("空图片");

  const { mime, ext } = detectMimeFromBuffer(buf, res.headers.get("content-type") || undefined);
  const hash = crypto.createHash("sha256").update(buf).digest("hex");

  // 反盗链占位图识别：命中已知占位图 hash 直接抛错；
  // 同时对 <2KB 且尺寸明显异常（content-length 极小）的也保留怀疑——
  // 这里用纯 hash 黑名单更稳妥，避免误杀真实小图标。
  if (WEIXIN_PLACEHOLDER_HASHES.has(hash)) {
    throw new Error("命中微信反盗链占位图");
  }

  const db = getDb();
  // 同 user + 同 workspace + 同 hash 且物理文件真实存在才复用，为当前 note 复制新元数据行。
  const dedup = await findExistingDedupAttachment({ userId, workspaceId, hash });

  if (dedup) {
    const clone = createDeduplicatedAttachmentRow({
      source: dedup,
      noteId,
      userId,
      workspaceId,
      filename: dedup.filename || `${uuid()}.${ext}`,
      hash,
    });
    return clone.url;
  }

  const id = uuid();
  const filename = `${id}.${ext}`;
  await writeAttachmentObject(filename, buf, mime);

  try {
    db.prepare(
      `INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, workspaceId, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, noteId, userId, filename, mime, buf.length, filename, workspaceId, hash);
  } catch (err) {
    // DB 失败回滚磁盘
    try { await deleteAttachmentObject(filename); } catch { /* ignore */ }
    throw err;
  }

  return `/api/attachments/${id}`;
}

/**
 * 替换正文 HTML 里的微信图片 URL：
 *   <img data-src="https://mmbiz.qpic.cn/..." ...> →
 *   <img src="/api/attachments/<id>" ...>
 * 同时清掉懒加载相关的 data-* 属性，避免编辑器加载时还触发懒加载脚本。
 */
async function rewriteImages(
  html: string,
  userId: string,
  noteId: string,
  workspaceId: string | null,
  deadline: number,
): Promise<{ html: string; downloaded: number; failed: number }> {
  const imgRe = /<img\b[^>]*>/gi;
  const tags = html.match(imgRe) || [];
  // 收集 (原标签, 远端URL) 二元组并去重 URL
  const urlMap = new Map<string, string>(); // remoteUrl -> localUrl
  const tasks: Array<{ tag: string; url: string }> = [];

  for (const tag of tags) {
    // 微信图片真实地址有多个候选属性，按优先级取：
    //   data-src（懒加载主流写法）→ data-original-src（少数模板）→ src（兜底）
    const dataSrc = /data-src=["']([^"']+)["']/i.exec(tag);
    const dataOrig = /data-original-src=["']([^"']+)["']/i.exec(tag);
    const src = /\bsrc=["']([^"']+)["']/i.exec(tag);
    let url =
      (dataSrc && dataSrc[1]) ||
      (dataOrig && dataOrig[1]) ||
      (src && src[1]);
    if (!url) continue;
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:\/\//i.test(url)) continue;
    // SEC-IMPORT-01: 限制图片数量
    if (urlMap.size >= MAX_IMAGES_PER_ARTICLE) break;
    tasks.push({ tag, url });
    urlMap.set(url, "");
  }

  let downloaded = 0;
  let failed = 0;

  // 并发上限 4，避免对 mmbiz 打太猛
  const remoteUrls = Array.from(urlMap.keys());
  const concurrency = 4;
  for (let i = 0; i < remoteUrls.length; i += concurrency) {
    const batch = remoteUrls.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (u) => {
        try {
          const local = await downloadImageToAttachment(u, userId, noteId, workspaceId, deadline);
          urlMap.set(u, local);
          downloaded++;
        } catch {
          urlMap.set(u, u); // 失败保留原 URL
          failed++;
        }
      }),
    );
  }

  // 重新拼回 HTML：逐个替换原标签
  let out = html;
  for (const { tag, url } of tasks) {
    const local = urlMap.get(url) || url;
    const isLocal = local.startsWith("/api/attachments/");
    // 移除 data-src，把 src 设为本地附件
    let newTag = tag
      .replace(/\sdata-src=["'][^"']*["']/gi, "")
      .replace(/\sdata-original-src=["'][^"']*["']/gi, "")
      .replace(/\sdata-w=["'][^"']*["']/gi, "")
      .replace(/\sdata-type=["'][^"']*["']/gi, "");
    if (/\bsrc=["']/i.test(newTag)) {
      newTag = newTag.replace(/\bsrc=["'][^"']*["']/i, `src="${local}"`);
    } else {
      newTag = newTag.replace(/^<img\b/i, `<img src="${local}"`);
    }
    // 下载失败回退到原 mmbiz URL 时，加 referrerpolicy="no-referrer"
    // 让浏览器请求该图时不带 Referer——mmbiz 反盗链对"无 Referer"是放行的，
    // 反而比"带不对的 Referer"更容易拿到真实图片。
    if (!isLocal && !/\breferrerpolicy=/i.test(newTag)) {
      newTag = newTag.replace(/^<img\b/i, `<img referrerpolicy="no-referrer"`);
    }
    out = out.replace(tag, () => newTag);
  }

  return { html: out, downloaded, failed };
}

// ---------- 主路由 ----------

app.post("/", async (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "请先登录" }, 401);
  const { url: input, notebookId, parentId } = (await c.req.json().catch(() => null) ?? {}) as UrlImportRequest;
  const invalidParent = parentId != null && (typeof parentId !== "string" || !parentId.trim());
  const invalidNotebook = notebookId !== undefined && (typeof notebookId !== "string" || !notebookId.trim());
  if (invalidParent || invalidNotebook || (parentId !== undefined && notebookId !== undefined)) {
    return c.json({ error: "导入目标无效" }, 400);
  }
  const workspace = c.req.query("workspaceId");
  const workspaceId = workspace && workspace !== "personal" ? workspace : null;
  const deadline = Date.now() + 24_000; // 前端 POST 30 秒超时，给写入与回包留出时间
  let url: string;
  try {
    url = wechatArticleUrl(typeof input === "string" ? input : "").href;
  } catch {
    return c.json({ error: "请填写完整的微信公众号文章链接" }, 400);
  }
  const dnsCheck = await checkDnsSafety("mp.weixin.qq.com");
  if (!dnsCheck.safe) {
    return c.json({ error: "无法安全连接微信公众平台", code: "WECHAT_ARTICLE_UNAVAILABLE" }, 403);
  }

  let html: string;
  try {
    // SEC-IMPORT-01: 使用安全 fetch（带超时和大小限制）
    const resp = await safeFetch(url, {
      deadline,
      maxBytes: MAX_HTML_SIZE,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
    });
    if (!resp.ok) {
      return c.json({ error: `获取文章失败: HTTP ${resp.status}`, code: "WECHAT_ARTICLE_UNAVAILABLE" }, 502);
    }
    const buf = await safeReadBody(resp, MAX_HTML_SIZE);
    html = buf.toString("utf-8");
    if (isWeixinVerificationPage(html, resp.url || url)
      || (!/id=["']js_content["']/.test(html) && /环境异常|访问过于频繁/.test(html))) {
      return c.json({ error: "微信要求访问验证，未取得文章正文", code: "WECHAT_ARTICLE_UNAVAILABLE" }, 400);
    }
  } catch (error) {
    const message = error instanceof Error && error.message === "响应体过大" ? "文章页面过大" : "暂时无法连接微信公众平台";
    return c.json({ error: message, code: "WECHAT_ARTICLE_UNAVAILABLE" }, 502);
  }

  const rawContent = extractWeixinContent(html);
  if (!rawContent && /该内容已被发布者删除/.test(html)) return c.json({ error: "文章已被发布者删除" }, 400);
  if (Buffer.byteLength(rawContent) > MAX_CONTENT_SIZE) {
    return c.json({ error: "文章正文过大", code: "WECHAT_ARTICLE_UNAVAILABLE" }, 413);
  }
  const sanitizedContent = sanitizeForImport(rawContent);
  const contentText = stripTags(sanitizedContent).slice(0, 2000);
  if (!contentText && !/<img\b/i.test(sanitizedContent)) {
    return c.json({ error: "未能提取微信文章正文", code: "WECHAT_ARTICLE_UNAVAILABLE" }, 400);
  }

  const title = extractWeixinTitle(html);
  const author = extractWeixinAuthor(html);
  const publishDate = extractWeixinPublishDate(html);
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const meta = [
    author ? `作者：${escape(author)}` : "",
    publishDate ? `发布：${escape(publishDate)}` : "",
    `来源：<a href="${escape(url)}" target="_blank" rel="noopener">${escape(url)}</a>`,
  ].filter(Boolean).join(" · ");
  const header = `<blockquote><p>${meta}</p></blockquote>`;
  const db = getDb();
  const noteId = uuid();
  const initialContent = header + sanitizedContent;
  // 文章正文由外部网页决定，限定范围的 Token 不能借它引入自己读不到的附件。
  if (findAttachmentOutsideToken(c.req.header("X-Api-Token-Id"), userId, initialContent)) {
    return c.json({ error: "文章引用了 Token 无权读取的附件", code: "API_TOKEN_RESOURCE_DENIED" }, 403);
  }
  try {
    db.transaction(() => {
      // 加号菜单显式传 null 表示根目录。旧版数据管理和 MCP 仍可按笔记本导入。
      let target = parentId;
      if (target === undefined) {
        const id = notebookId || db.prepare(
          "SELECT id FROM notebooks WHERE userId=? AND workspaceId IS ? AND name=? AND isDeleted=0",
        ).pluck().get(userId, workspaceId, "导入的文章") as string | undefined;
        target = id ? `notebook:${id}` : createKnowledgeChild({
          actorUserId: userId, workspaceId, parentId: null, nodeType: "folder", title: "导入的文章",
        }).id;
      }
      createKnowledgeChild({ actorUserId: userId, workspaceId, parentId: target, nodeType: "note", noteId, title });
      const unlocked = resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"));
      if (!canViewNoteThroughFolderPasswords(db, noteId, unlocked)) {
        throw new KnowledgeTreeError("FOLDER_UNLOCK_REQUIRED", 403, "请先解锁目标目录");
      }
      // 首次提交就保存完整正文，避免图片下载中断留下空笔记。
      db.prepare("UPDATE notes SET content = ?, contentText = ?, contentFormat = 'html' WHERE id = ?")
        .run(initialContent, contentText, noteId);
    })();
  } catch (error) {
    if (error instanceof KnowledgeTreeError) return c.json({ error: error.message, code: error.code }, error.status);
    return c.json({ error: "写入笔记失败" }, 500);
  }

  const note = db.prepare("SELECT notebookId, workspaceId, userId FROM notes WHERE id=?").get(noteId) as {
    notebookId: string; workspaceId: string | null; userId: string;
  };
  const { html: bodyHtml, downloaded, failed } = await rewriteImages(
    sanitizedContent, note.userId, noteId, note.workspaceId, deadline,
  );
  if (bodyHtml !== sanitizedContent) {
    // 等待图片期间用户可能已在另一端编辑，不能覆盖新正文。
    db.prepare(`UPDATE notes SET content = ?, updatedAt = datetime('now')
      WHERE id = ? AND content = ? AND contentFormat = 'html' AND isTrashed = 0`)
      .run(header + bodyHtml, noteId, initialContent);
  }

  return c.json({
    success: true, noteId, title, author, publishDate, parentId,
    notebookId: note.notebookId, images: { downloaded, failed },
  }, 201);
});

export default app;
