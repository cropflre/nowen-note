/**
 * 工作区路由（Phase 1 - 多用户协作）
 *
 * 端点：
 *   GET    /api/workspaces                - 当前用户可访问的所有工作区
 *   GET    /api/workspaces/all            - [系统管理员] 所有工作区（运维面板用）
 *   POST   /api/workspaces                - 创建工作区
 *   GET    /api/workspaces/:id            - 查看工作区详情（系统管理员旁路）
 *   PUT    /api/workspaces/:id            - 更新工作区（owner/admin / 系统管理员）
 *   DELETE /api/workspaces/:id            - 删除工作区（owner / 系统管理员）
 *
 *   GET    /api/workspaces/:id/members    - 成员列表（系统管理员旁路）
 *   PUT    /api/workspaces/:id/members/:userId  - 修改成员角色（owner/admin / 系统管理员）
 *   DELETE /api/workspaces/:id/members/:userId  - 移除成员（owner/admin / 系统管理员）
 *   POST   /api/workspaces/:id/leave      - 主动退出工作区
 *
 *   POST   /api/workspaces/:id/invites    - 生成邀请码（owner/admin / 系统管理员）
 *   GET    /api/workspaces/:id/invites    - 查看邀请码列表（owner/admin / 系统管理员）
 *   DELETE /api/workspaces/:id/invites/:inviteId - 撤销邀请码
 *   POST   /api/workspaces/join           - 使用邀请码加入
 *
 * 系统管理员（users.role='admin'）通过 requireWorkspaceRole 内的旁路逻辑，
 * 视同任意工作区的 owner，可执行所有写操作；这是"运维兜底"语义。
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { exportWorkspaceBackup, previewWorkspaceBackup, restoreWorkspaceBackup, MAX_WORKSPACE_BACKUP_BYTES } from "../services/workspace-backup";
import { randomBytes } from "node:crypto";
import { v4 as uuid } from "uuid";
import { getDb } from "../db/schema";
import {
  getUserWorkspaceRole,
  isSystemAdmin,
  requireAdmin,
  requireWorkspaceRole,
  resolveWorkspaceFeatures,
  WorkspaceRole,
  type EnabledFeaturesConfig,
  type WorkspaceFeature,
} from "../middleware/acl";
import { workspaceInvitesRepository, noteAclRepository, workspaceMembersRepository } from "../repositories";
import {
  normalizeWorkspaceIcon,
  workspaceIconForRead,
} from "../lib/workspace-icon";
import { broadcastToUser, reauthorizeWorkspaceRealtime } from "../services/realtime";
import { transferWorkspaceNotesToOwner, WorkspaceHierarchyTransferError } from "../services/workspace-deletion";
import { isWorkspaceSyncReplica, transferWorkspaceDerivedIndexes, workspaceDeletionPreview } from "../services/workspace-lifecycle";
import { transferWorkspaceNovelProjectsToOwner } from "../novel-studio/repository";
import { ensureKnowledgeAccessPolicyTable } from "../services/knowledgeAccessPolicy.js";
import { recordWorkspaceOperation } from "../services/workspaceOperationAudit.js";
import { listWorkspaceActivity, workspaceActivityCsv, type WorkspaceActivityCategory } from "../services/workspaceActivity";
import { notifyWorkspaceGroupAclChanged, isWorkspaceGroupReplica } from "../services/workspaceGroupAclNotices.js";

const app = new Hono();

function generateInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(10);
  let code = "";
  for (let i = 0; i < 10; i++) {
    code += chars.charAt(bytes[i] % chars.length);
  }
  return code;
}

function isOwnerOrSystemAdmin(workspaceId: string, userId: string): boolean {
  return isSystemAdmin(userId) || getUserWorkspaceRole(workspaceId, userId) === "owner";
}

function broadcastWorkspaceMembershipChanged(
  userIds: string[],
  payload: {
    workspaceId: string;
    workspaceName?: string;
    action: "added" | "role_updated" | "removed" | "deleted" | "owner_transferred";
    role?: WorkspaceRole;
  },
): void {
  // A removed member is absent from the new member list, but their socket may
  // still be subscribed. Recheck all existing rooms after the membership commit.
  try { reauthorizeWorkspaceRealtime(payload.workspaceId); } catch { /* send-time ACL checks are authoritative */ }
  const uniqueIds = new Set(userIds.filter(Boolean));
  for (const uid of uniqueIds) {
    broadcastToUser(uid, {
      type: "workspace:membership-changed",
      ...payload,
    } as any);
  }
}

function normalizeWorkspaceRow<T extends Record<string, any>>(row: T): T {
  return { ...row, icon: workspaceIconForRead(row.icon) };
}

function broadcastWorkspaceProfileUpdated(workspaceId: string, workspace: Record<string, any>): void {
  const members = workspaceMembersRepository.listByWorkspaceWithUser(workspaceId) as Array<{ userId?: string }>;
  for (const member of members) {
    if (!member.userId) continue;
    broadcastToUser(member.userId, {
      type: "workspace:updated",
      workspaceId,
      workspace,
    } as any);
  }
}

// ===================== 工作区 CRUD =====================

// 获取当前用户的所有工作区（包括自己拥有的 + 受邀加入的）
app.get("/", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";

  const rows = db
    .prepare(
      `
      SELECT w.*, m.role,
             (SELECT COUNT(*) FROM workspace_members WHERE workspaceId = w.id) AS memberCount,
             (SELECT COUNT(*) FROM notebooks WHERE workspaceId = w.id) AS notebookCount
      FROM workspaces w
      JOIN workspace_members m ON m.workspaceId = w.id
      WHERE m.userId = ?
      ORDER BY w.createdAt ASC
    `,
    )
    .all(userId) as Array<Record<string, any>>;

  return c.json(rows.map(normalizeWorkspaceRow));
});

