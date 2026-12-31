import agentRouter from "./routes/agent";
import { serve } from "@hono/node-server";
import "./runtime/knowledge-tree-migration-bootstrap";
import "./runtime/task-stats-hardening";
import "./runtime/notebook-publication";
import "./runtime/knowledge-tree";
import { Hono } from "hono";
import { requestErrorTracing, handleUnhandledRequestError } from "./middleware/request-error";
import wechatCaptureRouter from "./routes/wechat-capture.js";
import wechatAssistantRouter, { createWechatAssistantCallbackRouter } from "./routes/wechat-assistant.js";
import pluginInboundRouter from "./routes/plugin-inbound.js";
import { cors } from "hono/cors";
import { requestLogMiddleware } from "./middleware/request-logging";
import { compress } from "hono/compress";
import path from "path";
import fs from "fs";
import { IDENTITY_HEADERS, verifyLoginToken, getCachedAuthUser, setCachedAuthUser } from "./lib/auth-security";
import knowledgeTreeRouter from "./routes/knowledge-tree";
import notebooksRouter from "./routes/notebooks";
import notesRouter from "./routes/notes";
import htmlAttachmentNotesRouter from "./routes/htmlAttachmentNotes";
import { handleCurrentUser, handlePublicSettings } from "./routes/web-bootstrap";
import migrationsRouter from "./routes/migrations";
import aiMemoryRouter from "./routes/ai-memory";
import migrationUploadsRouter from "./routes/migration-uploads";
import { recoverMigrationUploadSessions } from "./services/migrationUploads";
import { recoverMigrations } from "./services/migrationService";
import trashRouter from "./routes/trash";
import noteTemplatesRouter from "./routes/note-templates";
import offlineSyncRouter from "./routes/offline-sync";
import syncV2Router from "./routes/sync-v2";
import syncV2BlobRouter from "./routes/sync-v2-blob";
import syncV2DiaryBlobRouter from "./routes/sync-v2-diary-blob";
import syncLocalRouter from "./routes/sync-local";
import { createClipperRouters } from "./routes/clipper-local";
import blocksRouter from "./routes/blocks";
import tagsRouter from "./routes/tags";
import searchRouter from "./routes/search";
import tasksRouter from "./routes/tasks";
import exportRouter from "./routes/export";
import { handleMarkdownExportDownload } from "./services/markdownExportJobs";
import dataFileRouter from "./routes/data-file";
import settingsRouter from "./routes/settings";
import fontsRouter from "./routes/fonts";
import { directAttachmentConnectOrigin } from "./services/attachment-storage";
import attachmentsRouter, { handleDownloadAttachment, handleNamedImageAttachment, handleShortFileShareAttachment } from "./routes/attachments";
import taskBlobRouter from "./routes/sync-v2-task-blob";
import taskAttachmentsRouter, { handleDownloadTaskAttachment } from "./routes/task-attachments";
import taskRemindersRouter from "./routes/task-reminders";
import taskProjectsRouter from "./routes/task-projects";
import taskTemplatesRouter from "./routes/task-templates";
import taskDependenciesRouter from "./routes/task-dependencies";
import taskCalendarRouter, { handlePublicTaskCalendarFeed } from "./routes/task-calendar";
import habitsRouter from "./routes/habits";
import financeRouter from "./routes/finance";
import novelStudioRouter from "./routes/novel-studio";
import folderSyncRouter from "./routes/folder-sync";
import attachmentFoldersRouter from "./routes/attachment-folders";
import filesRouter from "./routes/files";
import micloudRouter from "./routes/micloud";
import oppoCloudRouter from "./routes/oppocloud";
import icloudRouter from "./routes/icloud";
import mindmapsRouter from "./routes/mindmaps";
import mindmapFoldersRouter from "./routes/mindmap-folders";
import sheetsRouter from "./routes/sheets";
import excelsRouter from "./routes/excels";
import diaryRouter, { handleDownloadDiaryImage } from "./routes/diary";
import journalsRouter from "./routes/journals";
import urlImportRouter from "./routes/url-import";

import aiRouter from "./routes/ai";
import sharedAIProfilesRouter from "./routes/shared-ai-profiles";
import aiTaskPlanRouter from "./routes/ai-task-plan";
import voiceRouter from "./routes/voice";
import pluginsRouter, { pluginAppDocumentResponse } from "./routes/plugins";
import { getApplicationV3FeatureFlags } from "./plugins/applicationV3";
import pluginStudioRouter from "./routes/plugin-studio";
import pluginExecutionsRouter from "./routes/plugin-executions";
import automationsRouter from "./routes/automations";
import automationWebhookRouter from "./automation/webhookTrigger";
import webhooksRouter from "./routes/webhooks";
import taskDigestRouter, { dispatchScheduledTaskDigests } from "./routes/task-digest";
import auditRouter from "./routes/audit";
import logsRouter from "./routes/logs";
import systemDiagnosticsRouter from "./routes/system-diagnostics";
import backupsRouter, { handleFullBackupJobDownload } from "./routes/backups";
import emailRouter from "./routes/email";
import { sharesRouter, sharedRouter } from "./routes/shares";
import workspacesRouter from "./routes/workspaces";
import workspaceIssuesRouter from "./routes/workspace-issues";
import notificationsRouter from "./routes/notifications";
import authRouter from "./routes/auth";
import onboardingRouter from "./routes/onboarding";
import usersRouter from "./routes/users";
import tokensRouter from "./routes/tokens";
import { createEmbeddedMcpRouter, createMcpSettingsRouter, createMcpOAuthRouter, resolveInternalMcpToken } from "./mcp";
import userPreferencesRouter from "./routes/user-preferences";
import versionRouter, { resolveAppVersion } from "./routes/version";
import releasesRouter from "./routes/releases";
import { seedDatabase } from "./db/seed";
import { initApiTokensTable, looksLikeApiToken, resolveApiToken } from "./lib/api-tokens";
import { enforceApiTokenAccess } from "./middleware/api-token-resource-scope";
import { getDb, closeDb } from "./db/schema";
import { userSessionsRepository } from "./repositories";
import { generateOpenAPISpec } from "./services/openapi";
import { getBackupManager } from "./services/backup";
import { attachRealtimeServer, broadcastToUser, getRealtimeStats, shutdownRealtime } from "./services/realtime";
import { isLocalFirstSyncV2Enabled } from "./sync/flag";
import { setSyncBroadcaster } from "./sync/notify";
import { installLocalNoteSyncHooks } from "./services/localNoteSyncHooks";
import { startSyncChangeNoticeFlusher, syncChangeNoticeMiddleware } from "./sync/feedNotifier";
import { resetChangeFeedSuppression } from "./sync/suppression";
import { recoverInflightMutations } from "./sync/outbox";
import { recoverStuckUploads } from "./sync/attachments";
import { reconcileSyncEngine, stopSyncEngine, suspendServerLocalSync } from "./sync/runtime";
import { getYjsStats } from "./services/yjs";
import { initWebhookTables } from "./services/webhook";
import { initAuditTables } from "./services/audit";
import { initErrorLogTables, installServerConsoleLogCapture } from "./services/error-logs";
import { publishMdns, stopMdns } from "./services/discovery";
import { startEmbeddingWorker, stopEmbeddingWorker } from "./services/embedding-worker";
import { initVecStore, reindexAllVectors, isVecAvailable } from "./services/vec-store";
import { startCalendarExportScheduler, stopCalendarExportScheduler } from "./services/calendar-export";
import { DEFAULT_NATIVE_CORS_ORIGINS, resolveCorsOrigin, resolveCorsOrigins } from "./lib/cors-policy";
import { automationEventCaptureMiddleware } from "./automation/eventCapture";
import { automationRuntime } from "./automation/runtime";
import { recoverPluginUpdates } from "./plugins/pluginUpdateRecovery";
import { getPluginService } from "./plugins/pluginService";
import { unrestrictedHost } from "./plugins/unrestrictedHost";
import {
  createStaticAssetHeaders,
  inlineScriptSources,
  isStaticAssetNotModified,
} from "./lib/static-asset-response";

