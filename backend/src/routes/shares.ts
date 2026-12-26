import { Hono, type Context } from "hono";
import { getDb } from "../db/schema";
import { v4 as uuid } from "uuid";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { IDENTITY_HEADERS, signShareAccessToken, verifyLoginToken, verifyShareAccessToken } from "../lib/auth-security";
import { resolvePublicOrigin, restoreRelativeAttachmentUrls, rewriteRelativeAttachmentUrls } from "../lib/shareUrlRewrite";
import { reportTransientPersistedImageSource, stabilizePersistedNoteContent, TransientPersistedImageSourceError } from "../lib/noteContentAttachmentIdentity";
import { resolveNotePermission, hasPermission, getUserWorkspaceRole } from "../middleware/acl";
import { broadcastNoteUpdated, broadcastToUser } from "../services/realtime";
import { announceNoteSaved } from "../services/syncPushWebAnnounce";
import { yFlush, yFollowStoredContent } from "../services/yjs";
import { retireMarkdownYjsState } from "../runtime/note-format-yjs-transition";
import { syncReferences as syncAttachmentReferences } from "../lib/attachmentRefs";
import { syncNoteBlocks } from "../lib/noteBlocks";
import { rebuildBlockAuthorityStore } from "../lib/blockAuthorityStore";
import { rebuildYjsSubdocumentsIfEnabled } from "../services/yjs-subdocuments";
import { logAudit } from "../services/audit";
import { noteVersionsRepository, shareCommentsRepository, userSessionsRepository } from "../repositories";
import { resolveEffectiveNoteCapabilities } from "../services/share-capabilities";
import { createNoteCommentWithNotifications, listManagedNoteComments } from "../services/noteCommentManagement.js";
import { IssueError } from "../services/workspaceIssues.js";
import { pageParams } from "./workspace-issues.js";
import { parseShareManagementQuery, queryShareManagement } from "../services/share-management";
import { consumeShareViewSession, findSingleShareByToken, installSingleShareGuard, resetShareViewSessions } from "../services/single-share-access";
import { checkCredentialAttempt, getClientIp as getCredentialClientIp, hashClientIp, recordCredentialFailure, recordCredentialSuccess } from "../lib/share-credential-rate-limit";
import { collectSharedMindMapSnapshots } from "../services/sharedMindMapSnapshots";
import { effectiveSharePermission, fitsSharedNote, isReadOnlyShare, publicNoteContent, SHARE_EDIT_UNSUPPORTED, sharedContentRevision, type SharedNote } from "../services/sharedNoteContent";
import { keepPrivateMindmapParts, publicMindmapData } from "../services/mindmapAttachments";
import { ensureMindmapShareSchema } from "../lib/mindmap-share-schema";
import { wouldDropFlowchart } from "../lib/flowchartData";
import { requireUnlocked, unlockedFoldersOf } from "../services/folderUnlockRequirement";

// H3: 使用密码学安全的随机源生成分享 token。
//     原实现用 Math.random()，理论上可被预测；改用 crypto.randomBytes。
//     输出 12 位 URL-safe base64（~72 bits 熵），与原长度保持一致，避免破坏前端/已发送链接格式。
function generateShareToken(): string {
  // 9 bytes base64url = 12 字符（无需 padding）
  return crypto.randomBytes(24).toString("base64url");
}

/**
 * 取请求方真实 IP（按反代头优先级）。
 *
 * 用于：
 *   - 公开评论的频次限制（同 IP/分钟），防止滥用；
 *   - 写入 share_comments.guestIpHash（SHA-256 hex，不存明文）。
 *
 * 不直接用 c.req.raw.headers.get('x-forwarded-for')[0] 的原因：
 *   有些反代会写多 IP 链 "client, proxy1, proxy2"，第一个才是真实客户端。
 */
function getClientIp(c: any): string {
  const xff = c.req.header("X-Forwarded-For");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const xreal = c.req.header("X-Real-IP");
  if (xreal) return xreal.trim();
  // Hono 没有标准 socket.remoteAddress 暴露；fallback 到一个稳定但低分辨率的占位
  return "unknown";
}

function hashIp(ip: string): string {
  return crypto.createHash("sha256").update(ip).digest("hex");
}

/**
 * 简易内存频次限制器（IP × token 维度）：默认每分钟 30 条评论。
 *
 * 设计权衡：
 *   - 用 Map 而非 Redis：单进程部署足够，多进程后端可在反代/Nginx 层加 limit_req
 *     再叠一层。本服务目前未支持多进程后端。
 *   - 滑动窗口比 Token Bucket 实现简单，对人类滥用足够（机器人会绕，不在防御范围）。
 *   - 自带 60s 过期清理，避免长期运行内存泄漏。
 */
const commentRateLimit = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const bucket = commentRateLimit.get(key) || [];
  const recent = bucket.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) {
    commentRateLimit.set(key, recent);
    return false;
  }
  recent.push(now);
  commentRateLimit.set(key, recent);
  return true;
}