// 系统管理员：列出所有工作区（包含自己未加入的），用于"工作区管理"面板
//   - 必须放在 /:id 之前，否则会被 :id 路由吃掉
//   - 返回字段比 GET / 多 ownerName / ownerUsername，便于列表渲染
app.get("/all", requireAdmin, (c) => {
  const db = getDb();
  const rows = db
    .prepare(
      `
      SELECT w.*,
             u.username AS ownerUsername,
             COALESCE(NULLIF(u.displayName, ''), u.username) AS ownerName,
             (SELECT COUNT(*) FROM workspace_members WHERE workspaceId = w.id) AS memberCount,
             (SELECT COUNT(*) FROM notebooks WHERE workspaceId = w.id) AS notebookCount
      FROM workspaces w
      LEFT JOIN users u ON u.id = w.ownerId
      ORDER BY w.createdAt ASC
      `,
    )
    .all() as Array<Record<string, any>>;

  return c.json(rows.map(normalizeWorkspaceRow));
});

// 创建工作区
app.post("/", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json();
  const { name, description, icon } = body as {
    name: string;
    description?: string;
    icon?: string;
  };

  if (!name || !name.trim()) return c.json({ error: "工作区名称不能为空" }, 400);
  const normalizedIcon = normalizeWorkspaceIcon(icon);
  if (!normalizedIcon.ok) {
    return c.json({ error: normalizedIcon.error, code: "INVALID_WORKSPACE_ICON" }, 400);
  }

  const id = uuid();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO workspaces (id, name, description, icon, ownerId) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, name.trim(), typeof description === "string" ? description : "", normalizedIcon.icon, userId);
    workspaceMembersRepository.create(id, userId, "owner");
    recordWorkspaceOperation(db, { workspaceId: id, actorId: userId, action: "member_joined", targetUserId: userId, afterRole: "owner" });
  });
  tx();

  const workspace = db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as Record<string, any>;
  return c.json(
    normalizeWorkspaceRow({ ...workspace, role: "owner", memberCount: 1, notebookCount: 0 }),
    201,
  );
});

// Workspace archive v1 is deliberately bounded, and never restores into an
// existing workspace. This is not the instance backup API.
function workspaceBackupError(c: any, error: unknown) {
  const code = String((error as { code?: string }).code || "");
  if (!code.startsWith("WORKSPACE_BACKUP_")) return c.json({ code:"WORKSPACE_BACKUP_FAILED" }, 409);
  return c.json({ code }, code==="WORKSPACE_BACKUP_FORBIDDEN"?403:code==="WORKSPACE_BACKUP_TOO_LARGE"?413:409);
}
app.get("/:id/backup", (c) => {
  const actor=c.req.header("X-User-Id")||"";
  if(!actor || c.req.header("X-Auth-Mode")==="api-token" || getUserWorkspaceRole(c.req.param("id"),actor)!=="owner") return c.json({code:"WORKSPACE_BACKUP_FORBIDDEN"},403);
  try {
    const backup=exportWorkspaceBackup(getDb(),c.req.param("id"),actor);
    c.header("Cache-Control","no-store");
    return c.json(backup);
  } catch(e){return workspaceBackupError(c,e);}
});
app.post("/backup/preview", bodyLimit({maxSize:MAX_WORKSPACE_BACKUP_BYTES}), async (c)=>{
  const actor=c.req.header("X-User-Id")||"";
  if(!actor || c.req.header("X-Auth-Mode")==="api-token") return c.json({code:"WORKSPACE_BACKUP_FORBIDDEN"},403);
  try {
    const result=previewWorkspaceBackup(getDb(),await c.req.json(),actor);
    c.header("Cache-Control","no-store");
    return c.json(result);
  }catch(e){return workspaceBackupError(c,e);}
});
app.post("/backup/restore", bodyLimit({maxSize:MAX_WORKSPACE_BACKUP_BYTES}), async (c)=>{
  const actor=c.req.header("X-User-Id")||"";
  if(!actor || c.req.header("X-Auth-Mode")==="api-token") return c.json({code:"WORKSPACE_BACKUP_FORBIDDEN"},403);
  try {
    const body=await c.req.json();
    const result=restoreWorkspaceBackup(getDb(),body.backup,actor,body.confirmation);
    return c.json(result,201);
  }catch(e){return workspaceBackupError(c,e);}
});

// 查看工作区详情
app.get("/:id", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  // 系统管理员可访问任意工作区（视同 owner）
  const sysAdmin = isSystemAdmin(userId);
  const role = sysAdmin ? "owner" : getUserWorkspaceRole(id, userId);
  if (!role) return c.json({ error: "无权访问该工作区" }, 403);

  const ws = db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as Record<string, any> | undefined;
  if (!ws) return c.json({ error: "工作区不存在" }, 404);

  const memberCount = workspaceMembersRepository.countByWorkspace(id);
  const notebookCount = (
    db.prepare("SELECT COUNT(*) as c FROM notebooks WHERE workspaceId = ?").get(id) as {
      c: number;
    }
  ).c;

  return c.json(normalizeWorkspaceRow({ ...ws, role, memberCount, notebookCount }));
});

