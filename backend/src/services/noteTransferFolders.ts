import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { resolveKnowledgeNodeAccess } from "./knowledgeCapabilities.js";
import { reduceKnowledgeTreeSelection } from "./knowledgeTreeBatch.js";
import { KnowledgeTreeError, recordHistory } from "./knowledgeTreeCore.js";
import { isRootDocumentNotebookId } from "./knowledgeTreeRootDocuments.js";
import type { NoteTransferRequest } from "./noteTransfer.js";
import { NoteTransferError } from "./noteTransferError.js";

type TransferNode = {
  id: string;
  resourceType: string;
  resourceId: string;
  parentId: string | null;
  workspaceId: string | null;
  userId: string;
  sortOrder: number;
  isExpanded: number;
  containerId: string | null;
  name: string | null;
  description: string | null;
  icon: string | null;
  color: string | null;
};

type FolderPlan = {
  roots: string[];
  nodes: TransferNode[];
  folders: TransferNode[];
  noteIds: string[];
  workspaceId: string | null;
};

function inconsistent(): never {
  throw new NoteTransferError("TRANSFER_TREE_CHANGED", "目录结构不完整或已变化，请刷新后重新预检", 409);
}

// Walk the visible knowledge tree, including folders below documents. The physical
// notebookId alone cannot represent those relationships.
export function buildFolderPlan(db: Database.Database, ids: string[], input: NoteTransferRequest): FolderPlan {
  if (ids.some(isRootDocumentNotebookId)) inconsistent();
  let roots: string[];
  try {
    roots = reduceKnowledgeTreeSelection(ids.map(id => "notebook:" + id), db);
  } catch (error) {
    if (error instanceof KnowledgeTreeError) throw new NoteTransferError(error.code, error.message, error.status);
    throw error;
  }
  if (!roots.length) inconsistent();
  const marks = roots.map(() => "?").join(",");
  const protectedRoot = db.prepare(`
    WITH RECURSIVE ancestors(id) AS (
      SELECT id FROM knowledge_tree_nodes WHERE id IN (${marks})
      UNION SELECT t.parentId FROM knowledge_tree_nodes t JOIN ancestors a ON a.id=t.id
    )
    SELECT 1 FROM ancestors a JOIN knowledge_tree_nodes t ON a.id=t.id
    JOIN notebook_passwords p ON t.resourceType='notebook' AND p.notebookId=t.resourceId LIMIT 1
  `).get(...roots);
  const nodes = db.prepare(`
    WITH RECURSIVE subtree(id) AS (
      SELECT id FROM knowledge_tree_nodes WHERE id IN (${marks}) AND isDeleted=0
      UNION SELECT t.id FROM knowledge_tree_nodes t JOIN subtree s ON t.parentId=s.id WHERE t.isDeleted=0
    )
    SELECT t.id,t.resourceType,t.resourceId,t.parentId,t.sortOrder,t.isExpanded,
      COALESCE(b.userId,n.userId) AS userId, COALESCE(b.workspaceId,n.workspaceId) AS workspaceId,
      COALESCE(b.parentId,n.notebookId) AS containerId, b.name,b.description,b.icon,b.color,
      p.notebookId AS protectedId
    FROM subtree s JOIN knowledge_tree_nodes t ON t.id=s.id
    LEFT JOIN notebooks b ON t.resourceType='notebook' AND b.id=t.resourceId AND b.isDeleted=0
    LEFT JOIN notes n ON t.resourceType='note' AND n.id=t.resourceId AND n.isTrashed=0
    LEFT JOIN notebook_passwords p ON p.notebookId=b.id
    ORDER BY t.sortOrder,t.id LIMIT 1001
  `).all(...roots) as (TransferNode & { protectedId: string | null })[];
  if (!nodes.length) inconsistent();
  if (nodes.length > 1000) throw new NoteTransferError("TRANSFER_BATCH_TOO_LARGE", "单次最多转移 1000 个目录和笔记，请分批选择");
  if (protectedRoot || nodes.some(n => n.protectedId)) {
    throw new NoteTransferError("FOLDER_PROTECTED", "不能跨空间转移密码保护的目录或其子目录", 403);
  }
  const workspaceId = nodes[0].workspaceId;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const children = new Map<string, TransferNode[]>();
  for (const node of nodes) {
    if (!["notebook", "note"].includes(node.resourceType)) {
      throw new NoteTransferError("UNSUPPORTED_TREE_RESOURCE", "所选目录含独立文件或思维导图，暂不支持整目录转移");
    }
    if (!node.userId || node.workspaceId !== workspaceId) inconsistent();
    const caps = resolveKnowledgeNodeAccess(node.id, input.actorUserId, db).capabilities;
    if ((!workspaceId && node.userId !== input.actorUserId) || !caps.canView || !caps.canManageMembers
        || !caps.canDownload || (input.mode === "move" && (!caps.canMove || !caps.canDelete))) {
      throw new NoteTransferError("SOURCE_FOLDER_FORBIDDEN", "没有转移所选目录及全部子项的权限", 403);
    }
    if (node.parentId && byId.has(node.parentId)) {
      const list = children.get(node.parentId) || [];
      list.push(node);
      children.set(node.parentId, list);
    }
  }

  const ordered: TransferNode[] = roots.map(id => {
    const root = byId.get(id);
    if (!root || root.resourceType !== "notebook") inconsistent();
    return root;
  });
  for (const parent of ordered) {
    if (ordered.length > nodes.length) inconsistent();
    const containerId = parent.resourceType === "notebook" ? parent.resourceId : parent.containerId;
    for (const child of children.get(parent.id) || []) {
      if (child.containerId !== containerId) inconsistent();
      ordered.push(child);
    }
  }
  if (ordered.length !== nodes.length) inconsistent();
  const folders = ordered.filter(n => n.resourceType === "notebook");
  const noteIds = ordered.filter(n => n.resourceType === "note").map(n => n.resourceId);
  // A stale projection must not leave active children behind under a trashed notebook.
  const folderIds = folders.map(n => n.resourceId);
  const slots = folderIds.map(() => "?").join(",");
  const physicalCount = db.prepare(`
    SELECT (SELECT COUNT(*) FROM notes WHERE notebookId IN (${slots}) AND isTrashed=0)
         + (SELECT COUNT(*) FROM notebooks WHERE parentId IN (${slots}) AND isDeleted=0)
  `).pluck().get(...folderIds, ...folderIds);
  if (physicalCount !== nodes.length - roots.length) inconsistent();
  return { roots, nodes: ordered, folders, noteIds, workspaceId };
}