// ===== 需要 JWT 认证的管理路由 =====
const sharesRouter = new Hono();
sharesRouter.get("/comments", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  if (!userId) return c.json({ error: "请先登录" }, 401);
  if (c.req.header("X-Auth-Mode") === "api-token") return c.json({ error: "评论管理需要账号登录" }, 403);
  try {
    const page = pageParams(c.req.query("limit"), c.req.query("offset"));
    return c.json(listManagedNoteComments(userId, {
      ...page, status: c.req.query("status") || "all", query: (c.req.query("q") || "").trim(),
      unlockedFolderNodeIds: unlockedFoldersOf(c),
    }));
  } catch (error) {
    if (error instanceof IssueError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

const ACTIVE_MINDMAP_SQL = `NOT EXISTS (
  SELECT 1 FROM knowledge_tree_nodes kt
  WHERE kt.resourceType = 'mindmap' AND kt.resourceId = m.id AND kt.isDeleted = 1
)`;

function readShareableMindmap(db: ReturnType<typeof getDb>, mindmapId: string) {
  ensureMindmapShareSchema(db);
  return db.prepare(`SELECT m.* FROM mindmaps m WHERE m.id = ? AND ${ACTIVE_MINDMAP_SQL}`).get(mindmapId) as {
    id: string;
    userId: string;
    workspaceId: string | null;
    title: string;
    data: string;
    updatedAt: string;
  } | undefined;
}

function canAccessMindmapForShare(db: ReturnType<typeof getDb>, mindmapId: string, userId: string): { ok: true; row: NonNullable<ReturnType<typeof readShareableMindmap>> } | { ok: false; status: 403 | 404; error: string } {
  const row = readShareableMindmap(db, mindmapId);
  if (!row) return { ok: false, status: 404, error: "思维导图不存在" };
  if (!row.workspaceId) {
    if (row.userId !== userId) return { ok: false, status: 403, error: "无权分享该思维导图" };
    return { ok: true, row };
  }
  const role = getUserWorkspaceRole(row.workspaceId, userId);
  if (!role) return { ok: false, status: 403, error: "无权分享该思维导图" };
  return { ok: true, row };
}

function canManageMindmapShare(db: ReturnType<typeof getDb>, mindmapId: string, ownerId: string, userId: string): boolean {
  if (ownerId === userId) return true;
  const row = readShareableMindmap(db, mindmapId);
  if (!row) return false;
  if (row.userId === userId) return true;
  if (!row.workspaceId) return false;
  const role = getUserWorkspaceRole(row.workspaceId, userId);
  return role === "owner" || role === "admin";
}

// 创建分享
sharesRouter.post("/", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json();
  const { noteId, mindmapId, permission, password, expiresAt, maxViews } = body as {
    noteId?: string;
    mindmapId?: string;
    permission?: string;
    password?: string;
    expiresAt?: string;
    maxViews?: number;
  };

  if (!noteId && !mindmapId) {
    return c.json({ error: "缺少 noteId 或 mindmapId 参数" }, 400);
  }

  const perm = permission || "view";
  if (!["view", "comment", "edit", "edit_auth"].includes(perm)) {
    return c.json({ error: "分享权限无效" }, 400);
  }

  // 如果设置了密码，使用 bcrypt 加密
  let passwordHash: string | null = null;
  if (password && password.trim()) {
    passwordHash = await bcrypt.hash(password.trim(), 10);
  }

  if (mindmapId && !noteId) {
    const access = canAccessMindmapForShare(db, mindmapId, userId);
    if (!access.ok) return c.json({ error: access.error }, access.status);
    // 创建公开分享属于管理行为：仅思维导图所有者与工作区 owner/admin 可创建，
    // 普通成员（editor/commenter/viewer）不得为他人导图创建任何权限的公开链接。
    if (!canManageMindmapShare(db, mindmapId, access.row.userId, userId)) {
      return c.json({ error: "无权分享该思维导图" }, 403);
    }
    const folderPasswordError = requireUnlocked(c, "mindmap", mindmapId);
    if (folderPasswordError) return folderPasswordError;

    const id = uuid();
    const shareToken = generateShareToken();
    db.prepare(`
      INSERT INTO mindmap_shares (id, mindmapId, ownerId, shareToken, shareType, permission, password, expiresAt, maxViews)
      VALUES (?, ?, ?, ?, 'link', ?, ?, ?, ?)
    `).run(id, mindmapId, userId, shareToken, perm, passwordHash, expiresAt || null, maxViews || null);

    logAudit(userId, "share", "create", {
      shareId: id, mindmapId, resourceType: "mindmap", permission: perm, hasPassword: !!passwordHash,
    }, { targetType: "share", targetId: id });

    const share = db.prepare("SELECT * FROM mindmap_shares WHERE id = ?").get(id) as any;
    delete share.password;
    return c.json({ ...share, resourceType: "mindmap", hasPassword: !!passwordHash }, 201);
  }

  const note = db.prepare("SELECT id, userId, title, content, contentFormat, note_type AS noteType FROM notes WHERE id = ?").get(noteId) as any;
  if (!note) return c.json({ error: "笔记不存在" }, 404);
  if (note.contentFormat?.startsWith("encrypted-")) return c.json({ error: "加密笔记暂不支持公开分享", code: "ENCRYPTED_NOTE_SHARING_FORBIDDEN" }, 400);
  const folderPasswordError = requireUnlocked(c, "note", noteId!);
  if (folderPasswordError) return folderPasswordError;
  const capabilities = resolveEffectiveNoteCapabilities(noteId!, userId);
  if (!capabilities.reshare) {
    return c.json({ error: "当前目录不允许二次分享", code: "RESHARE_FORBIDDEN" }, 403);
  }

  const id = uuid();
  const shareToken = generateShareToken();
  if (perm !== effectiveSharePermission(perm, note)) {
    return note.noteType === "excel"
      ? c.json({ error: "Excel 表格分享仅支持只读或评论权限", code: "EXCEL_SHARE_EDIT_UNSUPPORTED" }, 400)
      : c.json(SHARE_EDIT_UNSUPPORTED, 400);
  }

  db.prepare(`
    INSERT INTO shares (id, noteId, ownerId, shareToken, shareType, permission, password, expiresAt, maxViews)
    VALUES (?, ?, ?, ?, 'link', ?, ?, ?, ?)
  `).run(id, noteId, userId, shareToken, perm, passwordHash, expiresAt || null, maxViews || null);

  // SEC-AUDIT-01: 记录分享创建（不记录密码）
  logAudit(userId, "share", "create", {
    shareId: id, noteId, permission: perm, hasPassword: !!passwordHash,
  }, { targetType: "share", targetId: id });

  const share = db.prepare("SELECT * FROM shares WHERE id = ?").get(id) as any;
  delete share.password;
  share.hasPassword = !!passwordHash;
  share.resourceType = "note";

  return c.json(share, 201);
});

// 获取当前用户的所有分享。management=1 启用分享管理中心的筛选、统计和分页响应；
// 未携带该参数时继续返回旧数组结构，避免破坏 SDK 与历史客户端。
export function handleShareList(c: Context) {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  if (c.req.query("management") === "1") {
    return c.json(queryShareManagement(db, userId, parseShareManagementQuery(c.req.query())));
  }

  ensureMindmapShareSchema(db);
  const shares = db.prepare(`
    SELECT s.*, 'note' AS resourceType, NULL AS mindmapId, n.title AS noteTitle
    FROM shares s
    LEFT JOIN notes n ON s.noteId = n.id
    WHERE s.ownerId = ?
    UNION ALL
    SELECT ms.id, NULL AS noteId, ms.ownerId, ms.shareToken, ms.shareType, ms.permission, ms.password,
           ms.credentialVersion, ms.expiresAt, ms.maxViews, ms.viewCount, ms.isActive, ms.createdAt, ms.updatedAt,
           'mindmap' AS resourceType, ms.mindmapId, m.title AS noteTitle
    FROM mindmap_shares ms
    LEFT JOIN mindmaps m ON ms.mindmapId = m.id
    WHERE ms.ownerId = ?
    ORDER BY createdAt DESC
  `).all(userId, userId) as any[];

  return c.json(shares.map((s: any) => {
    const hasPassword = !!s.password;
    delete s.password;
    return { ...s, hasPassword };
  }));
}

sharesRouter.get("/", handleShareList);

// 获取某思维导图的所有分享
sharesRouter.get("/mindmap/:mindmapId", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const mindmapId = c.req.param("mindmapId");

  const access = canAccessMindmapForShare(db, mindmapId, userId);
  if (!access.ok) return c.json({ error: access.error }, access.status);
  const folderPasswordError = requireUnlocked(c, "mindmap", mindmapId);
  if (folderPasswordError) return folderPasswordError;
  const isManager = access.row.userId === userId
    || (access.row.workspaceId ? ["owner", "admin"].includes(getUserWorkspaceRole(access.row.workspaceId, userId) || "") : false);
  const shares = isManager
    ? db.prepare("SELECT * FROM mindmap_shares WHERE mindmapId = ? ORDER BY createdAt DESC").all(mindmapId)
    : db.prepare("SELECT * FROM mindmap_shares WHERE mindmapId = ? AND ownerId = ? ORDER BY createdAt DESC").all(mindmapId, userId) as any[];

  return c.json(shares.map((s: any) => {
    const hasPassword = !!s.password;
    delete s.password;
    return { ...s, resourceType: "mindmap", hasPassword };
  }));
});

// 获取某笔记的所有分享
sharesRouter.get("/note/:noteId", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");

  const folderPasswordError = requireUnlocked(c, "note", noteId);
  if (folderPasswordError) return folderPasswordError;
  const capabilities = resolveEffectiveNoteCapabilities(noteId, userId);
  const shares = capabilities.manage
    ? db.prepare("SELECT * FROM shares WHERE noteId = ? ORDER BY createdAt DESC").all(noteId)
    : db.prepare("SELECT * FROM shares WHERE noteId = ? AND ownerId = ? ORDER BY createdAt DESC").all(noteId, userId) as any[];
  const note = db.prepare("SELECT content, contentFormat, note_type AS noteType FROM notes WHERE id = ?").get(noteId) as SharedNote | undefined;

  return c.json(shares.map((s: any) => {
    const hasPassword = !!s.password;
    delete s.password;
    return { ...s, permission: effectiveSharePermission(s.permission, note ?? {}), hasPassword };
  }));
});

// 获取分享详情
sharesRouter.get("/:id", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  const share = db.prepare("SELECT * FROM shares WHERE id = ?").get(id) as any;
  if (share) {
    const capabilities = resolveEffectiveNoteCapabilities(share.noteId, userId);
    if (share.ownerId !== userId && !capabilities.manage) {
      return c.json({ error: "分享不存在" }, 404);
    }
    const hasPassword = !!share.password;
    delete share.password;
    return c.json({ ...share, resourceType: "note", hasPassword });
  }

  ensureMindmapShareSchema(db);
  const mindmapShare = db.prepare("SELECT * FROM mindmap_shares WHERE id = ?").get(id) as any;
  if (!mindmapShare || !canManageMindmapShare(db, mindmapShare.mindmapId, mindmapShare.ownerId, userId)) {
    return c.json({ error: "分享不存在" }, 404);
  }
  const hasPassword = !!mindmapShare.password;
  delete mindmapShare.password;
  return c.json({ ...mindmapShare, resourceType: "mindmap", hasPassword });
});

