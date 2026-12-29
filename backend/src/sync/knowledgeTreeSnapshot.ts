import type Database from "better-sqlite3";
import { hasKnowledgeCapability, resolveKnowledgeNodeAccess } from "../services/knowledgeCapabilities.js";
import { SyncError } from "./errors.js";
import { resolveAuthorizedScope } from "./scope.js";

interface TreeRow {
  id: string;
  userId: string;
  workspaceId: string | null;
  parentId: string | null;
  nodeType: string;
  resourceType: string;
  resourceId: string;
  sortOrder: number;
  isDeleted: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeTreeSnapshotItem {
  entityId: string;
  payload: Record<string, unknown>;
}

/**
 * Prepare the tree phase of the explicitly negotiated Snapshot. Business entities are sent first.
 * Never silently flatten a missing parent or omit a file node: either would lose the user's tree.
 * Legacy clients never receive this phase; only devices that request the complete negotiated set do.
 */
export function prepareKnowledgeTreeSnapshot(
  db: Database.Database,
  userId: string,
  workspaceId: string | null,
): KnowledgeTreeSnapshotItem[] {
  resolveAuthorizedScope(db, userId, workspaceId ? `workspace:${workspaceId}` : "personal", "read");
  const rows = db.prepare(`
    SELECT id, userId, workspaceId, parentId, nodeType, resourceType, resourceId,
           sortOrder, isDeleted, deletedAt, createdAt, updatedAt
    FROM knowledge_tree_nodes
    WHERE workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
      AND id NOT GLOB 'notebook:__nowen_root_documents__:*'
  `).all(workspaceId, workspaceId, userId) as TreeRow[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visible = new Map<string, boolean>();
  const canViewSelf = (row: TreeRow): boolean => {
    if (!workspaceId) return true;
    let allowed = visible.get(row.id);
    if (allowed === undefined) {
      allowed = hasKnowledgeCapability(
        resolveKnowledgeNodeAccess(row.id, userId, db, { includeDeleted: true }), "canView",
      );
      visible.set(row.id, allowed);
    }
    return allowed;
  };
  // 工作区里父目录被 ACL 限制不可见、仅子节点有单独授权时，子节点在同步副本中既无法挂到不可见父节点，
  // 也不应把整棵工作区快照打成 500；只有当父节点真实存在且被权限隐藏时按不可见跳过，缺失父节点与环仍报错。
  const canView = (row: TreeRow): boolean => {
    if (!canViewSelf(row)) return false;
    if (!workspaceId) return true;
    const seen = new Set<string>([row.id]);
    let parentId = row.parentId;
    while (parentId) {
      if (seen.has(parentId)) return true;
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) return true;
      if (!canViewSelf(parent)) return false;
      parentId = parent.parentId;
    }
    return true;
  };
  // 分页时每一页都要重新核对整棵树：按类型一次取回本作用域的业务 ID，不逐节点编译和执行语句。
  const resourceIds = new Map<string, Set<string>>();
  const fileResource = db.prepare(`SELECT 1 FROM attachments a JOIN notes n ON n.id = a.noteId
    WHERE a.id = ? AND a.workspaceId IS ? AND n.workspaceId IS ?
      AND (? IS NOT NULL OR a.userId = ?)`);
  const resourceExists = (row: TreeRow): boolean => {
    if (row.resourceType === "file") {
      return Boolean(fileResource.get(row.resourceId, workspaceId, workspaceId, workspaceId, userId));
    }
    const table = { notebook: "notebooks", note: "notes", mindmap: "mindmaps" }[row.resourceType];
    if (!table) return false;
    let ids = resourceIds.get(table);
    if (!ids) {
      ids = new Set((db.prepare(`SELECT id FROM ${table} WHERE workspaceId IS ? AND (? IS NOT NULL OR userId = ?)`)
        .all(workspaceId, workspaceId, userId) as Array<{ id: string }>).map((resource) => resource.id));
      resourceIds.set(table, ids);
    }
    return ids.has(row.resourceId);
  };
  const ordered: TreeRow[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (row: TreeRow): void => {
    if (state.get(row.id) === "done") return;
    if (state.get(row.id) === "visiting") {
      throw new SyncError("MISSING_DEPENDENCY", "知识树存在循环，不能生成结构快照");
    }
    state.set(row.id, "visiting");
    if (row.parentId) {
      const parent = byId.get(row.parentId);
      if (!parent || !canView(parent)) {
        throw new SyncError("MISSING_DEPENDENCY", "知识树父节点缺失或不可见，不能生成结构快照");
      }
      visit(parent);
    }
    if (!resourceExists(row)) {
      throw new SyncError("MISSING_DEPENDENCY", "知识树业务资源缺失，不能生成结构快照");
    }
    state.set(row.id, "done");
    ordered.push(row);
  };
  for (const row of rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    if (canView(row)) visit(row);
  }
  return ordered.map(({ id, ...payload }) => ({ entityId: id, payload: { id, ...payload } }));
}

export function knowledgeTreeSnapshotPage(
  db: Database.Database,
  userId: string,
  workspaceId: string | null,
  afterId: string | null,
  limit: number,
  personalPage?: () => KnowledgeTreeSnapshotItem[],
): { items: KnowledgeTreeSnapshotItem[]; nextCursor: string | null } {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new SyncError("INVALID_PAYLOAD", "知识树快照分页大小无效");
  }
  const ordered = workspaceId === null && personalPage ? personalPage() : prepareKnowledgeTreeSnapshot(db, userId, workspaceId);
  const cursorIndex = afterId === null ? -1 : ordered.findIndex((item) => item.entityId === afterId);
  if (afterId !== null && cursorIndex < 0) {
    throw new SyncError("INVALID_PAYLOAD", "知识树快照游标已失效，需重新开始");
  }
  const items = ordered.slice(cursorIndex + 1, cursorIndex + 1 + limit);
  const hasMore = cursorIndex + 1 + items.length < ordered.length;
  return { items, nextCursor: hasMore ? items[items.length - 1].entityId : null };
}