// 更新工作区（仅 owner/admin）
app.put("/:id", requireWorkspaceRole("admin"), async (c) => {
  const db = getDb();
  const id = c.req.param("id");
  const body = await c.req.json();

  const fields: string[] = [];
  const params: any[] = [];
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return c.json({ error: "工作区名称不能为空" }, 400);
    }
    fields.push("name = ?");
    params.push(body.name.trim());
  }
  if (body.description !== undefined) {
    if (typeof body.description !== "string") {
      return c.json({ error: "工作区描述格式无效" }, 400);
    }
    fields.push("description = ?");
    params.push(body.description);
  }
  if (body.icon !== undefined) {
    const normalizedIcon = normalizeWorkspaceIcon(body.icon);
    if (!normalizedIcon.ok) {
      return c.json({ error: normalizedIcon.error, code: "INVALID_WORKSPACE_ICON" }, 400);
    }
    fields.push("icon = ?");
    params.push(normalizedIcon.icon);
  }
  if (fields.length === 0) return c.json({ error: "无可更新字段" }, 400);

  fields.push("updatedAt = datetime('now')");
  params.push(id);

  db.prepare(`UPDATE workspaces SET ${fields.join(", ")} WHERE id = ?`).run(...params);
  const row = db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as Record<string, any> | undefined;
  if (!row) return c.json({ error: "工作区不存在" }, 404);
  const ws = normalizeWorkspaceRow(row);
  broadcastWorkspaceProfileUpdated(id, ws);
  return c.json(ws);
});

// 删除影响预览：只返回资源类型/数量，不返回正文、路径或成员隐私信息。
app.get("/:id/deletion-preview", requireWorkspaceRole("owner"), (c) => {
  const preview = workspaceDeletionPreview(getDb(), c.req.param("id"), c.req.header("X-User-Id") || "");
  if (!preview) return c.json({ error: "工作区不存在", code: "NOT_FOUND" }, 404);
  c.header("Cache-Control", "no-store");
  return c.json(preview);
});

// 归档/恢复只改变组织标记，不撤销成员权限、不冻结编辑、不删除同步队列。
app.post("/:id/archive", requireWorkspaceRole("owner"), (c) => {
  const db = getDb();
  const id = c.req.param("id");
  if (isWorkspaceSyncReplica(db, id)) return c.json({ error: "请在线登录同步服务端归档工作区", code: "WORKSPACE_DELETE_REQUIRES_SERVER" }, 409);
  const result = db.prepare("UPDATE workspaces SET archivedAt=COALESCE(archivedAt,datetime('now')) WHERE id=?").run(id);
  if (!result.changes) return c.json({ error: "工作区不存在", code: "NOT_FOUND" }, 404);
  const ws = normalizeWorkspaceRow(db.prepare("SELECT * FROM workspaces WHERE id=?").get(id) as Record<string, any>);
  broadcastWorkspaceProfileUpdated(id, ws);
  return c.json(ws);
});

app.post("/:id/restore", requireWorkspaceRole("owner"), (c) => {
  const db = getDb();
  const id = c.req.param("id");
  if (isWorkspaceSyncReplica(db, id)) return c.json({ error: "请在线登录同步服务端恢复工作区", code: "WORKSPACE_DELETE_REQUIRES_SERVER" }, 409);
  const result = db.prepare("UPDATE workspaces SET archivedAt=NULL WHERE id=?").run(id);
  if (!result.changes) return c.json({ error: "工作区不存在", code: "NOT_FOUND" }, 404);
  const ws = normalizeWorkspaceRow(db.prepare("SELECT * FROM workspaces WHERE id=?").get(id) as Record<string, any>);
  broadcastWorkspaceProfileUpdated(id, ws);
  return c.json(ws);
});

// 删除工作区（仅 owner），不可恢复的删除必须显式确认最新影响预览。
app.delete("/:id", requireWorkspaceRole("owner"), async (c) => {
  const db = getDb();
  const actorUserId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  // A local Sync V2 workspace is only a replica. Its synthetic owner is not
  // the authoritative owner; deleting it locally emits false personal writes
  // and remote workspace deletes. Use the server/Web UI for this operation.
  if (isWorkspaceSyncReplica(db, id)) {
    return c.json({ error: "该工作区由同步服务器管理，请在线登录服务端删除工作区。本机数据及待同步修改已保留。", code: "WORKSPACE_DELETE_REQUIRES_SERVER" }, 409);
  }
  // CASCADE 会连带删除 workspace_members / workspace_invites
  // 但 notebooks 和 notes 的 workspaceId 会悬空 → 需要清理：回退到所有者的个人空间
  const ws = db.prepare("SELECT ownerId, name FROM workspaces WHERE id = ?").get(id) as
    | { ownerId: string; name: string }
    | undefined;
  if (!ws) return c.json({ error: "工作区不存在" }, 404);

  const confirmation = await c.req.json().catch(() => null);
  const memberIds = (workspaceMembersRepository.listByWorkspaceWithUser(id) as Array<{ userId?: string }>)
    .map((m) => m.userId)
    .filter((uid): uid is string => Boolean(uid) && uid !== actorUserId);

  const tx = db.transaction(() => {
    // Recheck after acquiring the writer lock; a stale count or changed scope
    // must never execute the previously confirmed destructive operation.
    if (!isOwnerOrSystemAdmin(id, actorUserId)) return { error: "FORBIDDEN", preview: null };
    const preview = workspaceDeletionPreview(db, id, actorUserId);
    if (!preview || !preview.canDelete) return { error: "WORKSPACE_DELETE_BLOCKED", preview };
    if (confirmation?.token !== preview.token || confirmation?.confirmName !== preview.workspaceName) {
      return { error: "WORKSPACE_DELETE_CONFIRM_REQUIRED", preview };
    }
    // 把所有工作区笔记本和笔记归属权转给 owner 的个人空间
    transferWorkspaceDerivedIndexes(db, id, preview.ownerId);
    transferWorkspaceNotesToOwner(db, id, preview.ownerId);
    transferWorkspaceNovelProjectsToOwner(db, id, preview.ownerId);
    // Fail closed if the transfer unexpectedly left durable workspace resources
    // behind. The whole transaction, including staged transfers, is rolled back.
    const remaining = workspaceDeletionPreview(db, id, actorUserId)?.resources.filter(row =>
      row.count > 0 && (row.disposition === "transfer" || row.disposition === "blocked")) ?? [];
    if (remaining.length) throw new WorkspaceHierarchyTransferError("仍有工作区数据未完成安全迁移；迁移已回滚，工作区及数据已保留。");
    db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
    return { error: null };
  });
  try {
    const outcome = tx.immediate();
    if (outcome.error === "FORBIDDEN") return c.json({ error: "权限不足", code: "FORBIDDEN" }, 403);
    if (outcome.error) {
      const message = outcome.error === "WORKSPACE_DELETE_BLOCKED"
        ? "该工作区仍有未能安全迁移的数据，请先归档或核对备份；数据未删除。"
        : "请先获取最新删除预览并输入工作区名称确认；数据未删除。";
      return c.json({ error: message, code: outcome.error, preview: outcome.preview }, 409);
    }
  }
  catch (error) {
    if (error instanceof WorkspaceHierarchyTransferError) return c.json({ error: error.message, code: error.code }, 409);
    throw error;
  }

  broadcastWorkspaceMembershipChanged(memberIds, {
    workspaceId: id,
    workspaceName: ws.name,
    action: "deleted",
  });

  return c.json({ success: true });
});