// 更新分享设置
sharesRouter.put("/:id", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));

  let resourceType: "note" | "mindmap" = "note";
  let share = db.prepare("SELECT * FROM shares WHERE id = ?").get(id) as any;
  if (share) {
    const capabilities = resolveEffectiveNoteCapabilities(share.noteId, userId);
    if (share.ownerId !== userId && !capabilities.manage) {
      return c.json({ error: "无权管理此分享", code: "FORBIDDEN" }, 403);
    }
  } else {
    ensureMindmapShareSchema(db);
    share = db.prepare("SELECT * FROM mindmap_shares WHERE id = ?").get(id) as any;
    if (!share) return c.json({ error: "分享不存在" }, 404);
    if (!canManageMindmapShare(db, share.mindmapId, share.ownerId, userId)) {
      return c.json({ error: "无权管理此分享", code: "FORBIDDEN" }, 403);
    }
    resourceType = "mindmap";
  }

  // 关闭分享随时可以；重新启用、改密码、换链接等都会让内容重新可读，要先解锁目录。
  const closingOnly = body.isActive !== undefined && !body.isActive && Object.keys(body).length === 1;
  if (!closingOnly) {
    const folderPasswordError = requireUnlocked(c, resourceType, share.noteId ?? share.mindmapId);
    if (folderPasswordError) return folderPasswordError;
  }

  const fields: string[] = [];
  const params: any[] = [];
  let credentialChanged = false;

  if (body.permission !== undefined) {
    if (!["view", "comment", "edit", "edit_auth"].includes(body.permission)) {
      return c.json({ error: "分享权限无效" }, 400);
    }
    if (resourceType === "note") {
      const note = db.prepare("SELECT content, contentFormat, note_type AS noteType FROM notes WHERE id = ?").get(share.noteId) as SharedNote | undefined;
      if (note && body.permission !== effectiveSharePermission(body.permission, note)) return c.json(SHARE_EDIT_UNSUPPORTED, 400);
    }
    fields.push("permission = ?"); params.push(body.permission);
  }
  if (body.expiresAt !== undefined) { fields.push("expiresAt = ?"); params.push(body.expiresAt || null); }
  if (body.maxViews !== undefined) {
    const value = body.maxViews === null || body.maxViews === "" ? null : Number(body.maxViews);
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 1_000_000)) {
      return c.json({ error: "最大访问会话数无效" }, 400);
    }
    fields.push("maxViews = ?"); params.push(value);
  }
  if (body.isActive !== undefined) { fields.push("isActive = ?"); params.push(body.isActive ? 1 : 0); }

  if (body.password !== undefined) {
    if (body.password === "" || body.password === null) {
      fields.push("password = ?"); params.push(null);
    } else {
      const nextPassword = String(body.password).trim();
      if (nextPassword.length < 4 || nextPassword.length > 128) {
        return c.json({ error: "密码长度需为 4-128 个字符" }, 400);
      }
      fields.push("password = ?"); params.push(await bcrypt.hash(nextPassword, 10));
    }
    credentialChanged = true;
  }
  if (body.rotateToken === true) {
    fields.push("shareToken = ?"); params.push(generateShareToken());
    credentialChanged = true;
  }
  if (credentialChanged) fields.push("credentialVersion = credentialVersion + 1");

  if (fields.length === 0 && body.resetViews !== true) {
    return c.json({ error: "没有需要更新的字段" }, 400);
  }
  const table = resourceType === "mindmap" ? "mindmap_shares" : "shares";
  if (fields.length > 0) {
    fields.push("updatedAt = datetime('now')");
    params.push(id);
    db.prepare(`UPDATE ${table} SET ${fields.join(", ")} WHERE id = ?`).run(...params);
  }
  if (body.resetViews === true) resetShareViewSessions(id, resourceType);

  logAudit(userId, "share", "update", {
    shareId: id,
    resourceType,
    noteId: share.noteId ?? null,
    mindmapId: share.mindmapId ?? null,
    permission: body.permission,
    resetViews: body.resetViews === true,
    rotateToken: body.rotateToken === true,
    credentialChanged,
  }, { targetType: "share", targetId: id });

  const updated = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as any;
  const hasPassword = !!updated.password;
  delete updated.password;
  return c.json({ ...updated, resourceType, hasPassword });
});

// 删除（撤销）分享
sharesRouter.delete("/:id", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  const share = db.prepare("SELECT id, noteId, ownerId FROM shares WHERE id = ?").get(id) as any;
  if (share) {
    const capabilities = resolveEffectiveNoteCapabilities(share.noteId, userId);
    if (share.ownerId !== userId && !capabilities.manage) return c.json({ error: "无权撤销此分享" }, 403);
    db.prepare("DELETE FROM shares WHERE id = ?").run(id);
    logAudit(userId, "share", "revoke", {
      shareId: id, noteId: share.noteId, resourceType: "note",
    }, { targetType: "share", targetId: id });
    return c.json({ success: true });
  }

  ensureMindmapShareSchema(db);
  const mindmapShare = db.prepare("SELECT id, mindmapId, ownerId FROM mindmap_shares WHERE id = ?").get(id) as any;
  if (!mindmapShare) return c.json({ error: "分享不存在" }, 404);
  if (!canManageMindmapShare(db, mindmapShare.mindmapId, mindmapShare.ownerId, userId)) {
    return c.json({ error: "无权撤销此分享" }, 403);
  }
  db.prepare("DELETE FROM mindmap_shares WHERE id = ?").run(id);
  logAudit(userId, "share", "revoke", {
    shareId: id, mindmapId: mindmapShare.mindmapId, resourceType: "mindmap",
  }, { targetType: "share", targetId: id });
  return c.json({ success: true });
});

// ===== 无需 JWT 认证的公开访问路由 =====
const sharedRouter = new Hono();

/** 登录令牌有效时返回账号 ID，校验项与 index.ts 的登录中间件一致。 */
function resolveLoginUserId(token: string): string | null {
  const payload = verifyLoginToken(token);
  if (!payload?.userId) return null;
  const user = getDb().prepare("SELECT tokenVersion, isDisabled FROM users WHERE id = ?")
    .get(payload.userId) as { tokenVersion: number; isDisabled: number } | undefined;
  if (!user || user.isDisabled || (payload.tver ?? 0) !== (user.tokenVersion ?? 0)) return null;
  if (payload.jti) {
    const session = userSessionsRepository.getByIdAndUser(payload.jti, payload.userId);
    if (!session || session.revokedAt) return null;
    if (session.expiresAt && Date.parse(session.expiresAt) <= Date.now()) return null;
  }
  return payload.userId;
}

// 这组路由挂在登录中间件之前，访客身份要自己确认：先删掉请求自带的身份头，只有登录令牌
// 验证通过才写入 X-User-Id。Authorization 已经用来放密码分享的访问令牌，登录令牌走 X-Login-Token。
// 带了令牌但无效时返回 401，由前端续期后重试，不悄悄当成访客处理。
sharedRouter.use("*", async (c, next) => {
  for (const name of IDENTITY_HEADERS) c.req.raw.headers.delete(name);
  const loginToken = c.req.header("X-Login-Token");
  if (loginToken) {
    const userId = resolveLoginUserId(loginToken);
    if (!userId) return c.json({ error: "登录已失效，请重新登录", code: "LOGIN_REQUIRED" }, 401);
    c.req.raw.headers.set("X-User-Id", userId);
  }
  await next();
});
installSingleShareGuard(sharedRouter);

