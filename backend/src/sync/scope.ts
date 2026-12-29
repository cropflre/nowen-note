import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

import { resolveWorkspaceFeatures, type EnabledFeaturesConfig, type WorkspaceRole } from "../middleware/acl";
import {
  hasKnowledgeCapability,
  resolveResourceKnowledgeAccess,
  resolveResourceKnowledgeAccessForTombstone,
} from "../services/knowledgeCapabilities";
import {
  isRootDocumentNotebookId,
  ROOT_DOCUMENT_NOTEBOOK_PREFIX,
} from "../services/knowledgeTreeRootDocuments.js";
import {
  SYNC_PERSONAL_SCOPE_KEY,
  SYNC_WORKSPACE_SCOPE_PREFIX,
} from "./constants";
import { SyncError } from "./errors";
import type { SyncEntityType, SyncOperation } from "./types";

export type SyncScopeAccessStatus = "read" | "write";

export interface SyncScopeDescriptor {
  integrity?: "personal-v1";
  assetOrganization?: string;
  noteDeletionLifecycle?: "trash-before-delete-v1";
  taskRecurrenceLifecycle?: "v1";
  /** 服务端支持说说附件通道；旧版服务端不下发，客户端保留待传。 */
  diaryAttachments?: "v1";
  taskAttachments?: "v1";
  scopeKey: string;
  workspaceId: string | null;
  workspaceName: string | null;
  role: WorkspaceRole | null;
  canWrite: boolean;
  accessFingerprint: string;
  /** 团队空间的功能开关；缺省视为全部开启（个人空间与旧版服务端不下发）。 */
  features?: EnabledFeaturesConfig;
}

