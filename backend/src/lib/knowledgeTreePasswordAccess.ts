import crypto from "node:crypto";
import type Database from "better-sqlite3";
import jwt from "jsonwebtoken";

import { JWT_SECRET } from "./auth-security.js";
import { prepareCached } from "./preparedStatements.js";

const FOLDER_UNLOCK_SECRET = crypto
  .createHmac("sha256", JWT_SECRET)
  .update("nowen-folder-unlock-v1")
  .digest("hex");

interface FolderUnlockTokenPayload {
  typ: "folder-unlock";
  userId: string;
  nodeId: string;
  notebookId: string;
  passwordVersion: number;
  iat?: number;
  exp?: number;
}

function verifiedFolderUnlockTokenPayload(token: string): FolderUnlockTokenPayload | null {
  try {
    const payload = jwt.verify(token, FOLDER_UNLOCK_SECRET) as FolderUnlockTokenPayload;
    return payload.typ === "folder-unlock" ? payload : null;
  } catch {
    return null;
  }
}

export function signFolderUnlockToken(input: {
  userId: string;
  nodeId: string;
  notebookId: string;
  passwordVersion: number;
}): string {
  return jwt.sign({ typ: "folder-unlock", ...input }, FOLDER_UNLOCK_SECRET, { expiresIn: "12h" });
}

export function verifyFolderUnlockToken(
  token: string,
  expected: {
    userId: string;
    nodeId: string;
    notebookId: string;
    passwordVersion: number;
  },
): boolean {
  const payload = verifiedFolderUnlockTokenPayload(token);
  return payload !== null
    && payload.userId === expected.userId
    && payload.nodeId === expected.nodeId
    && payload.notebookId === expected.notebookId
    && payload.passwordVersion === expected.passwordVersion;
}

export function parseFolderUnlockTokens(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, 100);
}

/**
 * 将请求携带的解锁令牌收敛为当前仍有效的目录节点集合。
 * 密码版本或目录绑定关系发生变化后，旧令牌会在这里立即失效。
 */
export function resolveUnlockedFolderNodeIds(
  db: Database.Database,
  userId: string,
  headerValue: string | undefined,
): Set<string> {
  const unlocked = new Set<string>();
  for (const token of parseFolderUnlockTokens(headerValue)) {
    const payload = verifiedFolderUnlockTokenPayload(token);
    if (!payload || payload.userId !== userId) continue;
    const current = db.prepare(`
      SELECT password.passwordVersion
        FROM knowledge_tree_nodes node
        JOIN notebook_passwords password
          ON password.notebookId = node.resourceId
       WHERE node.id = ?
         AND node.resourceType = 'notebook'
         AND node.resourceId = ?
         AND node.isDeleted = 0
       LIMIT 1
    `).get(payload.nodeId, payload.notebookId) as { passwordVersion: number } | undefined;
    if (current?.passwordVersion === payload.passwordVersion) unlocked.add(payload.nodeId);
  }
  return unlocked;
}

export function hasAnyPasswordProtectedFolders(db: Database.Database): boolean {
  return Boolean(prepareCached(db, "SELECT 1 FROM notebook_passwords LIMIT 1").get());
}

/** 一次查询整棵树的真实保护链，避免导航树提升共享节点后丢失密码祖先。 */
export function resolvePasswordAuthorizedNotes(
  db: Database.Database,
  scopeKey: string,
  unlockedFolderNodeIds: Set<string>,
): Map<string, string[]> {
  if (!hasAnyPasswordProtectedFolders(db)) {
    const noteIds = prepareCached(db, `
      SELECT resourceId
        FROM knowledge_tree_nodes
       WHERE resourceType = 'note' AND scopeKey = ? AND isDeleted = 0
    `).pluck().all(scopeKey) as string[];
    const authorized = new Map<string, string[]>();
    for (const noteId of noteIds) authorized.set(noteId, []);
    return authorized;
  }
  const rows = db.prepare(`
    WITH RECURSIVE ancestors(noteId, id, parentId, resourceType, resourceId) AS (
      SELECT resourceId, id, parentId, resourceType, resourceId
        FROM knowledge_tree_nodes
       WHERE resourceType = 'note' AND scopeKey = ? AND isDeleted = 0
      UNION
      SELECT child.noteId, parent.id, parent.parentId, parent.resourceType, parent.resourceId
        FROM knowledge_tree_nodes parent
        JOIN ancestors child ON child.parentId = parent.id
    )
    SELECT ancestors.noteId,
           CASE WHEN password.notebookId IS NOT NULL THEN ancestors.id ELSE NULL END AS folderId
      FROM ancestors
      LEFT JOIN notebook_passwords password
        ON ancestors.resourceType = 'notebook' AND password.notebookId = ancestors.resourceId
     WHERE ancestors.resourceType = 'note' OR password.notebookId IS NOT NULL
  `).all(scopeKey) as Array<{ noteId: string; folderId: string | null }>;
  const authorized = new Map<string, string[]>();
  const denied = new Set<string>();
  for (const row of rows) {
    if (!authorized.has(row.noteId)) authorized.set(row.noteId, []);
    if (row.folderId) authorized.get(row.noteId)!.push(row.folderId);
    if (row.folderId && !unlockedFolderNodeIds.has(row.folderId)) denied.add(row.noteId);
  }
  for (const noteId of denied) authorized.delete(noteId);
  return authorized;
}