// 获取分享信息（判断是否需要密码等）
sharedRouter.get("/:token", (c) => {
  const db = getDb();
  const token = c.req.param("token");

  const share = db.prepare(`
    SELECT s.id, s.noteId, s.shareToken, s.permission, s.expiresAt, s.maxViews, s.viewCount, s.isActive, s.createdAt,
           s.password,
           n.title AS noteTitle, n.content, n.contentFormat, n.note_type AS noteType,
           u.username AS ownerName
    FROM shares s
    LEFT JOIN notes n ON s.noteId = n.id
    LEFT JOIN users u ON s.ownerId = u.id
    WHERE s.shareToken = ?
  `).get(token) as any;

  if (share) {
    if (!share.isActive) return c.json({ error: "分享已被撤销" }, 410);
    if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
      return c.json({ error: "分享链接已过期" }, 410);
    }
    return c.json({
      id: share.id,
      resourceType: "note",
      noteTitle: share.noteTitle,
      ownerName: share.ownerName,
      permission: effectiveSharePermission(share.permission, share),
      needPassword: !!share.password,
      expiresAt: share.expiresAt,
      createdAt: share.createdAt,
    });
  }

  ensureMindmapShareSchema(db);
  const mindmapShare = db.prepare(`
    SELECT ms.id, ms.mindmapId, ms.shareToken, ms.permission, ms.expiresAt, ms.maxViews, ms.viewCount, ms.isActive, ms.createdAt,
           ms.password,
           m.title AS mindmapTitle,
           u.username AS ownerName
    FROM mindmap_shares ms
    LEFT JOIN mindmaps m ON ms.mindmapId = m.id
    LEFT JOIN users u ON ms.ownerId = u.id
    WHERE ms.shareToken = ?
  `).get(token) as any;

  if (!mindmapShare) {
    return c.json({ error: "分享链接不存在或已失效" }, 404);
  }
  if (!mindmapShare.isActive) return c.json({ error: "分享已被撤销" }, 410);
  if (mindmapShare.expiresAt && new Date(mindmapShare.expiresAt) < new Date()) {
    return c.json({ error: "分享链接已过期" }, 410);
  }

  return c.json({
    id: mindmapShare.id,
    resourceType: "mindmap",
    mindmapId: mindmapShare.mindmapId,
    noteTitle: mindmapShare.mindmapTitle,
    mindmapTitle: mindmapShare.mindmapTitle,
    ownerName: mindmapShare.ownerName,
    permission: mindmapShare.permission,
    needPassword: !!mindmapShare.password,
    expiresAt: mindmapShare.expiresAt,
    createdAt: mindmapShare.createdAt,
  });
});

// 验证密码（返回临时访问 token）
sharedRouter.post("/:token/verify", async (c) => {
  const token = c.req.param("token");
  const body = await c.req.json().catch(() => ({}));
  const password = String(body.password || "");
  const share = findSingleShareByToken(token);
  if (!share) return c.json({ error: "分享不存在" }, 404);

  const ipHash = hashClientIp(getCredentialClientIp(c));
  const rateKey = `single:${share.id}:${ipHash}`;
  const rate = checkCredentialAttempt(rateKey);
  if (!rate.allowed) {
    c.header("Retry-After", String(rate.retryAfterSeconds));
    return c.json({ error: "验证尝试过于频繁，请稍后再试", code: "SHARE_CREDENTIAL_RATE_LIMIT" }, 429);
  }

  if (share.password) {
    if (!password) return c.json({ error: "请输入访问密码" }, 400);
    if (!(await bcrypt.compare(password, share.password))) {
      recordCredentialFailure(rateKey);
      logAudit("", "share", "credential_failure", { shareId: share.id, ipHash }, {
        targetType: "share", targetId: share.id, ip: ipHash, level: "warn",
      });
      return c.json({ error: "访问凭证错误" }, 403);
    }
  }
  recordCredentialSuccess(rateKey);
  const accessToken = signShareAccessToken({
    shareId: share.id,
    noteId: share.noteId || share.mindmapId || "",
    credentialVersion: share.credentialVersion,
  });
  return c.json({ success: true, accessToken });
});

// 获取分享笔记或思维导图内容
sharedRouter.get("/:token/content", (c) => {
  const db = getDb();
  const token = c.req.param("token");
  const accessRow = findSingleShareByToken(token);
  if (!accessRow || !accessRow.isActive) {
    return c.json({ error: "分享不存在或已失效" }, 404);
  }
  if (accessRow.expiresAt && new Date(accessRow.expiresAt) < new Date()) {
    return c.json({ error: "分享链接已过期" }, 410);
  }

  if (accessRow.resourceType === "mindmap") {
    const row = accessRow.mindmapId ? readShareableMindmap(db, accessRow.mindmapId) : undefined;
    if (!row) {
      return c.json({ error: "思维导图不存在或已被删除" }, 404);
    }
    if (!consumeShareViewSession(c, accessRow).ok) {
      return c.json({ error: "分享链接已达到最大访问会话数", code: "SHARE_VIEW_LIMIT" }, 410);
    }
    return c.json({
      resourceType: "mindmap",
      mindmapId: row.id,
      title: row.title,
      mindmapData: publicMindmapData(row.data),
      permission: accessRow.permission,
      updatedAt: row.updatedAt,
      ownerId: row.userId,
    });
  }

  const share = db.prepare(`
    SELECT s.id AS shareId, s.noteId, s.isActive, s.expiresAt, s.maxViews, s.viewCount, s.password, s.permission,
           n.title, n.content, n.contentText, n.contentFormat, n.note_type AS noteType, n.updatedAt AS noteUpdatedAt, n.version AS noteVersion,
           n.isLocked AS noteIsLocked,
           n.userId AS noteOwnerId,
           n.workspaceId AS noteWorkspaceId
    FROM shares s
    LEFT JOIN notes n ON s.noteId = n.id
    WHERE s.shareToken = ?
  `).get(token) as any;

  if (!share || !share.isActive) {
    return c.json({ error: "分享不存在或已失效" }, 404);
  }

  // 检查是否过期
  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return c.json({ error: "分享链接已过期" }, 410);
  }

  // 如果有密码保护，检查 accessToken
  if (share.password) {
    const authHeader = c.req.header("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return c.json({ error: "需要密码验证", needPassword: true }, 401);
    }
    const payload = verifyShareAccessToken(authHeader.slice(7), share.shareId);
    if (!payload) {
      return c.json({ error: "访问令牌无效或已过期，请重新验证密码" }, 401);
    }
  }

  // 最大访问次数按浏览器会话计数；同一 tab 刷新、轮询和评论不会重复扣次数。
  if (!consumeShareViewSession(c, accessRow).ok) {
    return c.json({ error: "分享链接已达到最大访问会话数", code: "SHARE_VIEW_LIMIT" }, 410);
  }

  // H6: 图床绝对化
  //   分享场景下，content 里的 /api/attachments/<id>、/api/task-attachments/<id>
  //   是相对路径，一旦分享页被第三方嵌入 / SPA 与后端不同源 / 走 CDN，
  //   浏览器会按当前文档 origin 解析，导致图片 404。
  //   这里在 HTTP 出口处统一改写成绝对 URL（基于反代头推断公网 origin），
  //   不修改数据库原始内容，保留搬域可移植性。
  const publicOrigin = resolvePublicOrigin((name) => c.req.header(name));
  const shown = publicNoteContent(share);
  const rewrittenContent = publicOrigin
    ? rewriteRelativeAttachmentUrls(shown.content, publicOrigin)
    : shown.content;

  // #790: Public share pages must never fetch private mind-map APIs directly.
  // Resolve only explicitly embedded maps, under the note owner's current access and
  // the same personal/workspace boundary, then ship a bounded read-only snapshot.
  const mindMapSnapshots = collectSharedMindMapSnapshots(db, {
    noteId: share.noteId,
    content: share.content || "",
    contentFormat: share.contentFormat,
    noteOwnerId: share.noteOwnerId,
    noteWorkspaceId: share.noteWorkspaceId || null,
  });

  let excelData: string | undefined;
  if (share.noteType === "excel") {
    const excelRow = db.prepare("SELECT data FROM excel_documents WHERE noteId = ?")
      .get(share.noteId) as { data: string } | undefined;
    if (!excelRow) {
      return c.json({ error: "Excel 表格不存在", code: "EXCEL_NOT_FOUND" }, 404);
    }
    try {
      const parsed = JSON.parse(excelRow.data);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return c.json({ error: "Excel 表格数据已损坏", code: "EXCEL_DATA_CORRUPT" }, 500);
      }
    } catch {
      return c.json({ error: "Excel 表格数据已损坏", code: "EXCEL_DATA_CORRUPT" }, 500);
    }
    excelData = excelRow.data;
  }
  const sheetData = share.noteType === "sheet"
    ? db.prepare("SELECT data FROM sheets WHERE noteId = ?").pluck().get(share.noteId) as string | undefined
    : undefined;

  return c.json({
    noteId: share.noteId,
    title: share.title,
    content: rewrittenContent,
    contentText: shown.contentText,
    contentFormat: share.contentFormat,
    contentRevision: sharedContentRevision(share),
    noteType: share.noteType || "normal",
    ...(excelData !== undefined ? { excelData } : {}),
    ...(sheetData !== undefined ? { sheetData } : {}),
    permission: effectiveSharePermission(share.permission, share),
    updatedAt: share.noteUpdatedAt,
    version: share.noteVersion,
    isLocked: share.noteIsLocked ? 1 : 0, // 用于前端判断是否允许进入编辑模式
    // 笔记所有者 id：前端拿来跟当前登录用户对比，
    // 如果访问者就是作者本人，则跳过"请填写访客昵称"弹窗，直接进入编辑模式。
    // 这里只下发 id，不下发用户名/昵称等敏感信息。
    ownerId: share.noteOwnerId,
    mindMapSnapshots,
  });
});

