import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { Hono } from "hono";
import authRouter from "../routes/auth";
import notebooksRouter from "../routes/notebooks";
import notesRouter from "../routes/notes";
import searchRouter from "../routes/search";
import { verifyLoginToken, getCachedAuthUser, setCachedAuthUser } from "../lib/auth-security";
import { attachRuntimeDatabase, getDb } from "../db/schema";
import { seedDatabase } from "../db/seed";
import { initAuditTables } from "../services/audit";
import { initWebhookTables } from "../services/webhook";
import { initApiTokensTable } from "../lib/api-tokens";
import { DoDatabase, type DoStorageLike } from "./doSqlite";
import { drainSearchProjection } from "./searchProjection";
import { userSessionsRepository } from "../repositories";

/**
 * Workers 上的最小 API 面：登录 + 笔记本 + 笔记 + 搜索。
 * 鉴权只保留登录 JWT 分支（与 index.ts 同一套 tokenVersion / 会话校验）。
 * API Token、同步、附件等路由随后逐个接入。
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

export function createWorkerApp(): Hono {
  const app = new Hono();
  app.onError((error, c) => {
    // 只记录栈，不记录请求体或凭据。
    console.error(`[worker] ${c.req.method} ${c.req.path}: ${error.stack ?? error}`);
    return c.json({ error: "服务器内部错误" }, 500);
  });
  app.route("/api/auth", authRouter);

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

  app.route("/api/notebooks", notebooksRouter);
  app.route("/api/notes", notesRouter);
  app.route("/api/search", searchRouter);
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
export function bootWorkerRuntime(storage: DoStorageLike): Hono {
  attachRuntimeDatabase(new DoDatabase(storage, { afterWrite: db => drainSearchProjection(db as never) }) as never);
  seedDatabase();
  applyInitialAdminPassword();
  initWebhookTables();
  initAuditTables();
  initApiTokensTable(getDb());
  return createWorkerApp();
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
