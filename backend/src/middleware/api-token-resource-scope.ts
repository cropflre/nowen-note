import type { Context, Next } from "hono";
import { getDb } from "../db/schema";
import { isEncryptedNoteFormat } from "../lib/encryptedNotes";
import { canViewNoteThroughFolderPasswords } from "../lib/knowledgeTreePasswordAccess";
import { unlockedFoldersOf } from "../services/folderUnlockRequirement";
import { listKnowledgeTree } from "../services/knowledgeTree.js";
import { createHash } from "node:crypto";
import { canManageResource, hasPermission, resolveNotePermission, resolveNotebookPermission } from "./acl";
import { logAudit } from "../services/audit";
import {
  loadNotebookGrants,
  resolveTokenNotebookAccess,
  TOKEN_NOTEBOOK_SCOPE_HEADER,
  type TokenNotebookAccess,
} from "../services/apiTokenNotebookAccess";
import { attachmentNotebookIds, findUnreadableAttachment } from "../services/apiTokenAttachmentAccess";

export type ApiTokenResourcePermission = "read" | "write";

interface TokenAccessContext {
  tokenId: string;
  userId: string;
  resourceMode: "unrestricted" | "restricted";
  scopes: Set<string>;
  /** 授权表里保存的原始授权；生效前还要与用户当前权限求交。 */
  grants: Map<string, number>;
  /** 本次请求内对用户当前笔记本权限的缓存，避免同一请求重复解析 ACL。 */
  access: Map<string, TokenNotebookAccess>;
  /** 授权 ∩ 用户当前权限后仍可用的笔记本，按需计算。 */
  effective?: Map<string, number>;
  /** 本次请求涉及的资源空间（personal 或工作区 ID），只用于审计。 */
  spaces: Set<string>;
}

class ApiTokenAccessError extends Error {
  constructor(
    message: string,
    readonly code = "API_TOKEN_RESOURCE_DENIED",
    readonly status = 403,
  ) {
    super(message);
    this.name = "ApiTokenAccessError";
  }
}

function parseScopes(value: string | undefined): Set<string> {
  return new Set((value || "").split(",").map((item) => item.trim()).filter(Boolean));
}

function getContext(c: Context): TokenAccessContext | null {
  if (c.req.header("X-Auth-Mode") !== "api-token") return null;
  const tokenId = c.req.header("X-Api-Token-Id") || "";
  const userId = c.req.header("X-User-Id") || "";
  if (!tokenId || !userId) {
    throw new ApiTokenAccessError("API Token 上下文不完整", "API_TOKEN_CONTEXT_INVALID", 401);
  }
  const resourceMode = c.req.header("X-Api-Resource-Mode") === "restricted"
    ? "restricted"
    : "unrestricted";
  return {
    tokenId,
    userId,
    resourceMode,
    scopes: parseScopes(c.req.header("X-Api-Scopes")),
    grants: resourceMode === "restricted" ? loadNotebookGrants(tokenId) : new Map(),
    access: new Map(),
    spaces: new Set(),
  };
}

function requireScope(ctx: TokenAccessContext, scope: string): void {
  if (ctx.scopes.has(scope)) return;
  throw new ApiTokenAccessError(`当前 API Token 缺少 scope: ${scope}`, "API_TOKEN_SCOPE_REQUIRED");
}

/** 用户此刻对笔记本的权限（团队成员身份、角色上限、资源 ACL），每次请求重新计算。 */
function userNotebookAccess(ctx: TokenAccessContext, notebookId: string, includeDeleted = false): TokenNotebookAccess {
  const key = `${includeDeleted ? "deleted" : "live"}:${notebookId}`;
  let access = ctx.access.get(key);
  if (!access) {
    access = resolveTokenNotebookAccess(ctx.userId, notebookId, { includeDeleted });
    ctx.access.set(key, access);
  }
  if (access.exists) ctx.spaces.add(access.workspaceId || "personal");
  return access;
}

function recordNotebookSpace(ctx: TokenAccessContext, notebookId: string | null | undefined): void {
  if (!notebookId) return;
  const row = getDb().prepare("SELECT workspaceId FROM notebooks WHERE id = ?").get(notebookId) as
    | { workspaceId: string | null }
    | undefined;
  if (row) ctx.spaces.add(row.workspaceId || "personal");
}

/** restricted Token 的实际级别 = 授权级别 ∩ 用户当前权限；未授权的笔记本不会再去解析 ACL。 */
function grantedLevel(
  ctx: TokenAccessContext,
  notebookId: string | null | undefined,
  grants: Map<string, number> = ctx.grants,
  includeDeleted = false,
): number {
  if (!notebookId) return 0;
  const granted = grants.get(notebookId) || 0;
  if (granted === 0) return 0;
  return Math.min(granted, userNotebookAccess(ctx, notebookId, includeDeleted).level);
}

function effectiveNotebookLevels(ctx: TokenAccessContext): Map<string, number> {
  if (!ctx.effective) {
    ctx.effective = new Map();
    for (const notebookId of ctx.grants.keys()) {
      const level = grantedLevel(ctx, notebookId);
      if (level > 0) ctx.effective.set(notebookId, level);
    }
  }
  return ctx.effective;
}

function canRead(ctx: TokenAccessContext, notebookId: string | null | undefined): boolean {
  if (ctx.resourceMode !== "restricted") return true;
  return grantedLevel(ctx, notebookId) >= 1;
}

function canWrite(ctx: TokenAccessContext, notebookId: string | null | undefined): boolean {
  if (ctx.resourceMode !== "restricted") return true;
  return grantedLevel(ctx, notebookId) >= 2;
}

function assertNotebook(ctx: TokenAccessContext, notebookId: string | null | undefined, write = false): void {
  const allowed = write ? canWrite(ctx, notebookId) : canRead(ctx, notebookId);
  if (allowed) return;
  recordNotebookSpace(ctx, notebookId);
  throw new ApiTokenAccessError(
    `API Token 无权${write ? "写入" : "读取"}笔记本: ${notebookId || "未指定"}`,
  );
}

/** Token 不能把资源挂到另一个空间下（个人 ↔ 团队、团队 A ↔ 团队 B）。 */
function assertSameNotebookSpace(
  ctx: TokenAccessContext,
  notebookId: string,
  expectedWorkspaceId: string | null,
): void {
  const row = getDb().prepare("SELECT workspaceId FROM notebooks WHERE id = ?").get(notebookId) as
    | { workspaceId: string | null }
    | undefined;
  if (!row) throw new ApiTokenAccessError("目标笔记本不存在或未获授权");
  if ((row.workspaceId || null) !== (expectedWorkspaceId || null)) {
    ctx.spaces.add(row.workspaceId || "personal");
    ctx.spaces.add(expectedWorkspaceId || "personal");
    throw new ApiTokenAccessError("API Token 不允许跨空间创建或移动笔记本", "API_TOKEN_CROSS_SPACE_DENIED");
  }
}

function noteReadableByUser(ctx: TokenAccessContext, noteId: unknown): boolean {
  return typeof noteId === "string"
    && hasPermission(resolveNotePermission(noteId, ctx.userId).permission, "read");
}

function resolveNoteNotebookId(noteId: string): string | null {
  const row = getDb().prepare("SELECT notebookId FROM notes WHERE id = ?").get(noteId) as
    | { notebookId: string }
    | undefined;
  return row?.notebookId || null;
}

function assertAttachment(ctx: TokenAccessContext, attachmentId: string, write = false): void {
  const notebookIds = attachmentNotebookIds(attachmentId);
  const allowed = write
    ? notebookIds.length > 0 && notebookIds.every((id) => canWrite(ctx, id))
    : notebookIds.some((id) => canRead(ctx, id));
  if (!allowed) throw new ApiTokenAccessError("附件不属于当前 API Token 的笔记本范围");
}

/** 写入的正文不能引入 Token 读不到的附件；stored 是目标笔记已有的正文。 */
function assertMentionedAttachments(ctx: TokenAccessContext, text: string, stored = ""): void {
  const attachmentId = findUnreadableAttachment(text, (notebookId) => canRead(ctx, notebookId), stored);
  if (attachmentId) {
    throw new ApiTokenAccessError(`正文引用了当前 API Token 无权读取的附件: ${attachmentId}`);
  }
}

/** 笔记与块接口的请求体核对。直接检查原文，避免逐个接口解析字段时漏掉写入正文的字段。 */
async function assertNoteBodyAttachments(c: Context, ctx: TokenAccessContext, noteId?: string): Promise<void> {
  const stored = noteId
    ? getDb().prepare("SELECT content FROM notes WHERE id = ?").pluck().get(noteId) as string | null | undefined
    : "";
  assertMentionedAttachments(ctx, await c.req.raw.clone().text(), stored || "");
}

function jsonResponse(body: unknown, status: number, source?: Headers): Response {
  const headers = new Headers(source);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  headers.delete("Transfer-Encoding");
  return new Response(JSON.stringify(body), { status, headers });
}

async function readResponseJson(response: Response): Promise<any> {
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

async function replaceFilteredResponse(c: Context, filter: (body: any) => any): Promise<void> {
  const body = await readResponseJson(c.res);
  if (body === null) return;
  c.res = jsonResponse(filter(body), c.res.status, c.res.headers);
}

/** 笔记本所在空间：个人、他人共享给我、团队。 */
function notebookSpace(ctx: TokenAccessContext, row: Record<string, any>): "personal" | "shared" | "workspace" {
  if (row.workspaceId) return "workspace";
  return row.userId === ctx.userId ? "personal" : "shared";
}

/** Token 可对外声明的权限：读写需要授权级别 2 且具备 notes:write。 */
function tokenPermissionLabel(ctx: TokenAccessContext, level: number): ApiTokenResourcePermission {
  return level >= 2 && ctx.scopes.has("notes:write") ? "write" : "read";
}

/**
 * Restricted Token 的笔记本列表不能依赖 /api/notebooks 的默认“个人空间”查询。
 * Token 已经显式保存了 notebookId 白名单，因此这里以授权表为发现入口，再与用户
 * 当前团队成员身份、角色和 ACL 求交集。成员被移除或降权后，历史授权立即收缩。
 */
function listGrantedNotebookCatalog(ctx: TokenAccessContext, workspaceFilter?: string): any[] {
  const levels = effectiveNotebookLevels(ctx);
  const ids = Array.from(levels.keys());
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => "?").join(",");
  const rows = getDb().prepare(`
    SELECT
      nb.*,
      COALESCE((
        SELECT COUNT(*)
        FROM notes n
        WHERE n.notebookId = nb.id AND n.isTrashed = 0
      ), 0) AS noteCount,
      ws.name AS workspaceName
    FROM notebooks nb
    LEFT JOIN workspaces ws ON ws.id = nb.workspaceId
    WHERE nb.id IN (${placeholders})
      AND nb.isDeleted = 0
    ORDER BY
      CASE WHEN nb.workspaceId IS NULL THEN 0 ELSE 1 END ASC,
      COALESCE(ws.name, '') COLLATE NOCASE ASC,
      nb.sortOrder ASC,
      nb.name COLLATE NOCASE ASC,
      nb.id ASC
  `).all(...ids) as Array<Record<string, any>>;

  return rows
    .filter((row) => !workspaceFilter
      || (workspaceFilter === "personal" ? !row.workspaceId : row.workspaceId === workspaceFilter))
    .map((row) => ({
      ...row,
      space: notebookSpace(ctx, row),
      permission: tokenPermissionLabel(ctx, levels.get(String(row.id)) || 0),
    }));
}