// 访客更新分享笔记内容（permission ∈ {'edit', 'edit_auth'}）
// 设计原则：
//   - permission='edit'      ：不需要 JWT 登录态，访客填昵称即可写入；密码分享额外校验 accessToken
//   - permission='edit_auth' ：必须已登录（X-Login-Token 验证通过）；未登录返 401 + code='LOGIN_REQUIRED'，
//                              前端引导用户跳 /login?redirect=/share/<token>，登录回来再次提交。
//                              登录后的请求依然可以走访客昵称兜底 —— 但实际上前端会用真实
//                              用户名作为 guestName，方便审计；后端不强制。
//   - 强制乐观锁，由前端带上最新 version，避免覆盖他人改动
//   - 写入版本历史，changeType='guest_edit'，changeSummary 记录访客昵称，便于所有者审计
//   - 笔记 isLocked === 1 时禁止写入
sharedRouter.put("/:token/content", async (c) => {
  const db = getDb();
  const token = c.req.param("token");
  const body = await c.req.json();
  const { title, baseTitle, contentFormat, version, contentRevision, guestName, mindmapData, expectedUpdatedAt } = body as {
    title?: string;
    baseTitle?: string;
    contentFormat?: string;
    version?: number;
    contentRevision?: string;
    guestName?: string;
    mindmapData?: string;
    expectedUpdatedAt?: string;
  };
  let content = body.content as string | undefined;
  // 纯文本只随正文一起改，单独改会让搜索到的和看到的不一样。
  const contentText = content === undefined ? undefined : body.contentText as string | undefined;

  const accessRow = findSingleShareByToken(token);
  if (!accessRow || !accessRow.isActive) return c.json({ error: "分享不存在或已失效" }, 404);
  if (accessRow.expiresAt && new Date(accessRow.expiresAt) < new Date()) {
    return c.json({ error: "分享链接已过期" }, 410);
  }

  if (accessRow.resourceType === "mindmap") {
    if (accessRow.permission !== "edit" && accessRow.permission !== "edit_auth") {
      return c.json({ error: "当前分享不支持编辑" }, 403);
    }
    if (accessRow.permission === "edit_auth") {
      const authUserId = c.req.header("X-User-Id");
      if (!authUserId) {
        return c.json({ error: "此分享需登录后才能编辑", code: "LOGIN_REQUIRED" }, 401);
      }
    }
    const trimmedName = (guestName || "").trim();
    if (!trimmedName) {
      return c.json({ error: "请先填写访客昵称后再编辑", code: "GUEST_NAME_REQUIRED" }, 400);
    }
    if (trimmedName.length > 32) {
      return c.json({ error: "昵称过长（最多 32 个字符）" }, 400);
    }
    const existing = accessRow.mindmapId ? readShareableMindmap(db, accessRow.mindmapId) : undefined;
    if (!existing) return c.json({ error: "思维导图不存在或已被删除" }, 404);
    let nextData = existing.data;
    try {
      if (typeof mindmapData === "string") nextData = keepPrivateMindmapParts(mindmapData, existing.data);
      const parsed = JSON.parse(nextData);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return c.json({ error: "思维导图数据格式无效" }, 400);
      }
    } catch {
      return c.json({ error: "思维导图数据格式无效" }, 400);
    }
    if (wouldDropFlowchart(existing.data, nextData)) {
      return c.json({ error: "不能用空白结构覆盖流程图内容", code: "FLOWCHART_OVERWRITE_BLOCKED" }, 400);
    }
    const nextTitle = typeof title === "string" && title.trim() ? title.trim().slice(0, 200) : existing.title;
    let updatedAt = existing.updatedAt;
    // 已经存着同样的内容时算保存成功：多半是上次存上了，回应没送到。
    if (nextData !== existing.data || nextTitle !== existing.title) {
      if (expectedUpdatedAt && existing.updatedAt && expectedUpdatedAt !== existing.updatedAt) {
        return c.json({ error: "思维导图已被其他人修改，请刷新后重试", code: "VERSION_CONFLICT", updatedAt: existing.updatedAt }, 409);
      }
      updatedAt = new Date().toISOString();
      db.prepare("UPDATE mindmaps SET title = ?, data = ?, updatedAt = ? WHERE id = ?")
        .run(nextTitle, nextData, updatedAt, existing.id);
      logAudit(c.req.header("X-User-Id") || "", "share", "mindmap_guest_edit", {
        shareId: accessRow.id,
        mindmapId: existing.id,
        guestName: trimmedName,
      }, { targetType: "mindmap", targetId: existing.id });
    }
    return c.json({
      id: existing.id,
      mindmapId: existing.id,
      title: nextTitle,
      mindmapData: publicMindmapData(nextData),
      updatedAt,
      version: 1,
    });
  }

  // 笔记主人在协同页面里刚打的字先写回，版本号才能说明正文有没有变。
  if (accessRow.noteId) yFlush(accessRow.noteId);

  // 1) 查分享 + 笔记
  const share = db.prepare(`
    SELECT s.id AS shareId, s.noteId, s.permission, s.password, s.isActive, s.expiresAt, s.maxViews, s.viewCount,
           n.isLocked, n.version AS noteVersion, n.title AS noteTitle, n.content AS noteContent,
           n.contentText AS noteContentText, n.contentFormat AS noteContentFormat, n.note_type AS noteType, n.userId AS noteUserId
    FROM shares s
    LEFT JOIN notes n ON s.noteId = n.id
    WHERE s.shareToken = ?
  `).get(token) as any;

  if (!share || !share.isActive) return c.json({ error: "分享不存在或已失效" }, 404);
  const stored: SharedNote = { noteType: share.noteType, content: share.noteContent, contentFormat: share.noteContentFormat };
  if (share.noteType === "excel") {
    return c.json({ error: "Excel 表格分享不支持在线编辑", code: "EXCEL_SHARE_EDIT_UNSUPPORTED" }, 400);
  }
  if (isReadOnlyShare(stored)) return c.json(SHARE_EDIT_UNSUPPORTED, 400);
  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return c.json({ error: "分享链接已过期" }, 410);
  }

  // 2) 权限校验：必须是 edit / edit_auth
  if (share.permission !== "edit" && share.permission !== "edit_auth") {
    return c.json({ error: "当前分享不支持编辑" }, 403);
  }

  // 2.1) edit_auth 额外校验：必须已登录
  // 这里读到的 X-User-Id 由上面的身份中间件在验证登录令牌后写入，不是请求自带的。
  // 注意：这里不做"用户必须是笔记主"的校验——edit_auth 的语义是"任何登录用户
  // 都可以编辑"，与笔记主的私人分享场景区分；私人分享应走带密码 + 短期 token 的链路。
  if (share.permission === "edit_auth") {
    const authUserId = c.req.header("X-User-Id");
    if (!authUserId) {
      return c.json(
        {
          error: "此分享需登录后才能编辑",
          code: "LOGIN_REQUIRED",
        },
        401,
      );
    }
  }

  // 3) 笔记锁定校验
  if (share.isLocked === 1) {
    return c.json({ error: "笔记已被所有者锁定，暂不可编辑", code: "NOTE_LOCKED" }, 403);
  }

  // 4) 密码分享：校验 accessToken
  if (share.password) {
    const authHeader = c.req.header("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return c.json({ error: "需要密码验证" }, 401);
    }
    const payload = verifyShareAccessToken(authHeader.slice(7), share.shareId);
    if (!payload) return c.json({ error: "访问令牌无效或已过期" }, 401);
  }

  // 5) 参数校验：昵称必填（至少 1 个可见字符，不超过 32）
  const trimmedName = (guestName || "").trim();
  if (!trimmedName) {
    return c.json({ error: "请先填写访客昵称后再编辑", code: "GUEST_NAME_REQUIRED" }, 400);
  }
  if (trimmedName.length > 32) {
    return c.json({ error: "昵称过长（最多 32 个字符）" }, 400);
  }

  // 6) 乐观锁
  const hasContentUpdate =
    title !== undefined || content !== undefined || contentText !== undefined || contentFormat !== undefined;
  if (hasContentUpdate && version === undefined) {
    return c.json({ error: "缺少 version 字段，无法安全保存", code: "VERSION_REQUIRED" }, 400);
  }
  if (!fitsSharedNote({ content, contentFormat }, stored)) {
    return c.json({ error: "页面版本过旧，请刷新后再编辑", code: "SHARE_PAGE_OUTDATED" }, 409);
  }
  if (content !== undefined) {
    const publicOrigin = resolvePublicOrigin((name) => c.req.header(name));
    try {
      content = stabilizePersistedNoteContent(restoreRelativeAttachmentUrls(content, publicOrigin, share.noteContent), share.noteContentFormat);
    } catch (error) {
      if (!(error instanceof TransientPersistedImageSourceError)) throw error;
      reportTransientPersistedImageSource(error, { operation: "updateSharedNote", noteId: share.noteId });
      return c.json({ error: "图片仍是临时地址，请删除这张图片后再保存", code: "TRANSIENT_IMAGE_SOURCE" }, 400);
    }
  }
  // 标题和正文各自和访客动手改时的比对，旧页面没带就看版本号；服务器上已经是要写的内容，说明上次只是回应丢了。
  const changedByOthers = (sent: string | undefined, base: string | undefined, current: string) =>
    sent !== undefined && sent !== current && (base === undefined ? version !== share.noteVersion : base !== current);
  if (changedByOthers(title, baseTitle, share.noteTitle)
    || changedByOthers(content === undefined ? undefined : sharedContentRevision({ ...stored, content }), contentRevision, sharedContentRevision(stored))) {
    return c.json({ error: "内容已被他人更新，请刷新后再编辑", code: "VERSION_CONFLICT", currentVersion: share.noteVersion }, 409);
  }

  // 7) 写入前先存一份版本历史（保留原内容，便于回滚），changeType=guest_edit，用 changeSummary 记录访客昵称
  //    userId 暂使用笔记所有者（访客无对应 users 记录）；真正的访客身份在 changeSummary 中。
  const hasContentChange = (content !== undefined && content !== share.noteContent)
    || (contentText !== undefined && contentText !== share.noteContentText)
    || (title !== undefined && title !== share.noteTitle);
  if (hasContentChange) {
    noteVersionsRepository.create({
      id: uuid(),
      noteId: share.noteId,
      userId: share.noteUserId,
      title: share.noteTitle,
      content: share.noteContent,
      contentText: share.noteContentText,
      contentFormat: share.noteContentFormat,
      version: share.noteVersion,
      changeType: 'guest_edit',
      changeSummary: `访客 ${trimmedName} 编辑`,
    });

    // 8) 更新笔记；格式不变，上面已经核对过
    db.prepare(`
      UPDATE notes SET title = COALESCE(?, title), content = COALESCE(?, content), contentText = COALESCE(?, contentText),
        version = version + 1, updatedAt = datetime('now')
      WHERE id = ?
    `).run(title ?? null, content ?? null, contentText ?? null, share.noteId);
    announceNoteSaved(db, share.noteUserId, share.noteId);
  }
  const updated = db.prepare("SELECT id, title, content, contentFormat, version, updatedAt FROM notes WHERE id = ?").get(share.noteId) as any;

  return c.json({
    success: true,
    noteId: updated.id,
    title: updated.title,
    contentFormat: updated.contentFormat,
    contentRevision: sharedContentRevision(updated),
    version: updated.version,
    updatedAt: updated.updatedAt,
    guestName: trimmedName,
  });
});

