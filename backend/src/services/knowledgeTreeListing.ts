import type Database from "better-sqlite3";

import { getDb } from "../db/schema.js";
import { ensureKnowledgeTreeTables } from "../db/knowledgeTreeMigration.js";
import { ensureKnowledgeTreePasswordTable } from "../db/knowledgeTreePasswordMigration.js";
import { prepareCached } from "../lib/preparedStatements.js";
import { ensureKnowledgeAccessPolicyTable } from "./knowledgeAccessPolicy.js";
import { ensureKnowledgeDenyTable } from "./knowledgeDenyPolicy.js";
import {
  resolveLoadedKnowledgeNodeAccess,
  loadGroupAclByNodeId,
  type KnowledgeAccessPreload,
} from "./knowledgeCapabilitiesResolver.js";
import type { KnowledgeRolePreset } from "./knowledgeCapabilitiesCore.js";
import type { KnowledgeTreeNode } from "./knowledgeTreeCore.js";

const ROOT_DOCUMENT_NOTEBOOK_PREFIX = "__nowen_root_documents__:";
const ROOT_DOCUMENT_NODE_PREFIX = `notebook:${ROOT_DOCUMENT_NOTEBOOK_PREFIX}`;

type ListedNodeRow = Omit<KnowledgeTreeNode, "access" | "isFavorite"> & {
  canonicalFound: number;
  canonicalUserId: string | null;
  canonicalWorkspaceId: string | null;
};

const attachmentsTableChecked = new WeakMap<Database.Database, boolean>();