export function createTransferFolders(db: Database.Database, plan: FolderPlan, input: NoteTransferRequest) {
  const ids = new Map<string, string>();
  const insert = db.prepare(`
    INSERT INTO notebooks (id,userId,workspaceId,parentId,name,description,icon,color,sortOrder,isExpanded)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `);
  for (const folder of plan.folders) {
    const targetId = randomUUID();
    const parentId = plan.roots.includes(folder.id) ? input.targetNotebookId || null : ids.get(folder.containerId!);
    if (parentId === undefined) inconsistent();
    insert.run(targetId, input.actorUserId, input.targetWorkspaceId, parentId, folder.name, folder.description,
      folder.icon, folder.color, folder.sortOrder, folder.isExpanded);
    ids.set(folder.resourceId, targetId);
  }
  return ids;
}

export function applyTransferHierarchy(db: Database.Database, plan: FolderPlan, folderIds: Map<string, string>,
  noteIds: Map<string, string>, targetNotebookId: string) {
  const mapped = new Map(plan.nodes.map(n => {
    const id = n.resourceType === "note" ? noteIds.get(n.resourceId.toLowerCase()) : folderIds.get(n.resourceId);
    if (!id) inconsistent();
    return [n.id, n.resourceType + ":" + id];
  }));
  const update = db.prepare("UPDATE knowledge_tree_nodes SET parentId=?,sortOrder=?,isExpanded=? WHERE id=? AND isDeleted=0");
  for (const node of plan.nodes) {
    const parent = plan.roots.includes(node.id)
      ? (targetNotebookId ? "notebook:" + targetNotebookId : null)
      : mapped.get(node.parentId!);
    if (parent === undefined || update.run(parent, node.sortOrder, node.isExpanded, mapped.get(node.id)).changes !== 1) inconsistent();
  }
}

export function trashTransferFolders(db: Database.Database, plan: FolderPlan, actorUserId: string) {
  const trash = db.prepare("UPDATE notebooks SET isDeleted=1,deletedAt=datetime('now'),updatedAt=datetime('now') WHERE id=? AND isDeleted=0");
  for (const folder of plan.folders) {
    if (trash.run(folder.resourceId).changes !== 1) inconsistent();
  }
  // Restore uses the exact cohort from delete_subtree, excluding previously trashed descendants.
  const cohorts = new Map<string, string[]>();
  for (const node of plan.nodes) {
    const affected = plan.roots.includes(node.id) ? [] : cohorts.get(node.parentId!)!;
    affected.push(node.id);
    cohorts.set(node.id, affected);
  }
  for (const root of plan.roots) {
    recordHistory(db, { nodeId: root, action: "delete_subtree", actorUserId,
      fromParentId: plan.nodes.find(n => n.id === root)!.parentId,
      metadata: { affectedNodeIds: cohorts.get(root) } });
  }
}