/** 不限定资源的历史 Token 保持原有列表范围，只补充空间和权限说明字段。 */
function annotateUnrestrictedNotebookCatalog(ctx: TokenAccessContext, body: unknown): unknown {
  if (!Array.isArray(body)) return body;
  const names = new Map<string, string | null>();
  return body.map((row: any) => {
    if (!row || typeof row !== "object" || typeof row.id !== "string") return row;
    const workspaceId = row.workspaceId || null;
    if (workspaceId && !names.has(workspaceId)) {
      const workspace = getDb().prepare("SELECT name FROM workspaces WHERE id = ?").get(workspaceId) as
        | { name: string }
        | undefined;
      names.set(workspaceId, workspace?.name ?? null);
    }
    const { permission } = resolveNotebookPermission(row.id, ctx.userId);
    return {
      ...row,
      workspaceName: workspaceId ? names.get(workspaceId) ?? null : null,
      space: notebookSpace(ctx, row),
      permission: tokenPermissionLabel(ctx, hasPermission(permission, "write") ? 2 : 1),
    };
  });
}

function requiredScope(pathname: string, method: string, restricted: boolean, scopes?: Set<string>): string | null {
  // Preserve legacy unrestricted PAT access to diary routes.
  if (restricted) {
    if (method === "POST" && ["/api/diary", "/api/diary/attachments"].includes(pathname)) {
      return "diary:publish";
    }
    if (method === "GET" && pathname === "/api/diary/limits") {
      if (scopes?.has("diary:read")) return "diary:read";
      if (scopes?.has("diary:write")) return "diary:write";
      return "diary:publish";
    }
    if (method === "GET" && ["/api/diary/timeline", "/api/diary/stats"].includes(pathname)) {
      return "diary:read";
    }
    if (["PUT", "DELETE"].includes(method) && /^\/api\/diary\/[^/]+$/.test(pathname)) {
      return "diary:write";
    }
  }
  const write = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (pathname === "/api/me") return null;
  if (pathname === "/api/ai-memory/imports" || pathname.startsWith("/api/ai-memory/imports/")) return "export:import";
  if (pathname === "/api/ai-memory" || pathname.startsWith("/api/ai-memory/")) return write ? "notes:write" : "notes:read";
  if (pathname === "/api/migrations" || pathname.startsWith("/api/migrations/")) return "export:import";
  if (pathname.startsWith("/api/onboarding/")) return "__login_only__";
  // 桌面本机能力：同步设置、引擎、冲突处理和剪藏配对。Token 可能在别的机器上，也可能交给了第三方。
  if (pathname.startsWith("/api/sync/local") || pathname.startsWith("/api/local/")) return "__login_only__";
  if (pathname.startsWith("/api/tokens")) return "__login_only__";
  if (pathname.startsWith("/api/task-digest")) return "__login_only__";
  // 插件路由可通过 ctx.api.fetch 以该用户的完整权限调用任何接口，放行会绕过 Token 的 scope。
  if (pathname === "/api/ext" || pathname.startsWith("/api/ext/")) return "__login_only__";
  if (pathname === "/api/automations" || pathname.startsWith("/api/automations/")) return write ? "automations:write" : "automations:read";
  // 财务数据仅个人空间、按 userId 隔离；restricted 与 unrestricted Token 都必须显式授权。
  if (pathname === "/api/finance" || pathname.startsWith("/api/finance/")) return write ? "finance:write" : "finance:read";
  if (pathname.startsWith("/api/ai/task-plan")) return "__login_only__";
  if (pathname === "/api/habits" || pathname.startsWith("/api/habits/")) return write ? "tasks:write" : "tasks:read";
  if (
    pathname === "/api/user-preferences/task-day-plans" ||
    pathname.startsWith("/api/user-preferences/task-day-plans/") ||
    pathname === "/api/user-preferences/task-time-blocks" ||
    pathname.startsWith("/api/user-preferences/task-time-blocks/") ||
    pathname === "/api/user-preferences/task-schedule-plans" ||
    pathname.startsWith("/api/user-preferences/task-schedule-plans/") ||
    pathname === "/api/user-preferences/task-metadata" ||
    pathname.startsWith("/api/user-preferences/task-metadata/")
  ) {
    return write ? "tasks:write" : "tasks:read";
  }
  if (pathname === "/api/task-reminders" || pathname.startsWith("/api/task-reminders/")) return write ? "tasks:write" : "tasks:read";
  if (pathname === "/api/tasks" || pathname.startsWith("/api/tasks/") || pathname === "/api/task-projects" || pathname.startsWith("/api/task-projects/")) return write ? "tasks:write" : "tasks:read";
  if (pathname === "/api/knowledge-tree" || pathname.startsWith("/api/knowledge-tree/")) return write ? "notebooks:write" : "notebooks:read";
  if (pathname.startsWith("/api/notebooks")) return write ? "notebooks:write" : "notebooks:read";
  if (pathname.startsWith("/api/note-templates")) return write ? "notes:write" : "notes:read";
  if (pathname === "/api/journals" || pathname.startsWith("/api/journals/")) return write ? "notes:write" : "notes:read";
  if (pathname === "/api/url-import" && method === "POST") return "notes:write";
  if (/^\/api\/shares\/note\/[^/]+\/versions(?:\/[^/]+(?:\/restore)?)?$/.test(pathname) && ["GET", "POST"].includes(method)) {
    return write ? "notes:write" : "notes:read";
  }
  if (pathname.startsWith("/api/notes")) return write ? "notes:write" : "notes:read";
  if (pathname === "/api/excels" || pathname.startsWith("/api/excels/")) return write ? "notes:write" : "notes:read";
  if (pathname === "/api/mindmaps" || pathname.startsWith("/api/mindmaps/")) return write ? "notes:write" : "notes:read";
  if (pathname === "/api/novel-studio" || pathname.startsWith("/api/novel-studio/")) {
    // 调用宿主 AI 会消耗用户额度，只允许登录会话；质检与上下文包虽是 POST，但不写任何数据。
    if (pathname.startsWith("/api/novel-studio/ai/")) return "__login_only__";
    return write && !isNovelStudioReadOnly(pathname, method) ? "notes:write" : "notes:read";
  }
  if (pathname.startsWith("/api/blocks")) return write ? "notes:write" : "notes:read";
  if (pathname.startsWith("/api/search")) return "notes:read";
  if (pathname.startsWith("/api/attachment-folders") || pathname.startsWith("/api/files/trash")) {
    return write ? "attachments:write" : "notes:read";
  }
  if (pathname.startsWith("/api/files") || pathname.startsWith("/api/attachments")) {
    return write ? "attachments:write" : "notes:read";
  }
  if (pathname.startsWith("/api/tags")) return write ? "tags:write" : "tags:read";
  if (pathname === "/api/ai/ask") return "notes:read";
  if (pathname === "/api/ai/chat") return "notes:write";
  if (pathname.startsWith("/api/export")) return "export:import";
  return "__unsupported__";
}

async function handleNotebooks(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const segments = path.split("/").filter(Boolean);

  if (path === "/api/notebooks" || path === "/api/notebooks/shared-with-me") {
    if (method === "GET") {
      await next();
      if (path === "/api/notebooks" && c.res.status >= 200 && c.res.status < 300) {
        const workspaceFilter = c.req.query("workspaceId") || undefined;
        c.res = jsonResponse(listGrantedNotebookCatalog(ctx, workspaceFilter), c.res.status, c.res.headers);
        return;
      }
      await replaceFilteredResponse(c, (body) => Array.isArray(body)
        ? body.filter((item) => canRead(ctx, item?.id))
        : body);
      return;
    }
    const body = await c.req.raw.clone().json().catch(() => ({})) as { parentId?: string; workspaceId?: string | null };
    if (!body.parentId) {
      throw new ApiTokenAccessError("restricted Token 只能在已授权父笔记本下创建子笔记本");
    }
    assertNotebook(ctx, body.parentId, true);
    // 路由按请求体 workspaceId 落库；必须与父笔记本同一空间，防止在团队目录下挂个人笔记本。
    assertSameNotebookSpace(ctx, body.parentId, body.workspaceId || null);
    await next();
    return;
  }

  if (["reorder", "trash"].includes(segments[2] || "")) {
    throw new ApiTokenAccessError("restricted Token 不允许批量笔记本管理操作");
  }
  const notebookId = decodeURIComponent(segments[2] || "");
  const suffix = segments.slice(3).join("/");
  if (/members|share-link|transfer/.test(suffix)) {
    throw new ApiTokenAccessError("restricted Token 不允许管理成员、分享链接或跨空间转移");
  }
  assertNotebook(ctx, notebookId, method !== "GET" && method !== "HEAD");
  if (method !== "GET" && method !== "HEAD") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as { parentId?: string | null };
    if (body.parentId) {
      assertNotebook(ctx, body.parentId, true);
      const current = getDb().prepare("SELECT workspaceId FROM notebooks WHERE id = ?").get(notebookId) as
        | { workspaceId: string | null }
        | undefined;
      assertSameNotebookSpace(ctx, body.parentId, current?.workspaceId || null);
    }
  }
  await next();
}