// 转让工作区所有权（仅 owner / 系统管理员）
app.post("/:id/transfer-owner", requireWorkspaceRole("owner"), async (c) => {
  const db = getDb();
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as { targetUserId?: string };
  const targetUserId = typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
  if (!targetUserId) {
    return c.json({ error: "请选择接收所有权的成员" }, 400);
  }

  const ws = db.prepare("SELECT id, name, ownerId FROM workspaces WHERE id = ?").get(id) as
    | { id: string; name: string; ownerId: string }
    | undefined;
  if (!ws) return c.json({ error: "工作区不存在" }, 404);
  if (targetUserId === ws.ownerId) {
    return c.json({ error: "目标成员已经是工作区所有者" }, 400);
  }

  const target = workspaceMembersRepository.getRole(id, targetUserId);
  if (!target) return c.json({ error: "目标用户不是该工作区成员" }, 404);

  const tx = db.transaction(() => {
    db.prepare("UPDATE workspaces SET ownerId = ?, updatedAt = datetime('now') WHERE id = ?")
      .run(targetUserId, id);
    workspaceMembersRepository.updateRole(id, targetUserId, "owner");
    if (workspaceMembersRepository.getRole(id, ws.ownerId)) {
      workspaceMembersRepository.updateRole(id, ws.ownerId, "admin");
    }
    recordWorkspaceOperation(db, { workspaceId: id, actorId: c.req.header("X-User-Id") || "", action: "owner_transferred", targetUserId, beforeRole: target.role, afterRole: "owner" });
  });
  tx();

  const updatedRow = db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as Record<string, any> | undefined;
  if (updatedRow) {
    broadcastWorkspaceProfileUpdated(id, normalizeWorkspaceRow(updatedRow));
  }
  broadcastWorkspaceMembershipChanged([ws.ownerId, targetUserId], {
    workspaceId: id,
    workspaceName: ws.name,
    action: "owner_transferred",
  });

  return c.json({ success: true, ownerId: targetUserId });
});

// ===================== 成员管理 =====================

app.get("/:id/members", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  // 系统管理员视同 owner，允许查看任意工作区成员列表
  const role = isSystemAdmin(userId) ? "owner" : getUserWorkspaceRole(id, userId);
  if (!role) return c.json({ error: "无权访问该工作区" }, 403);

  const members = workspaceMembersRepository.listByWorkspaceWithUser(id);

  return c.json(members);
});

// 直接添加站内用户为成员（仅 owner/admin）
app.post("/:id/members", requireWorkspaceRole("admin"), async (c) => {
  const db = getDb();
  const actorUserId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    userId?: string;
    role?: WorkspaceRole;
  };
  const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
  const validRoles: WorkspaceRole[] = ["admin", "editor", "commenter", "viewer"];
  const targetRole: WorkspaceRole = body.role && validRoles.includes(body.role) ? body.role : "editor";

  if (!targetUserId) return c.json({ error: "请选择要添加的用户" }, 400);
  if (targetRole === "admin" && !isOwnerOrSystemAdmin(id, actorUserId)) {
    return c.json({ error: "仅工作区所有者可添加管理员" }, 403);
  }

  const ws = db.prepare("SELECT id, name FROM workspaces WHERE id = ?").get(id) as { id: string; name: string } | undefined;
  if (!ws) return c.json({ error: "工作区不存在" }, 404);

  const user = db.prepare("SELECT id, username, isDisabled FROM users WHERE id = ?").get(targetUserId) as
    | { id: string; username: string; isDisabled: number }
    | undefined;
  if (!user || user.isDisabled) {
    return c.json({ error: "目标用户不存在或已停用" }, 404);
  }

  if (workspaceMembersRepository.getRole(id, targetUserId)) {
    return c.json({ error: "该用户已是工作区成员" }, 409);
  }

  db.transaction(() => {
    workspaceMembersRepository.create(id, targetUserId, targetRole);
    recordWorkspaceOperation(db, { workspaceId: id, actorId: actorUserId, action: "member_added", targetUserId, afterRole: targetRole });
  })();
  broadcastWorkspaceMembershipChanged([targetUserId], {
    workspaceId: id,
    workspaceName: ws.name,
    action: "added",
    role: targetRole,
  });

  return c.json({ success: true, userId: targetUserId, role: targetRole }, 201);
});

