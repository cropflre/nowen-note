import type Database from "better-sqlite3";

interface WorkspaceNotebookRow {
  id: string;
  parentId: string | null;
  isDeleted: number;
}

export class WorkspaceHierarchyTransferError extends Error {
  readonly code = "WORKSPACE_TRANSFER_STRUCTURE";
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceHierarchyTransferError";
  }
}

/** Validate before writing anything. Missing/cross-space/cyclic parents cannot
 * be silently flattened or moved into somebody else's personal space. */
function parentsFirst(rows: WorkspaceNotebookRow[]): WorkspaceNotebookRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map<string, WorkspaceNotebookRow[]>();
  const ordered = rows.filter((row) => row.parentId === null);
  for (const row of rows) {
    if (row.parentId === null) continue;
    if (!byId.has(row.parentId)) {
      throw new WorkspaceHierarchyTransferError("工作区存在缺失或跨空间的父目录，请先核对目录结构；工作区及数据已保留");
    }
    const group = children.get(row.parentId) ?? [];
    group.push(row);
    children.set(row.parentId, group);
  }
  for (let i = 0; i < ordered.length; i++) ordered.push(...(children.get(ordered[i].id) ?? []));
  if (ordered.length !== rows.length) {
    throw new WorkspaceHierarchyTransferError("工作区目录存在循环依赖，请先核对目录结构；工作区及数据已保留");
  }
  return ordered;
}

function tableHasWorkspace(db: Database.Database, table: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((column) => column.name === "workspaceId");
}


/** Move the exact tag identities linked to the transferred notes; never merge
 * unrelated personal tags, inherit another user's private tag, or move tags
 * still referenced by a separate space. */
function transferLinkedTags(db: Database.Database, workspaceId: string, ownerId: string): void {
  if (!tableHasWorkspace(db, "tags")) return;
  const tags=db.prepare(`SELECT DISTINCT t.id,t.name,t.workspaceId,t.userId FROM tags t
    JOIN note_tags nt ON nt.tagId=t.id JOIN notes n ON n.id=nt.noteId
    WHERE n.workspaceId=? ORDER BY t.id`).all(workspaceId) as Array<{id:string;name:string;workspaceId:string|null;userId:string}>;
  const foreignLink=db.prepare(`SELECT 1 FROM note_tags nt JOIN notes n ON n.id=nt.noteId
    WHERE nt.tagId=? AND n.workspaceId IS NOT ? LIMIT 1`);
  const occupied=db.prepare(`SELECT 1 FROM tags WHERE workspaceId IS NULL AND userId=?
    AND lower(trim(name))=lower(trim(?)) AND id<>? LIMIT 1`);
  const update=db.prepare("UPDATE tags SET userId=?,workspaceId=NULL,name=? WHERE id=? AND workspaceId=?");
  for(const tag of tags) {
    if(tag.workspaceId===null && tag.userId===ownerId) continue;
    if(tag.workspaceId!==workspaceId || foreignLink.get(tag.id,workspaceId)) {
      throw new WorkspaceHierarchyTransferError("存在跨空间标签引用，无法安全转移标签；工作区和标签已保留，请先核对标签归属");
    }
    let name=tag.name;
    if(occupied.get(ownerId,name,tag.id)) {
      const suffix=`（工作区迁移 ${tag.id.slice(0,8)}）`;
      name=`${tag.name}${suffix}`;
      for(let i=2; occupied.get(ownerId,name,tag.id); i++) name=`${tag.name}${suffix}-${i}`;
    }
    update.run(ownerId,name,tag.id,workspaceId);
  }
}

/**
 * Move the workspace's note hierarchy into the owner's personal space.
 * Notebook scope guards require every child and contained note to match the
 * notebook's scope. Detach the hierarchy inside a transaction, move notes and
 * notebooks, then restore their exact original parent relationships.
 *
 * A soft-deleted parent is valid legacy structure (including the hidden root
 * document container). The DB guard requires a live parent at link time, so
 * temporarily make it live inside this transaction; never clear its deletion
 * timestamp or expose the intermediate state. Original deleted flags and tree
 * projection are restored before commit.
 */