async function handleNotes(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const segments = path.split("/").filter(Boolean);

  if (path === "/api/notes") {
    if (method === "GET") {
      const requested = c.req.query("notebookId");
      if (requested) assertNotebook(ctx, requested, false);
      await next();
      // 笔记本授权之外，再按笔记级 ACL 复核，受限笔记的标题和摘要不能出现在列表里。
      await replaceFilteredResponse(c, (body) => Array.isArray(body)
        ? body.filter((item) => canRead(ctx, item?.notebookId) && noteReadableByUser(ctx, item?.id))
        : body);
      return;
    }
    const body = await c.req.raw.clone().json().catch(() => ({})) as {
      notebookId?: string; workspaceId?: unknown; treeParentId?: unknown; contentFormat?: string;
    };
    assertNotebook(ctx, body.notebookId, true);
    if (isEncryptedNoteFormat(body.contentFormat)) {
      // 加密笔记不看 notebookId，按 treeParentId 落位，没给就放到根目录。
      assertTreeNodeForToken(ctx, String(body.treeParentId || ""), typeof body.workspaceId === "string" ? body.workspaceId : null, true);
    }
    await assertNoteBodyAttachments(c, ctx);
    await next();
    return;
  }

  if (["reorder", "trash"].includes(segments[2] || "")) {
    throw new ApiTokenAccessError("restricted Token 不允许批量笔记管理操作");
  }
  const noteId = decodeURIComponent(segments[2] || "");
  const write = method !== "GET" && method !== "HEAD";
  assertNotebook(ctx, resolveNoteNotebookId(noteId), write);
  if (write && segments[3] === "yjs" && segments[4] === "subdocuments") {
    // 协同增量是二进制，无法核对里面引用了哪些附件；Token 应使用普通的笔记或块接口。
    throw new ApiTokenAccessError("restricted Token 不允许提交协同增量", "API_TOKEN_ENDPOINT_DENIED");
  }
  if (write && method !== "DELETE") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as { notebookId?: string; targetNotebookId?: string };
    if (body.notebookId) assertNotebook(ctx, body.notebookId, true);
    // 拆分笔记时，新笔记放进 targetNotebookId。
    if (body.targetNotebookId) assertNotebook(ctx, body.targetNotebookId, true);
    await assertNoteBodyAttachments(c, ctx, noteId);
  }
  await next();
  if (method === "GET" && segments[3] === "backlinks" && c.res.status >= 200 && c.res.status < 300) {
    // 反向链接只展示授权笔记本内的来源笔记，避免泄露其他团队或未勾选笔记本的标题和摘要。
    await replaceFilteredResponse(c, (body) => body && Array.isArray(body.backlinks)
      ? { ...body, backlinks: body.backlinks.filter((item: any) => canRead(ctx, item?.sourceNotebookId)) }
      : body);
  }
}

async function handleSearch(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  await next();
  const allowed = (rows: any[]) => rows.filter((item) => canRead(ctx, item?.notebookId));
  await replaceFilteredResponse(c, (body) => {
    if (Array.isArray(body)) return allowed(body);
    return Array.isArray(body?.items) ? { ...body, items: allowed(body.items) } : body;
  });
}

async function handleBlocks(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const segments = path.split("/").filter(Boolean);
  if (segments[2] === "resolve") {
    // 内部链接会返回目标笔记标题和摘要，目标必须在授权笔记本内。
    const linked = (c.req.query("link") || "").match(/note:([0-9a-f-]{36})/i);
    if (linked) assertNotebook(ctx, resolveNoteNotebookId(linked[1].toLowerCase()), false);
    await next();
    return;
  }
  if (["search", "graph"].includes(segments[2] || "")) {
    await next();
    return;
  }
  const noteId = segments[2] === "note" ? decodeURIComponent(segments[3] || "") : decodeURIComponent(segments[2] || "");
  if (!noteId) throw new ApiTokenAccessError("块接口缺少 noteId");
  const write = !["GET", "HEAD"].includes(method);
  assertNotebook(ctx, resolveNoteNotebookId(noteId), write);
  if (write) await assertNoteBodyAttachments(c, ctx, noteId);
  await next();
  if (method === "GET" && segments[4] === "backlinks" && c.res.status >= 200 && c.res.status < 300) {
    await replaceFilteredResponse(c, (body) => body && Array.isArray(body.backlinks)
      ? { ...body, backlinks: body.backlinks.filter((item: any) => canRead(ctx, item?.notebookId)) }
      : body);
  }
}

function fileBelongsToScope(ctx: TokenAccessContext, file: any): boolean {
  const ids = new Set<string>();
  if (file?.primaryNote?.notebookId) ids.add(file.primaryNote.notebookId);
  if (Array.isArray(file?.references)) {
    for (const ref of file.references) if (ref?.notebookId) ids.add(ref.notebookId);
  }
  return Array.from(ids).some((id) => canRead(ctx, id));
}

/** File-manager folders have no notebook binding: scoped PATs must not enumerate or mutate them. */
function requirePersonalFileManagerToken(ctx: TokenAccessContext, c: Context): void {
  if (ctx.resourceMode !== "unrestricted") {
    throw new ApiTokenAccessError("个人网盘操作需要未限定笔记本资源的 Token", "API_TOKEN_RESOURCE_DENIED");
  }
  if (c.req.query("workspaceId") && c.req.query("workspaceId") !== "personal") {
    throw new ApiTokenAccessError("MCP 网盘仅支持个人空间", "API_TOKEN_RESOURCE_DENIED");
  }
}

function assertPersonalManagedFile(ctx: TokenAccessContext, fileId: string): void {
  const file = getDb().prepare("SELECT userId,workspaceId,uploadSource FROM attachments WHERE id=?")
    .get(fileId) as { userId: string; workspaceId: string | null; uploadSource: string | null } | undefined;
  if (!file || file.userId !== ctx.userId || file.workspaceId !== null || file.uploadSource !== "file_manager") {
    throw new ApiTokenAccessError("MCP 只能管理本人个人网盘上传的文件", "API_TOKEN_RESOURCE_DENIED");
  }
}

async function handlePersonalFileManagement(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  requirePersonalFileManagerToken(ctx, c);
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  if (path === "/api/attachment-folders" || path === "/api/attachment-folders/") {
    if (!["GET", "POST"].includes(method)) throw new ApiTokenAccessError("文件夹接口不允许此操作", "API_TOKEN_ENDPOINT_DENIED");
    await next();
    return;
  }
  const folder = /^\/api\/attachment-folders\/([^/]+)$/.exec(path);
  if (folder) {
    if (method !== "PATCH") throw new ApiTokenAccessError("MCP 禁止删除文件夹", "API_TOKEN_ENDPOINT_DENIED");
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.expectedName !== "string" || !Object.hasOwn(body, "expectedParentId")) {
      throw new ApiTokenAccessError("请先预览文件夹并提交原名称和位置", "MCP_PREVIEW_REQUIRED", 409);
    }
    const row = getDb().prepare("SELECT name,parentId FROM attachment_folders WHERE id=? AND userId=?")
      .get(decodeURIComponent(folder[1]), ctx.userId) as { name: string; parentId: string | null } | undefined;
    if (!row || row.name !== body.expectedName || row.parentId !== body.expectedParentId) {
      throw new ApiTokenAccessError("文件夹名称或位置已改变，请重新预览", "MCP_FOLDER_CONFLICT", 409);
    }
    await next();
    return;
  }
  if (path === "/api/files/batch-move" && method === "POST") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 50
        || body.ids.some((id) => typeof id !== "string" || !id)) {
      throw new ApiTokenAccessError("单次仅允许整理 1 至 50 个文件", "API_TOKEN_ENDPOINT_DENIED");
    }
    if (!body.expectedFolderIds || typeof body.expectedFolderIds !== "object" || Array.isArray(body.expectedFolderIds)) {
      throw new ApiTokenAccessError("缺少预览时的文件位置快照", "MCP_PREVIEW_REQUIRED", 409);
    }
    for (const id of body.ids) assertPersonalManagedFile(ctx, id);
    await next();
    return;
  }
  if (path === "/api/files/trash" || path === "/api/files/trash/") {
    if (method !== "GET") throw new ApiTokenAccessError("回收站列表仅可读取", "API_TOKEN_ENDPOINT_DENIED");
    await next();
    if (c.res.status >= 200 && c.res.status < 300) {
      await replaceFilteredResponse(c, (data) => {
        if (!data || !Array.isArray(data.entries)) return data;
        const entries = data.entries.filter((item: any) => {
          try { assertPersonalManagedFile(ctx, item.id); return true; } catch { return false; }
        });
        return { ...data, entries, total: entries.length };
      });
    }
    return;
  }
  if (path === "/api/files/trash/restore" && method === "POST") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 50
        || !body.expectedTrashedAt || typeof body.expectedTrashedAt !== "object" || Array.isArray(body.expectedTrashedAt)) {
      throw new ApiTokenAccessError("恢复需要 1 至 50 个文件和回收站时间快照", "MCP_PREVIEW_REQUIRED", 409);
    }
    for (const id of body.ids) {
      if (typeof id !== "string") throw new ApiTokenAccessError("文件 ID 无效", "API_TOKEN_ENDPOINT_DENIED");
      assertPersonalManagedFile(ctx, id);
    }
    await next();
    return;
  }
  const file = /^\/api\/files\/([^/]+)$/.exec(path);
  if (file) {
    const id = decodeURIComponent(file[1]);
    if (method === "GET") { assertPersonalManagedFile(ctx, id); await next(); return; }
    if (!["PATCH", "DELETE"].includes(method)) throw new ApiTokenAccessError("不允许此文件操作", "API_TOKEN_ENDPOINT_DENIED");
    assertPersonalManagedFile(ctx, id);
    if (method === "DELETE") {
      throw new ApiTokenAccessError("P1 禁止通过 MCP 删除网盘文件；只允许管理回收站恢复", "API_TOKEN_ENDPOINT_DENIED");
    }
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.expectedFilename !== "string" || typeof body.filename !== "string") {
      throw new ApiTokenAccessError("重命名必须提交原文件名与新文件名", "MCP_PREVIEW_REQUIRED", 409);
    }
    await next();
    return;
  }
  throw new ApiTokenAccessError("MCP 禁止此网盘管理接口或永久清理", "API_TOKEN_ENDPOINT_DENIED");
}

async function handleFiles(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const segments = path.split("/").filter(Boolean);

  if (path === "/api/files/upload") {
    throw new ApiTokenAccessError("restricted Token 禁止上传未绑定笔记的附件");
  }
  if (path === "/api/files") {
    if (method !== "GET") throw new ApiTokenAccessError("restricted Token 不允许此文件管理操作");
    const requested = c.req.query("notebookId");
    if (requested) assertNotebook(ctx, requested, false);
    await next();
    await replaceFilteredResponse(c, (body) => {
      if (!body || !Array.isArray(body.items)) return body;
      const items = body.items.filter((item: any) => fileBelongsToScope(ctx, item));
      // 临时地址不用登录就能下载，必须跟着列表一起收窄。
      const visible = new Set(items.map((item: any) => item.id));
      const accessUrls = Object.fromEntries(Object.entries(body.accessUrls ?? {}).filter(([id]) => visible.has(id)));
      return { ...body, items, accessUrls, total: items.length };
    });
    return;
  }
  const attachmentId = decodeURIComponent(segments[2] || "");
  assertAttachment(ctx, attachmentId, method !== "GET" && method !== "HEAD");
  if (segments[3] === "prepare-insert") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    // 挂到图上会在文件库里另存一份，等同于上传未绑定笔记的附件。
    if (body.mindmapId) throw new ApiTokenAccessError("restricted Token 禁止给思维导图添加附件");
  }
  await next();
  if (method === "GET") {
    await replaceFilteredResponse(c, (body) => {
      if (!body || typeof body !== "object") return body;
      const references = Array.isArray(body.references)
        ? body.references.filter((item: any) => canRead(ctx, item?.notebookId))
        : body.references;
      const diagramReferences = Array.isArray(body.diagramReferences)
        ? body.diagramReferences.filter((item: any) => canRead(ctx, resolveMindmapAncestorNotebook(String(item?.id))))
        : body.diagramReferences;
      const primaryNote = canRead(ctx, body.primaryNote?.notebookId) ? body.primaryNote : null;
      return { ...body, primaryNote, references, diagramReferences };
    });
  }
}