function hasAttachmentsTable(db: Database.Database): boolean {
  const cached = attachmentsTableChecked.get(db);
  if (cached !== undefined) return cached;
  const exists = Boolean(
    prepareCached(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attachments'").get(),
  );
  if (!db.inTransaction) attachmentsTableChecked.set(db, exists);
  return exists;
}

function scopeKey(userId: string, workspaceId: string | null): string {
  return workspaceId ? `workspace:${workspaceId}` : `personal:${userId}`;
}

const TITLE_EXPRESSION = `CASE
  WHEN node.resourceType = 'notebook' THEN COALESCE(nb.name, '未命名文件夹')
  WHEN node.resourceType = 'note' THEN COALESCE(note.title, '无标题笔记')
  WHEN node.resourceType = 'mindmap' THEN COALESCE(mm.title, node.resourceId)
  WHEN node.resourceType = 'file' THEN COALESCE(file.filename, node.resourceId)
  ELSE node.resourceId
END`;

/**
 * Read the mixed navigation tree without relying on an output alias in ORDER BY.
 * SQLite treats `title` as ambiguous once notes and mindmaps are joined, even when the SELECT
 * list also defines `AS title`; repeating the qualified CASE expression is deterministic.
 */
export function listKnowledgeTree(input: {
  userId: string;
  workspaceId: string | null;
  includeDeleted?: boolean;
  db?: Database.Database;
}): KnowledgeTreeNode[] {
  const db = input.db || getDb();
  ensureKnowledgeTreeTables(db);
  ensureKnowledgeTreePasswordTable(db);
  const key = scopeKey(input.userId, input.workspaceId);
  const canJoinAttachments = hasAttachmentsTable(db);
  const rows = prepareCached(db, `
    SELECT node.id, node.userId, node.workspaceId, node.scopeKey, node.parentId,
           node.nodeType, node.resourceType, node.resourceId, node.sortOrder,
           node.isExpanded, node.isDeleted, node.deletedAt, node.createdAt, node.updatedAt,
           ${TITLE_EXPRESSION} AS title,
           CASE WHEN node.resourceType = 'notebook' THEN nb.icon ELSE NULL END AS icon,
           CASE WHEN node.resourceType = 'note' THEN COALESCE(note.isPinned, 0) ELSE 0 END AS isPinned,
           CASE WHEN node.resourceType = 'note' THEN COALESCE(note.isLocked, 0) ELSE 0 END AS isLocked,
           CASE WHEN node.resourceType = 'notebook' AND notebook_password.notebookId IS NOT NULL THEN 1 ELSE 0 END AS isPasswordProtected,
           CASE WHEN node.resourceType = 'note' THEN note.contentFormat ELSE NULL END AS contentFormat,
           CASE WHEN node.resourceType = 'note' THEN note.colorMark ELSE NULL END AS colorMark,
           CASE WHEN node.resourceType = 'note' THEN note.note_type ELSE NULL END AS noteType,
           0 AS childCount,
           CASE
             WHEN node.resourceType = 'notebook' THEN CASE WHEN nb.id IS NOT NULL THEN 1 ELSE 0 END
             WHEN node.resourceType = 'note' THEN CASE WHEN note.id IS NOT NULL THEN 1 ELSE 0 END
             WHEN node.resourceType = 'mindmap' THEN CASE WHEN mm.id IS NOT NULL THEN 1 ELSE 0 END
             ${canJoinAttachments ? "WHEN node.resourceType = 'file' THEN CASE WHEN att.id IS NOT NULL THEN 1 ELSE 0 END" : ""}
             ELSE 0
           END AS canonicalFound,
           CASE
             WHEN node.resourceType = 'notebook' THEN nb.userId
             WHEN node.resourceType = 'note' THEN note.userId
             WHEN node.resourceType = 'mindmap' THEN mm.userId
             ${canJoinAttachments ? "WHEN node.resourceType = 'file' THEN att.userId" : ""}
             ELSE NULL
           END AS canonicalUserId,
           CASE
             WHEN node.resourceType = 'notebook' THEN nb.workspaceId
             WHEN node.resourceType = 'note' THEN note.workspaceId
             WHEN node.resourceType = 'mindmap' THEN mm.workspaceId
             ${canJoinAttachments ? "WHEN node.resourceType = 'file' THEN att.workspaceId" : ""}
             ELSE NULL
           END AS canonicalWorkspaceId
    FROM knowledge_tree_nodes node
    LEFT JOIN notebooks nb ON node.resourceType = 'notebook' AND nb.id = node.resourceId
    LEFT JOIN notebook_passwords notebook_password
      ON node.resourceType = 'notebook' AND notebook_password.notebookId = node.resourceId
    LEFT JOIN notes note ON node.resourceType = 'note' AND note.id = node.resourceId
    LEFT JOIN mindmaps mm ON node.resourceType = 'mindmap' AND mm.id = node.resourceId
    LEFT JOIN files file ON node.resourceType = 'file' AND file.id = node.resourceId
    ${canJoinAttachments ? "LEFT JOIN attachments att ON node.resourceType = 'file' AND att.id = node.resourceId" : ""}
    WHERE node.scopeKey = ? ${input.includeDeleted ? "" : "AND node.isDeleted = 0"}
    ORDER BY
      node.parentId IS NOT NULL,
      node.parentId,
      node.sortOrder,
      lower(${TITLE_EXPRESSION}),
      node.id
  `).all(key) as ListedNodeRow[];

  // 一次读出当前用户的收藏 ID 集合，避免 SQL 对数万个节点逐行跑 EXISTS 子查询。
  const favoriteNoteIds = new Set(
    (prepareCached(db, "SELECT noteId FROM favorites WHERE userId = ?").pluck().all(input.userId) as string[]),
  );

  // 批量预加载工作区所有权与权限策略，避免在 resolveLoadedKnowledgeNodeAccess 中对每个节点重复查库。
  const workspaceOwners = new Map<string, string | null>();
  const workspaceRoles = new Map<string, string | null>();
  const workspaceIds = new Set<string>();
  if (input.workspaceId) workspaceIds.add(input.workspaceId);
  for (const row of rows) {
    if (row.workspaceId) workspaceIds.add(row.workspaceId);
    if (row.canonicalFound && row.canonicalWorkspaceId) workspaceIds.add(row.canonicalWorkspaceId);
  }
  for (const wsId of workspaceIds) {
    const ownerRow = prepareCached(db, "SELECT ownerId FROM workspaces WHERE id = ?")
      .get(wsId) as { ownerId: string } | undefined;
    workspaceOwners.set(wsId, ownerRow?.ownerId || null);
    const memberRow = prepareCached(db, "SELECT role FROM workspace_members WHERE workspaceId = ? AND userId = ?")
      .get(wsId, input.userId) as { role: string } | undefined;
    workspaceRoles.set(wsId, memberRow?.role || null);
  }

  // 非所有者/管理员访问工作区或含异主节点时，按作用域一次性装载 ACL/Deny/Restricted 集合，
  // 用内存祖先链代替逐节点 3 条递归 CTE 查询。
  let needsTreeLookup = false;
  for (const row of rows) {
    const effectiveUserId = row.canonicalFound && row.canonicalUserId !== null ? row.canonicalUserId : row.userId;
    const effectiveWorkspaceId = row.canonicalFound ? row.canonicalWorkspaceId : row.workspaceId;
    const ownsPersonal = !effectiveWorkspaceId && effectiveUserId === input.userId;
    const ownsWs = Boolean(effectiveWorkspaceId && workspaceOwners.get(effectiveWorkspaceId) === input.userId);
    const wsRole = effectiveWorkspaceId ? workspaceRoles.get(effectiveWorkspaceId) : null;
    if (!ownsPersonal && !ownsWs && wsRole !== "owner" && wsRole !== "admin") {
      needsTreeLookup = true;
      break;
    }
  }

  let treeLookup: KnowledgeAccessPreload["treeLookup"] | undefined;
  if (needsTreeLookup) {
    ensureKnowledgeDenyTable(db);
    ensureKnowledgeAccessPolicyTable(db);
    const parentById = new Map<string, string | null>();
    for (const row of rows) parentById.set(row.id, row.parentId);

    const aclRows = prepareCached(db, `
      SELECT acl.nodeId, acl.rolePreset,
             acl.canView, acl.canComment, acl.canCreate, acl.canEdit,
             acl.canDelete, acl.canMove, acl.canDownload, acl.canReshare,
             acl.canManageMembers
      FROM knowledge_tree_acl acl
      JOIN knowledge_tree_nodes node ON node.id = acl.nodeId
      WHERE node.scopeKey = ? AND acl.userId = ?
    `).all(key, input.userId) as Array<{
      nodeId: string;
      rolePreset: KnowledgeRolePreset;
      canView: number;
      canComment: number;
      canCreate: number;
      canEdit: number;
      canDelete: number;
      canMove: number;
      canDownload: number;
      canReshare: number;
      canManageMembers: number;
    }>;
    const explicitAclByNodeId = new Map(aclRows.map((entry) => [entry.nodeId, entry]));

    const deniedNodeIds = new Set(
      prepareCached(db, `
        SELECT denial.nodeId
        FROM knowledge_tree_denials denial
        JOIN knowledge_tree_nodes node ON node.id = denial.nodeId
        WHERE node.scopeKey = ? AND denial.userId = ?
      `).pluck().all(key, input.userId) as string[],
    );

    const restrictedNodeIds = new Set(
      prepareCached(db, `
        SELECT policy.nodeId
        FROM knowledge_tree_access_policies policy
        JOIN knowledge_tree_nodes node ON node.id = policy.nodeId
        WHERE node.scopeKey = ? AND policy.accessMode = 'restricted'
      `).pluck().all(key) as string[],
    );

    const groupAclByNodeId = input.workspaceId ? loadGroupAclByNodeId(db, input.workspaceId, key, input.userId) : undefined;
    treeLookup = { parentById, explicitAclByNodeId, groupAclByNodeId, deniedNodeIds, restrictedNodeIds };
  }

  const visible: KnowledgeTreeNode[] = [];
  const includeDeleted = input.includeDeleted === true;
  const preloaded: KnowledgeAccessPreload = {
    hasCanonicalIdentity: true,
    canonicalIdentity: null,
    workspaceOwners,
    workspaceRoles,
    treeLookup,
  };
  const resolveOptions = { includeDeleted, preloaded };

  for (const row of rows) {
    if (row.resourceType === "notebook" && row.resourceId.startsWith(ROOT_DOCUMENT_NOTEBOOK_PREFIX)) {
      continue;
    }
    preloaded.hasCanonicalIdentity = canJoinAttachments || row.resourceType !== "file";
    preloaded.canonicalIdentity = row.canonicalFound && row.canonicalUserId !== null
      ? { userId: row.canonicalUserId, workspaceId: row.canonicalWorkspaceId }
      : null;
    const access = resolveLoadedKnowledgeNodeAccess(row, input.userId, db, resolveOptions);
    if (!access.capabilities.canView) continue;
    visible.push({
      id: row.id,
      userId: row.userId,
      workspaceId: row.workspaceId,
      scopeKey: row.scopeKey,
      parentId: row.parentId?.startsWith(ROOT_DOCUMENT_NODE_PREFIX) ? null : row.parentId,
      nodeType: row.nodeType,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      sortOrder: row.sortOrder,
      isExpanded: row.isExpanded,
      isDeleted: row.isDeleted,
      deletedAt: row.deletedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      title: row.title,
      icon: row.icon,
      isPinned: row.isPinned,
      isFavorite: row.resourceType === "note" && favoriteNoteIds.has(row.resourceId) ? 1 : 0,
      isLocked: row.isLocked,
      isPasswordProtected: row.isPasswordProtected,
      contentFormat: row.contentFormat,
      colorMark: row.colorMark,
      noteType: row.noteType,
      childCount: 0,
      access,
    });
  }

  const visibleIds = new Set(visible.map((row) => row.id));
  const visibleChildCounts = new Map<string, number>();
  for (const row of visible) {
    if (!row.parentId || !visibleIds.has(row.parentId)) continue;
    visibleChildCounts.set(row.parentId, (visibleChildCounts.get(row.parentId) || 0) + 1);
  }

  for (const row of visible) {
    // A directly shared descendant must remain reachable even when its restricted
    // ancestor is hidden. Promote it to a visible root instead of leaking the
    // ancestor title or leaving an orphaned parent reference.
    row.parentId = row.parentId && visibleIds.has(row.parentId) ? row.parentId : null;
    row.childCount = visibleChildCounts.get(row.id) || 0;
  }

  return visible;
}