// 修改成员角色（仅 owner/admin；普通 admin 不可操作同级 admin 或提权为 admin）
app.put("/:id/members/:userId", requireWorkspaceRole("admin"), async (c) => {
  const db = getDb();
  const actorUserId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const targetUserId = c.req.param("userId");
  const body = await c.req.json();
  const { role } = body as { role: WorkspaceRole };

  const validRoles: WorkspaceRole[] = ["admin", "editor", "commenter", "viewer"];
  if (!validRoles.includes(role)) {
    return c.json({ error: "无效的角色" }, 400);
  }
  if (targetUserId === actorUserId) {
    return c.json({ error: "不能修改自己的角色" }, 400);
  }

  // 不能修改 owner 的角色
  const target = workspaceMembersRepository.getRole(id, targetUserId);
  if (!target) return c.json({ error: "成员不存在" }, 404);
  if (target.role === "owner") {
    return c.json({ error: "不能修改 owner 的角色" }, 400);
  }
  const canManageAdmins = isOwnerOrSystemAdmin(id, actorUserId);
  if (!canManageAdmins && (target.role === "admin" || role === "admin")) {
    return c.json({ error: "仅工作区所有者可调整管理员角色" }, 403);
  }

  if (target.role === role) return c.json({ success: true });
  db.transaction(() => {
    workspaceMembersRepository.updateRole(id, targetUserId, role);
    recordWorkspaceOperation(db, { workspaceId: id, actorId: actorUserId, action: "member_role_changed", targetUserId, beforeRole: target.role, afterRole: role });
  })();
  const ws = db.prepare("SELECT name FROM workspaces WHERE id = ?").get(id) as { name?: string } | undefined;
  broadcastWorkspaceMembershipChanged([targetUserId], {
    workspaceId: id,
    workspaceName: ws?.name,
    action: "role_updated",
    role,
  });

  return c.json({ success: true });
});

// 移除成员（仅 owner/admin；普通 admin 不可移除同级 admin）
app.delete("/:id/members/:userId", requireWorkspaceRole("admin"), (c) => {
  const db = getDb();
  const actorUserId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const targetUserId = c.req.param("userId");

  if (targetUserId === actorUserId) {
    return c.json({ error: "不能移除自己，请使用退出工作区" }, 400);
  }

  const target = workspaceMembersRepository.getRole(id, targetUserId);
  if (!target) return c.json({ error: "成员不存在" }, 404);
  if (target.role === "owner") {
    return c.json({ error: "不能移除 owner" }, 400);
  }
  if (target.role === "admin" && !isOwnerOrSystemAdmin(id, actorUserId)) {
    return c.json({ error: "仅工作区所有者可移除管理员" }, 403);
  }

  const ws = db.prepare("SELECT name FROM workspaces WHERE id = ?").get(id) as { name?: string } | undefined;
  const tx = db.transaction(() => {
    workspaceMembersRepository.delete(id, targetUserId);
    // 同步清理 note_acl
    noteAclRepository.deleteByUserAndWorkspace(targetUserId, id);
    recordWorkspaceOperation(db, { workspaceId: id, actorId: actorUserId, action: "member_removed", targetUserId, beforeRole: target.role });
  });
  tx();

  broadcastWorkspaceMembershipChanged([targetUserId], {
    workspaceId: id,
    workspaceName: ws?.name,
    action: "removed",
  });

  return c.json({ success: true });
});

// 主动退出
app.post("/:id/leave", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  const row = workspaceMembersRepository.getRole(id, userId);
  if (!row) return c.json({ error: "您不是该工作区成员" }, 404);
  if (row.role === "owner") {
    return c.json({ error: "owner 不能退出工作区，请先转让或删除工作区" }, 400);
  }

  const db = getDb();
  db.transaction(() => {
    workspaceMembersRepository.delete(id, userId);
    recordWorkspaceOperation(db, { workspaceId: id, actorId: userId, action: "member_left", targetUserId: userId, beforeRole: row.role });
  })();
  broadcastWorkspaceMembershipChanged([userId], { workspaceId: id, action: "removed" });
  return c.json({ success: true });
});

// ===================== 邀请码 =====================

app.post("/:id/invites", requireWorkspaceRole("admin"), async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const body = await c.req.json();
  const { role, maxUses, expiresAt } = body as {
    role?: WorkspaceRole;
    maxUses?: number;
    expiresAt?: string;
  };

  const validRoles: WorkspaceRole[] = ["admin", "editor", "commenter", "viewer"];
  const inviteRole = role && validRoles.includes(role) ? role : "editor";
  if (inviteRole === "admin" && !isOwnerOrSystemAdmin(id, userId)) {
    return c.json({ error: "仅工作区所有者可创建管理员邀请码" }, 403);
  }

  const inviteId = uuid();
  const code = generateInviteCode();

  workspaceInvitesRepository.create({
    id: inviteId,
    workspaceId: id,
    code,
    role: inviteRole,
    maxUses: maxUses ?? 10,
    expiresAt: expiresAt || null,
    createdBy: userId,
  });

  const invite = workspaceInvitesRepository.getById(inviteId);
  return c.json(invite, 201);
});