async function handleAttachments(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const segments = path.split("/").filter(Boolean);
  if (path === "/api/attachments" && method === "POST") {
    const form = await c.req.raw.clone().formData().catch(() => null);
    const noteIdValue = form?.get("noteId");
    const noteId = typeof noteIdValue === "string" ? noteIdValue : "";
    assertNotebook(ctx, resolveNoteNotebookId(noteId), true);
    await next();
    return;
  }
  if (segments.length >= 3) {
    assertAttachment(ctx, decodeURIComponent(segments[2]), method !== "GET" && method !== "HEAD");
    await next();
    return;
  }
  throw new ApiTokenAccessError("restricted Token 不允许此附件操作");
}

/** 导入导出接口按整个账号工作；限定范围的 Token 只开放能落到授权笔记本的两个，其余一律拒绝。 */
async function handleExport(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path.replace(/\/$/, "");
  const method = c.req.method.toUpperCase();
  if (path === "/api/export/notes" && method === "GET") {
    await next();
    await replaceFilteredResponse(c, (body) => Array.isArray(body)
      ? body.filter((item) => canRead(ctx, item?.notebookId) && noteReadableByUser(ctx, item?.id))
      : body);
    return;
  }
  if (path === "/api/export/import" && method === "POST") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as { notebookId?: unknown; notebookName?: unknown };
    let target = body.notebookId;
    if (!target && typeof body.notebookName === "string" && body.notebookName.trim()) {
      // 剪藏扩展没选笔记本时只传名称；与导入接口用同一条查询，找到的必须是已授权的那一个。
      const workspaceId = (c.req.query("workspaceId") || "").trim();
      target = getDb().prepare("SELECT id FROM notebooks WHERE userId = ? AND name = ? AND workspaceId IS ? AND isDeleted = 0")
        .pluck().get(ctx.userId, body.notebookName.trim(), !workspaceId || workspaceId === "personal" ? null : workspaceId);
    }
    if (typeof target !== "string" || !target) {
      throw new ApiTokenAccessError("restricted Token 导入笔记必须指定已授权的笔记本");
    }
    assertNotebook(ctx, target, true);
    await assertNoteBodyAttachments(c, ctx);
    await next();
    return;
  }
  throw new ApiTokenAccessError("restricted Token 不允许整库导入导出", "API_TOKEN_ENDPOINT_DENIED");
}

async function handleTags(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const match = path.match(/^\/api\/tags\/note\/([^/]+)\/tag\/([^/]+)$/);
  if (match) {
    assertNotebook(ctx, resolveNoteNotebookId(decodeURIComponent(match[1])), true);
    await next();
    return;
  }
  if (path === "/api/tags" && method === "GET") {
    const allowedTagIds = new Set<string>();
    const effective = effectiveNotebookLevels(ctx);
    if (effective.size > 0) {
      const ids = Array.from(effective.keys());
      const placeholders = ids.map(() => "?").join(",");
      const rows = getDb().prepare(`
        SELECT DISTINCT nt.tagId
        FROM note_tags nt
        JOIN notes n ON n.id = nt.noteId
        WHERE n.notebookId IN (${placeholders})
      `).all(...ids) as Array<{ tagId: string }>;
      for (const row of rows) allowedTagIds.add(row.tagId);
    }
    await next();
    await replaceFilteredResponse(c, (body) => Array.isArray(body)
      ? body.filter((item) => allowedTagIds.has(item?.id))
      : body);
    return;
  }
  if (path === "/api/tags" && method === "POST") {
    throw new ApiTokenAccessError("restricted Token 不允许创建全局标签；仅可增删作用域内笔记的标签关联");
  }
  throw new ApiTokenAccessError("restricted Token 不允许修改全局标签；仅可增删作用域内笔记的标签关联");
}

async function handleAi(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  if (c.req.path === "/api/ai/chat") {
    await next();
    return;
  }
  const body = await c.req.raw.clone().json().catch(() => ({})) as {
    notebookId?: string;
    includeChildren?: boolean;
  };
  if (!body.notebookId) {
    throw new ApiTokenAccessError("restricted Token 调用知识库问答时必须指定 notebookId");
  }
  assertNotebook(ctx, body.notebookId, false);
  if (body.includeChildren) {
    const descendants = getDb().prepare(`
      WITH RECURSIVE tree(id) AS (
        SELECT id FROM notebooks WHERE id = ?
        UNION ALL
        SELECT n.id FROM notebooks n JOIN tree t ON n.parentId = t.id WHERE n.isDeleted = 0
      )
      SELECT id FROM tree
    `).all(body.notebookId) as Array<{ id: string }>;
    if (!descendants.every((row) => canRead(ctx, row.id))) {
      throw new ApiTokenAccessError("知识库问答请求包含未授权的子笔记本");
    }
  }
  await next();
}

/** PAT 的项目管理仅限个人空间，绝不暴露团队项目。 */
/**
 * MCP knowledge-tree writes are limited to notebook/note nodes of ONE requested space:
 * the token owner's personal tree, or (restricted tokens only) a team tree whose
 * folders were explicitly granted. Never let a notebook-scoped Token mutate an
 * ungranted child subtree or cross into another space/root through a forged nodeId
 * or parentId.
 */
function treeNodeRow(id: string): {
  id: string; userId: string; workspaceId: string | null;
  parentId: string | null; resourceType: string; resourceId: string; isDeleted: number;
} | undefined {
  return getDb().prepare(
    "SELECT id, userId, workspaceId, parentId, resourceType, resourceId, isDeleted FROM knowledge_tree_nodes WHERE id = ?"
  ).get(id) as any;
}

function treeDescendants(id: string): string[] {
  const rows = getDb().prepare(`
    WITH RECURSIVE descendants(id) AS (
      SELECT id FROM knowledge_tree_nodes WHERE id = ?
      UNION
      SELECT child.id FROM knowledge_tree_nodes child
      JOIN descendants parent ON child.parentId = parent.id
    )
    SELECT id FROM descendants LIMIT 10001
  `).all(id) as Array<{ id: string }>;
  if (rows.length > 10000) {
    throw new ApiTokenAccessError("单次 MCP 目录操作节点过多，请在客户端拆分", "API_TOKEN_ENDPOINT_DENIED");
  }
  return rows.map((row) => row.id);
}

/** 节点必须属于本次请求声明的空间；个人空间还必须属于 Token 所有者本人。 */
function treeNodeInSpace(
  ctx: TokenAccessContext,
  node: { userId: string; workspaceId: string | null } | undefined,
  workspaceId: string | null,
): boolean {
  if (!node || (node.workspaceId || null) !== workspaceId) return false;
  return workspaceId !== null || node.userId === ctx.userId;
}

function assertTreeNodeForToken(
  ctx: TokenAccessContext,
  nodeId: string,
  workspaceId: string | null,
  write = false,
  recoveryGrants?: Map<string, number>,
): void {
  const node = treeNodeRow(nodeId);
  ctx.spaces.add(workspaceId || "personal");
  if (!treeNodeInSpace(ctx, node, workspaceId)) {
    throw new ApiTokenAccessError(
      workspaceId ? "目录节点不属于请求的团队空间" : "目录节点不属于当前用户个人空间",
      "API_TOKEN_RESOURCE_DENIED",
    );
  }
  if (node!.resourceType !== "note" && node!.resourceType !== "notebook" && node!.resourceType !== "mindmap") {
    throw new ApiTokenAccessError("MCP 目前只允许修改笔记、思维导图和文件夹", "API_TOKEN_ENDPOINT_DENIED");
  }
  if ((node!.resourceType === "note" || node!.resourceType === "mindmap") && write) {
    requireScope(ctx, "notes:write");
  }

  let current = node!;
  const seen = new Set<string>();
  let notebookId: string | undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.resourceType === "notebook") {
      notebookId = current.resourceId;
      break;
    }
    if (!current.parentId) break;
    const parent = treeNodeRow(current.parentId);
    if (!treeNodeInSpace(ctx, parent, workspaceId)) {
      throw new ApiTokenAccessError("目录父节点不属于请求的空间", "API_TOKEN_RESOURCE_DENIED");
    }
    current = parent!;
  }
  if (!notebookId && ctx.resourceMode === "restricted") {
    throw new ApiTokenAccessError("restricted Token 不允许操作无笔记本归属的根节点", "API_TOKEN_RESOURCE_DENIED");
  }
  if (notebookId) {
    if (recoveryGrants && ctx.resourceMode === "restricted") {
      // 回收站恢复按删除前的原始授权判断，但仍要与用户当前成员身份和墓碑 ACL 求交。
      if (grantedLevel(ctx, notebookId, recoveryGrants, true) < (write ? 2 : 1)) {
        throw new ApiTokenAccessError("回收站目录超出 Token 原始笔记本授权", "API_TOKEN_RESOURCE_DENIED");
      }
    } else assertNotebook(ctx, notebookId, write);
  }
}

function assertTreeSubtreeForToken(
  ctx: TokenAccessContext,
  nodeId: string,
  workspaceId: string | null,
  recoveryGrants?: Map<string, number>,
): void {
  for (const id of treeDescendants(nodeId)) assertTreeNodeForToken(ctx, id, workspaceId, true, recoveryGrants);
}

function calculateTreeRevision(
  nodes: Array<{ id: string; parentId: string | null; resourceType: string; resourceId: string;
    title: string; updatedAt: string; isDeleted: number; childCount: number }>,
  nodeId: string,
  subtree = false,
): string {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visited = new Set<string>([nodeId]);
  if (subtree) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of nodes) {
        if (node.parentId && visited.has(node.parentId) && !visited.has(node.id)) {
          visited.add(node.id);
          changed = true;
        }
      }
    }
  }
  return createHash("sha256").update(JSON.stringify(Array.from(visited).sort().map((id) => {
    const node = byId.get(id)!;
    return [node.id, node.parentId, node.resourceType, node.resourceId,
      node.title, node.updatedAt, node.isDeleted, node.childCount];
  }))).digest("hex");
}