export function transferWorkspaceNotesToOwner(
  db: Database.Database,
  workspaceId: string,
  ownerId: string,
): void {
  db.transaction(() => {
    const notebooks = parentsFirst(db.prepare(`
      SELECT id, parentId, isDeleted FROM notebooks WHERE workspaceId = ?
    `).all(workspaceId) as WorkspaceNotebookRow[]);
    if (db.prepare(`
      SELECT 1 FROM notes n LEFT JOIN notebooks b ON b.id = n.notebookId
      WHERE n.workspaceId = ? AND (b.id IS NULL OR b.workspaceId IS NOT n.workspaceId)
      LIMIT 1
    `).get(workspaceId)) {
      throw new WorkspaceHierarchyTransferError("工作区存在不属于该工作区的笔记目录，请先核对目录结构；工作区及数据已保留");
    }
    if (db.prepare(`
      SELECT 1 FROM notebooks b JOIN notebooks p ON p.id=b.parentId
      WHERE p.workspaceId = ? AND b.workspaceId IS NOT p.workspaceId LIMIT 1
    `).get(workspaceId) || db.prepare(`
      SELECT 1 FROM notes n JOIN notebooks b ON b.id=n.notebookId
      WHERE b.workspaceId = ? AND n.workspaceId IS NOT b.workspaceId LIMIT 1
    `).get(workspaceId)) {
      throw new WorkspaceHierarchyTransferError("另一个空间仍引用此工作区目录，请先核对目录结构；工作区及数据已保留");
    }

    const hasTree = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_tree_nodes'").get());
    const originalTree = hasTree ? db.prepare(`
      SELECT id,parentId FROM knowledge_tree_nodes
      WHERE workspaceId=? AND resourceType IN ('notebook','note')
    `).all(workspaceId) as Array<{ id: string; parentId: string | null }> : [];

    transferLinkedTags(db,workspaceId,ownerId);
    if (tableHasWorkspace(db,"favorites")) {
      // Favorites are private to their user. Move only the owner's existing
      // favorites; never promote a former member's collection to the owner.
      db.prepare(`UPDATE favorites SET workspaceId=NULL
        WHERE userId=? AND workspaceId=? AND noteId IN (SELECT id FROM notes WHERE workspaceId=?)`)
        .run(ownerId,workspaceId,workspaceId);
    }
    db.prepare("UPDATE notebooks SET parentId=NULL WHERE workspaceId=? AND parentId IS NOT NULL").run(workspaceId);
    if (tableHasWorkspace(db, "attachments")) {
      // Preserve file identity and local path; attachment auth checks the actual
      // attachment owner/scope, not only its parent note.
      db.prepare(`
        UPDATE attachments SET workspaceId=NULL,userId=?
        WHERE workspaceId=? AND noteId IN (SELECT id FROM notes WHERE workspaceId=?)
      `).run(ownerId, workspaceId, workspaceId);
    }
    db.prepare("UPDATE notes SET workspaceId=NULL,userId=? WHERE workspaceId=?").run(ownerId, workspaceId);
    db.prepare("UPDATE notebooks SET workspaceId=NULL,userId=? WHERE workspaceId=?").run(ownerId, workspaceId);

    const restoredIds = new Set(notebooks.map((row) => row.id));
    const revive = db.prepare("UPDATE notebooks SET isDeleted=0 WHERE id=? AND isDeleted<>0");
    const restoreFlag = db.prepare("UPDATE notebooks SET isDeleted=? WHERE id=?");
    for (const row of notebooks) if (row.isDeleted) revive.run(row.id);
    const restoreParent = db.prepare("UPDATE notebooks SET parentId=? WHERE id=?");
    for (const row of notebooks) if (row.parentId) restoreParent.run(row.parentId, row.id);

    if (hasTree) {
      // Moving notes before notebooks intentionally clears cross-scope tree parents.
      // Restore the existing tree projection only for exact moved note/folder IDs.
      // Hidden root nodes don't exist in the tree, and stay hidden.
      const getTree = db.prepare("SELECT scopeKey,resourceId,resourceType,isDeleted FROM knowledge_tree_nodes WHERE id=?");
      const reviveTree = db.prepare("UPDATE knowledge_tree_nodes SET isDeleted=0 WHERE id=? AND isDeleted<>0");
      const updateParent = db.prepare("UPDATE knowledge_tree_nodes SET parentId=? WHERE id=?");
      const restoreTree = db.prepare("UPDATE knowledge_tree_nodes SET isDeleted=? WHERE id=?");
      const moved = new Set(originalTree.map(row=>row.id));
      const restoredTreeFlags = new Map<string, number>();
      for (const row of originalTree) {
        const node = getTree.get(row.id) as { scopeKey:string;resourceId:string;resourceType:string;isDeleted:number }|undefined;
        if (!node || node.scopeKey !== `personal:${ownerId}` || (node.resourceType==="notebook" && !restoredIds.has(node.resourceId))) continue;
        if (!row.parentId) { updateParent.run(null,row.id); continue; }
        const parent = getTree.get(row.parentId) as {scopeKey:string;isDeleted:number}|undefined;
        if (!moved.has(row.parentId) || parent?.scopeKey !== node.scopeKey) {
          // Never attach to an untransferred node; fail visibly rather than flatten.
          throw new WorkspaceHierarchyTransferError("工作区知识树父节点未一同迁移；工作区及数据已保留");
        }
        if (parent.isDeleted) { restoredTreeFlags.set(row.parentId,parent.isDeleted); reviveTree.run(row.parentId); }
        updateParent.run(row.parentId,row.id);
      }
      for (const [id, flag] of restoredTreeFlags) restoreTree.run(flag,id);
    }
    for (const row of notebooks) if (row.isDeleted) restoreFlag.run(row.isDeleted, row.id);
  })();
}