import { startEmbeddedAI } from "./runtime/embedded-ai";
import { serverDoubao } from "./runtime/server-doubao";
import { serverWorkBuddy } from "./runtime/server-workbuddy";
import { shutdownDesktopAI } from "./services/local-cli";
import { identifyDesktopAI, bindDesktopAI, desktopAI } from "./runtime/desktop-ai";
const app = new Hono();
app.use("*", identifyDesktopAI);

// Preserve legacy route-level error payloads; normalize only uncaught exceptions.
app.onError(handleUnhandledRequestError);
// 身份头只能由鉴权写入。最外层先删掉请求自带的同名头，登录前的公开接口和错误日志都读不到伪造的身份。
app.use("*", async (c, next) => {
  for (const name of IDENTITY_HEADERS) c.req.raw.headers.delete(name);
  await next();
});
app.use("*", requestErrorTracing);

function normalizeProxyCompatibilityPath(pathname: string): string {
  if (pathname === "/public/api" || pathname.startsWith("/public/api/")) {
    return pathname.slice("/public".length) || "/api";
  }
  if (pathname === "/publicapi" || pathname.startsWith("/publicapi/")) {
    return `/api${pathname.slice("/publicapi".length)}`;
  }
  return pathname;
}

// Lucky/Nginx 的 proxy_pass .../public 可能把 /api/* 改写成
// /public/api/* 或 /publicapi/*。只接受这两个精确前缀并重新进入原 API
// 路由，确保 JWT、ACL、限流和公开/私有路由边界全部保持不变。
app.use("*", async (c, next) => {
  const target = new URL(c.req.url);
  const normalizedPath = normalizeProxyCompatibilityPath(target.pathname);
  if (normalizedPath === target.pathname) {
    await next();
    return;
  }

  const compatibilityPath = target.pathname.startsWith("/public/api")
    ? "/public/api"
    : "/publicapi";
  target.pathname = normalizedPath;
  const forwardedHeaders = new Headers(c.req.raw.headers);
  forwardedHeaders.set("X-Request-Id", c.get("requestId"));
  const init: RequestInit & { duplex?: "half" } = {
    method: c.req.raw.method,
    headers: forwardedHeaders,
    redirect: c.req.raw.redirect,
    signal: c.req.raw.signal,
  };
  if (c.req.raw.method !== "GET" && c.req.raw.method !== "HEAD") {
    init.body = c.req.raw.body;
    init.duplex = "half";
  }
  const response = await app.fetch(new Request(target.toString(), init));
  const headers = new Headers(response.headers);
  headers.set("X-Nowen-Proxy-Compatibility-Path", compatibilityPath);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});

const isProd = process.env.NODE_ENV === "production";
const corsOrigins = resolveCorsOrigins();

const corsMiddleware = cors({
  origin: (origin) => {
    return resolveCorsOrigin({ origin, isProd, corsOrigins });
  },
  allowMethods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowHeaders: ["Content-Type", "X-User-Id", "Authorization", "X-Login-Token", "X-Sudo-Token", "X-Folder-Unlock-Tokens", "X-Connection-Id", "X-Share-Session", "X-Requested-With", "X-Request-Id", "X-Export-Filename", "X-Nowen-Client"],
  exposeHeaders: [
    "X-Nowen-Proxy-Compatibility-Path",
    "X-Request-Id",
    "X-Total-Count",
    "X-Limit",
    "X-Offset",
    "X-Has-More",
  ],
  credentials: true,
});
app.use("*", (c, next) => c.req.path === "/mcp" || c.req.path.startsWith("/mcp/") ? next() : corsMiddleware(c, next));

if (isProd) {
  if (corsOrigins.length > 0) {
    console.log(`[CORS] 生产模式白名单: ${corsOrigins.join(", ")}；默认原生客户端来源: ${DEFAULT_NATIVE_CORS_ORIGINS.join(", ")}`);
  } else {
    console.log(`[CORS] 生产模式：允许默认原生客户端来源: ${DEFAULT_NATIVE_CORS_ORIGINS.join(", ")}；如需网页跨域请配置 CORS_ORIGINS`);
  }
} else {
  console.log("[CORS] 开发模式：允许所有来源");
}

// HTTP 响应压缩（gzip/deflate）。
//   - API JSON 和前端 JS/CSS 等可压缩响应统一处理；
//   - threshold 默认 1KB，小响应不压缩，图片等不可压缩类型会由中间件自动跳过；
//   - 静态资源同时设置长期缓存和条件请求，刷新时优先命中浏览器缓存或返回 304。
app.use("*", compress());

// Log unsuccessful HTTP requests only by default. Do not print signed URLs.
// Registered after compress() so error_logs can read uncompressed JSON error messages.
// Capability callbacks are excluded even when logging is temporarily verbose.
app.use("*", (c, next) => (c.req.path.startsWith("/oauth/") || c.req.path === "/api/mcp/oauth/consent" || c.req.path.startsWith("/api/plugin-inbound/") || c.req.path === "/api/wechat-assistant/callback") ? next() : requestLogMiddleware(c, next));

// 初始化数据库
getDb();
seedDatabase();
try {
  const recovery = recoverPluginUpdates();
  if (recovery.recovered > 0 || recovery.disabled > 0) {
    console.log(`[plugins] 更新恢复完成：recovered=${recovery.recovered}, disabled=${recovery.disabled}`);
  }
} catch (error) {
  console.error("[plugins] 更新恢复失败，插件执行服务不会提前启动:", error);
  throw error;
}