function assertTreeMutationPrecondition(
  ctx: TokenAccessContext,
  nodeId: string,
  body: Record<string, unknown>,
  workspaceId: string | null,
  subtree = false,
): void {
  const required = ["expectedUpdatedAt", "expectedTitle", "expectedParentId", "expectedChildCount"];
  if (required.some((key) => !(key in body)) || (subtree && !body.expectedSubtreeRevision)) {
    throw new ApiTokenAccessError("请先预览目录状态并提交完整预期版本", "MCP_PREVIEW_REQUIRED", 409);
  }
  const nodes = listKnowledgeTree({ userId: ctx.userId, workspaceId, includeDeleted: true });
  const node = nodes.find((item) => item.id === nodeId);
  if (!node || node.updatedAt !== body.expectedUpdatedAt || node.title !== body.expectedTitle
      || node.parentId !== body.expectedParentId || node.childCount !== body.expectedChildCount
      || (subtree && calculateTreeRevision(nodes, nodeId, true) !== body.expectedSubtreeRevision)) {
    throw new ApiTokenAccessError("目录或子树状态已变化，请重新预览后操作", "MCP_TREE_VERSION_CONFLICT", 409);
  }
}

async function handleTokenKnowledgeTree(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path.replace(/\/$/, "") || "/api/knowledge-tree";
  const method = c.req.method.toUpperCase();
  const requestedWorkspace = c.req.query("workspaceId");
  const workspaceId = !requestedWorkspace || requestedWorkspace === "personal" ? null : requestedWorkspace;
  // 历史 unrestricted Token 不因团队授权功能获得团队目录写入能力；团队目录写入只对
  // 显式勾选团队笔记本的 restricted Token 开放，并在下方逐节点复核授权和成员身份。
  if (workspaceId && method !== "GET" && ctx.resourceMode !== "restricted") {
    throw new ApiTokenAccessError("Token 不允许修改团队知识树", "API_TOKEN_RESOURCE_DENIED");
  }

  if (path === "/api/knowledge-tree" && method === "GET") {
    await next();
    if (ctx.resourceMode !== "restricted" || c.res.status < 200 || c.res.status >= 300) return;
    ctx.spaces.add(workspaceId || "personal");
    // Tombstones are visible only for explicit recycle-bin queries and only
    // within original descendant grants; normal token read grants are unchanged.
    const includeDeleted = c.req.query("includeDeleted") === "1";
    const availableGrants = includeDeleted ? loadNotebookGrants(ctx.tokenId, true) : ctx.grants;
    await replaceFilteredResponse(c, (body) => {
      if (!body || !Array.isArray(body.nodes)) return body;
      const byId = new Map<string, any>(body.nodes.map((item: any) => [item.id, item]));
      const allowed = (node: any): boolean => {
        let current = node;
        const seen = new Set<string>();
        while (current && !seen.has(current.id)) {
          seen.add(current.id);
          if (current.resourceType === "notebook") {
            return grantedLevel(ctx, current.resourceId, availableGrants, includeDeleted) >= 1;
          }
          current = current.parentId ? byId.get(current.parentId) : undefined;
        }
        return false;
      };
      const selected = body.nodes.filter(allowed);
      const selectedIds = new Set(selected.map((node: any) => node.id));
      const notes = new Set(selected.filter((node: any) => node.resourceType === "note").map((node: any) => node.resourceId));
      const counts = new Map<string, number>();
      for (const node of selected) if (node.parentId && selectedIds.has(node.parentId)) {
        counts.set(node.parentId, (counts.get(node.parentId) || 0) + 1);
      }
      return {
        ...body,
        nodes: selected.map((node: any) => ({
          ...node,
          parentId: node.parentId && selectedIds.has(node.parentId) ? node.parentId : null,
          childCount: counts.get(node.id) || 0,
        })),
        passwordAuthorizedNotes: Array.isArray(body.passwordAuthorizedNotes)
          ? body.passwordAuthorizedNotes.filter((entry: any) => notes.has(entry.noteId))
          : [],
      };
    });
    return;
  }

  if (path === "/api/knowledge-tree/nodes" && method === "POST") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    const allowedNodeTypes = new Set(["folder", "note", "markdown", "word", "ppt", "excel", "mindmap"]);
    if (typeof body.nodeType !== "string" || !allowedNodeTypes.has(body.nodeType)) {
      throw new ApiTokenAccessError(
        "MCP 仅支持创建文件夹、富文本/纯文本、Markdown、Word、PPT、Excel 或思维导图节点",
        "API_TOKEN_ENDPOINT_DENIED",
      );
    }
    if (!body.parentId) {
      if (ctx.resourceMode === "restricted") {
        throw new ApiTokenAccessError("restricted Token 只能在已授权文件夹内创建", "API_TOKEN_RESOURCE_DENIED");
      }
    } else {
      if (typeof body.parentId !== "string") throw new ApiTokenAccessError("parentId 非法");
      const parent = treeNodeRow(body.parentId);
      if (!parent || parent.resourceType !== "notebook" || parent.isDeleted) {
        throw new ApiTokenAccessError("目标文件夹不存在", "API_TOKEN_RESOURCE_DENIED");
      }
      assertTreeNodeForToken(ctx, body.parentId, workspaceId, true);
    }
    if (body.nodeType !== "folder") requireScope(ctx, "notes:write");
    // 新建 Markdown 时标题会原样写进正文。
    if (ctx.resourceMode === "restricted") assertMentionedAttachments(ctx, String(body.title ?? ""));
    if (typeof body.parentId === "string") {
      assertTreeMutationPrecondition(ctx, body.parentId, body, workspaceId);
    } else if ("expectedUpdatedAt" in body) {
      throw new ApiTokenAccessError("根目录创建不能伪造父节点预期版本", "MCP_PREVIEW_REQUIRED", 409);
    }
    await next();
    return;
  }

  const match = /^\/api\/knowledge-tree\/nodes\/([^/]+)(?:\/(move|restore))?$/.exec(path);
  const operation = match?.[2] || "";
  if (!match || !(
    (method === "PATCH" && !operation)
    || (method === "PUT" && operation === "move")
    || (method === "DELETE" && !operation)
    || (method === "POST" && operation === "restore")
  )) {
    throw new ApiTokenAccessError("MCP 不允许此知识树批量、权限或高风险接口", "API_TOKEN_ENDPOINT_DENIED");
  }
  const nodeId = decodeURIComponent(match[1]);
  const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
  if (method === "PATCH" && (typeof body.title !== "string" || !body.title.trim() || body.isExpanded !== undefined)) {
    throw new ApiTokenAccessError("MCP 仅允许修改非空目录标题", "API_TOKEN_ENDPOINT_DENIED");
  }
  if (method === "PATCH" && ctx.resourceMode === "restricted") assertMentionedAttachments(ctx, String(body.title));
  if (method === "DELETE" && c.req.query("mode") === "promote") {
    throw new ApiTokenAccessError("MCP 禁止提升子节点的删除模式", "API_TOKEN_ENDPOINT_DENIED");
  }
  const recoveryGrants = operation === "restore" && ctx.resourceMode === "restricted"
    ? loadNotebookGrants(ctx.tokenId, true) : undefined;
  assertTreeNodeForToken(ctx, nodeId, workspaceId, true, recoveryGrants);
  assertTreeMutationPrecondition(ctx, nodeId, body, workspaceId, method === "PUT" || method === "DELETE" || method === "POST");
  if (method === "PUT") {
    if (!("parentId" in body) || (body.parentId !== null && typeof body.parentId !== "string")) {
      throw new ApiTokenAccessError("必须明确目标 parentId", "API_TOKEN_ENDPOINT_DENIED");
    }
    if (body.parentId === null && ctx.resourceMode === "restricted") {
      throw new ApiTokenAccessError("restricted Token 禁止移动节点到根目录", "API_TOKEN_RESOURCE_DENIED");
    }
    if (typeof body.parentId === "string") {
      const parent = treeNodeRow(body.parentId);
      if (!parent || parent.isDeleted || parent.resourceType !== "notebook") {
        throw new ApiTokenAccessError("目标文件夹不可用", "API_TOKEN_RESOURCE_DENIED");
      }
      // 目标父节点与源节点必须在同一个请求空间内，跨团队或团队/个人互移一律拒绝。
      assertTreeNodeForToken(ctx, body.parentId, workspaceId, true);
    }
  }
  if (method === "PUT" || method === "DELETE" || method === "POST") {
    assertTreeSubtreeForToken(ctx, nodeId, workspaceId, recoveryGrants);
  }
  await next();
}

/**
 * PAT access is always limited to the token owner's personal automation resources.
 * Prohibit system events, plugin callbacks, administrative runtime and other users'
 * workflows even for an unrestricted token.
 */
async function handleTokenAutomations(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path.replace(/\/$/, "");
  const method = c.req.method.toUpperCase();
  if (path === "/api/automations") {
    if (method === "GET") {
      await next();
      if (c.res.status >= 200 && c.res.status < 300) {
        await replaceFilteredResponse(c, (items) =>
          Array.isArray(items) ? items.filter((item: any) =>
            item.userId === ctx.userId && item.workspaceId == null) : []);
      }
      return;
    }
    if (method === "POST") {
      const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
      if (body.workspaceId != null) {
        throw new ApiTokenAccessError("MCP 工作流仅允许个人空间", "API_TOKEN_RESOURCE_DENIED");
      }
      if (body.definition == null || typeof body.name !== "string") {
        throw new ApiTokenAccessError("工作流定义或名称无效", "API_TOKEN_ENDPOINT_DENIED");
      }
      await next();
      return;
    }
  }
  const match = /^\/api\/automations\/([^/]+)(?:\/(enable|disable|runs))?$/.exec(path);
  if (!match || !(
    (method === "GET" && (!match[2] || match[2] === "runs"))
    || (method === "PUT" && !match[2])
    || (method === "DELETE" && !match[2])
    || (method === "POST" && (match[2] === "enable" || match[2] === "disable"))
  )) {
    throw new ApiTokenAccessError("Token 不允许管理系统事件、运行历史重放或直接执行工作流", "API_TOKEN_ENDPOINT_DENIED");
  }
  const workflowId = decodeURIComponent(match[1]);
  const workflow = getDb().prepare(
    "SELECT id,userId,workspaceId FROM automation_workflows WHERE id=?"
  ).get(workflowId) as { id: string; userId: string; workspaceId: string | null } | undefined;
  if (!workflow || workflow.userId !== ctx.userId || workflow.workspaceId != null) {
    throw new ApiTokenAccessError("工作流不属于当前用户个人空间", "API_TOKEN_RESOURCE_DENIED");
  }
  if (method !== "GET") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedRevision)) {
      throw new ApiTokenAccessError("请先预览工作流并提交版本指纹", "MCP_PREVIEW_REQUIRED", 409);
    }
    if (method === "PUT" && body.workspaceId != null) {
      throw new ApiTokenAccessError("MCP 工作流不可移动到团队空间", "API_TOKEN_RESOURCE_DENIED");
    }
    if (method === "DELETE" && body.confirmation !== "DELETE_WORKFLOW") {
      throw new ApiTokenAccessError("删除需要明确确认 DELETE_WORKFLOW", "MCP_CONFIRMATION_REQUIRED", 409);
    }
  }
  await next();
}