interface WorkspaceRow {
  id: string;
  name: string;
  updatedAt: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function validateWorkspaceId(workspaceId: string): string {
  const normalizedId = workspaceId.trim();
  if (!normalizedId) throw new SyncError("INVALID_PAYLOAD", "工作区 ID 不能为空");
  if (normalizedId.length > 128) {
    throw new SyncError("INVALID_PAYLOAD", "工作区 ID 长度不能超过 128 个字符");
  }
  if (
    normalizedId.includes(SYNC_WORKSPACE_SCOPE_PREFIX)
    || /[\s\u0000-\u001f\u007f]/u.test(normalizedId)
  ) {
    throw new SyncError("INVALID_PAYLOAD", "工作区 ID 格式不合法");
  }
  return normalizedId;
}

export function workspaceScopeKey(workspaceId: string): string {
  const normalizedId = validateWorkspaceId(workspaceId);
  const scopeKey = `${SYNC_WORKSPACE_SCOPE_PREFIX}${normalizedId}`;
  if (scopeKey.length > 160) {
    throw new SyncError("INVALID_PAYLOAD", "同步作用域键长度不能超过 160 个字符");
  }
  return scopeKey;
}

export function parseSyncScopeKey(scopeKey: string | null | undefined): {
  scopeKey: string;
  workspaceId: string | null;
} {
  if (scopeKey === null || scopeKey === undefined) {
    return { scopeKey: SYNC_PERSONAL_SCOPE_KEY, workspaceId: null };
  }
  const normalizedKey = scopeKey.trim();
  if (!normalizedKey) throw new SyncError("INVALID_PAYLOAD", "同步作用域不能为空");
  if (normalizedKey === SYNC_PERSONAL_SCOPE_KEY) {
    return { scopeKey: SYNC_PERSONAL_SCOPE_KEY, workspaceId: null };
  }
  if (!normalizedKey.startsWith(SYNC_WORKSPACE_SCOPE_PREFIX)) {
    throw new SyncError("INVALID_PAYLOAD", "同步作用域格式不合法");
  }
  const workspaceId = validateWorkspaceId(
    normalizedKey.slice(SYNC_WORKSPACE_SCOPE_PREFIX.length),
  );
  return { scopeKey: workspaceScopeKey(workspaceId), workspaceId };
}

function canWriteWorkspaceScope(role: WorkspaceRole): boolean {
  return role === "owner" || role === "admin" || role === "editor";
}

export function isWorkspaceRole(role: unknown): role is WorkspaceRole {
  return role === "owner"
    || role === "admin"
    || role === "editor"
    || role === "commenter"
    || role === "viewer";
}

function tableExists(db: Database.Database, tableName: string): boolean {
  return Boolean(db.prepare(`
    SELECT 1
    FROM sqlite_master
    WHERE type = 'table' AND name = ?
  `).get(tableName));
}

function workspaceAccessFingerprint(db: Database.Database, workspaceId: string): string {
  const workspace = db.prepare(`
    SELECT id, name, updatedAt
    FROM workspaces
    WHERE id = ?
  `).get(workspaceId);
  const members = db.prepare(`
    SELECT workspaceId, userId, role, joinedAt
    FROM workspace_members
    WHERE workspaceId = ?
    ORDER BY userId, role, joinedAt
  `).all(workspaceId);
  const noteAcl = db.prepare(`
    SELECT a.noteId, a.userId, a.permission, a.grantedBy, a.createdAt
    FROM note_acl a
    JOIN notes n ON n.id = a.noteId
    WHERE n.workspaceId = ?
    ORDER BY a.noteId, a.userId, a.permission, a.grantedBy, a.createdAt
  `).all(workspaceId);
  const notebookMembers = db.prepare(`
    SELECT m.id, m.notebookId, m.userId, m.role, m.status,
           m.allowDownload, m.allowReshare, m.source, m.sourceId,
           m.invitedBy, m.createdAt, m.updatedAt
    FROM notebook_members m
    JOIN notebooks n ON n.id = m.notebookId
    WHERE n.workspaceId = ?
    ORDER BY m.notebookId, m.userId, m.id
  `).all(workspaceId);
  const hasKnowledgeTreeNodes = tableExists(db, "knowledge_tree_nodes");
  const knowledgeTreeNodes = hasKnowledgeTreeNodes
    ? db.prepare(`
        SELECT id, userId, workspaceId, scopeKey, parentId, nodeType,
               resourceType, resourceId, isDeleted, updatedAt
        FROM knowledge_tree_nodes
        WHERE workspaceId = ?
        ORDER BY id
      `).all(workspaceId)
    : [];
  const knowledgeTreeAcl = hasKnowledgeTreeNodes && tableExists(db, "knowledge_tree_acl")
    ? db.prepare(`
        SELECT a.nodeId, a.userId, a.rolePreset,
               a.canView, a.canComment, a.canCreate, a.canEdit, a.canDelete,
               a.canMove, a.canDownload, a.canReshare, a.canManageMembers,
               a.grantedBy, a.createdAt, a.updatedAt
        FROM knowledge_tree_acl a
        JOIN knowledge_tree_nodes n ON n.id = a.nodeId
        WHERE n.workspaceId = ?
        ORDER BY a.nodeId, a.userId
      `).all(workspaceId)
    : [];
  const knowledgeTreeAccessPolicies = hasKnowledgeTreeNodes
    && tableExists(db, "knowledge_tree_access_policies")
    ? db.prepare(`
        SELECT p.nodeId, p.accessMode, p.isExplicit, p.updatedBy,
               p.createdAt, p.updatedAt
        FROM knowledge_tree_access_policies p
        JOIN knowledge_tree_nodes n ON n.id = p.nodeId
        WHERE n.workspaceId = ?
        ORDER BY p.nodeId
      `).all(workspaceId)
    : [];
  const knowledgeTreeDenials = hasKnowledgeTreeNodes
    && tableExists(db, "knowledge_tree_denials")
    ? db.prepare(`
        SELECT d.nodeId, d.userId, d.deniedBy, d.createdAt, d.updatedAt
        FROM knowledge_tree_denials d
        JOIN knowledge_tree_nodes n ON n.id = d.nodeId
        WHERE n.workspaceId = ?
        ORDER BY d.nodeId, d.userId
      `).all(workspaceId)
    : [];

  const knowledgeTreeGroupAcl = hasKnowledgeTreeNodes && tableExists(db, "knowledge_tree_group_acl")
    ? db.prepare(`
        SELECT a.nodeId,a.groupId,a.rolePreset,a.grantedBy
        FROM knowledge_tree_group_acl a JOIN workspace_groups g ON g.id=a.groupId
        JOIN knowledge_tree_nodes n ON n.id=a.nodeId AND n.workspaceId=g.workspaceId
        WHERE g.workspaceId=? ORDER BY a.nodeId,a.groupId
      `).all(workspaceId) : [];
  const knowledgeTreeGroupMembers = knowledgeTreeGroupAcl.length ? db.prepare(`
    SELECT gm.groupId,gm.userId,u.isDisabled
    FROM workspace_group_members gm
    JOIN workspace_groups g ON g.id=gm.groupId
    JOIN workspace_members wm ON wm.workspaceId=g.workspaceId AND wm.userId=gm.userId
    JOIN users u ON u.id=gm.userId
    WHERE g.workspaceId=? AND EXISTS (SELECT 1 FROM knowledge_tree_group_acl a WHERE a.groupId=g.id)
    ORDER BY gm.groupId,gm.userId
  `).all(workspaceId) : [];

  return sha256(JSON.stringify({
    workspace,
    members,
    noteAcl,
    notebookMembers,
    knowledgeTreeNodes,
    knowledgeTreeAcl,
    knowledgeTreeAccessPolicies,
    knowledgeTreeDenials,
    ...(knowledgeTreeGroupAcl.length ? { knowledgeTreeGroupAcl, knowledgeTreeGroupMembers } : {}),
  }));
}

function descriptorForWorkspace(
  db: Database.Database,
  workspace: WorkspaceRow,
  role: WorkspaceRole,
): SyncScopeDescriptor {
  return {
    scopeKey: workspaceScopeKey(workspace.id),
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    role,
    canWrite: canWriteWorkspaceScope(role),
    accessFingerprint: workspaceAccessFingerprint(db, workspace.id),
    features: resolveWorkspaceFeatures(workspace.id, db),
  };
}

export function listAuthorizedScopes(
  db: Database.Database,
  userId: string,
): SyncScopeDescriptor[] {
  const personal: SyncScopeDescriptor = {
    scopeKey: SYNC_PERSONAL_SCOPE_KEY,
    workspaceId: null,
    workspaceName: null,
    role: null,
    canWrite: true,
    accessFingerprint: sha256(`personal:${userId}`),
  };
  const rows = db.prepare(`
    SELECT w.id, w.name, w.updatedAt, wm.role
    FROM workspace_members wm
    JOIN workspaces w ON w.id = wm.workspaceId
    WHERE wm.userId = ?
    ORDER BY w.id
  `).all(userId) as Array<WorkspaceRow & { role: unknown }>;
  return [
    personal,
    ...rows
      .filter((row): row is WorkspaceRow & { role: WorkspaceRole } => isWorkspaceRole(row.role))
      .map((row) => descriptorForWorkspace(db, row, row.role)),
  ];
}

export function resolveAuthorizedScope(
  db: Database.Database,
  userId: string,
  scopeKey: string | null | undefined,
  access: SyncScopeAccessStatus = "read",
): SyncScopeDescriptor {
  const parsed = parseSyncScopeKey(scopeKey);
  if (!parsed.workspaceId) {
    return {
      scopeKey: SYNC_PERSONAL_SCOPE_KEY,
      workspaceId: null,
      workspaceName: null,
      role: null,
      canWrite: true,
      accessFingerprint: sha256(`personal:${userId}`),
    };
  }

  const workspace = db.prepare(`
    SELECT id, name, updatedAt
    FROM workspaces
    WHERE id = ?
  `).get(parsed.workspaceId) as WorkspaceRow | undefined;
  const member = workspace
    ? db.prepare(`
        SELECT role
        FROM workspace_members
        WHERE workspaceId = ? AND userId = ?
      `).get(parsed.workspaceId, userId) as { role: unknown } | undefined
    : undefined;
  const role = isWorkspaceRole(member?.role) ? member.role : null;
  if (!workspace || !role) {
    throw new SyncError("ACCESS_REVOKED", "工作区不存在或访问权已撤销");
  }
  if (access === "write" && !canWriteWorkspaceScope(role)) {
    // Workspace 角色只是粗粒度 gate；mutation 仍必须逐实体调用现有权限解析，不能以此替代 ACL。
    throw new SyncError("SCOPE_FORBIDDEN", "当前角色不允许写入该工作区");
  }
  return descriptorForWorkspace(db, workspace, role);
}

/** 对 Workspace Push 做逐实体 ACL 校验；Scope 角色只是一层粗粒度 gate。 */
export function assertSyncMutationAccess(
  db: Database.Database,
  userId: string,
  descriptor: SyncScopeDescriptor,
  input: {
    entityType: SyncEntityType;
    entityId: string;
    operation: SyncOperation;
    payload?: Record<string, unknown>;
  },
): void {
  if (!descriptor.workspaceId) return;
  if (!descriptor.canWrite) {
    throw new SyncError("SCOPE_FORBIDDEN", "当前角色不允许写入该工作区");
  }
  const requireCapability = (
    resourceType: "note" | "notebook",
    resourceId: string,
    capability: "canCreate" | "canEdit" | "canDelete",
  ) => {
    const resolveAccess = resourceType === "note" && input.entityType === "note" && input.operation === "delete"
      ? resolveResourceKnowledgeAccessForTombstone : resolveResourceKnowledgeAccess;
    const access = resolveAccess(resourceType, resourceId, userId, db);
    if (!hasKnowledgeCapability(access, capability)) {
      throw new SyncError("SCOPE_FORBIDDEN", `缺少 ${capability} 权限`);
    }
  };
  const payload = input.payload || {};
  const workspaceRootContainerId = `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}workspace:${descriptor.workspaceId}`;
  if (input.entityType === "notebook") {
    if (isRootDocumentNotebookId(input.entityId)) {
      if (input.entityId !== workspaceRootContainerId || input.operation === "delete") {
        throw new SyncError("SCOPE_FORBIDDEN", "不允许越权修改或删除根文档容器");
      }
      return;
    }
    const existing = db.prepare("SELECT id FROM notebooks WHERE id = ? AND workspaceId = ?")
      .get(input.entityId, descriptor.workspaceId);
    if (existing) {
      requireCapability("notebook", input.entityId, input.operation === "delete" ? "canDelete" : "canEdit");
    } else if (typeof payload.parentId === "string" && payload.parentId) {
      requireCapability("notebook", payload.parentId, "canCreate");
    }
    return;
  }
  if (input.entityType === "note") {
    const existing = db.prepare("SELECT id FROM notes WHERE id = ? AND workspaceId = ?")
      .get(input.entityId, descriptor.workspaceId);
    if (existing) {
      requireCapability("note", input.entityId, input.operation === "delete" ? "canDelete" : "canEdit");
    } else if (typeof payload.notebookId === "string" && payload.notebookId) {
      if (isRootDocumentNotebookId(payload.notebookId)) {
        if (payload.notebookId !== workspaceRootContainerId) {
          throw new SyncError("SCOPE_FORBIDDEN", "不允许向其他空间的根文档容器写入笔记");
        }
      } else {
        requireCapability("notebook", payload.notebookId, "canCreate");
      }
    }
    return;
  }
  // 真正会被改到的笔记和载荷自称的笔记都要有编辑权，不能只信后者。
  let targetNoteId: string | null = null;
  if (input.entityType === "attachment") {
    const row = db.prepare("SELECT noteId FROM attachments WHERE id = ?").get(input.entityId) as
      | { noteId: string }
      | undefined;
    targetNoteId = row?.noteId ?? null;
  } else if (input.entityType === "note_tag") {
    const separator = input.entityId.lastIndexOf(":");
    targetNoteId = separator > 0 ? input.entityId.slice(0, separator) : input.entityId;
  } else if (input.entityType === "favorite") {
    targetNoteId = input.entityId.slice(input.entityId.lastIndexOf(":") + 1) || null;
  } else {
    return;
  }
  const claimedNoteId = typeof payload.noteId === "string" ? payload.noteId : null;
  for (const noteId of new Set([targetNoteId, claimedNoteId])) {
    if (noteId) requireCapability("note", noteId, "canEdit");
  }
}