// ===== Phase 3: 版本历史 API =====

// 获取版本历史列表
sharesRouter.get("/note/:noteId/versions", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");
  const limit = parseInt(c.req.query("limit") || "20");
  const offset = parseInt(c.req.query("offset") || "0");

  // 验证笔记归属
  const note = db.prepare("SELECT id FROM notes WHERE id = ? AND userId = ?").get(noteId, userId) as any;
  if (!note) return c.json({ error: "笔记不存在或无权操作" }, 404);

  const versions = noteVersionsRepository.listByNoteId(noteId, limit, offset);
  const total = noteVersionsRepository.countByNoteId(noteId);

  return c.json({ versions, total });
});

// 获取某个版本的完整内容
sharesRouter.get("/note/:noteId/versions/:versionId", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");
  const versionId = c.req.param("versionId");

  const note = db.prepare("SELECT id FROM notes WHERE id = ? AND userId = ?").get(noteId, userId) as any;
  if (!note) return c.json({ error: "笔记不存在或无权操作" }, 404);

  const version = noteVersionsRepository.getByIdAndNoteId(versionId, noteId);
  if (!version) return c.json({ error: "版本不存在" }, 404);

  return c.json(version);
});

// 恢复到某个版本
sharesRouter.post("/note/:noteId/versions/:versionId/restore", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");
  const versionId = c.req.param("versionId");

  const { permission } = resolveNotePermission(noteId, userId);
  if (!hasPermission(permission, "write")) {
    return c.json({ error: "笔记不存在或无权操作" }, 404);
  }

  // 协同页面里刚打的字也要进“恢复前自动备份”。
  yFlush(noteId);
  const note = db.prepare("SELECT * FROM notes WHERE id = ?").get(noteId) as any;
  if (!note) return c.json({ error: "笔记不存在或无权操作" }, 404);
  if (note.isLocked) return c.json({ error: "笔记已锁定" }, 403);

  const version = noteVersionsRepository.getByIdAndNoteId(versionId, noteId);
  if (!version) return c.json({ error: "版本不存在" }, 404);

  const updated = db.transaction(() => {
    const currentVersionId = uuid();
    noteVersionsRepository.create({
      id: currentVersionId,
      noteId,
      userId,
      title: note.title,
      content: note.content,
      contentText: note.contentText,
      contentFormat: note.contentFormat,
      version: note.version,
      changeType: 'restore',
      changeSummary: "恢复前自动备份",
    });

    db.prepare(`
      UPDATE notes
      SET title = ?, content = ?, contentText = ?, contentFormat = ?, version = version + 1, updatedAt = datetime('now')
      WHERE id = ?
    `).run(version.title, version.content, version.contentText, version.contentFormat || "tiptap-json", noteId);

    const restoredContent = version.content || "";
    const restoredContentFormat = version.contentFormat || "tiptap-json";
    syncAttachmentReferences(db, noteId, restoredContent);
    if (["tiptap-json", "markdown"].includes(restoredContentFormat)) {
      // 恢复可见内容后补齐内部 Block ID，保证索引、权威存储与正文使用同一份规范化内容。
      const synced = syncNoteBlocks(db, noteId, restoredContent, restoredContentFormat);
      if (synced.changed) {
        db.prepare("UPDATE notes SET content = ?, contentText = ? WHERE id = ?")
          .run(synced.content, synced.contentText, noteId);
      }
      rebuildBlockAuthorityStore(db, noteId, synced.content, restoredContentFormat, {
        noteVersion: note.version + 1,
        operationType: "version-restore",
        operationJson: { versionId },
      });
      rebuildYjsSubdocumentsIfEnabled(db, noteId, synced.content, restoredContentFormat);
    }
    return db.prepare(`
      SELECT id, userId, notebookId, workspaceId, title, content, contentText, isPinned,
        CASE WHEN EXISTS(SELECT 1 FROM favorites f WHERE f.noteId = notes.id AND f.userId = ?) THEN 1 ELSE 0 END AS isFavorite,
        isLocked, isArchived, isTrashed, version, sortOrder, createdAt, updatedAt, trashedAt, contentFormat, colorMark
      FROM notes WHERE id = ?
    `).get(userId, noteId) as any;
  })();

  // 协同历史不能删：浏览器里还留着副本，删掉之后再打开，正文会变成两份。
  if (updated.contentFormat === "markdown") yFollowStoredContent(noteId);
  else retireMarkdownYjsState(noteId);

  const tags = db.prepare(`
    SELECT t.* FROM tags t
    JOIN note_tags nt ON t.id = nt.tagId
    WHERE nt.noteId = ?
  `).all(noteId);

  try {
    broadcastNoteUpdated(noteId, {
      version: updated.version,
      updatedAt: updated.updatedAt,
      title: updated.title,
      contentText: updated.contentText,
      actorUserId: userId,
    });
    broadcastToUser(userId, {
      type: "note:list-updated" as any,
      note: {
        id: updated.id,
        title: updated.title,
        contentText: updated.contentText,
        updatedAt: updated.updatedAt,
        version: updated.version,
        isPinned: updated.isPinned,
        isTrashed: updated.isTrashed,
        notebookId: updated.notebookId,
        workspaceId: updated.workspaceId,
        colorMark: updated.colorMark ?? null,
      },
      actorUserId: userId,
      actorConnectionId: null,
    } as any);
  } catch (e) {
    console.warn("[shares.restoreVersion] broadcast failed:", e);
  }

  return c.json({ ...updated, tags });
});