async function handleTokenTaskProjects(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const workspaceId = c.req.query("workspaceId");
  if (workspaceId && workspaceId !== "personal") {
    throw new ApiTokenAccessError("项目 Token 暂只支持个人空间", "API_TOKEN_RESOURCE_DENIED");
  }
  if (path === "/api/task-projects") {
    if (method !== "GET" && method !== "POST") {
      throw new ApiTokenAccessError("项目接口不允许该操作", "API_TOKEN_ENDPOINT_DENIED");
    }
    if (method === "POST") {
      const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
      if (body.workspaceId || body.userId) {
        throw new ApiTokenAccessError("不得通过 Token 创建跨空间项目", "API_TOKEN_RESOURCE_DENIED");
      }
    }
    await next();
    return;
  }
  const match = /^\/api\/task-projects\/([^/]+)$/.exec(path);
  if (!match || method !== "PUT") {
    throw new ApiTokenAccessError("项目 Token 不允许删除或批量操作", "API_TOKEN_ENDPOINT_DENIED");
  }
  const project = getDb().prepare("SELECT userId, workspaceId FROM task_projects WHERE id = ?")
    .get(decodeURIComponent(match[1])) as { userId: string; workspaceId: string | null } | undefined;
  if (!project || project.userId !== ctx.userId || project.workspaceId !== null) {
    throw new ApiTokenAccessError("项目不属于当前用户的个人空间", "API_TOKEN_RESOURCE_DENIED");
  }
  const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
  if (body.workspaceId || body.userId) {
    throw new ApiTokenAccessError("不得通过 Token 修改项目归属", "API_TOKEN_RESOURCE_DENIED");
  }
  await next();
}

async function assertTokenPersonalTaskLinks(ctx: TokenAccessContext, body: Record<string, unknown>): Promise<void> {
  if (body.workspaceId || body.noteId) {
    throw new ApiTokenAccessError("任务 Token 不允许关联工作区或笔记", "API_TOKEN_RESOURCE_DENIED");
  }
  if (body.parentId) {
    if (typeof body.parentId !== "string") throw new ApiTokenAccessError("父任务 ID 非法");
    const parent = getDb().prepare("SELECT userId, workspaceId FROM tasks WHERE id = ?")
      .get(body.parentId) as { userId: string; workspaceId: string | null } | undefined;
    if (!parent || parent.userId !== ctx.userId || parent.workspaceId !== null) {
      throw new ApiTokenAccessError("父任务不属于当前个人空间", "API_TOKEN_RESOURCE_DENIED");
    }
  }
  if (body.projectId) {
    if (typeof body.projectId !== "string") throw new ApiTokenAccessError("项目 ID 非法");
    const project = getDb().prepare("SELECT userId, workspaceId FROM task_projects WHERE id = ?")
      .get(body.projectId) as { userId: string; workspaceId: string | null } | undefined;
    if (!project || project.userId !== ctx.userId || project.workspaceId !== null) {
      throw new ApiTokenAccessError("项目不属于当前个人空间", "API_TOKEN_RESOURCE_DENIED");
    }
  }
}

async function handleTokenTaskReminders(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const match = /^\/api\/task-reminders\/([^/]+)$/.exec(c.req.path);
  const method = c.req.method.toUpperCase();
  // Keep global schedules, delivery ACK, DELETE and test-now outside PAT access.
  if (!match || !["GET", "POST", "PUT"].includes(method)
    || ["overview", "schedule", "recent", "test-now"].includes(match[1])) {
    throw new ApiTokenAccessError("API Token 仅支持读取、创建或更新个人任务提醒");
  }
  const id = decodeURIComponent(match[1]);
  if (method === "PUT") {
    const reminder = getDb().prepare(
      `SELECT r.userId AS reminderUserId, t.userId AS taskUserId, t.workspaceId AS taskWorkspaceId
         FROM task_reminders r
         JOIN tasks t ON t.id = r.taskId
        WHERE r.id = ?`,
    ).get(id) as { reminderUserId: string; taskUserId: string; taskWorkspaceId: string | null } | undefined;
    if (!reminder || reminder.reminderUserId !== ctx.userId || reminder.taskUserId !== ctx.userId || reminder.taskWorkspaceId !== null) {
      throw new ApiTokenAccessError("只能更新本人个人任务的提醒");
    }
    await next();
    return;
  }
  const task = getDb().prepare("SELECT userId, workspaceId FROM tasks WHERE id = ?")
    .get(id) as { userId: string; workspaceId: string | null } | undefined;
  if (!task || task.userId !== ctx.userId || task.workspaceId !== null) {
    throw new ApiTokenAccessError("只能访问本人个人任务的提醒");
  }
  await next();
}

async function handleTokenPersonalHabits(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const scope = c.req.query("workspaceId");
  if (scope && scope !== "personal") {
    throw new ApiTokenAccessError("习惯 Token 暂只支持个人空间", "API_TOKEN_RESOURCE_DENIED");
  }
  const idMatch = /^\/api\/habits\/([^/]+)(?:\/(?:checkins|archive))?$/.exec(c.req.path);
  if (idMatch && !["stats", "checkins"].includes(idMatch[1])) {
    const habit = getDb().prepare("SELECT userId, workspaceId FROM habits WHERE id = ?")
      .get(decodeURIComponent(idMatch[1])) as { userId: string; workspaceId: string | null } | undefined;
    if (!habit || habit.userId !== ctx.userId || habit.workspaceId !== null) {
      throw new ApiTokenAccessError("只能访问本人个人空间的习惯", "API_TOKEN_RESOURCE_DENIED");
    }
  }
  await next();
}

async function handleTokenPersonalTaskExtras(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const scope = c.req.query("workspaceId");
  if (scope && scope !== "personal") {
    throw new ApiTokenAccessError("任务 Token 暂只支持个人任务", "API_TOKEN_RESOURCE_DENIED");
  }
  const method = c.req.method.toUpperCase();
  if (method === "POST" || method === "PUT") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.workspaceId === "string" && body.workspaceId && body.workspaceId !== "personal") {
      throw new ApiTokenAccessError("任务 Token 暂只支持个人任务", "API_TOKEN_RESOURCE_DENIED");
    }
  }
  await next();
}

async function handleTokenNoteVersions(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const match = /^\/api\/shares\/note\/([^/]+)\/versions(?:\/[^/]+(?:\/restore)?)?$/.exec(c.req.path);
  if (!match) {
    throw new ApiTokenAccessError("API Token 无权访问该分享端点", "API_TOKEN_ENDPOINT_DENIED");
  }
  const noteId = decodeURIComponent(match[1]);
  const write = c.req.method.toUpperCase() !== "GET";
  const note = getDb().prepare("SELECT userId, notebookId, workspaceId FROM notes WHERE id = ?")
    .get(noteId) as { userId: string; notebookId: string | null; workspaceId: string | null } | undefined;
  if (!note) {
    throw new ApiTokenAccessError("笔记不存在或无权访问", "API_TOKEN_RESOURCE_DENIED", 404);
  }
  if (ctx.resourceMode === "restricted") {
    assertNotebook(ctx, note.notebookId, write);
  } else if (write && note.workspaceId) {
    throw new ApiTokenAccessError("unrestricted Token 不允许恢复团队笔记版本", "API_TOKEN_RESOURCE_DENIED");
  }
  await next();
}

/** PAT 的任务访问与笔记本白名单分离：默认仅本人个人任务。
 * 即使令牌是 unrestricted，也不得通过切换 workspaceId 访问共享工作区。
 */
async function handleTokenTasks(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();
  const scope = c.req.query("workspaceId");
  if (scope && scope !== "personal") {
    throw new ApiTokenAccessError("任务 Token 暂只支持个人任务", "API_TOKEN_RESOURCE_DENIED");
  }
  if (path === "/api/tasks") {
    if (method !== "GET" && method !== "POST") {
      throw new ApiTokenAccessError("任务接口不允许该操作", "API_TOKEN_ENDPOINT_DENIED");
    }
    if (method === "POST") {
      const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
      await assertTokenPersonalTaskLinks(ctx, body);
    }
    await next();
    return;
  }
  if (path === "/api/tasks/stats/summary" && method === "GET") {
    await next();
    return;
  }
  const saveNoteMatch = /^\/api\/tasks\/([^/]+)\/note$/.exec(path);
  if (saveNoteMatch && method === "POST") {
    requireScope(ctx, "notes:write");
    const task = getDb().prepare("SELECT userId,workspaceId,updatedAt FROM tasks WHERE id=?")
      .get(decodeURIComponent(saveNoteMatch[1])) as
      { userId: string; workspaceId: string | null; updatedAt: string } | undefined;
    if (!task || task.userId !== ctx.userId || task.workspaceId !== null) {
      throw new ApiTokenAccessError("只能保存本人个人任务", "API_TOKEN_RESOURCE_DENIED");
    }
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.notebookId !== "string") {
      throw new ApiTokenAccessError("必须选择目标笔记本", "MCP_PREVIEW_REQUIRED", 409);
    }
    assertNotebook(ctx, body.notebookId, true);
    const source = getDb().prepare("SELECT title,description FROM tasks WHERE id=?")
      .get(decodeURIComponent(saveNoteMatch[1])) as { title: string; description: string | null };
    if (!body.expectedTaskUpdatedAt || body.expectedTaskUpdatedAt !== task.updatedAt
      || body.expectedTaskTitle !== source.title
      || body.expectedTaskDescription !== (source.description || "")) {
      throw new ApiTokenAccessError("任务内容已变化，请重新预览详情", "MCP_TASK_VERSION_CONFLICT", 409);
    }
    // 保存时会把正文提到的附件复制到目标笔记；请求里还带着任务原文用于比对，所以只查真正写入的正文。
    if (ctx.resourceMode === "restricted") assertMentionedAttachments(ctx, String(body.description ?? ""));
    await next();
    return;
  }
  const archiveMatch = /^\/api\/tasks\/([^/]+)\/archive$/.exec(path);
  if (archiveMatch && method === "PATCH") {
    const task = getDb().prepare("SELECT userId, workspaceId, parentId FROM tasks WHERE id = ?")
      .get(decodeURIComponent(archiveMatch[1])) as
      { userId: string; workspaceId: string | null; parentId: string | null } | undefined;
    if (!task || task.userId !== ctx.userId || task.workspaceId !== null || task.parentId) {
      throw new ApiTokenAccessError("只能归档本人个人空间的顶层任务", "API_TOKEN_RESOURCE_DENIED");
    }
    await next();
    return;
  }
  const deletionPreviewMatch = /^\/api\/tasks\/([^/]+)\/deletion-preview$/.exec(path);
  if (deletionPreviewMatch && method === "GET") {
    const task = getDb().prepare("SELECT userId, workspaceId FROM tasks WHERE id = ?")
      .get(decodeURIComponent(deletionPreviewMatch[1])) as { userId: string; workspaceId: string | null } | undefined;
    if (!task || task.userId !== ctx.userId || task.workspaceId !== null) {
      throw new ApiTokenAccessError("只能预览删除本人个人空间的任务", "API_TOKEN_RESOURCE_DENIED");
    }
    await next();
    return;
  }
  const match = /^\/api\/tasks\/([^/]+)$/.exec(path);
  if (!match || !["GET", "PUT", "DELETE"].includes(method)) {
    throw new ApiTokenAccessError("任务 Token 不允许批量或其他高风险操作", "API_TOKEN_ENDPOINT_DENIED");
  }
  const task = getDb().prepare("SELECT userId,workspaceId FROM tasks WHERE id=?")
    .get(decodeURIComponent(match[1])) as { userId: string; workspaceId: string | null } | undefined;
  if (!task || task.userId !== ctx.userId || task.workspaceId !== null) {
    throw new ApiTokenAccessError("任务不属于当前用户的个人空间", "API_TOKEN_RESOURCE_DENIED");
  }
  if (method === "PUT") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    await assertTokenPersonalTaskLinks(ctx, body);
  }
  if (method === "DELETE") {
    // 任务没有回收站：Token 删除必须带删除预览的 revision 和明确确认，路由在事务内再核对 revision。
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.expectedRevision !== "string" || !/^[0-9a-f]{64}$/.test(body.expectedRevision)) {
      throw new ApiTokenAccessError("请先预览将被删除的任务，并提交预览返回的 expectedRevision", "MCP_PREVIEW_REQUIRED", 409);
    }
    if (body.confirmation !== "DELETE_TASK") {
      throw new ApiTokenAccessError("删除任务需要明确确认 DELETE_TASK", "MCP_CONFIRMATION_REQUIRED", 409);
    }
  }
  await next();
  if (method === "GET" && c.res.status >= 200 && c.res.status < 300) {
    await replaceFilteredResponse(c, (body) => {
      if (!body || !Array.isArray(body.children)) return body;
      return { ...body, children: body.children.filter((child: any) =>
        child.userId === ctx.userId && child.workspaceId == null) };
    });
  }
}

