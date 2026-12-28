import { CLOUDFLARE_ATTACHMENT_MAX_BYTES } from "../services/attachment-runtime-storage";
import "../runtime/block-patch";
import "../runtime/note-appearance";
import { ensureKnowledgeGuardSchema, installCanonicalGuard } from "../runtime/knowledge-route-guards";
import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import authRouter from "../routes/auth";
import notebooksRouter from "../routes/notebooks";
import notesRouter from "../routes/notes";
import trashRouter from "../routes/trash";
import blocksRouter from "../routes/blocks";
import searchRouter from "../routes/search";
import tagsRouter from "../routes/tags";
import knowledgeTreeRouter from "../routes/knowledge-tree";
import noteTemplatesRouter from "../routes/note-templates";
import workspacesRouter from "../routes/workspaces";
import notificationsRouter from "../routes/notifications";
import onboardingRouter from "../routes/onboarding";
import userPreferencesRouter from "../routes/user-preferences";
import versionRouter, { resolveAppVersion } from "../routes/version";
import { handleCurrentUser, handlePublicSettings } from "../routes/web-bootstrap";
import { handleAvailableAIProfiles } from "../routes/shared-ai-profiles";
import { handleNoteComments, handleShareList, handleShareStatusBatch } from "../routes/shares";
import { EXTENSION_V21_TARGET_NOWEN_VERSION } from "../plugins/types";
import attachmentsRouter, { handleDownloadAttachment, handleNamedImageAttachment, handleShortFileShareAttachment } from "../routes/attachments";
import filesRouter from "../routes/files";
import attachmentFoldersRouter from "../routes/attachment-folders";
import mindmapsRouter from "../routes/mindmaps";
import mindmapFoldersRouter from "../routes/mindmap-folders";
import tasksRouter from "../routes/tasks";
import taskCalendarRouter, { handlePublicTaskCalendarFeed } from "../routes/task-calendar";
import taskProjectsRouter from "../routes/task-projects";
import taskDependenciesRouter from "../routes/task-dependencies";
import taskRemindersRouter from "../routes/task-reminders";
import taskTemplatesRouter from "../routes/task-templates";
import habitsRouter from "../routes/habits";
import diaryRouter, { handleDownloadDiaryImage } from "../routes/diary";
import { verifyLoginToken, getCachedAuthUser, setCachedAuthUser } from "../lib/auth-security";
import { attachRuntimeDatabase, resumeRuntimeDatabase, getDb, runAtBoot } from "../db/schema";
import { seedDatabase } from "../db/seed";
import { initAuditTables } from "../services/audit";
import { initWebhookTables } from "../services/webhook";
import { initApiTokensTable } from "../lib/api-tokens";
import { DoDatabase, type DoStorageLike } from "./doSqlite";
import { storageQuotaResponse } from "./storageQuota";
import { drainSearchProjection } from "./searchProjection";
import { userSessionsRepository } from "../repositories";

// 目录权限和目录密码由守卫中间件执行，不在各路由里；与自部署版（runtime/knowledge-tree.ts）装同一套。
installCanonicalGuard("/api/knowledge-tree", knowledgeTreeRouter);
installCanonicalGuard("/api/notebooks", notebooksRouter);
installCanonicalGuard("/api/notes", notesRouter);
installCanonicalGuard("/api/tags", tagsRouter);
installCanonicalGuard("/api/search", searchRouter);
installCanonicalGuard("/api/files", filesRouter);
runAtBoot(() => ensureKnowledgeGuardSchema(getDb()));

/**
 * Workers 复用现有应用路由和登录会话校验。
 */
function lookupUser(userId: string) {
  const cached = getCachedAuthUser(userId);
  if (cached) return cached;
  const row = getDb()
    .prepare("SELECT username, tokenVersion, isDisabled, role FROM users WHERE id = ?")
    .get(userId) as { username: string; tokenVersion: number; isDisabled: number; role: string | null } | undefined;
  if (!row) return null;
  const entry = { username: row.username, tokenVersion: row.tokenVersion ?? 0, isDisabled: row.isDisabled ?? 0, role: row.role || "user" };
  setCachedAuthUser(userId, entry);
  return entry;
}

// 附件路由解析 multipart 时会缓冲字节，先限制请求体以适配 Workers 内存预算。
const limitAttachmentRequest: MiddlewareHandler = async (c, next) => {
  const request = c.req.raw;
  if (!request.body) return next();
  const tooLarge = () => c.json({ error: "Cloudflare 附件上传请求最大为 8 MiB" }, 413);
  if (Number(request.headers.get("content-length")) > CLOUDFLARE_ATTACHMENT_MAX_BYTES) return tooLarge();

  let size = 0;
  const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > CLOUDFLARE_ATTACHMENT_MAX_BYTES) controller.error(new Error("Attachment request too large"));
      else controller.enqueue(chunk);
    },
  }));
  const init = { body, duplex: "half" as const };
  c.req.raw = new Request(request, init);
  await next();
  if (size > CLOUDFLARE_ATTACHMENT_MAX_BYTES) c.res = tooLarge();
};