// 清空某笔记的全部版本历史
sharesRouter.delete("/note/:noteId/versions", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");

  // 验证笔记归属
  const note = db.prepare("SELECT id FROM notes WHERE id = ? AND userId = ?").get(noteId, userId) as any;
  if (!note) return c.json({ error: "笔记不存在或无权操作" }, 404);

  const before = noteVersionsRepository.countByNoteId(noteId);
  const deleted = noteVersionsRepository.deleteByNoteId(noteId);

  return c.json({ success: true, count: before, deleted });
});

// ===== Phase 3: 评论批注 API =====

export function handleNoteComments(c: Context) {
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId") || "";
  const capabilities = resolveEffectiveNoteCapabilities(noteId, userId);
  if (!capabilities.read) return c.json({ error: "无权读取评论", code: "FORBIDDEN" }, 403);
  const locked = requireUnlocked(c, "note", noteId);
  if (locked) return locked;
  return c.json(shareCommentsRepository.listByNoteIdWithUser(noteId));
}

sharesRouter.get("/note/:noteId/comments", handleNoteComments);

sharesRouter.post("/note/:noteId/comments", async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");
  const capabilities = resolveEffectiveNoteCapabilities(noteId, userId);
  if (!capabilities.comment) return c.json({ error: "无权发表评论", code: "FORBIDDEN" }, 403);
  const locked = requireUnlocked(c, "note", noteId);
  if (locked) return locked;
  const body = await c.req.json().catch(() => ({}));
  const content = String(body.content || "").trim();
  if (!content) return c.json({ error: "评论内容不能为空" }, 400);
  if (content.length > 1000) return c.json({ error: "评论内容过长（最多 1000 字）" }, 400);
  if (body.parentId) {
    const parent = shareCommentsRepository.getById(String(body.parentId));
    if (!parent || parent.noteId !== noteId) return c.json({ error: "父评论不属于当前笔记" }, 400);
  }
  const id = uuid();
  createNoteCommentWithNotifications({
    id,
    noteId,
    userId,
    parentId: body.parentId || null,
    content,
    anchorData: body.anchorData || null,
  });
  return c.json(shareCommentsRepository.getByIdWithUser(id), 201);
});

sharesRouter.delete("/note/:noteId/comments/:commentId", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");
  const commentId = c.req.param("commentId");
  const comment = shareCommentsRepository.getById(commentId);
  if (!comment || comment.noteId !== noteId) return c.json({ error: "评论不存在" }, 404);
  const capabilities = resolveEffectiveNoteCapabilities(noteId, userId);
  if (!capabilities.read) return c.json({ error: "无权读取评论", code: "FORBIDDEN" }, 403);
  const locked = requireUnlocked(c, "note", noteId);
  if (locked) return locked;
  if (comment.userId !== userId && !capabilities.manage) {
    return c.json({ error: "只能删除自己的评论或由管理员删除" }, 403);
  }
  shareCommentsRepository.delete(commentId);
  return c.json({ success: true });
});

sharesRouter.patch("/note/:noteId/comments/:commentId/resolve", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("noteId");
  const commentId = c.req.param("commentId");
  const capabilities = resolveEffectiveNoteCapabilities(noteId, userId);
  if (!capabilities.manage) return c.json({ error: "无权操作", code: "FORBIDDEN" }, 403);
  const locked = requireUnlocked(c, "note", noteId);
  if (locked) return locked;
  const comment = shareCommentsRepository.getResolved(commentId);
  if (!comment || comment.noteId !== noteId) return c.json({ error: "评论不存在" }, 404);
  shareCommentsRepository.updateResolved(commentId, comment.isResolved ? 0 : 1);
  return c.json(shareCommentsRepository.getByIdWithUser(commentId));
});

// ===== Phase 2: 批量检查笔记分享状态 =====
export function handleShareStatusBatch(c: Context) {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";

  // 获取当前用户所有活跃分享的笔记 ID 集合
  const sharedNotes = db.prepare(`
    SELECT DISTINCT noteId FROM shares WHERE ownerId = ? AND isActive = 1
  `).all(userId) as { noteId: string }[];

  return c.json(sharedNotes.map((s) => s.noteId));
}

sharesRouter.get("/status/batch", handleShareStatusBatch);

// ===== Phase 4: 公开路由 - 同步轮询 =====

// 检查笔记是否有更新（轻量级，仅返回 version + updatedAt）
sharedRouter.get("/:token/poll", (c) => {
  const db = getDb();
  const token = c.req.param("token");
  const accessRow = findSingleShareByToken(token);
  if (!accessRow || !accessRow.isActive) {
    return c.json({ error: "分享不存在或已失效" }, 404);
  }
  if (accessRow.expiresAt && new Date(accessRow.expiresAt) < new Date()) {
    return c.json({ error: "分享链接已过期" }, 410);
  }
  if (accessRow.resourceType === "mindmap") {
    const row = accessRow.mindmapId ? readShareableMindmap(db, accessRow.mindmapId) : undefined;
    if (!row) return c.json({ error: "思维导图不存在或已被删除" }, 404);
    return c.json({ version: 1, updatedAt: row.updatedAt });
  }

  const share = db.prepare(`
    SELECT s.id, s.noteId, s.isActive, s.expiresAt, s.maxViews, s.viewCount, s.password,
           n.version, n.updatedAt
    FROM shares s
    LEFT JOIN notes n ON s.noteId = n.id
    WHERE s.shareToken = ?
  `).get(token) as any;

  if (!share || !share.isActive) {
    return c.json({ error: "分享不存在或已失效" }, 404);
  }

  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return c.json({ error: "分享链接已过期" }, 410);
  }

  // 如果有密码保护，验证 accessToken
  if (share.password) {
    const authHeader = c.req.header("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return c.json({ error: "需要密码验证" }, 401);
    }
    const payload = verifyShareAccessToken(authHeader.slice(7), share.id);
    if (!payload) return c.json({ error: "访问令牌无效或已过期" }, 401);
  }

  return c.json({
    version: share.version,
    updatedAt: share.updatedAt,
  });
});