/**
 * Token 请求审计：记录 Token ID、方法、路径、结果、状态码和涉及的资源空间，
 * 不记录 Token 明文、查询串或请求体（笔记正文）。
 * - 所有被中间件拒绝的请求（warn）；
 * - restricted Token 的写请求；
 * - restricted Token 读取团队空间资源的请求。
 */
function auditTokenRequest(
  c: Context,
  ctx: TokenAccessContext,
  result: "allowed" | "failed" | "denied",
  error?: ApiTokenAccessError,
): void {
  const method = c.req.method.toUpperCase();
  const spaces = Array.from(ctx.spaces).sort();
  if (result !== "denied") {
    if (ctx.resourceMode !== "restricted") return;
    const read = ["GET", "HEAD", "OPTIONS"].includes(method);
    if (read && !spaces.some((space) => space !== "personal")) return;
  }
  logAudit(ctx.userId, "system", "api_token_request", {
    tokenId: ctx.tokenId,
    method,
    path: c.req.path,
    status: error ? error.status : c.res.status,
    result,
    ...(error ? { code: error.code } : {}),
    spaces,
  }, { targetType: "api_token", targetId: ctx.tokenId, level: result === "denied" ? "warn" : "info" });
}

export async function enforceApiTokenAccess(c: Context, next: Next): Promise<Response | void> {
  let ctx: TokenAccessContext | null = null;
  try {
    ctx = getContext(c);
    if (!ctx) {
      await next();
      return;
    }
    await dispatchTokenRequest(c, next, ctx);
    auditTokenRequest(c, ctx, c.res.status < 400 ? "allowed" : "failed");
  } catch (error) {
    if (error instanceof ApiTokenAccessError) {
      if (ctx) auditTokenRequest(c, ctx, "denied", error);
      return c.json({ error: error.message, code: error.code }, error.status as 401 | 403);
    }
    throw error;
  }
}

function resolveMindmapAncestorNotebook(mindmapId: string): string | null {
  let current = getDb().prepare(
    "SELECT id, parentId, resourceType, resourceId FROM knowledge_tree_nodes WHERE resourceType = 'mindmap' AND resourceId = ? AND isDeleted = 0 LIMIT 1",
  ).get(mindmapId) as { id: string; parentId: string | null; resourceType: string; resourceId: string } | undefined;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.resourceType === "notebook") return current.resourceId;
    if (!current.parentId) break;
    current = getDb().prepare(
      "SELECT id, parentId, resourceType, resourceId FROM knowledge_tree_nodes WHERE id = ? AND isDeleted = 0 LIMIT 1",
    ).get(current.parentId) as { id: string; parentId: string | null; resourceType: string; resourceId: string } | undefined;
  }
  return null;
}

function listGrantedMindmaps(
  ctx: TokenAccessContext,
  unlockedFolderNodeIds: Set<string>,
  workspaceFilter?: string,
): Array<Record<string, unknown>> {
  const levels = effectiveNotebookLevels(ctx);
  if (levels.size === 0) return [];
  const db = getDb();
  const rows = db.prepare(`
    SELECT m.id, m.userId, m.workspaceId, m.title, m.starred, m.folderId, m.createdAt, m.updatedAt,
           u.username AS creatorName
    FROM mindmaps m
    LEFT JOIN users u ON u.id = m.userId
    WHERE NOT EXISTS (
      SELECT 1 FROM knowledge_tree_nodes tree
      WHERE tree.resourceType = 'mindmap' AND tree.resourceId = m.id AND tree.isDeleted = 1
    )
    ORDER BY m.starred DESC, m.updatedAt DESC, m.id ASC
  `).all() as Array<Record<string, any>>;

  const result: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (workspaceFilter) {
      if (workspaceFilter === "personal" ? row.workspaceId != null : row.workspaceId !== workspaceFilter) {
        continue;
      }
    }
    const notebookId = resolveMindmapAncestorNotebook(String(row.id));
    if (!notebookId) continue;
    const level = levels.get(notebookId) || 0;
    if (level < 1) continue;
    if (!canViewNoteThroughFolderPasswords(db, String(row.id), unlockedFolderNodeIds, { resourceType: "mindmap" })) continue;
    ctx.spaces.add(row.workspaceId || "personal");
    result.push({
      ...row,
      notebookId,
      canEdit: level >= 2 && canManageResource(String(row.userId), row.workspaceId || null, ctx.userId),
    });
  }
  return result;
}

async function handleTokenExcels(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path.replace(/\/$/, "");
  const method = c.req.method.toUpperCase();
  if (path === "/api/excels/capabilities" && method === "GET") {
    await next();
    return;
  }
  if (path === "/api/excels" && method === "POST") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as { notebookId?: unknown };
    const notebookId = typeof body.notebookId === "string" ? body.notebookId.trim() : "";
    if (!notebookId) {
      throw new ApiTokenAccessError("创建 Excel 表格必须指定目标 notebookId", "API_TOKEN_RESOURCE_DENIED");
    }
    if (ctx.resourceMode === "restricted") {
      assertNotebook(ctx, notebookId, true);
    }
    await next();
    return;
  }
  const segments = path.split("/").filter(Boolean);
  if (segments.length !== 3 || (method !== "GET" && method !== "PUT")) {
    throw new ApiTokenAccessError("API Token 仅允许读写或创建 Excel 工作簿", "API_TOKEN_ENDPOINT_DENIED");
  }
  const noteId = decodeURIComponent(segments[2] || "");
  if (!noteId) throw new ApiTokenAccessError("缺少 Excel noteId");
  if (ctx.resourceMode === "restricted") {
    assertNotebook(ctx, resolveNoteNotebookId(noteId), method === "PUT");
  }
  await next();
}

async function handleTokenMindmaps(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path.replace(/\/$/, "");
  const method = c.req.method.toUpperCase();
  const requestedWorkspace = (c.req.query("workspaceId") || "").trim();
  const workspaceId = !requestedWorkspace || requestedWorkspace === "personal" ? null : requestedWorkspace;

  if (path === "/api/mindmaps") {
    if (method === "GET") {
      if (ctx.resourceMode === "restricted") {
        c.res = jsonResponse(listGrantedMindmaps(ctx, unlockedFoldersOf(c), requestedWorkspace || undefined), 200);
        return;
      }
      await next();
      return;
    }
    if (method === "POST") {
      const body = await c.req.raw.clone().json().catch(() => ({})) as { notebookId?: unknown };
      const notebookId = typeof body.notebookId === "string" ? body.notebookId.trim() : "";
      if (ctx.resourceMode === "restricted") {
        if (!notebookId) {
          throw new ApiTokenAccessError("restricted Token 只能在已授权笔记本内创建思维导图", "API_TOKEN_RESOURCE_DENIED");
        }
        assertNotebook(ctx, notebookId, true);
        if (requestedWorkspace) {
          assertSameNotebookSpace(ctx, notebookId, workspaceId);
        }
      } else {
        if (workspaceId) {
          throw new ApiTokenAccessError("unrestricted Token 不允许在团队空间创建思维导图", "API_TOKEN_RESOURCE_DENIED");
        }
        if (notebookId) {
          const nb = getDb().prepare("SELECT workspaceId FROM notebooks WHERE id = ? AND isDeleted = 0")
            .get(notebookId) as { workspaceId: string | null } | undefined;
          if (nb?.workspaceId) {
            throw new ApiTokenAccessError("unrestricted Token 不允许在团队空间创建思维导图", "API_TOKEN_RESOURCE_DENIED");
          }
        }
      }
      await next();
      return;
    }
    throw new ApiTokenAccessError("不允许此思维导图接口方法", "API_TOKEN_ENDPOINT_DENIED");
  }

  const segments = path.split("/").filter(Boolean);
  if (segments.length !== 3 || !["GET", "PUT", "DELETE"].includes(method)) {
    throw new ApiTokenAccessError("API Token 不允许永久删除或旧版导图管理接口", "API_TOKEN_ENDPOINT_DENIED");
  }
  const mindmapId = decodeURIComponent(segments[2] || "");
  if (!mindmapId) throw new ApiTokenAccessError("缺少思维导图 ID");
  const write = method !== "GET";
  if (ctx.resourceMode === "restricted") {
    const ancestorNotebookId = resolveMindmapAncestorNotebook(mindmapId);
    if (!ancestorNotebookId) {
      throw new ApiTokenAccessError("思维导图不在当前 Token 授权的笔记本范围内", "API_TOKEN_RESOURCE_DENIED");
    }
    assertNotebook(ctx, ancestorNotebookId, write);
  } else if (write) {
    const row = getDb().prepare("SELECT userId, workspaceId FROM mindmaps WHERE id = ?")
      .get(mindmapId) as { userId: string; workspaceId: string | null } | undefined;
    if (row?.workspaceId) {
      throw new ApiTokenAccessError("unrestricted Token 不允许修改或删除团队思维导图", "API_TOKEN_RESOURCE_DENIED");
    }
  }
  await next();
}