app.get("/:id/invites", requireWorkspaceRole("admin"), (c) => {
  const id = c.req.param("id");
  const invites = workspaceInvitesRepository.listByWorkspace(id);
  return c.json(invites);
});

app.delete("/:id/invites/:inviteId", requireWorkspaceRole("admin"), (c) => {
  const id = c.req.param("id");
  const inviteId = c.req.param("inviteId");
  workspaceInvitesRepository.delete(inviteId, id);
  return c.json({ success: true });
});

// 使用邀请码加入（独立端点，不需要 workspaceId 参数）
app.post("/join", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json();
  const { code } = body as { code: string };

  if (!code || !code.trim()) return c.json({ error: "邀请码不能为空" }, 400);

  const invite = workspaceInvitesRepository.getByCode(code.trim());

  if (!invite) return c.json({ error: "邀请码无效" }, 404);

  if (invite.expiresAt && new Date(invite.expiresAt).getTime() < Date.now()) {
    return c.json({ error: "邀请码已过期" }, 400);
  }
  if (invite.maxUses && invite.useCount >= invite.maxUses) {
    return c.json({ error: "邀请码使用次数已用尽" }, 400);
  }

  // 检查是否已是成员
  const existing = workspaceMembersRepository.getRole(invite.workspaceId, userId);
  if (existing) {
    return c.json({
      success: true,
      workspaceId: invite.workspaceId,
      alreadyMember: true,
    });
  }

  const tx = db.transaction(() => {
    workspaceMembersRepository.create(invite.workspaceId, userId, invite.role);
    workspaceInvitesRepository.incrementUseCount(invite.id);
    recordWorkspaceOperation(db, { workspaceId: invite.workspaceId, actorId: userId, action: "member_joined", targetUserId: userId, afterRole: invite.role });
  });
  tx();

  const ws = db.prepare("SELECT * FROM workspaces WHERE id = ?").get(invite.workspaceId) as Record<string, any>;
  return c.json({ success: true, workspace: normalizeWorkspaceRow(ws), role: invite.role });
});

// ===================== 功能开关（Phase 1）=====================
//
// GET  /api/workspaces/:id/features  - 任何成员可读（侧边栏渲染需要）
// PUT  /api/workspaces/:id/features  - 仅 owner 可写（owner 决定启用哪些模块）
//
// 存储格式：workspaces.enabledFeatures 是 TEXT（JSON 字符串或空串）。
// 空串视为"未配置 = 全开"，这样老工作区无需数据迁移就能正常用。
// 白名单校验：只接受已知的 feature 键，防止前端乱写污染 DB。

const FEATURE_KEYS: WorkspaceFeature[] = [
  "notes",
  "diaries",
  "tasks",
  "mindmaps",
  "files",
  "favorites",
];

app.get("/:id/features", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  // 任何成员都可以读（侧边栏需要据此决定显隐）；系统管理员旁路
  const role = isSystemAdmin(userId) ? "owner" : getUserWorkspaceRole(id, userId);
  if (!role) return c.json({ error: "无权访问该工作区" }, 403);

  const features = resolveWorkspaceFeatures(id);

  // 统一回填默认值 true，前端拿到的永远是完整形态，省得各处再做 undefined=true 的容错
  const normalized: Record<WorkspaceFeature, boolean> = {} as any;
  for (const k of FEATURE_KEYS) {
    normalized[k] = features[k] !== false;
  }
  return c.json(normalized);
});

app.put("/:id/features", requireWorkspaceRole("owner"), async (c) => {
  const db = getDb();
  const id = c.req.param("id");
  const body = (await c.req.json()) as Partial<Record<string, unknown>>;

  // 白名单 + 类型过滤：只接受 boolean 值的已知键
  const sanitized: EnabledFeaturesConfig = {};
  for (const k of FEATURE_KEYS) {
    const v = body?.[k];
    if (typeof v === "boolean") sanitized[k] = v;
  }

  // 与老配置合并：允许 PATCH 语义（只传 {tasks:false} 就只改 tasks）
  const current = resolveWorkspaceFeatures(id);
  const merged: EnabledFeaturesConfig = { ...current, ...sanitized };

  db.prepare(
    "UPDATE workspaces SET enabledFeatures = ?, updatedAt = datetime('now') WHERE id = ?",
  ).run(JSON.stringify(merged), id);

  // 返回归一化后的完整形态，便于前端直接替换缓存
  const normalized: Record<WorkspaceFeature, boolean> = {} as any;
  for (const k of FEATURE_KEYS) {
    normalized[k] = merged[k] !== false;
  }
  return c.json(normalized);
});

// ===================== 工作区用户组（P2 部门/团队分组） =====================

app.get("/:id/groups", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const role = isSystemAdmin(userId) ? "owner" : getUserWorkspaceRole(id, userId);
  if (!role) return c.json({ error: "无权访问该工作区" }, 403);

  const groups = db
    .prepare(
      `SELECT id, workspaceId, name, description, createdBy, createdAt, updatedAt
       FROM workspace_groups WHERE workspaceId = ? ORDER BY name ASC`,
    )
    .all(id) as Array<Record<string, any>>;

  const memberRows = db
    .prepare(
      `SELECT gm.groupId, gm.userId, gm.addedAt, u.username, u.displayName, u.email
       FROM workspace_group_members gm
       JOIN workspace_groups g ON g.id = gm.groupId
       JOIN workspace_members wm ON wm.workspaceId = g.workspaceId AND wm.userId = gm.userId
       JOIN users u ON u.id = gm.userId
       WHERE g.workspaceId = ? AND u.isDisabled = 0
       ORDER BY u.username ASC`,
    )
    .all(id) as Array<{
      groupId: string;
      userId: string;
      addedAt: string;
      username: string;
      displayName: string | null;
      email: string | null;
    }>;

  const byGroup = new Map<string, typeof memberRows>();
  for (const row of memberRows) {
    const list = byGroup.get(row.groupId) || [];
    list.push(row);
    byGroup.set(row.groupId, list);
  }

  return c.json(
    groups.map((g) => {
      const members = byGroup.get(g.id) || [];
      return { ...g, memberCount: members.length, members };
    }),
  );
});