/** 从起点节点往上，由外到内列出各级带密码的目录节点（含起点自己）。 */
function listProtectedFolderNodeIds(db: Database.Database, startWhere: string, ...params: unknown[]): string[] {
  const folders = prepareCached(db, `
    WITH RECURSIVE ancestors(id, parentId, resourceType, resourceId) AS (
      SELECT id, parentId, resourceType, resourceId
        FROM knowledge_tree_nodes
       WHERE ${startWhere}
      UNION
      SELECT parent.id, parent.parentId, parent.resourceType, parent.resourceId
        FROM knowledge_tree_nodes parent
        JOIN ancestors child ON child.parentId = parent.id
    )
    SELECT ancestors.id AS nodeId
      FROM ancestors
     WHERE ancestors.resourceType = 'notebook'
       AND EXISTS (SELECT 1 FROM notebook_passwords password WHERE password.notebookId = ancestors.resourceId)
  `).all(...params) as Array<{ nodeId: string }>;
  return folders.map((folder) => folder.nodeId).reverse();
}

/** 按树节点 ID 检查真实祖先链，适用于活动、文件等跨资源类型的元数据读取。 */
export function listLockedFolderNodeIdsForTreeNode(
  db: Database.Database,
  nodeId: string,
  unlockedFolderNodeIds: Set<string>,
): string[] {
  return listProtectedFolderNodeIds(db, "id = ?", nodeId)
    .filter((folderId) => !unlockedFolderNodeIds.has(folderId));
}

/**
 * 列出资源自身和各级上级里带密码、但当前还没解锁的目录节点。
 * 没有统一知识树节点的旧数据继续按原权限规则处理，避免升级后误隐藏历史笔记。
 */
export function listLockedFolderNodeIds(
  db: Database.Database,
  resourceId: string,
  unlockedFolderNodeIds: Set<string>,
  options: { includeDeleted?: boolean; resourceType?: "note" | "mindmap" | "notebook" } = {},
): string[] {
  return listProtectedFolderNodeIds(
    db,
    "resourceId = ? AND resourceType = ? AND (? = 1 OR isDeleted = 0)",
    resourceId,
    options.resourceType ?? "note",
    options.includeDeleted ? 1 : 0,
  ).filter((nodeId) => !unlockedFolderNodeIds.has(nodeId));
}

/**
 * 内容移到 toParentId 下面之前还要解锁哪些目录：它会离开、但还没解锁的密码目录。
 * 自己带的密码会跟着走，新位置同样在里面的那几级也没有离开，都不用解锁。
 */
export function listFoldersToUnlockBeforeMove(
  db: Database.Database,
  nodeId: string,
  toParentId: string | null,
  unlockedFolderNodeIds: Set<string>,
): string[] {
  const staying = new Set(toParentId ? listProtectedFolderNodeIds(db, "id = ?", toParentId) : []);
  return listProtectedFolderNodeIds(db, "id = (SELECT parentId FROM knowledge_tree_nodes WHERE id = ?)", nodeId)
    .filter((folderId) => !staying.has(folderId) && !unlockedFolderNodeIds.has(folderId));
}

/** 笔记只有在其每一级加密祖先目录都已解锁时才可见。 */
export function canViewNoteThroughFolderPasswords(
  db: Database.Database,
  noteId: string,
  unlockedFolderNodeIds: Set<string>,
  options: { includeDeleted?: boolean; resourceType?: "note" | "mindmap" } = {},
): boolean {
  return listLockedFolderNodeIds(db, noteId, unlockedFolderNodeIds, options).length === 0;
}
