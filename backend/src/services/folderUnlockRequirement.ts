import type Database from "better-sqlite3";
import type { Context } from "hono";

import { getDb } from "../db/schema.js";
import {
  canViewNoteThroughFolderPasswords,
  hasAnyPasswordProtectedFolders,
  listFoldersToUnlockBeforeMove,
  listLockedFolderNodeIds,
  resolveUnlockedFolderNodeIds,
} from "../lib/knowledgeTreePasswordAccess.js";
import { resolveKnowledgeNodeAccess } from "./knowledgeCapabilities.js";

/** 当前请求已经解锁的目录节点。 */
export function unlockedFoldersOf(c: Context): Set<string> {
  return resolveUnlockedFolderNodeIds(
    getDb(),
    c.req.header("X-User-Id") || "",
    c.req.header("X-Folder-Unlock-Tokens"),
  );
}

/** 列表逐篇过滤用：笔记所在的密码目录是否都已解锁。 */
export function unlockedNoteFilter(c: Context): (noteId: string) => boolean {
  const db = getDb();
  if (!hasAnyPasswordProtectedFolders(db)) return () => true;
  const unlocked = unlockedFoldersOf(c);
  return (noteId) => canViewNoteThroughFolderPasswords(db, noteId, unlocked);
}

/** 目录还没解锁时给用户的说明。看不到的上级目录无法解锁，也不能把它的名字告诉对方。 */
export function describeLockedFolder(db: Database.Database, lockedNodeId: string, userId: string) {
  const folder = resolveKnowledgeNodeAccess(lockedNodeId, userId, db).capabilities.canView
    ? db.prepare(`
        SELECT node.id, nb.name AS title
        FROM knowledge_tree_nodes node
        JOIN notebooks nb ON nb.id = node.resourceId
        WHERE node.id = ?
      `).get(lockedNodeId) as { id: string; title: string } | undefined
    : undefined;
  return {
    error: folder ? `目录“${folder.title}”设有密码，请先解锁` : "上级目录设有密码，你没有权限解锁",
    code: "FOLDER_UNLOCK_REQUIRED",
    folder,
  };
}

/** 还有目录没解锁时返回统一的 403，前端据 folder 提示或就地解锁；都解锁了返回 null。 */
function folderUnlockRequired(c: Context, lockedNodeIds: string[]): Response | null {
  const [lockedNodeId] = lockedNodeIds;
  if (!lockedNodeId) return null;
  return c.json(describeLockedFolder(getDb(), lockedNodeId, c.req.header("X-User-Id") || ""), 403);
}

/**
 * 复制或公开内容之前，它自己和各级上级的密码目录都要已解锁。
 * 回收站里的内容也要查，否则先删除、操作完再恢复就能绕过密码。
 */
export function requireUnlocked(
  c: Context,
  resourceType: "note" | "mindmap" | "notebook",
  resourceId: string,
): Response | null {
  return folderUnlockRequired(
    c,
    listLockedFolderNodeIds(getDb(), resourceId, unlockedFoldersOf(c), { includeDeleted: true, resourceType }),
  );
}

/**
 * 内容移出密码目录后就不再受保护，所以要先解锁它会离开的那几级。
 * 只用在直接响应用户操作的接口上：离线移动经 Sync V2 推送，没有令牌，拒绝会丢掉已保存的写入。
 */
export function requireUnlockedBeforeMove(c: Context, nodeIds: string[], toParentId: string | null): Response | null {
  const db = getDb();
  const unlocked = unlockedFoldersOf(c);
  return folderUnlockRequired(
    c,
    nodeIds.flatMap((nodeId) => listFoldersToUnlockBeforeMove(db, nodeId, toParentId, unlocked)),
  );
}