// 提前创建 webhooks / audit_logs 表。
// 这两张表原本是"路由被访问时懒初始化"，但 notes/notebooks/tasks 等路由会在写操作中
// 同步调用 emitWebhook() / logAudit()，如果用户从未访问过 /api/webhooks 或 /api/audit，
// 表就不存在，会在每次写操作时打印：
//   [Webhook] 事件分发错误: no such table: webhooks
//   [Audit] 日志记录失败: no such table: audit_logs
// 在启动时强制建表即可消除这些噪音日志。CREATE TABLE IF NOT EXISTS 幂等，重复调用无害。
try { initWebhookTables(); } catch (e) { console.warn("[init] initWebhookTables failed:", e); }
try { initAuditTables(); } catch (e) { console.warn("[init] initAuditTables failed:", e); }
try { initErrorLogTables(); } catch (e) { console.warn("[init] initErrorLogTables failed:", e); }
if (process.env.NODE_ENV !== "test") {
  installServerConsoleLogCapture();
}
try { initApiTokensTable(getDb()); } catch (e) { console.warn("[init] initApiTokensTable failed:", e); }

// Same port, no child process or second externally exposed listener.
app.route("/", createMcpOAuthRouter());
app.route("/mcp", createEmbeddedMcpRouter(request => app.fetch(request)));

// 认证路由（无需 JWT）
app.route("/api/auth", authRouter);

// TASK-CALENDAR-SUBSCRIBE-01-RV1: 公开 ICS 订阅端点（无需 JWT）
// 注册在 auth middleware 之前，让手机系统日历可以直接订阅。
app.get("/api/calendar/ics/:token", handlePublicTaskCalendarFeed);

// 分享公开访问路由（无需 JWT）
// Phase 5: 速率限制 — 防止暴力破解密码和恶意轮询
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