function isNovelStudioReadOnly(pathname: string, method: string): boolean {
  return method === "GET"
    || (method === "POST" && /^\/api\/novel-studio\/(?:lint|projects\/[^/]+\/context-pack)\/?$/.test(pathname));
}

/**
 * 网文工坊：作品按所绑笔记本授权。
 * restricted Token 只能看到、修改绑定在已授权笔记本上的作品；unrestricted Token 沿用团队空间只读的规则。
 */
async function handleTokenNovelStudio(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const path = c.req.path.replace(/\/$/, "");
  const method = c.req.method.toUpperCase();
  const segments = path.split("/").filter(Boolean);
  const restricted = ctx.resourceMode === "restricted";
  const readBody = async () => await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
  const asId = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const assertNote = (noteId: string) => {
    if (restricted && noteId) assertNotebook(ctx, resolveNoteNotebookId(noteId));
  };
  const assertProject = (projectId: string, write: boolean) => {
    const project = getDb().prepare("SELECT workspaceId, notebookId FROM novel_projects WHERE id = ?").get(projectId) as
      | { workspaceId: string | null; notebookId: string | null }
      | undefined;
    if (restricted) {
      if (!project?.notebookId) {
        throw new ApiTokenAccessError("作品不在当前 Token 授权的笔记本范围内", "API_TOKEN_RESOURCE_DENIED");
      }
      assertNotebook(ctx, project.notebookId, write);
    } else if (write && project?.workspaceId) {
      throw new ApiTokenAccessError("unrestricted Token 不允许修改团队作品", "API_TOKEN_RESOURCE_DENIED");
    }
  };
  /** 新建、导入或改绑时的目标笔记本 */
  const assertTarget = (body: Record<string, unknown>, creating: boolean) => {
    const notebookId = asId(body.notebookId);
    if (restricted) {
      if (notebookId) assertNotebook(ctx, notebookId, true);
      else if (creating || body.notebookId === null) {
        throw new ApiTokenAccessError("restricted Token 的作品必须绑定已授权的 notebookId", "API_TOKEN_RESOURCE_DENIED");
      }
      return;
    }
    const workspaceId = asId(body.workspaceId) || asId(c.req.query("workspaceId"));
    if (creating && workspaceId && workspaceId !== "personal" && workspaceId !== "null") {
      throw new ApiTokenAccessError("unrestricted Token 不允许在团队空间创建作品", "API_TOKEN_RESOURCE_DENIED");
    }
  };

  if (restricted) {
    c.req.raw.headers.set(TOKEN_NOTEBOOK_SCOPE_HEADER, Array.from(effectiveNotebookLevels(ctx).keys()).join(","));
  }

  if (path === "/api/novel-studio/lint" && method === "POST") {
    const body = await readBody();
    assertNote(asId(body.noteId));
    if (asId(body.projectId)) assertProject(asId(body.projectId), false);
  } else if (path === "/api/novel-studio/projects" && method === "GET") {
    assertNote(asId(c.req.query("noteId")));
  } else if ((path === "/api/novel-studio/projects" || path === "/api/novel-studio/projects/import") && method === "POST") {
    assertTarget(await readBody(), true);
  } else if (segments[2] === "projects" && segments[3] && segments[3] !== "import") {
    if (segments.length === 4 && method === "DELETE") {
      throw new ApiTokenAccessError("删除整部作品需要用户登录，API Token 无权操作", "API_TOKEN_ENDPOINT_DENIED");
    }
    assertProject(decodeURIComponent(segments[3]), !isNovelStudioReadOnly(path, method));
    if (segments.length === 4 && method === "PUT") assertTarget(await readBody(), false);
  } else {
    throw new ApiTokenAccessError("API Token 不允许访问此网文工坊接口", "API_TOKEN_ENDPOINT_DENIED");
  }
  await next();
}

async function dispatchTokenRequest(c: Context, next: Next, ctx: TokenAccessContext): Promise<void> {
  const required = requiredScope(c.req.path, c.req.method.toUpperCase(), ctx.resourceMode === "restricted", ctx.scopes);
  if (required === "__login_only__") {
    throw new ApiTokenAccessError("此操作需要用户登录，API Token 无权访问", "API_TOKEN_SELF_MANAGEMENT_DENIED");
  }
  if (required === "__unsupported__") {
    if (ctx.resourceMode === "restricted") {
      throw new ApiTokenAccessError(`restricted Token 未授权访问端点: ${c.req.path}`, "API_TOKEN_ENDPOINT_DENIED");
    }
    await next();
    return;
  }
  if (required) requireScope(ctx, required);
  // 对 unrestricted 和 restricted PAT 同样应用个人任务资源边界。
  if (c.req.path === "/api/automations" || c.req.path.startsWith("/api/automations/")) {
    await handleTokenAutomations(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/tasks" || c.req.path.startsWith("/api/tasks/")) {
    await handleTokenTasks(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/habits" || c.req.path.startsWith("/api/habits/")) {
    await handleTokenPersonalHabits(c, next, ctx);
    return;
  }
  if (
    c.req.path === "/api/user-preferences/task-day-plans" ||
    c.req.path.startsWith("/api/user-preferences/task-day-plans/") ||
    c.req.path === "/api/user-preferences/task-time-blocks" ||
    c.req.path.startsWith("/api/user-preferences/task-time-blocks/") ||
    c.req.path === "/api/user-preferences/task-schedule-plans" ||
    c.req.path.startsWith("/api/user-preferences/task-schedule-plans/") ||
    c.req.path === "/api/user-preferences/task-metadata" ||
    c.req.path.startsWith("/api/user-preferences/task-metadata/")
  ) {
    await handleTokenPersonalTaskExtras(c, next, ctx);
    return;
  }
  if (/^\/api\/shares\/note\/[^/]+\/versions(?:\/[^/]+(?:\/restore)?)?$/.test(c.req.path)) {
    await handleTokenNoteVersions(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/task-reminders" || c.req.path.startsWith("/api/task-reminders/")) {
    await handleTokenTaskReminders(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/task-projects" || c.req.path.startsWith("/api/task-projects/")) {
    await handleTokenTaskProjects(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/knowledge-tree" || c.req.path.startsWith("/api/knowledge-tree/")) {
    await handleTokenKnowledgeTree(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/excels" || c.req.path.startsWith("/api/excels/")) {
    await handleTokenExcels(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/mindmaps" || c.req.path.startsWith("/api/mindmaps/")) {
    await handleTokenMindmaps(c, next, ctx);
    return;
  }
  if (c.req.path === "/api/novel-studio" || c.req.path.startsWith("/api/novel-studio/")) {
    await handleTokenNovelStudio(c, next, ctx);
    return;
  }
  if (c.req.path.startsWith("/api/attachment-folders")
    || c.req.path.startsWith("/api/files/trash")
    || c.req.path === "/api/files/batch-move"
    || (c.req.path.startsWith("/api/files/") && ["PATCH", "DELETE"].includes(c.req.method.toUpperCase()))) {
    await handlePersonalFileManagement(c, next, ctx);
    return;
  }

  if (ctx.resourceMode !== "restricted") {
    if (c.req.path === "/api/notebooks" && c.req.method.toUpperCase() === "GET") {
      await next();
      if (c.res.status >= 200 && c.res.status < 300) {
        await replaceFilteredResponse(c, (body) => annotateUnrestrictedNotebookCatalog(ctx, body));
      }
      return;
    }
    await next();
    return;
  }

  // 业务路由据此把列表、搜索和块查询直接限定在当前仍有效的授权笔记本内（数据库层过滤）。
  if (c.req.path === "/api/notes" || c.req.path === "/api/search" || c.req.path.startsWith("/api/blocks")) {
    c.req.raw.headers.set(TOKEN_NOTEBOOK_SCOPE_HEADER, Array.from(effectiveNotebookLevels(ctx).keys()).join(","));
  }
  if (c.req.path.startsWith("/api/note-templates")) {
    throw new ApiTokenAccessError("restricted Token 不允许访问工作区级笔记模板");
  }
  if (c.req.path === "/api/journals" || c.req.path.startsWith("/api/journals/")) {
    throw new ApiTokenAccessError("restricted Token 不允许访问跨目录自动归档日记");
  }
  if (c.req.path === "/api/url-import") {
    const body = await c.req.raw.clone().json().catch(() => ({})) as Record<string, unknown>;
    if (typeof body.notebookId !== "string" || !body.notebookId.trim()) {
      throw new ApiTokenAccessError("restricted Token 导入网页文章必须指定授权的 notebookId");
    }
    assertNotebook(ctx, body.notebookId.trim(), true);
    await next();
    return;
  }
  if (ctx.resourceMode === "restricted" && /^\/api\/diary\/[^/]+$/.test(c.req.path) && ["PUT", "DELETE"].includes(c.req.method.toUpperCase())) {
    const diaryId = decodeURIComponent(c.req.path.slice("/api/diary/".length));
    const row = getDb().prepare("SELECT userId, workspaceId FROM diaries WHERE id = ?")
      .get(diaryId) as { userId: string; workspaceId: string | null } | undefined;
    if (!row || row.userId !== ctx.userId || row.workspaceId !== null) {
      throw new ApiTokenAccessError("只能修改或删除本人个人空间的说说", "API_TOKEN_RESOURCE_DENIED");
    }
    await next();
    return;
  }
  if (c.req.path.startsWith("/api/notebooks")) await handleNotebooks(c, next, ctx);
  else if (c.req.path.startsWith("/api/notes")) await handleNotes(c, next, ctx);
  else if (c.req.path.startsWith("/api/search")) await handleSearch(c, next, ctx);
  else if (c.req.path.startsWith("/api/blocks")) await handleBlocks(c, next, ctx);
  else if (c.req.path.startsWith("/api/files")) await handleFiles(c, next, ctx);
  else if (c.req.path.startsWith("/api/attachments")) await handleAttachments(c, next, ctx);
  else if (c.req.path.startsWith("/api/tags")) await handleTags(c, next, ctx);
  else if (c.req.path === "/api/ai/ask" || c.req.path === "/api/ai/chat") await handleAi(c, next, ctx);
  else if (c.req.path.startsWith("/api/export")) await handleExport(c, next, ctx);
  else await next();
}