export function createWorkerApp(): Hono {
  const app = new Hono();
  app.onError((error, c) => {
    const unavailable = storageQuotaResponse(error);
    if (unavailable) return unavailable;
    // 只记录栈，不记录请求体或凭据。
    console.error(`[worker] ${c.req.method} ${c.req.routePath}: ${error.stack ?? error}`);
    return c.json({ error: "服务器内部错误" }, 500);
  });
  app.route("/api/auth", authRouter);
  app.get("/api/health", c => c.json({ status: "ok", service: "nowen-note", version: resolveAppVersion() }));
  app.get("/api/settings", handlePublicSettings);
  app.route("/api/version", versionRouter);
  app.get("/api/calendar/ics/:token", handlePublicTaskCalendarFeed);

  // 原生图片和媒体请求使用短期签名，下载处理器负责验证签名、会话及附件访问权限。
  app.get("/api/attachments/:id", handleDownloadAttachment);
  app.get("/api/attachments/:id/:filename{image\\.[a-z]+}", handleNamedImageAttachment);
  app.get("/api/f/:key", handleShortFileShareAttachment);
  app.get("/api/diary/attachments/:id", handleDownloadDiaryImage);

  app.use("/api/*", async (c, next) => {
    for (const name of ["X-User-Id", "X-Session-Id", "X-Auth-Mode", "X-Api-Token-Id", "X-Api-Resource-Mode", "X-Api-Scopes", "X-Api-Allowed-Notebook-Ids"]) {
      c.req.raw.headers.delete(name);
    }
    const header = c.req.header("Authorization");
    if (!header?.startsWith("Bearer ")) return c.json({ error: "未授权，请先登录", code: "UNAUTHENTICATED" }, 401);
    const payload = verifyLoginToken(header.slice(7));
    if (!payload?.userId) return c.json({ error: "Token 无效或已过期", code: "TOKEN_INVALID" }, 401);
    const user = lookupUser(payload.userId);
    if (!user) return c.json({ error: "账号不存在或已被删除", code: "USER_NOT_FOUND" }, 401);
    if (user.isDisabled) return c.json({ error: "该账号已被禁用，请联系管理员", code: "ACCOUNT_DISABLED" }, 403);
    if ((payload.tver ?? 0) !== user.tokenVersion) return c.json({ error: "会话已失效，请重新登录", code: "TOKEN_REVOKED" }, 401);
    if (payload.jti) {
      const sess = userSessionsRepository.getByIdAndUser(payload.jti, payload.userId);
      if (!sess) return c.json({ error: "会话已失效，请重新登录", code: "TOKEN_REVOKED" }, 401);
      if (sess.revokedAt) return c.json({ error: "该会话已被下线", code: "SESSION_REVOKED" }, 401);
      c.req.raw.headers.set("X-Session-Id", payload.jti);
    }
    c.req.raw.headers.set("X-User-Id", payload.userId);
    await next();
  });

  app.on("POST", [
    "/api/tasks/:id/ai-breakdown",
    "/api/files/ai/preview",
    "/api/files/ai/search",
    "/api/user-preferences/ai-reliable/ask",
    "/api/user-preferences/ai-reliable/collaboration/compose",
    "/api/user-preferences/ai-profiles/discover-models",
    "/api/user-preferences/ai-profiles/test-draft",
    "/api/user-preferences/ai-profiles/:profileId/test",
  ], c => c.json({ code: "AI_DISABLED", error: "Cloudflare 免费部署已停用外部 AI 请求" }, 503));
  app.on("POST", [
    "/api/task-calendar/export-targets/:id/test",
    "/api/task-calendar/export-targets/:id/export-now",
  ], c => c.json({ code: "STORAGE_EXTERNAL_EXPORT_DISABLED", error: "Cloudflare 免费部署已停用外部对象存储导出" }, 503));

  app.route("/api/notebooks", notebooksRouter);
  app.route("/api/notes", notesRouter);
  app.route("/api/trash", trashRouter);
  app.route("/api/blocks", blocksRouter);
  app.route("/api/search", searchRouter);
  app.get("/api/me", handleCurrentUser);
  app.route("/api/tags", tagsRouter);
  app.on(["GET", "HEAD"], "/api/knowledge-tree", (c) => {
    const url = new URL(c.req.url);
    url.pathname = "/";
    return knowledgeTreeRouter.fetch(new Request(url.toString(), {
      method: c.req.method,
      headers: c.req.raw.headers,
    }), c.env);
  });
  app.route("/api/knowledge-tree/", knowledgeTreeRouter);
  app.route("/api/note-templates", noteTemplatesRouter);
  app.route("/api/workspaces", workspacesRouter);
  app.route("/api/notifications", notificationsRouter);
  app.route("/api/onboarding", onboardingRouter);
  app.route("/api/user-preferences", userPreferencesRouter);
  app.get("/api/ai/profiles/available", handleAvailableAIProfiles);
  app.get("/api/shares", handleShareList);
  app.get("/api/shares/status/batch", handleShareStatusBatch);
  app.get("/api/shares/note/:noteId/comments", handleNoteComments);
  // Workers 没有安装插件的运行时，使用现有客户端约定公开不可用状态。
  app.get("/api/plugins/features", c => c.json({
    extensionsV21: false,
    pluginStudio: false,
    uiExtensions: false,
    uiLayoutEditor: false,
    sandboxedPluginUi: false,
    fileProcessingExtensions: false,
    experimentalDocumentTypes: false,
    editorActions: false,
    openMode: false,
    applicationV3: { core: false, appPages: false, dashboardWidgets: false, pluginData: false, inspectors: false },
    currentNowenVersion: resolveAppVersion(),
    targetNowenVersion: EXTENSION_V21_TARGET_NOWEN_VERSION,
  }));
  app.get("/api/plugins", c => c.json([]));
  app.get("/api/plugins/frontend-manifest", c => c.json([]));
  app.get("/api/plugins/contributions", c => c.json([]));
  app.get("/api/wechat-capture", c => c.json({
    pluginReady: false, clipboardAvailable: false, clipboardPrompt: false, items: [],
  }));
  app.use("/api/attachments/*", limitAttachmentRequest);
  app.use("/api/files/*", limitAttachmentRequest);
  app.route("/api/attachments", attachmentsRouter);
  app.route("/api/files", filesRouter);
  app.route("/api/attachment-folders", attachmentFoldersRouter);
  app.route("/api/mindmaps", mindmapsRouter);
  app.route("/api/mindmap-folders", mindmapFoldersRouter);
  app.route("/api/tasks", tasksRouter);
  app.route("/api/task-calendar", taskCalendarRouter);
  app.route("/api/task-projects", taskProjectsRouter);
  app.route("/api/task-dependencies", taskDependenciesRouter);
  app.route("/api/task-reminders", taskRemindersRouter);
  app.route("/api/task-templates", taskTemplatesRouter);
  app.route("/api/habits", habitsRouter);
  app.use("/api/diary/attachments", limitAttachmentRequest);
  app.route("/api/diary", diaryRouter);
  return app;
}