// 公开访问 - 获取评论列表（view 权限以上）
sharedRouter.get("/:token/comments", (c) => {
  const db = getDb();
  const token = c.req.param("token");
  const accessRow = findSingleShareByToken(token);
  if (!accessRow || !accessRow.isActive) {
    return c.json({ error: "分享不存在" }, 404);
  }
  if (accessRow.permission === "view") return c.json({ error: "当前分享不开放评论" }, 403);

  if (accessRow.resourceType === "mindmap") {
    ensureMindmapShareSchema(db);
    const comments = db.prepare(`
      SELECT c.id, c.mindmapId AS noteId, c.userId, c.guestName, c.parentId, c.content, c.anchorData,
             c.isResolved, c.createdAt, c.updatedAt,
             COALESCE(u.username, c.guestName, '访客') AS username,
             CASE WHEN c.userId IS NULL THEN 1 ELSE 0 END AS isGuest
      FROM mindmap_share_comments c
      LEFT JOIN users u ON c.userId = u.id
      WHERE c.mindmapId = ? AND COALESCE(c.isHidden, 0) = 0
      ORDER BY c.createdAt ASC
    `).all(accessRow.mindmapId) as any[];
    for (const r of comments) r.isGuest = r.isGuest === 1;
    return c.json(comments);
  }

  const share = db.prepare(`
    SELECT s.id, s.noteId, s.isActive, s.permission, s.password
    FROM shares s WHERE s.shareToken = ?
  `).get(token) as any;

  if (!share || !share.isActive) {
    return c.json({ error: "分享不存在" }, 404);
  }
  if (share.permission === "view") return c.json({ error: "当前分享不开放评论" }, 403);

  // 密码验证
  if (share.password) {
    const authHeader = c.req.header("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return c.json({ error: "需要密码验证" }, 401);
    }
    const payload = verifyShareAccessToken(authHeader.slice(7), share.id);
    if (!payload) return c.json({ error: "无效或已过期的令牌" }, 401);
  }

  const comments = shareCommentsRepository.listByNoteIdWithUserForPublic(share.noteId);

  // SQLite 的 1/0 → 转成 boolean，前端用起来更直观
  for (const r of comments) {
    r.isGuest = r.isGuest === 1;
  }

  return c.json(comments);
});

// 公开访问 - 添加评论（需要 comment / edit / edit_auth 权限）
//
// 鉴权策略：
//   - 已登录用户（X-Login-Token 验证通过）：写真实 userId，guestName=NULL
//   - 未登录访客：写 userId=NULL，guestName=访客昵称（必填，最长 32）
//
// 反垃圾基础措施（最小可用）：
//   - 内容长度 ≤ 1000（防灌水）
//   - 同 IP 每分钟 ≤ 30 条评论（防机器刷屏）
//   - honeypot 字段 `_hp`：前端永远不发，后端收到非空就认为是机器人，静默 200 不入库
//
// 注：edit_auth 权限下评论是否需要登录？
//   不需要——评论与编辑是两个能力。edit_auth 仅约束"写正文"必须登录，
//   评论沿用 comment 权限的访客政策（填昵称即可）。如果以后业务上要"评论也得登录"，
//   再加 comment_auth 权限档位即可，本次不做。
sharedRouter.post("/:token/comments", async (c) => {
  const db = getDb();
  const token = c.req.param("token");
  const body = await c.req.json();
  const { content, parentId, anchorData, guestName, _hp } = body as {
    content: string; parentId?: string; anchorData?: string; guestName?: string; _hp?: string;
  };

  // honeypot：机器人填的字段，正常用户不会填
  if (_hp && _hp.trim()) {
    // 静默成功，不给攻击者反馈
    return c.json({ ok: true, suppressed: true });
  }

  if (typeof content !== "string" || !content.trim()) return c.json({ error: "评论内容不能为空" }, 400);
  const trimmedContent = content.trim();
  if (trimmedContent.length > 1000) {
    return c.json({ error: "评论内容过长（最多 1000 字）" }, 400);
  }

  const accessRow = findSingleShareByToken(token);
  if (!accessRow || !accessRow.isActive) return c.json({ error: "分享不存在" }, 404);
  if (accessRow.permission === "view") return c.json({ error: "当前分享权限不支持评论" }, 403);

  if (accessRow.resourceType === "mindmap") {
    const ip = getClientIp(c);
    const ipHash = hashIp(ip);
    if (!checkRateLimit(`${token}:${ipHash}`)) {
      return c.json({ error: "评论过于频繁，请稍后再试" }, 429);
    }
    const userId = c.req.header("X-User-Id") || null;
    let storedGuestName: string | null = null;
    if (!userId) {
      const trimmedName = typeof guestName === "string" ? guestName.trim() : "";
      if (!trimmedName) return c.json({ error: "请填写昵称后再评论", code: "GUEST_NAME_REQUIRED" }, 400);
      if (trimmedName.length > 32) return c.json({ error: "昵称过长（最多 32 个字符）" }, 400);
      storedGuestName = trimmedName;
    }
    ensureMindmapShareSchema(db);
    if (parentId) {
      const parent = db.prepare("SELECT id, mindmapId FROM mindmap_share_comments WHERE id = ?").get(String(parentId)) as any;
      if (!parent || parent.mindmapId !== accessRow.mindmapId) return c.json({ error: "父评论不属于当前导图" }, 400);
    }
    const id = uuid();
    db.prepare(`
      INSERT INTO mindmap_share_comments (id, mindmapId, shareId, userId, guestName, guestIpHash, parentId, content, anchorData)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, accessRow.mindmapId, accessRow.id, userId, storedGuestName, ipHash, parentId || null, trimmedContent, anchorData || null);
    const comment = db.prepare(`
      SELECT c.id, c.mindmapId AS noteId, c.userId, c.guestName, c.parentId, c.content, c.anchorData,
             c.isResolved, c.createdAt, c.updatedAt,
             COALESCE(u.username, c.guestName, '访客') AS username,
             CASE WHEN c.userId IS NULL THEN 1 ELSE 0 END AS isGuest
      FROM mindmap_share_comments c
      LEFT JOIN users u ON c.userId = u.id
      WHERE c.id = ?
    `).get(id) as any;
    comment.isGuest = comment.isGuest === 1;
    return c.json(comment, 201);
  }

  const share = db.prepare(`
    SELECT s.id, s.noteId, s.ownerId, s.isActive, s.permission, s.password
    FROM shares s WHERE s.shareToken = ?
  `).get(token) as any;

  if (!share || !share.isActive) return c.json({ error: "分享不存在" }, 404);
  if (share.permission === "view") return c.json({ error: "当前分享权限不支持评论" }, 403);

  // 密码验证
  if (share.password) {
    const authHeader = c.req.header("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return c.json({ error: "需要密码验证" }, 401);
    }
    const payload = verifyShareAccessToken(authHeader.slice(7), share.id);
    if (!payload) return c.json({ error: "无效或已过期的令牌" }, 401);
  }

  // 频次限制：以 (token, IP) 为 key，避免一个分享被同一 IP 刷屏
  const ip = getClientIp(c);
  const ipHash = hashIp(ip);
  if (!checkRateLimit(`${token}:${ipHash}`)) {
    return c.json({ error: "评论过于频繁，请稍后再试" }, 429);
  }

  // 鉴权识别：已登录 → 真实 userId；未登录 → NULL + guestName
  const userId = c.req.header("X-User-Id") || null;
  let storedGuestName: string | null = null;

  if (!userId) {
    // 未登录访客必须填昵称
    const trimmedName = typeof guestName === "string" ? guestName.trim() : "";
    if (!trimmedName) {
      return c.json({ error: "请填写昵称后再评论", code: "GUEST_NAME_REQUIRED" }, 400);
    }
    if (trimmedName.length > 32) {
      return c.json({ error: "昵称过长（最多 32 个字符）" }, 400);
    }
    storedGuestName = trimmedName;
  }

  if (parentId) {
    const parent = shareCommentsRepository.getById(String(parentId));
    if (!parent || parent.noteId !== share.noteId) return c.json({ error: "父评论不属于当前笔记" }, 400);
  }
  const id = uuid();
  createNoteCommentWithNotifications({
    id,
    noteId: share.noteId,
    userId,
    guestName: storedGuestName ?? undefined,
    guestIpHash: ipHash,
    parentId: parentId || null,
    content: trimmedContent,
    anchorData: anchorData || null,
  });

  const comment = shareCommentsRepository.getByIdWithUserForPublic(id);

  comment.isGuest = comment.isGuest === 1;
  return c.json(comment, 201);
});

export { sharesRouter, sharedRouter };