app.post("/:id/groups", requireWorkspaceRole("admin"), async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  if (isWorkspaceGroupReplica(db, id)) {
    return c.json({ error: "团队用户组由同步服务器管理，请在线登录服务端操作。", code: "WORKSPACE_GROUP_REQUIRES_SERVER" }, 409);
  }
  const body = (await c.req.json().catch(() => ({}))) as { name?: string; description?: string };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim().slice(0, 200) : "";
  if (!name || name.length > 60) {
    return c.json({ error: "用户组名称不能为空且不超过 60 字" }, 400);
  }

  const groupId = uuid();
  try {
    db.transaction(() => {
    db.prepare(
      `INSERT INTO workspace_groups (id, workspaceId, name, description, createdBy)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(groupId, id, name, description, userId);
    recordWorkspaceOperation(db, { workspaceId: id, actorId: userId, action: "group_created", groupId, groupName: name });
    })();
  } catch (err: any) {
    if (String(err?.code || "").includes("UNIQUE") || String(err?.message || "").includes("UNIQUE")) {
      return c.json({ error: "工作区内已存在同名用户组" }, 409);
    }
    throw err;
  }

  const created = db.prepare("SELECT * FROM workspace_groups WHERE id = ?").get(groupId) as Record<string, any>;
  return c.json({ ...created, memberCount: 0, members: [] }, 201);
});

app.put("/:id/groups/:groupId", requireWorkspaceRole("admin"), async (c) => {
  const db = getDb();
  const id = c.req.param("id");
  if (isWorkspaceGroupReplica(db, id)) {
    return c.json({ error: "团队用户组由同步服务器管理，请在线登录服务端操作。", code: "WORKSPACE_GROUP_REQUIRES_SERVER" }, 409);
  }
  const groupId = c.req.param("groupId");
  const existing = db
    .prepare("SELECT * FROM workspace_groups WHERE id = ? AND workspaceId = ?")
    .get(groupId, id) as Record<string, any> | undefined;
  if (!existing) return c.json({ error: "用户组不存在" }, 404);

  const body = (await c.req.json().catch(() => ({}))) as { name?: string; description?: string };
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  const description = body.description !== undefined ? String(body.description).trim().slice(0, 200) : existing.description;
  if (!name || name.length > 60) {
    return c.json({ error: "用户组名称不能为空且不超过 60 字" }, 400);
  }

  try {
    if (existing.name === name && existing.description === description) return c.json(existing);
    db.transaction(() => {
    db.prepare(
      `UPDATE workspace_groups SET name = ?, description = ?, updatedAt = datetime('now')
       WHERE id = ? AND workspaceId = ?`,
    ).run(name, description, groupId, id);
    recordWorkspaceOperation(db, { workspaceId: id, actorId: c.req.header("X-User-Id") || "", action: "group_updated", groupId, groupName: name });
    })();
  } catch (err: any) {
    if (String(err?.code || "").includes("UNIQUE") || String(err?.message || "").includes("UNIQUE")) {
      return c.json({ error: "工作区内已存在同名用户组" }, 409);
    }
    throw err;
  }
  return c.json(db.prepare("SELECT * FROM workspace_groups WHERE id = ?").get(groupId));
});

app.delete("/:id/groups/:groupId", requireWorkspaceRole("admin"), (c) => {
  const db = getDb();
  const id = c.req.param("id");
  if (isWorkspaceGroupReplica(db, id)) {
    return c.json({ error: "团队用户组由同步服务器管理，请在线登录服务端操作。", code: "WORKSPACE_GROUP_REQUIRES_SERVER" }, 409);
  }
  const groupId = c.req.param("groupId");
  const result = db.transaction(() => {
    ensureKnowledgeAccessPolicyTable(db);
    // Retain restricted boundaries for former group grants; never reopen the folder implicitly.
    db.prepare(`UPDATE knowledge_tree_access_policies SET isExplicit=1,updatedAt=datetime('now')
      WHERE accessMode='restricted' AND nodeId IN (
        SELECT a.nodeId FROM knowledge_tree_group_acl a JOIN workspace_groups g ON g.id=a.groupId
        WHERE a.groupId=? AND g.workspaceId=?
      )`).run(groupId, id);
    const group = db.prepare("SELECT name FROM workspace_groups WHERE id=? AND workspaceId=?").get(groupId, id) as { name: string } | undefined;
    const result = db.prepare("DELETE FROM workspace_groups WHERE id = ? AND workspaceId = ?").run(groupId, id);
    if (result.changes && group) recordWorkspaceOperation(db, { workspaceId: id, actorId: c.req.header("X-User-Id") || "", action: "group_deleted", groupId, groupName: group.name });
    return result;
  })();
  if (result.changes === 0) return c.json({ error: "用户组不存在" }, 404);
  notifyWorkspaceGroupAclChanged(db, id);
  return c.json({ success: true });
});

app.post("/:id/groups/:groupId/members", requireWorkspaceRole("admin"), async (c) => {
  const db = getDb();
  const id = c.req.param("id");
  if (isWorkspaceGroupReplica(db, id)) {
    return c.json({ error: "团队用户组由同步服务器管理，请在线登录服务端操作。", code: "WORKSPACE_GROUP_REQUIRES_SERVER" }, 409);
  }
  const groupId = c.req.param("groupId");
  const group = db.prepare("SELECT id,name FROM workspace_groups WHERE id = ? AND workspaceId = ?").get(groupId, id) as {id: string; name: string} | undefined;
  if (!group) return c.json({ error: "用户组不存在" }, 404);

  const body = (await c.req.json().catch(() => ({}))) as { userId?: string };
  const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
  if (!targetUserId) return c.json({ error: "请选择成员" }, 400);
  if (!workspaceMembersRepository.getRole(id, targetUserId)) {
    return c.json({ error: "只能将当前工作区成员加入用户组" }, 400);
  }

  const added = db.transaction(() => {
    const result = db.prepare("INSERT OR IGNORE INTO workspace_group_members (groupId, userId) VALUES (?, ?)").run(groupId, targetUserId);
    if (result.changes) recordWorkspaceOperation(db, { workspaceId: id, actorId: c.req.header("X-User-Id") || "", action: "group_member_added", targetUserId, groupId, groupName: group.name });
    return result;
  })();
  if (added.changes) notifyWorkspaceGroupAclChanged(db, id);
  return c.json({ success: true }, 201);
});

app.delete("/:id/groups/:groupId/members/:userId", requireWorkspaceRole("admin"), (c) => {
  const db = getDb();
  const id = c.req.param("id");
  if (isWorkspaceGroupReplica(db, id)) {
    return c.json({ error: "团队用户组由同步服务器管理，请在线登录服务端操作。", code: "WORKSPACE_GROUP_REQUIRES_SERVER" }, 409);
  }
  const groupId = c.req.param("groupId");
  const targetUserId = c.req.param("userId");
  const group = db.prepare("SELECT id,name FROM workspace_groups WHERE id = ? AND workspaceId = ?").get(groupId, id) as {id: string; name: string} | undefined;
  if (!group) return c.json({ error: "用户组不存在" }, 404);
  const removed = db.transaction(() => {
    const result = db.prepare("DELETE FROM workspace_group_members WHERE groupId = ? AND userId = ?").run(groupId, targetUserId);
    if (result.changes) recordWorkspaceOperation(db, { workspaceId: id, actorId: c.req.header("X-User-Id") || "", action: "group_member_removed", targetUserId, groupId, groupName: group.name });
    return result;
  })();
  if (removed.changes) notifyWorkspaceGroupAclChanged(db, id);
  return c.json({ success: true });
});

// ===================== 工作区动态流与空间级审计（P2） =====================

app.get("/:id/activity", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const role = isSystemAdmin(userId) ? "owner" : getUserWorkspaceRole(id, userId);
  if (!role) return c.json({ error: "无权访问该工作区" }, 403);

  const exporting = c.req.query("export") === "csv";
  const membershipRole = getUserWorkspaceRole(id, userId);
  const auditReplica = isWorkspaceSyncReplica(db, id);
  if (exporting && auditReplica) {
    return c.json({ error: "请在线登录同步服务端导出审计记录", code: "WORKSPACE_AUDIT_REQUIRES_SERVER" }, 409);
  }
  if (exporting && membershipRole !== "owner" && membershipRole !== "admin") {
    return c.json({ error: "仅工作区所有者或管理员可以导出", code: "WORKSPACE_AUDIT_FORBIDDEN" }, 403);
  }
  const category = (c.req.query("category") || "all") as WorkspaceActivityCategory;
  if (!["all", "docs", "issues", "members", "permissions"].includes(category)) {
    return c.json({ error: "动态分类无效" }, 400);
  }
  const canViewPermissions = role === "owner" || role === "admin";
  if (category === "permissions" && !canViewPermissions) {
    return c.json({ error: "仅管理员可查看权限审计记录" }, 403);
  }
  const rawLimit = Number.parseInt(c.req.query("limit") || "30", 10);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 30;
  const rawOffset = Number(c.req.query("offset") || "0");
  if (!Number.isSafeInteger(rawOffset) || rawOffset < 0 || rawOffset > 10000) {
    return c.json({ error: "分页偏移超出有效范围" }, 400);
  }
  const actorId = c.req.query("actorId")?.trim() || undefined;
  const since = c.req.query("since") || undefined;
  const until = c.req.query("until") || undefined;
  const validDate = (value: string | undefined) => !value || (
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value)
    && Number.isFinite(Date.parse(value))
  );
  if (!validDate(since) || !validDate(until)
    || (since && until && Date.parse(since) >= Date.parse(until))
    || (actorId && actorId.length > 200)) {
    return c.json({ error: "动态筛选条件无效" }, 400);
  }
  const data = listWorkspaceActivity({
    db, workspaceId: id, userId, category, canViewPermissions,
    limit: exporting ? 5000 : limit, offset: exporting ? 0 : rawOffset,
    actorId, since, until, unlockTokens: c.req.header("X-Folder-Unlock-Tokens"),
  });
  if (exporting) {
    // Never silently truncate an export: require narrowed dates/filter if it exceeds the bound.
    if (data.hasMore) return c.json({ error: "导出记录超过 5000 条，请缩小筛选范围", code: "WORKSPACE_AUDIT_EXPORT_LIMIT" }, 400);
    c.header("Cache-Control", "no-store");
    return c.json({ csv: workspaceActivityCsv(data.items), count: data.items.length });
  }
  return c.json({ ...data, canExport: !auditReplica && (membershipRole === "owner" || membershipRole === "admin") });
});

export default app;