/**
 * 后端路由通过改写 X-User-Id 等请求头传递身份，而 Workers 的入站 Request 头不可变，
 * 所以先复制成可变的 Request（请求体仍是流，不会被缓冲）。
 */
export function fetchApp(app: Hono, request: Request): Response | Promise<Response> {
  return app.fetch(new Request(request));
}

/** 对应 index.ts 的启动序列：挂载 DO 数据库、播种、建立审计和 Webhook 表。 */
export function bootWorkerRuntime(storage: DoStorageLike, versionId?: string): Hono {
  const db = new DoDatabase(storage, { afterWrite: db => drainSearchProjection(db as never) });
  const marker = "nowen_initialized_version";
  if (versionId && storage.kv?.get<string>(marker) === versionId && resumeRuntimeDatabase(db as never)) {
    drainSearchProjection(db as never);
    return createWorkerApp();
  }
  // 首次启动、部署变更或迁移未完成时全量初始化。失败时不能复用旧标记。
  if (versionId) storage.kv?.put(marker, "");
  attachRuntimeDatabase(db as never);
  seedDatabase();
  applyInitialAdminPassword();
  initWebhookTables();
  initAuditTables();
  initApiTokensTable(getDb());
  const app = createWorkerApp();
  if (versionId) storage.kv?.put(marker, versionId);
  return app;
}

/**
 * 一键部署时由部署者填写 ADMIN_PASSWORD。仅当 admin 仍是 seed 的出厂默认密码时才替换，
 * 避免每次启动覆盖用户之后自行修改的密码。
 */
function applyInitialAdminPassword(): void {
  const password = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.ADMIN_PASSWORD;
  if (!password) return;
  const db = getDb();
  const factoryHash = createHash("sha256").update("admin123").digest("hex");
  const admin = db.prepare("SELECT id, passwordHash FROM users WHERE username = 'admin'").get() as
    | { id: string; passwordHash: string } | undefined;
  if (!admin || admin.passwordHash !== factoryHash) return;
  db.prepare("UPDATE users SET passwordHash = ?, mustChangePassword = 0, updatedAt = datetime('now') WHERE id = ?")
    .run(bcrypt.hashSync(password, 10), admin.id);
}