app.use("/api/shared/*", async (c, next) => {
  const ip = c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || "unknown";
  const now = Date.now();
  const windowMs = 60000; // 1分钟窗口
  const maxRequests = 60;  // 每分钟最多60次

  const entry = rateLimitMap.get(ip);
  if (entry && entry.resetAt > now) {
    if (entry.count >= maxRequests) {
      return c.json({ error: "请求过于频繁，请稍后重试" }, 429);
    }
    entry.count++;
  } else {
    rateLimitMap.set(ip, { count: 1, resetAt: now + windowMs });
  }

  // 定期清理过期条目（每1000次请求清理一次）
  if (rateLimitMap.size > 1000) {
    for (const [key, val] of rateLimitMap.entries()) {
      if (val.resetAt <= now) rateLimitMap.delete(key);
    }
  }

  // Phase 5: 安全响应头
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("X-XSS-Protection", "1; mode=block");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");

  // SEC-XSS-01-C: CSP 兜底防御 stored XSS
  c.header(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' ws: wss:",
      "media-src 'self' blob: https:",
      "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.bilibili.com https://v.qq.com https://player.vimeo.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );

  await next();
});

// 密码验证接口加强速率限制（每分钟最多10次）
const passwordRateLimitMap = new Map<string, { count: number; resetAt: number }>();

app.use("/api/shared/*/verify", async (c, next) => {
  const ip = c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || "unknown";
  const now = Date.now();
  const windowMs = 60000;
  const maxAttempts = 10;

  const entry = passwordRateLimitMap.get(ip);
  if (entry && entry.resetAt > now) {
    if (entry.count >= maxAttempts) {
      return c.json({ error: "密码验证过于频繁，请1分钟后重试" }, 429);
    }
    entry.count++;
  } else {
    passwordRateLimitMap.set(ip, { count: 1, resetAt: now + windowMs });
  }

  await next();
});

app.route("/api/shared", sharedRouter);

// 健康检查（无需 JWT）
// version 字段动态读取根 package.json / ENV，避免常年停在 1.0.0 误导运维。
app.get("/api/health", (c) => c.json({
  status: "ok",
  service: "nowen-note",
  version: resolveAppVersion(),
}));

// 版本信息 & GitHub 最新 release（无需 JWT）
//
// 这两个接口需要在 JWT 中间件**之前**挂：
//   - 前端 UpdateNotifier 在未登录状态也要能轮询版本；
//   - 关于页 / 登录页都可能展示最新发布信息。
// 故意放在 health 旁边；与 /api/auth 不同的是它们是完全公开的只读查询，
// 不涉及写操作、不记录审计日志。
app.route("/api/version", versionRouter);
app.route("/api/releases", releasesRouter);

// OpenAPI 规范（无需 JWT）
app.get("/api/openapi.json", (c) => c.json(generateOpenAPISpec()));

// 站点设置（GET 无需 JWT，允许未登录时加载品牌信息）
app.get("/api/settings", handlePublicSettings);

// 字体文件下载 & 字体列表（无需 JWT，@font-face 浏览器请求不带 Authorization）
app.get("/api/fonts", (c) => {
  const db = getDb();
  const rows = db.prepare(
    "SELECT id, name, fileName, format, createdAt FROM custom_fonts ORDER BY createdAt DESC"
  ).all();
  return c.json(rows);
});
app.get("/api/fonts/file/:id", (c) => {
  const id = c.req.param("id");
  const db = getDb();
  const row = db.prepare("SELECT id, fileName, format FROM custom_fonts WHERE id = ?").get(id) as any;
  if (!row) return c.json({ error: "字体不存在" }, 404);

  const fontsDir = path.join(process.env.ELECTRON_USER_DATA || path.join(process.cwd(), "data"), "fonts");
  const filePath = path.join(fontsDir, `${row.id}.${row.format}`);
  if (!fs.existsSync(filePath)) return c.json({ error: "字体文件丢失" }, 404);

  const mimeMap: Record<string, string> = {
    otf: "font/otf", ttf: "font/ttf", otc: "font/collection",
    ttc: "font/collection", woff: "font/woff", woff2: "font/woff2",
  };
  const buffer = fs.readFileSync(filePath);
  return new Response(buffer, {
    headers: {
      "Content-Type": mimeMap[row.format] || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
});

// 附件下载（无需 JWT）。
//   - <img src="/api/attachments/<id>"> 浏览器请求不会自动带 Authorization，
//     走 JWT 中间件必然 401。和字体一样把下载 handler 注册在 JWT 中间件之前。
//   - 授权靠附件 id 不可枚举（uuid）保护；详细权衡见 routes/attachments.ts 顶部注释。
app.get("/api/attachments/:id", handleDownloadAttachment);
app.get("/api/attachments/:id/:filename{image\\.[a-z]+}", handleNamedImageAttachment);
app.get("/api/f/:key", handleShortFileShareAttachment);

// 导出任务生成的 ZIP 使用随机 256-bit capability token 下载。
// 浏览器原生下载请求无法携带 localStorage 中的 Authorization header，因此必须在
// JWT 中间件之前注册；token 不可枚举、30 分钟过期，且响应禁止缓存。
app.get("/api/export/download/:token", handleMarkdownExportDownload);

// 完整系统备份使用同款随机能力令牌，避免 response.blob() 再占用一份浏览器内存。
app.get("/api/backups/full-download/:token", handleFullBackupJobDownload);

// 任务附件下载（无需 JWT），与 attachments 同款"id 不可枚举"授权模型。
// 任务列表里的图片缩略图通过 <img src="/api/task-attachments/<id>"> 拉取。
app.get("/api/task-attachments/:id", handleDownloadTaskAttachment);

// 说说图片下载（同样不走 JWT，凭签名地址授权；带登录凭证的请求放行给 diaryRouter）。
//   注意路径具体：/api/diary/attachments/:id，必须比 diaryRouter（在 JWT 之后挂的
//   /api/diary/*）注册得**更早**，否则会被 JWT 中间件拦截。
app.get("/api/diary/attachments/:id", handleDownloadDiaryImage);

// 高熵 capability token + 可选 HMAC，自身完成鉴权；外部系统不会携带 Nowen JWT。
app.route("/api/automation/webhooks", automationWebhookRouter);
app.route("/api/plugin-inbound", pluginInboundRouter);
app.route("/api/wechat-assistant", createWechatAssistantCallbackRouter());

// Only the fixed clipper operations accept an independent, limited grant.
const clipper = createClipperRouters();
app.route("/api/local/clipper", clipper.channel);

// JWT 鉴权中间件：保护所有 /api/* 路由（auth 和 health 已在上方注册，不受影响）
//
// 安全加固（C3）：
//   - 校验 JWT 签名后，还要查 DB 确认用户仍存在、未被禁用，并且 JWT 里的
//     tokenVersion（tver）与 DB 中的一致；禁用 / 改密 / factory-reset 会 bump
//     tokenVersion，从而让所有旧 token 立即失效。
//   - 为避免每个请求都撞 DB，做了一个 60s 的轻量缓存（在 lib/auth-security 中）。
//     用户状态变更（禁用、改密、删除、bumpTokenVersion）路径上会主动 invalidate，
//     确保敏感操作即时生效；其它场景最多 60s 自然过期。
function lookupUserForAuth(userId: string) {
  const cached = getCachedAuthUser(userId);
  if (cached) return cached;

  const db = getDb();
  const row = db
    .prepare("SELECT username, tokenVersion, isDisabled, role FROM users WHERE id = ?")
    .get(userId) as
    | { username: string; tokenVersion: number; isDisabled: number; role: string | null }
    | undefined;
  if (!row) return null;

  const entry = {
    username: row.username,
    tokenVersion: row.tokenVersion ?? 0,
    isDisabled: row.isDisabled ?? 0,
    role: row.role || "user",
  };
  setCachedAuthUser(userId, entry);
  return entry;
}

// Phase 6: lastSeenAt 更新节流（同一 session 60 秒内只写一次 DB）。
//
//   单机部署内存 Map 足够；多实例部署时每个实例最多写一次/分钟 × 实例数，依旧可接受。
const SESSION_TOUCH_INTERVAL_MS = 60_000;
const sessionLastTouched = new Map<string, number>();
function touchSessionLastSeen(sessionId: string) {
  const now = Date.now();
  const last = sessionLastTouched.get(sessionId) || 0;
  if (now - last < SESSION_TOUCH_INTERVAL_MS) return;
  sessionLastTouched.set(sessionId, now);
  try {
    userSessionsRepository.updateLastSeen(sessionId);
  } catch {
    /* 更新失败不阻塞请求 */
  }
  // 防止 Map 无限增长：超过 5000 条时清理过期条目
  if (sessionLastTouched.size > 5000) {
    const cutoff = now - SESSION_TOUCH_INTERVAL_MS * 10;
    for (const [k, v] of sessionLastTouched.entries()) {
      if (v < cutoff) sessionLastTouched.delete(k);
    }
  }
}

app.get("/api/plugin-ui-v3/:ticket", pluginAppDocumentResponse);
// API V4 插件：前端文件与静态资源和 Nowen 自身的前端文件一样公开；/public/ 下的路由供外部回调使用，不携带登录身份。
app.get("/api/ext-assets/:pluginId/*", unrestrictedHost.handleAssetRequest);
app.all("/api/ext/:pluginId/public/*", unrestrictedHost.handlePublicRequest);

app.use("/api/*", async (c, next) => {
  // Identity context is server-owned, including when the verified token has no scopes.
  for (const name of IDENTITY_HEADERS) {
    c.req.raw.headers.delete(name);
  }
  const authHeader = c.req.header("Authorization");

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json({ error: "未授权，请先登录", code: "UNAUTHENTICATED" }, 401);
  }

  const token = authHeader.slice(7);

  // ===== 分支 1：Personal API Token（长期凭证，浏览器剪藏 / CLI / 自动化脚本用） =====
  //
  //   - 以 "nkn_" 前缀区分，避免与 JWT 混淆
  //   - 走 DB 查询（hash 比对），命中即下发 X-User-Id
  //   - 不走 user_sessions / tokenVersion 体系（token 有独立的 revokedAt / expiresAt）
  //   - 仍然要校验用户未禁用、未删除
  const internalMcp = resolveInternalMcpToken(c.req.raw, token);
  if (internalMcp || looksLikeApiToken(token)) {
    const ipForAudit =
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
      c.req.header("x-real-ip") ||
      "";
    const resolved = internalMcp || resolveApiToken(getDb(), token, ipForAudit);
    if (!resolved) {
      return c.json({ error: "API Token 无效或已吊销", code: "API_TOKEN_INVALID" }, 401);
    }
    const user = lookupUserForAuth(resolved.userId);
    if (!user) {
      return c.json({ error: "账号不存在或已被删除", code: "USER_NOT_FOUND" }, 401);
    }
    if (user.isDisabled) {
      return c.json({ error: "该账号已被禁用，请联系管理员", code: "ACCOUNT_DISABLED" }, 403);
    }
    c.req.raw.headers.set("X-User-Id", resolved.userId);
    c.req.raw.headers.set("X-Auth-Mode", "api-token");
    c.req.raw.headers.set("X-Api-Token-Id", resolved.tokenId);
    c.req.raw.headers.set("X-Api-Resource-Mode", resolved.resourceMode);
    if (resolved.scopes.length > 0) {
      c.req.raw.headers.set("X-Api-Scopes", resolved.scopes.join(","));
    }
    await next();
    return;
  }

  // ===== 分支 2：登录 JWT（原逻辑，不动） =====
  const payload = verifyLoginToken(token);
  if (!payload || !payload.userId) {
    return c.json({ error: "Token 无效或已过期", code: "TOKEN_INVALID" }, 401);
  }

  // C3: DB 校验 —— 用户存在 + 未被禁用 + tokenVersion 一致
  const user = lookupUserForAuth(payload.userId);
  if (!user) {
    return c.json({ error: "账号不存在或已被删除", code: "USER_NOT_FOUND" }, 401);
  }
  if (user.isDisabled) {
    return c.json({ error: "该账号已被禁用，请联系管理员", code: "ACCOUNT_DISABLED" }, 403);
  }
  if ((payload.tver ?? 0) !== user.tokenVersion) {
    return c.json(
      { error: "会话已失效，请重新登录", code: "TOKEN_REVOKED" },
      401,
    );
  }

  // Phase 6: 会话级校验
  //
  //   - 登录成功时会生成一条 user_sessions 记录并把 id 放进 JWT 的 jti；
  //   - 被"单端下线"时把 revokedAt 置为非 NULL → 这里检测到就拒绝；
  //   - 旧 token 没有 jti（升级前签发的）→ 按兼容路径放行，但不更新 lastSeenAt；
  //   - lastSeenAt 每 60 秒内同用户同 session 只更新一次，避免高频写 DB。
  if (payload.jti) {
    const sess = userSessionsRepository.getByIdAndUser(payload.jti, payload.userId);
    if (!sess) {
      // 签发时有 jti，但 DB 里找不到对应 session（可能被 factory-reset 清库） → 视为吊销
      return c.json({ error: "会话已失效，请重新登录", code: "TOKEN_REVOKED" }, 401);
    }
    if (sess.revokedAt) {
      return c.json({ error: "该会话已被下线", code: "SESSION_REVOKED" }, 401);
    }
    if (sess.expiresAt && Date.parse(sess.expiresAt) <= Date.now()) {
      return c.json({ error: "登录已超过 30 天，请重新登录", code: "SESSION_EXPIRED" }, 401);
    }
    touchSessionLastSeen(payload.jti);
    c.set("migrationApprovalSession" as never, { userId: payload.userId, sessionId: payload.jti } as never);
  }

  c.req.raw.headers.set("X-User-Id", payload.userId);
  if (payload.jti) c.req.raw.headers.set("X-Session-Id", payload.jti);
  await next();
});

// API Token scopes + notebook resource scope enforcement.
// JWT login requests pass through unchanged.
app.use("/api/*", enforceApiTokenAccess);
app.use("/api/*", bindDesktopAI);
app.route("/api/ai/local-cli", desktopAI);
app.route("/api/ai/workbuddy-account", serverWorkBuddy);
app.route("/api/ai/doubao-account", serverDoubao);
app.use("/api/*", automationEventCaptureMiddleware);
// Sync V2: every committed Change Feed row wakes subscribed native devices.
// No-op until the Sync V2 broadcaster is registered below.
app.use("/api/*", syncChangeNoticeMiddleware);

// API 路由（受 JWT 保护）
app.on(["GET", "HEAD"], "/api/knowledge-tree", (c) => {
  const url = new URL(c.req.url);
  url.pathname = "/";
  return knowledgeTreeRouter.fetch(new Request(url.toString(), {
    method: c.req.method,
    headers: c.req.raw.headers,
  }), c.env);
});
app.route("/api/knowledge-tree/", knowledgeTreeRouter);
app.route("/api/mcp", createMcpSettingsRouter(request => app.fetch(request)));
app.route("/api/notebooks", notebooksRouter);
app.route("/api/notes", notesRouter);
app.route("/api/html-attachment-notes", htmlAttachmentNotesRouter);
app.route("/api/migrations", migrationUploadsRouter);
app.route("/api/migrations", migrationsRouter);
app.route("/api/ai-memory", aiMemoryRouter);
app.route("/api/trash", trashRouter);
app.route("/api/note-templates", noteTemplatesRouter);
app.route("/api/offline-sync", offlineSyncRouter);
// Sync V2（Local-first）。与 V1 并存：V1 服务已发布客户端，不做任何改动。
// 路由内部有 Feature Flag 守卫，未启用时返回 404。
// 附件二进制通道必须先挂载：/api/sync/v2 下的 :param 路由会吞掉 /blob/xxx。
app.route("/api/sync/v2/blob", syncV2BlobRouter);
app.route("/api/sync/v2/diary-blobs", syncV2DiaryBlobRouter);
app.route("/api/sync/v2/task-blobs", taskBlobRouter);
app.route("/api/sync/v2", syncV2Router);
// 本地同步管理（同步设置 / 冲突中心 / 诊断），仅供 Desktop renderer 通过 localhost 调用。
app.route("/api/sync/local", syncLocalRouter);
// Clipper 本地通道：浏览器扩展经 127.0.0.1 保存到本机，无需服务器。
app.route("/api/local/clipper", clipper.management);
app.route("/api/blocks", blocksRouter);
app.route("/api/tags", tagsRouter);
app.route("/api/search", searchRouter);
app.route("/api/tasks", tasksRouter);
app.route("/api/habits", habitsRouter);
app.route("/api/finance", financeRouter);
app.route("/api/novel-studio", novelStudioRouter);
app.route("/api/export", exportRouter);
app.route("/api/data-file", dataFileRouter);
app.route("/api/micloud", micloudRouter);
app.route("/api/oppocloud", oppoCloudRouter);
app.route("/api/icloud", icloudRouter);
app.route("/api/mindmaps", mindmapsRouter);
app.route("/api/mindmap-folders", mindmapFoldersRouter);
app.route("/api/sheets", sheetsRouter);
app.route("/api/excels", excelsRouter);
app.route("/api/diary", diaryRouter);
app.route("/api/journals", journalsRouter);
app.route("/api/url-import", urlImportRouter);
app.route("/api/agent", agentRouter);
app.route("/api/ai", aiRouter);
app.route("/api/ai", sharedAIProfilesRouter);
app.route("/api/ai/task-plan", aiTaskPlanRouter);
app.route("/api/voice", voiceRouter);
app.route("/api/plugins/studio", pluginStudioRouter);
app.route("/api/plugins", pluginsRouter);
app.all("/api/ext/:pluginId/*", unrestrictedHost.handleExtRequest);
app.route("/api/wechat-assistant", wechatAssistantRouter);
app.route("/api/wechat-capture", wechatCaptureRouter);
app.route("/api/plugin-executions", pluginExecutionsRouter);
app.route("/api/automations", automationsRouter);
app.route("/api/webhooks", webhooksRouter);
app.route("/api/task-digest", taskDigestRouter);
app.route("/api/audit", auditRouter);
app.route("/api/logs", logsRouter);
app.route("/api/diagnostics", systemDiagnosticsRouter);
app.route("/api/backups", backupsRouter);
app.route("/api/email", emailRouter);
app.route("/api/shares", sharesRouter);
app.route("/api/workspaces", workspacesRouter);
app.route("/api/workspace-issues", workspaceIssuesRouter);
app.route("/api/notifications", notificationsRouter);
app.route("/api/users", usersRouter);
app.route("/api/tokens", tokensRouter);
app.route("/api/user-preferences", userPreferencesRouter);
app.route("/api/onboarding", onboardingRouter);

app.route("/api/settings", settingsRouter);
app.route("/api/fonts", fontsRouter);
app.route("/api/attachments", attachmentsRouter);
app.route("/api/task-attachments", taskAttachmentsRouter);
// 必须先于 /api/task-reminders 的 /:taskId 路由注册，否则 recent 会被当成任务 ID。
app.get("/api/task-reminders/recent", (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const since = c.req.query("since");
  const sinceMs = since ? Number(since) : 0;
  const mine = recentReminders
    .filter((r) => r.userId === userId && r._triggeredAt > sinceMs)
    .map((r) => ({ reminderId: r.reminderId, taskId: r.taskId, taskTitle: r.taskTitle, triggeredAt: r._triggeredAt, type: r.type || "task_reminder" }));
  return c.json({ reminders: mine });
});
app.post("/api/task-reminders/recent/ack", async (c) => {
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const body = await c.req.json().catch(() => ({}));
  const ids = new Set(
    (Array.isArray(body?.reminderIds) ? body.reminderIds : [])
      .filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
      .slice(0, 200),
  );
  let acked = 0;
  for (let i = recentReminders.length - 1; i >= 0; i -= 1) {
    const item = recentReminders[i];
    if (item.userId !== userId || !ids.has(item.reminderId)) continue;
    if (item.type === "task_reminder") markReminderNotified(item.reminderId);
    recentReminders.splice(i, 1);
    acked += 1;
  }
  return c.json({ success: true, acked });
});
app.route("/api/task-reminders", taskRemindersRouter);
app.route("/api/task-projects", taskProjectsRouter);
app.route("/api/task-templates", taskTemplatesRouter);
app.route("/api/task-dependencies", taskDependenciesRouter);
app.route("/api/task-calendar", taskCalendarRouter);
app.route("/api/folder-sync", folderSyncRouter);
app.route("/api/attachment-folders", attachmentFoldersRouter);
app.route("/api/files", filesRouter);


// Reminder scanner: check due reminders every 30s
import { scanDueReminders, markReminderNotified, type PendingReminder } from "./routes/task-reminders";
import { scanDependencyReadyNotifications, scanOverdueDailyNotifications, type SystemReminder } from "./routes/automation-scanner";

// In-memory ring buffer of recently triggered reminders (last 5 min)
type RecentItem = (PendingReminder | SystemReminder) & { _triggeredAt: number; type: string };
const recentReminders: RecentItem[] = [];
const RECENT_TTL = 5 * 60 * 1000;

let lastReminderScan = 0;
setInterval(() => {
  const now = Date.now();
  if (now - lastReminderScan < 30000) return;
  lastReminderScan = now;
  try {
    // Purge expired entries
    for (let i = recentReminders.length - 1; i >= 0; i--) {
      if (now - recentReminders[i]._triggeredAt > RECENT_TTL) recentReminders.splice(i, 1);
    }
    const pending = scanDueReminders();
    for (const r of pending) {
      if (recentReminders.some((item) => item.type === "task_reminder" && item.reminderId === r.reminderId && item.userId === r.userId)) {
        continue;
      }
      console.log(`[reminder] Task "${r.taskTitle}" (${r.taskId}) reminder due for user ${r.userId}`);
      recentReminders.push({ ...r, _triggeredAt: now, type: "task_reminder" });
    }

    // Phase 6.4: dependency-ready notifications
    const depReady = scanDependencyReadyNotifications();
    for (const d of depReady) {
      console.log(`[automation] Dependency ready: "${d.taskTitle}" (${d.taskId}) for user ${d.userId}`);
      recentReminders.push({ ...d, _triggeredAt: now, type: "dependency_ready" });
    }

    // Phase 6.4: overdue daily notifications
    const overdueDaily = scanOverdueDailyNotifications();
    for (const o of overdueDaily) {
      console.log(`[automation] Overdue daily: "${o.taskTitle}" (${o.taskId}) for user ${o.userId}`);
      recentReminders.push({ ...o, _triggeredAt: now, type: "overdue_daily" });
    }
  } catch (e) {
    console.error("[reminder] scan failed:", e);
  }
}, 30000);

// 获取当前登录用户信息
app.get("/api/me", handleCurrentUser);

// Phase 2: 实时协作调试端点（仅开发期使用，不暴露敏感信息）
app.get("/api/realtime/stats", (c) => {
  return c.json(getRealtimeStats());
});

// Phase 3: Y.js CRDT 调试端点
app.get("/api/yjs/stats", (c) => {
  return c.json(getYjsStats());
});

const port = Number(process.env.PORT) || 3001;

function isWebUiEnabled(): boolean {
  try {
    const row = getDb()
      .prepare("SELECT value FROM system_settings WHERE key = 'web_ui_enabled'")
      .get() as { value?: string } | undefined;
    const value = row?.value;
    return value === undefined || value === null || value === "" || value === "true" || value === "1";
  } catch {
    return true;
  }
}

function webUiDisabledResponse(): Response {
  return new Response(
    "<!doctype html><html><head><meta charset=\"utf-8\"><title>Web UI Disabled</title></head>" +
    "<body style=\"font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#334155\">" +
    "<main style=\"max-width:520px;padding:32px;text-align:center\"><h1 style=\"font-size:22px;color:#0f172a\">网页端已被管理员关闭</h1>" +
    "<p style=\"line-height:1.7\">当前服务器仅提供 API 服务。请使用 Nowen Note 桌面客户端连接该服务器。</p></main></body></html>",
    { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

// 生产模式：服务前端静态文件
if (process.env.NODE_ENV === "production") {
  const frontendDist = process.env.FRONTEND_DIST || path.resolve(process.cwd(), "frontend/dist");
  console.log("[Static] Serving frontend from:", frontendDist);

  // MIME 类型映射
  const mimeTypes: Record<string, string> = {
    ".html": "text/html",
    ".js": "application/javascript",
    ".mjs": "application/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".eot": "application/vnd.ms-fontobject",
    ".webp": "image/webp",
    ".map": "application/json",
  };

  const frontendRoot = path.resolve(frontendDist);
  const resolveFrontendFilePath = (reqPath: string): string | null => {
    const normalizedPath = reqPath === "/" ? "/index.html" : reqPath;
    const candidates = [normalizedPath];

    if (path.extname(normalizedPath) !== "") {
      const parts = normalizedPath.split("/").filter(Boolean);
      for (let i = 1; i < parts.length; i++) {
        candidates.push(`/${parts.slice(i).join("/")}`);
      }
    }

    for (const candidate of candidates) {
      const filePath = path.resolve(frontendRoot, `.${candidate}`);
      if (filePath !== frontendRoot && !filePath.startsWith(frontendRoot + path.sep)) {
        continue;
      }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        return filePath;
      }
    }

    return null;
  };

  // 静态资源 + SPA fallback（排除 /api 路径）
  app.get("*", async (c) => {
    if (c.req.path.startsWith("/api")) {
      return c.json({ error: "Not Found" }, 404);
    }
    if (!isWebUiEnabled()) {
      return webUiDisabledResponse();
    }
    // 尝试提供静态文件
    const filePath = resolveFrontendFilePath(c.req.path);
    // 安全检查：防止路径遍历
    if (filePath) {
      const ext = path.extname(filePath).toLowerCase();
      const contentType = mimeTypes[ext] || "application/octet-stream";
      const stat = await fs.promises.stat(filePath);
      const assetHeaders = createStaticAssetHeaders(c.req.path, filePath, stat);
      for (const [name, value] of Object.entries(assetHeaders)) c.header(name, value);
      if (isStaticAssetNotModified(c.req.raw.headers, assetHeaders)) {
        return c.body(null, 304);
      }
      const content = await fs.promises.readFile(filePath);
      return c.body(content, 200, { "Content-Type": contentType });
    }
    if (path.extname(c.req.path) !== "") {
      return c.json({ error: "Not Found" }, 404);
    }
    // SPA fallback：返回 index.html
    const indexPath = path.join(frontendDist, "index.html");
    if (fs.existsSync(indexPath)) {
      const stat = await fs.promises.stat(indexPath);
      const assetHeaders = createStaticAssetHeaders(c.req.path, indexPath, stat);
      for (const [name, value] of Object.entries(assetHeaders)) c.header(name, value);
      const html = await fs.promises.readFile(indexPath, "utf-8");
      // SEC-XSS-01-C-RV1: CSP 必须加在 HTML document 响应上才对浏览器生效。
      // 304 也要带上：浏览器沿用缓存的页面，升级后的策略只能靠它更新。
      c.header(
        "Content-Security-Policy",
        [
          "default-src 'self'",
          ["script-src 'self' 'wasm-unsafe-eval'", ...inlineScriptSources(html)].join(" "),
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https:",
          "font-src 'self' data:",
          ["connect-src 'self' ws: wss: https://raw.githubusercontent.com/cropflre/nowen-note/main/frontend/public/holidays/", directAttachmentConnectOrigin()].filter(Boolean).join(" "),
          "media-src 'self' blob: https:",
          `frame-src ${getApplicationV3FeatureFlags().appPages ? "'self' " : ""}https://www.youtube.com https://www.youtube-nocookie.com https://player.bilibili.com https://v.qq.com https://player.vimeo.com`,
          "object-src 'none'",
          "base-uri 'self'",
          "frame-ancestors 'none'",
        ].join("; "),
      );
      if (isStaticAssetNotModified(c.req.raw.headers, assetHeaders)) {
        return c.body(null, 304);
      }
      return c.html(html);
    }
    return c.json({ error: "Not Found" }, 404);
  });
}

// 启动自动备份：按 system_settings + ENV 决定是否启动及间隔
// （管理员可在备份页关闭/调整间隔，重启后仍生效；首次安装走 ENV 默认 24h）
try {
  const mgr = getBackupManager();
  const cfg = mgr.readEffectiveAutoConfig();
  if (cfg.enabled) {
    // 用对象签名传完整配置，让 mode/dailyAt/keepCount/邮件设置在重启后能恢复
    mgr.startAutoBackup(cfg, { persist: false });
  } else {
    console.log("[Backup] 自动备份已禁用（system_settings 或 ENV 配置）");
  }
} catch { /* 备份启动失败不阻塞服务 */ }

// 启动 RAG Phase 2：sqlite-vec 扩展加载 + worker
//   - initVecStore：把 sqlite-vec 加载进当前 db 连接；失败时自动 noop（worker
//     仍能正常算 embedding 写 note_embeddings.vectorJson，只是没有 KNN 加速）
//   - 加载成功后若 note_embeddings 已有数据但 vec 表是空（升级场景）→ 自动 reindex
//   - startEmbeddingWorker：完全异步、不阻塞主流程
//   - 进程退出时由 gracefulShutdown 调 stopEmbeddingWorker 清理 timer
try {
  const vecInit = initVecStore();
  if (vecInit.loaded && isVecAvailable()) {
    // 检查是否需要冷启动重建（vec 表为空但 note_embeddings 非空）
    try {
      const db = getDb();
      const vecCount = (db.prepare("SELECT COUNT(*) as c FROM vec_note_chunks").get() as { c: number }).c;
      const embCount = (db.prepare("SELECT COUNT(*) as c FROM note_embeddings").get() as { c: number }).c;
      if (vecCount === 0 && embCount > 0) {
        console.log(`[init] vec_note_chunks empty but ${embCount} embeddings present, reindexing...`);
        const r = reindexAllVectors();
        console.log(`[init] reindex done: ${r.written}/${r.total} rows, dim=${r.dim}`);
      }
    } catch (e) {
      console.warn("[init] vec cold-start reindex check failed:", e);
    }
  }
} catch (e) {
  console.warn("[init] initVecStore failed:", e);
}

try {
  startEmbeddingWorker();
} catch (e) {
  console.warn("[init] startEmbeddingWorker failed:", e);
}

try { recoverMigrations(); }
catch { console.warn("[migration-hub] recovery deferred"); }
try { recoverMigrationUploadSessions(); }
catch { console.warn("[migration-hub] upload recovery deferred"); }

try {
  automationRuntime.start();
} catch (e) {
  console.warn("[init] automation runtime failed:", e);
}

// 每分钟检查早晚任务简报。数据库 UNIQUE 约束避免多次投递。
// 持续推送需要常驻后端，桌面进程关闭时不会运行。
const taskDigestTimer = process.env.NODE_ENV === "test" ? null : setInterval(() => {
  try { dispatchScheduledTaskDigests(); }
  catch (error) { console.error("[task-digest] scan failed:", error); }
}, 60_000);
taskDigestTimer?.unref();
// 启动日历 ICS S3 镜像定时导出
//   - CALENDAR_EXPORT_TIMER_DISABLED=1 可关闭
//   - NODE_ENV=test 时不启动
//   - 延迟 15 秒后执行第一轮，不阻塞启动流程
try {
  startCalendarExportScheduler();
} catch (e) {
  console.warn("[init] startCalendarExportScheduler failed:", e);
}

console.log(`🚀 nowen-note API running on http://localhost:${port}`);
console.log(`📖 OpenAPI 文档: http://localhost:${port}/api/openapi.json`);

// @hono/node-server 的 serve 返回底层 http.Server；拿到后挂 WebSocket
const server = serve({ fetch: app.fetch, port });
// serve() 签名在不同版本返回不同对象；实际运行时是 http.Server
attachRealtimeServer(server as unknown as import("http").Server);
const stopEmbeddedAI = startEmbeddedAI();

// 服务器上遗留的桌面同步配置先停用，与 Sync V2 开关无关：开关之后再打开时，它们也不能自动生效。
try { suspendServerLocalSync(getDb()); }
catch (error) { console.warn("[sync-v2] legacy desktop sync suspension failed:", (error as Error)?.message || error); }

// ---- Sync V2 运行时接线（Phase 6 + Phase 9）----
//
// 只在 Flag 开启时接线，关闭状态下这段完全不产生副作用。
if (isLocalFirstSyncV2Enabled()) {
  // Phase 6：把实时通知能力注入 sync 模块。用注入而非直接 import，
  // 是为了让 sync 在没有 WebSocket 的环境（CLI / 测试 / 迁移脚本）里也能工作。
  setSyncBroadcaster((userId, message) => {
    broadcastToUser(userId, message as never);
  });

  // 桌面端同步引擎改动本机笔记后，让本机打开它的编辑器与 Yjs 房间跟上（见 sync/localNoteBridge.ts）。
  installLocalNoteSyncHooks();

  // Yjs 落盘、导入任务等非 HTTP 写入同样进入 Change Feed；后台冲刷兜住它们的唤醒。
  try { startSyncChangeNoticeFlusher(getDb()); }
  catch (error) { console.warn("[sync-v2] change notice flusher unavailable:", (error as Error)?.message || error); }

  // 崩溃恢复：上次进程若在抑制窗口或上传中途被强杀，
  // 开关会卡在 1、附件会卡在 uploading，之后永远不再同步。
  // 启动复位是唯一可靠的兜底。
  try {
    const db = getDb();
    resetChangeFeedSuppression(db);
    recoverInflightMutations(db);
    recoverStuckUploads(db);

    // 按数据库里的 SyncProfile 状态决定是否启动引擎。
    // 必须放在崩溃恢复之后：否则引擎可能先取到仍标记为 inflight 的条目。
    //
    // 返回 null 是正常情况（服务器部署、用户选择"仅此设备"、尚未授权），不是错误。
    // 用户之后在设置页连接服务器时路由会再次 reconcile，无需重启应用。
    reconcileSyncEngine(db);
  } catch (error) {
    console.warn("[sync-v2] startup recovery skipped:", (error as Error)?.message || error);
  }
}
console.log(`🛰  WebSocket endpoint: ws://localhost:${port}/ws`);

// 已启用的 API V4 插件在后台加载，不阻塞服务；放在同步恢复之后，插件启动时的写入才会正常进入同步。
void (async () => getPluginService().startResidentPlugins((request) => app.fetch(request)))()
  .catch((error) => console.error("[plugins] 常驻插件启动失败:", error));

// mDNS 广播：让同局域网内的移动客户端在自动选路时找回本实例的局域网地址。
//   - 仅在"对外暴露的端口"上广播才有意义（127.0.0.1 绑定的 Electron 内嵌后端
//     也可以广播，但旁路设备根本连不上）。这里不做 bind 地址判断，保持无脑广播；
//     如果想限制，可加 DISABLE_MDNS=1 环境变量。
//   - 失败不影响主流程，函数内部已做 warn-only 降级。
if (process.env.DISABLE_MDNS !== "1") {
  try {
    publishMdns({
      port,
      version: resolveAppVersion(),
    });
  } catch (e) {
    console.warn("[discovery] publishMdns threw:", e);
  }
}

// Phase 3: 优雅关停 —— 把内存中的 Y.Doc 状态 flush 到磁盘
let shuttingDown = false;
async function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopEmbeddedAI();
  shutdownDesktopAI();
  console.log(`\n[shutdown] received ${signal}, flushing Y.js state...`);
  const timeoutId = setTimeout(() => {
    console.warn("[shutdown] flush timeout (3s), force exit");
    process.exit(1);
  }, 3000);
  try {
    automationRuntime.stop();
    if (taskDigestTimer) clearInterval(taskDigestTimer);
    // 先停同步引擎：它可能正在 push，避免它再排下一轮把关停拖长。
    // 已标记 inflight 的条目由下次启动的 recoverInflightMutations 复位，
    // 重复推送由 mutationId 幂等保证安全，不会产生重复数据。
    try { stopSyncEngine(); } catch { /* ignore */ }
    // 插件清理与 Yjs 落盘同时进行，且限时 1.5 秒，不占用保存用户数据的时间。
    const pluginsStopped = unrestrictedHost.disposeAll(1500);
    await shutdownRealtime();
    await pluginsStopped;
  } catch (e) {
    console.warn("[shutdown] failed:", e);
  } finally {
    // 停掉 embedding worker 的轮询定时器，避免 process.exit 之前还在发起 fetch
    try { stopEmbeddingWorker(); } catch { /* ignore */ }
    // 停掉日历导出定时器
    try { stopCalendarExportScheduler(); } catch { /* ignore */ }
    // mDNS 停播放在最后：即使 realtime shutdown 抛错，也要尽量通知网络"下线"
    try { stopMdns(); } catch { /* ignore */ }
    // 关停 DB 连接：内部会先 wal_checkpoint(TRUNCATE)，把 -wal 中的事务全部
    // 写回主 .db 文件。这样无论用户接下来是 cp 冷备、docker volume snapshot
    // 还是直接关机，拿到的 .db 都是完整的一致快照，不会丢最近事务。
    try { closeDb(); } catch (e) { console.warn("[shutdown] closeDb failed:", e); }
    clearTimeout(timeoutId);
    process.exit(0);
  }
}
process.once("SIGINT", () => { gracefulShutdown("SIGINT"); });
process.once("SIGTERM", () => { gracefulShutdown("SIGTERM"); });
// 桌面端经 IPC 请求关停：Windows 上父进程无法向子进程发送 SIGTERM。
if (process.send) {
  process.on("message", (message) => {
    if ((message as { type?: unknown } | null)?.type === "nowen:shutdown") gracefulShutdown("ipc");
  });
}
