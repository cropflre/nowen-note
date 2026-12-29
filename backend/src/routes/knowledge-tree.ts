import { Hono } from "hono";
import bcrypt from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";

import { getDb } from "../db/schema.js";
import { MINDMAP_LEGACY_NOTEBOOK_PREFIX } from "../db/knowledgeTreeMindmapFolderMigration.js";
import { getUserWorkspaceRole, hasRole, isFeatureEnabled, isSystemAdmin, resolveWorkspaceFeatures } from "../middleware/acl.js";
import { broadcastNoteUpdated, broadcastNotesDeleted, broadcastToUser } from "../services/realtime.js";
import { yFollowVersionOnlyWrite } from "../services/yjs.js";
import { syncChangeNoticeMiddleware } from "../sync/feedNotifier";
import { isExcelWorkbookCreationEnabled } from "../services/excelData.js";
import { ensureKnowledgeTreePasswordTable } from "../db/knowledgeTreePasswordMigration.js";
import { canonicalGroupNodeScopeSql } from "../services/knowledgeCapabilitiesResolver.js";
import { restrictKnowledgeNodeAccess } from "../services/knowledgeAccessPolicy.js";
import { notifyWorkspaceGroupAclChanged, isWorkspaceGroupReplica } from "../services/workspaceGroupAclNotices.js";
import { respondWithTree } from "../lib/treeDelta.js";
import {
  hasAnyPasswordProtectedFolders,
  resolvePasswordAuthorizedNotes,
  resolveUnlockedFolderNodeIds,
  signFolderUnlockToken,
} from "../lib/knowledgeTreePasswordAccess.js";
import { requireUnlockedBeforeMove } from "../services/folderUnlockRequirement.js";
import {
  clearKnowledgeNodeRole,
  hasKnowledgeCapability,
  listKnowledgeNodeRoles,
  parseKnowledgeRolePreset,
  resolveKnowledgeNodeAccess,
  resolveKnowledgePermissionSubject,
  setKnowledgeNodeRole,
} from "../services/knowledgeCapabilities.js";
import {
  createKnowledgeChild,
  deleteKnowledgeNode,
  deleteKnowledgeNodesBatch,
  KnowledgeTreeError,
  listKnowledgeTree,
  listSharedKnowledgeTree,
  listKnowledgeTreeHistory,
  moveKnowledgeNode,
  moveKnowledgeNodesBatch,
  reduceKnowledgeTreeSelection,
  reorderKnowledgeNodes,
  restoreKnowledgeNode,
} from "../services/knowledgeTree.js";

const app = new Hono();

// REST tree writes also enter the durable V2 feed. Wake subscribed devices only
// after a successful request has committed; Pull retains authorization/filtering.
app.use("*", syncChangeNoticeMiddleware);

function userIdOf(c: any): string {
  return c.req.header("X-User-Id") || "";
}

function workspaceIdOf(c: any): string | null {
  const value = c.req.query("workspaceId");
  return !value || value === "personal" ? null : value;
}

function mapError(c: any, error: unknown): Response {
  if (error instanceof KnowledgeTreeError) {
    return c.json({ error: error.message, code: error.code, ...error.details }, error.status);
  }
  if (error instanceof Error && /KNOWLEDGE_TREE_/.test(error.message)) {
    return c.json({ error: "目录结构不合法", code: error.message }, 409);
  }
  console.error("[knowledge-tree] request failed:", error);
  return c.json({ error: "知识树操作失败", code: "KNOWLEDGE_TREE_FAILED" }, 500);
}

/**
 * Optional optimistic preconditions for MCP writes. Existing UI callers without
 * preview fields retain their legacy behavior; MCP always supplies them.
 * The synchronous service mutations run immediately after this comparison.
 */
function verifyTreePreconditions(
  c: any,
  nodeId: string,
  body: Record<string, unknown>,
  subtree = false,
): Response | null {
  if (!["expectedUpdatedAt", "expectedTitle", "expectedParentId", "expectedChildCount",
        "expectedSubtreeRevision"].some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
    return null;
  }
  const required = ["expectedUpdatedAt", "expectedTitle", "expectedParentId", "expectedChildCount"];
  if (required.some((key) => !(key in body)) || (subtree && !body.expectedSubtreeRevision)) {
    return c.json({ error: "缺少完整的目录预览版本", code: "MCP_PREVIEW_REQUIRED" }, 409);
  }
  const nodes = listKnowledgeTree({ userId: userIdOf(c), workspaceId: workspaceIdOf(c), includeDeleted: true });
  const node = nodes.find((item) => item.id === nodeId);
  if (!node || node.updatedAt !== body.expectedUpdatedAt || node.title !== body.expectedTitle
    || node.parentId !== body.expectedParentId || node.childCount !== body.expectedChildCount) {
    return c.json({ error: "目录状态发生变化，请重新预览", code: "MCP_TREE_VERSION_CONFLICT" }, 409);
  }
  if (subtree) {
    const byId = new Map(nodes.map((item) => [item.id, item]));
    const visited = new Set<string>([nodeId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const entry of nodes) {
        if (entry.parentId && visited.has(entry.parentId) && !visited.has(entry.id)) {
          visited.add(entry.id);
          changed = true;
        }
      }
    }
    const digest = createHash("sha256").update(JSON.stringify(Array.from(visited).sort().map((id) => {
      const entry = byId.get(id)!;
      return [entry.id, entry.parentId, entry.resourceType, entry.resourceId,
        entry.title, entry.updatedAt, entry.isDeleted, entry.childCount];
    }))).digest("hex");
    if (digest !== body.expectedSubtreeRevision) {
      return c.json({ error: "子目录内容发生变化，请重新预览", code: "MCP_TREE_VERSION_CONFLICT" }, 409);
    }
  }
  return null;
}

function broadcastDeletedKnowledgeNotes(affectedNodeIds: string[], actorUserId: string): void {
  if (affectedNodeIds.length === 0) return;
  try {
    const db = getDb();
    const affectedNotes: Array<{ resourceId: string; workspaceId: string | null }> = [];
    for (let offset = 0; offset < affectedNodeIds.length; offset += 500) {
      const chunk = affectedNodeIds.slice(offset, offset + 500);
      const placeholders = chunk.map(() => "?").join(",");
      affectedNotes.push(...db.prepare(`
        SELECT resourceId, workspaceId FROM knowledge_tree_nodes
        WHERE resourceType = 'note' AND id IN (${placeholders})
      `).all(...chunk) as Array<{ resourceId: string; workspaceId: string | null }>);
    }

    const notesByWorkspace = new Map<string | null, string[]>();
    for (const note of affectedNotes) {
      const noteIds = notesByWorkspace.get(note.workspaceId) || [];
      noteIds.push(note.resourceId);
      notesByWorkspace.set(note.workspaceId, noteIds);
    }
    for (const [workspaceId, noteIds] of notesByWorkspace) {
      broadcastNotesDeleted(Array.from(new Set(noteIds.filter(Boolean))), {
        actorUserId,
        ...(workspaceId ? { workspaceId } : {}),
        trashed: true,
      });
    }
  } catch (error) {
    // 删除事务已经提交，实时通知失败只能记录，不能把成功删除误报成请求失败。
    console.error("[knowledge-tree] deleted-note broadcast failed:", error);
  }
}

/**
 * 目录树改名不经过笔记保存接口，也要照那里的做法通知打开着的编辑器和列表。
 * 否则编辑器会拿着旧标题、旧版本号继续保存，改名之后写的正文全被判成冲突。
 */
function broadcastRenamedKnowledgeNote(noteId: string, actorUserId: string): void {
  try {
    const db = getDb();
    // 已发布的前端用 note:list-updated 整体覆盖列表项和标签页，少带一个字段就会抹掉星标或锁定标记。
    const note = db.prepare(`
      SELECT id, notebookId, workspaceId, title, contentText, version, updatedAt, isPinned, isLocked, isTrashed, colorMark,
        CASE WHEN EXISTS(SELECT 1 FROM favorites f WHERE f.noteId = notes.id AND f.userId = ?) THEN 1 ELSE 0 END AS isFavorite
      FROM notes WHERE id = ?
    `).get(actorUserId, noteId) as { title: string; contentText: string; version: number; updatedAt: string } | undefined;
    if (!note) return;
    const { version, updatedAt, title, contentText } = note;
    broadcastNoteUpdated(noteId, { version, updatedAt, title, contentText, actorUserId });
    broadcastToUser(actorUserId, { type: "note:list-updated", note, actorUserId, actorConnectionId: null } as never);
  } catch (error) {
    // 改名已经提交，实时通知失败只能记录，不能把成功改名误报成请求失败。
    console.error("[knowledge-tree] renamed-note broadcast failed:", error);
  }
}

app.get("/roles", (c) => c.json({
  roles: [
    { id: "readonly", label: "只读成员", capabilities: ["canView", "canDownload"] },
    { id: "editor", label: "编辑成员", capabilities: ["canView", "canComment", "canCreate", "canEdit", "canDownload"] },
    { id: "maintainer", label: "维护成员", capabilities: ["canView", "canComment", "canCreate", "canEdit", "canDelete", "canMove", "canDownload"] },
    { id: "admin", label: "管理员", capabilities: ["canView", "canComment", "canCreate", "canEdit", "canDelete", "canMove", "canDownload", "canReshare", "canManageMembers"] },
  ],
}));

app.get("/", (c) => {
  try {
    const db = getDb();
    const userId = userIdOf(c);
    const workspaceId = workspaceIdOf(c);
    const includeDeleted = c.req.query("includeDeleted") === "1";
    return respondWithTree(
      c,
      db,
      ["owned", userId, workspaceId, includeDeleted],
      () => listKnowledgeTree({ userId, workspaceId, includeDeleted, db }),
      (nodes) => {
        if (!hasAnyPasswordProtectedFolders(db)) {
          const passwordAuthorizedNotes: Array<{ noteId: string; folderIds: string[] }> = [];
          for (const node of nodes) {
            if (node.resourceType === "note" && !node.isDeleted) {
              passwordAuthorizedNotes.push({ noteId: node.resourceId, folderIds: [] });
            }
          }
          return { passwordAuthorizedNotes };
        }
        const unlocked = resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"));
        const authorized = resolvePasswordAuthorizedNotes(db,
          workspaceId ? `workspace:${workspaceId}` : `personal:${userId}`, unlocked);
        return {
          passwordAuthorizedNotes: nodes.filter((node) => node.resourceType === "note" && authorized.has(node.resourceId))
            .map((node) => ({ noteId: node.resourceId, folderIds: authorized.get(node.resourceId)! })),
        };
      },
    );
  } catch (error) {
    return mapError(c, error);
  }
});

app.get("/shared-with-me", (c) => {
  try {
    const db = getDb();
    const userId = userIdOf(c);
    const workspaceId = workspaceIdOf(c);
    return respondWithTree(c, db, ["shared", userId, workspaceId], () => listSharedKnowledgeTree({ userId, workspaceId, db }));
  } catch (error) {
    return mapError(c, error);
  }
});

function normalizeKnowledgeImportPath(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((segment) => typeof segment === "string"
      ? segment
        .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/^[\s.]+|[\s.]+$/g, "")
        .slice(0, 120)
        .trim()
      : "")
    .filter(Boolean)
    .slice(0, 32);
}

function ensureKnowledgeImportNotebookPath(
  actorUserId: string,
  workspaceId: string | null,
  segments: string[],
): { notebookId: string | null; treeNodeId: string | null } {
  const db = getDb();
  let parentNotebookId: string | null = null;
  let parentTreeNodeId: string | null = null;

  for (const segment of segments) {
    if (parentTreeNodeId) {
      const access = resolveKnowledgeNodeAccess(parentTreeNodeId, actorUserId, db);
      if (!hasKnowledgeCapability(access, "canCreate")) {
        throw new KnowledgeTreeError(
          "KNOWLEDGE_CAPABILITY_FORBIDDEN",
          403,
          "没有在目标目录创建文件的权限",
          { required: "canCreate" },
        );
      }
    }

    const existing = (workspaceId
      ? db.prepare(`
          SELECT id FROM notebooks
          WHERE workspaceId = ? AND parentId IS ? AND name = ? AND isDeleted = 0
          ORDER BY createdAt, id LIMIT 1
        `).get(workspaceId, parentNotebookId, segment)
      : db.prepare(`
          SELECT id FROM notebooks
          WHERE userId = ? AND workspaceId IS NULL AND parentId IS ? AND name = ? AND isDeleted = 0
          ORDER BY createdAt, id LIMIT 1
        `).get(actorUserId, parentNotebookId, segment)
    ) as { id: string } | undefined;

    if (existing) {
      parentNotebookId = existing.id;
      parentTreeNodeId = `notebook:${existing.id}`;
      continue;
    }

    const notebookId = randomUUID();
    const orderRow = (parentTreeNodeId
      ? db.prepare("SELECT COALESCE(MAX(sortOrder), -1) AS value FROM knowledge_tree_nodes WHERE parentId = ? AND isDeleted = 0")
          .get(parentTreeNodeId)
      : db.prepare("SELECT COALESCE(MAX(sortOrder), -1) AS value FROM knowledge_tree_nodes WHERE scopeKey = ? AND parentId IS NULL AND isDeleted = 0")
          .get(workspaceId ? `workspace:${workspaceId}` : `personal:${actorUserId}`)
    ) as { value: number } | undefined;
    const order = Number(orderRow?.value ?? -1) + 1;

    db.prepare(`
      INSERT INTO notebooks (id, userId, workspaceId, parentId, name, icon, sortOrder)
      VALUES (?, ?, ?, ?, ?, '📁', ?)
    `).run(notebookId, actorUserId, workspaceId, parentNotebookId, segment, order);
    parentNotebookId = notebookId;
    parentTreeNodeId = `notebook:${notebookId}`;
  }

  return { notebookId: parentNotebookId, treeNodeId: parentTreeNodeId };
}

app.post("/files/link", async (c) => {
  try {
    const actorUserId = userIdOf(c);
    if (!actorUserId) return c.json({ error: "未授权" }, 401);
    const workspaceId = workspaceIdOf(c);
    if (workspaceId
      && !isSystemAdmin(actorUserId)
      && !hasRole(getUserWorkspaceRole(workspaceId, actorUserId), "editor")) {
      return c.json({ error: "没有在当前工作区导入文件的权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN" }, 403);
    }

    const body = await c.req.json().catch(() => ({})) as {
      fileId?: unknown;
      notebookPath?: unknown;
    };
    const fileId = typeof body.fileId === "string" ? body.fileId.trim() : "";
    if (!fileId) return c.json({ error: "fileId 必填", code: "KNOWLEDGE_FILE_ID_REQUIRED" }, 400);

    const db = getDb();
    const attachment = db.prepare(`
      SELECT id, userId, workspaceId, filename
      FROM attachments WHERE id = ?
    `).get(fileId) as {
      id: string;
      userId: string;
      workspaceId: string | null;
      filename: string;
    } | undefined;
    if (!attachment
      || (attachment.workspaceId || null) !== workspaceId
      || (!workspaceId && attachment.userId !== actorUserId)) {
      return c.json({ error: "文件不存在或不属于当前空间", code: "KNOWLEDGE_FILE_SCOPE_MISMATCH" }, 404);
    }

    const path = normalizeKnowledgeImportPath(body.notebookPath);
    const target = ensureKnowledgeImportNotebookPath(actorUserId, workspaceId, path);
    if (target.treeNodeId) {
      const access = resolveKnowledgeNodeAccess(target.treeNodeId, actorUserId, db);
      if (!hasKnowledgeCapability(access, "canCreate")) {
        return c.json({ error: "没有在目标目录创建文件的权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN" }, 403);
      }
    }

    const scopeKey = workspaceId ? `workspace:${workspaceId}` : `personal:${actorUserId}`;
    const existing = db.prepare(`
      SELECT id, scopeKey FROM knowledge_tree_nodes
      WHERE resourceType = 'file' AND resourceId = ?
      LIMIT 1
    `).get(fileId) as { id: string; scopeKey: string } | undefined;

    let nodeId: string;
    if (existing) {
      if (existing.scopeKey !== scopeKey) {
        return c.json({ error: "文件目录作用域不一致", code: "KNOWLEDGE_FILE_SCOPE_MISMATCH" }, 409);
      }
      nodeId = existing.id;
      db.prepare(`
        UPDATE knowledge_tree_nodes
        SET parentId = ?, isDeleted = 0, deletedAt = NULL, updatedAt = datetime('now')
        WHERE id = ?
      `).run(target.treeNodeId, nodeId);
    } else {
      nodeId = `file:${fileId}`;
      const sortOrderRow = (target.treeNodeId
        ? db.prepare("SELECT COALESCE(MAX(sortOrder), -1) AS value FROM knowledge_tree_nodes WHERE parentId = ? AND isDeleted = 0")
            .get(target.treeNodeId)
        : db.prepare("SELECT COALESCE(MAX(sortOrder), -1) AS value FROM knowledge_tree_nodes WHERE scopeKey = ? AND parentId IS NULL AND isDeleted = 0")
            .get(scopeKey)
      ) as { value: number } | undefined;
      const sortOrder = Number(sortOrderRow?.value ?? -1) + 1;
      db.prepare(`
        INSERT INTO knowledge_tree_nodes (
          id, userId, workspaceId, scopeKey, parentId, nodeType, resourceType,
          resourceId, sortOrder, isExpanded, isDeleted
        ) VALUES (?, ?, ?, ?, ?, 'file', 'file', ?, ?, 1, 0)
      `).run(nodeId, attachment.userId, workspaceId, scopeKey, target.treeNodeId, fileId, sortOrder);
    }

    const refreshed = listKnowledgeTree({ userId: actorUserId, workspaceId })
      .find((node) => node.id === nodeId);
    return c.json(refreshed || {
      id: nodeId,
      resourceType: "file",
      resourceId: fileId,
      title: attachment.filename,
    }, existing ? 200 : 201);
  } catch (error) {
    return mapError(c, error);
  }
});

app.post("/nodes", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const nodeType = body.nodeType;
    if (typeof body.parentId === "string" && body.parentId) {
      const conflict = verifyTreePreconditions(c, body.parentId, body);
      if (conflict) return conflict;
    }
    if (!["folder", "note", "markdown", "word", "ppt", "mindmap", "sheet", "excel"].includes(nodeType)) {
      return c.json({ error: "不支持的节点类型", code: "KNOWLEDGE_NODE_TYPE_UNSUPPORTED" }, 400);
    }
    if (nodeType === "excel" && !isExcelWorkbookCreationEnabled()) {
      return c.json({ error: "Excel 表格尚未在此服务器开放", code: "EXCEL_WORKBOOK_DISABLED" }, 403);
    }
    const parentId = typeof body.parentId === "string" && body.parentId ? body.parentId : null;
    if (nodeType === "mindmap") {
      const parent = parentId
        ? getDb().prepare("SELECT workspaceId FROM knowledge_tree_nodes WHERE id = ?").get(parentId) as { workspaceId: string | null } | undefined
        : undefined;
      const targetWorkspaceId = parent ? parent.workspaceId : workspaceIdOf(c);
      if (targetWorkspaceId && !isFeatureEnabled(resolveWorkspaceFeatures(targetWorkspaceId), "mindmaps")) {
        return c.json({ error: "该功能在当前工作区已被管理员关闭", code: "FEATURE_DISABLED", feature: "mindmaps" }, 403);
      }
    }
    const node = createKnowledgeChild({
      actorUserId: userIdOf(c),
      workspaceId: workspaceIdOf(c),
      parentId,
      nodeType,
      title: typeof body.title === "string" ? body.title : "",
      sheetData: body.sheetData,
      excelData: body.excelData,
      contentFormat: body.contentFormat === "plaintext" ? "plaintext" : undefined,
    });
    return c.json(node, 201);
  } catch (error) {
    return mapError(c, error);
  }
});

app.patch("/nodes/:nodeId", async (c) => {
  try {
    const db = getDb();
    const nodeId = c.req.param("nodeId");
    const access = resolveKnowledgeNodeAccess(nodeId, userIdOf(c), db);
    const body = await c.req.json().catch(() => ({}));
    const title = typeof body.title === "string" ? body.title.trim() : undefined;
    const conflict = verifyTreePreconditions(c, nodeId, body);
    if (conflict) return conflict;
    const isExpanded = typeof body.isExpanded === "boolean" || body.isExpanded === 0 || body.isExpanded === 1
      ? Number(Boolean(body.isExpanded))
      : undefined;
    if (title !== undefined && !hasKnowledgeCapability(access, "canEdit")) {
      return c.json({ error: "没有重命名权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canEdit" }, 403);
    }
    if (isExpanded !== undefined && !access.capabilities.canView) {
      return c.json({ error: "权限不足", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canView" }, 403);
    }
    const node = db.prepare("SELECT resourceType, resourceId FROM knowledge_tree_nodes WHERE id = ? AND isDeleted = 0")
      .get(nodeId) as { resourceType: string; resourceId: string } | undefined;
    if (!node) return c.json({ error: "内容节点不存在", code: "KNOWLEDGE_NODE_NOT_FOUND" }, 404);
    let renamedNote = false;
    yFollowVersionOnlyWrite(() => db.transaction(() => {
      if (title !== undefined) {
        if (!title) throw new KnowledgeTreeError("KNOWLEDGE_TITLE_REQUIRED", 400, "名称不能为空");
        if (node.resourceType === "notebook") {
          db.prepare("UPDATE notebooks SET name = ?, updatedAt = datetime('now') WHERE id = ?").run(title, node.resourceId);
          if (node.resourceId.startsWith(MINDMAP_LEGACY_NOTEBOOK_PREFIX)) {
            db.prepare("UPDATE mindmap_folders SET name = ?, updatedAt = datetime('now') WHERE id = ?")
              .run(title, node.resourceId.slice(MINDMAP_LEGACY_NOTEBOOK_PREFIX.length));
          }
        } else if (node.resourceType === "note") {
          db.prepare("UPDATE notes SET title = ?, version = version + 1, updatedAt = datetime('now') WHERE id = ?").run(title, node.resourceId);
          renamedNote = true;
        } else if (node.resourceType === "mindmap") {
          db.prepare("UPDATE mindmaps SET title = ?, updatedAt = datetime('now') WHERE id = ?").run(title, node.resourceId);
        } else if (node.resourceType === "file") {
          if (title.length > 255 || /[\\/\u0000-\u001f]/.test(title)) {
            throw new KnowledgeTreeError("KNOWLEDGE_FILE_NAME_INVALID", 400, "文件名包含非法字符或过长");
          }
          db.prepare("UPDATE attachments SET filename = ? WHERE id = ?").run(title, node.resourceId);
        }
      }
      if (isExpanded !== undefined) {
        db.prepare("UPDATE knowledge_tree_nodes SET isExpanded = ?, updatedAt = datetime('now') WHERE id = ?")
          .run(isExpanded, nodeId);
        if (node.resourceType === "notebook") {
          db.prepare("UPDATE notebooks SET isExpanded = ? WHERE id = ?").run(isExpanded, node.resourceId);
        }
      }
    })());
    if (renamedNote) broadcastRenamedKnowledgeNote(node.resourceId, userIdOf(c));
    const refreshed = listKnowledgeTree({ userId: userIdOf(c), workspaceId: workspaceIdOf(c) })
      .find((entry) => entry.id === nodeId);
    return c.json(refreshed || { success: true });
  } catch (error) {
    return mapError(c, error);
  }
});

app.put("/nodes/:nodeId/move", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const conflict = verifyTreePreconditions(c, c.req.param("nodeId"), body, true);
    if (conflict) return conflict;
    const parentId = typeof body.parentId === "string" && body.parentId ? body.parentId : null;
    const locked = requireUnlockedBeforeMove(c, [c.req.param("nodeId")], parentId);
    if (locked) return locked;
    const node = yFollowVersionOnlyWrite(() => moveKnowledgeNode({
      actorUserId: userIdOf(c),
      nodeId: c.req.param("nodeId"),
      parentId,
      sortOrder: typeof body.sortOrder === "number" ? body.sortOrder : undefined,
    }));
    return c.json(node);
  } catch (error) {
    return mapError(c, error);
  }
});

app.put("/batch/move", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    if (body.parentId !== null && (typeof body.parentId !== "string" || !body.parentId.trim())) {
      return c.json({ error: "parentId 必须是非空字符串或 null", code: "KNOWLEDGE_BATCH_PARENT_INVALID" }, 400);
    }
    const parentId = body.parentId === null ? null : body.parentId.trim();
    const locked = requireUnlockedBeforeMove(c, reduceKnowledgeTreeSelection(body.nodeIds), parentId);
    if (locked) return locked;
    return c.json(yFollowVersionOnlyWrite(() => moveKnowledgeNodesBatch({
      actorUserId: userIdOf(c),
      nodeIds: body.nodeIds,
      parentId,
    })));
  } catch (error) {
    return mapError(c, error);
  }
});

app.put("/reorder", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    if (!Array.isArray(body.items)) return c.json({ error: "items is required" }, 400);
    return c.json(reorderKnowledgeNodes({ actorUserId: userIdOf(c), items: body.items }));
  } catch (error) {
    return mapError(c, error);
  }
});

app.delete("/nodes/:nodeId", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const conflict = verifyTreePreconditions(c, c.req.param("nodeId"), body, true);
    if (conflict) return conflict;
    const mode = c.req.query("mode") === "promote" ? "promote" : "subtree";
    const actorUserId = userIdOf(c);
    const nodeId = c.req.param("nodeId");
    const db = getDb();
    if (mode === "promote") {
      // 保留子内容就是把它们移到上一级。它们的来源和去向都一样，查一个就够。
      const child = db.prepare(`
        SELECT child.id, node.parentId AS toParentId
        FROM knowledge_tree_nodes child
        JOIN knowledge_tree_nodes node ON node.id = child.parentId
        WHERE node.id = ? AND child.isDeleted = 0
        LIMIT 1
      `).get(nodeId) as { id: string; toParentId: string | null } | undefined;
      const locked = child && requireUnlockedBeforeMove(c, [child.id], child.toParentId);
      if (locked) return locked;
    }
    const result = yFollowVersionOnlyWrite(() => deleteKnowledgeNode({
      actorUserId,
      nodeId,
      mode,
      db,
    }));

    // DELETE /knowledge-tree returns tree-node ids. Resolve the affected
    // note resource ids after the soft delete (tree rows intentionally
    // remain as tombstones) and reuse the existing privacy-safe batch
    // realtime event: the actor receives exact ids, workspace peers only
    // receive a generic invalidation signal.
    broadcastDeletedKnowledgeNotes(result.affectedNodeIds, actorUserId);

    return c.json(result);
  } catch (error) {
    return mapError(c, error);
  }
});

app.post("/batch/delete", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const actorUserId = userIdOf(c);
    const db = getDb();
    const result = deleteKnowledgeNodesBatch({ actorUserId, nodeIds: body.nodeIds, db });

    broadcastDeletedKnowledgeNotes(result.affectedNodeIds, actorUserId);

    return c.json(result);
  } catch (error) {
    return mapError(c, error);
  }
});

app.post("/nodes/:nodeId/restore", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const conflict = verifyTreePreconditions(c, c.req.param("nodeId"), body, true);
    if (conflict) return conflict;
    return c.json(restoreKnowledgeNode({
      actorUserId: userIdOf(c),
      nodeId: c.req.param("nodeId"),
      includeSubtree: body.includeSubtree !== false,
    }));
  } catch (error) {
    return mapError(c, error);
  }
});

function notebookPasswordTarget(nodeId: string, userId: string) {
  const db = getDb();
  ensureKnowledgeTreePasswordTable(db);
  const access = resolveKnowledgeNodeAccess(nodeId, userId, db);
  const node = db.prepare(`
    SELECT resourceId FROM knowledge_tree_nodes
    WHERE id = ? AND resourceType = 'notebook' AND isDeleted = 0
  `).get(nodeId) as { resourceId: string } | undefined;
  if (!node) throw new KnowledgeTreeError("KNOWLEDGE_FOLDER_NOT_FOUND", 404, "文件夹不存在");
  return { db, access, notebookId: node.resourceId };
}

function passwordDigest(password: string): string {
  return createHash("sha256").update(password, "utf8").digest("base64");
}

app.post("/nodes/:nodeId/unlock", async (c) => {
  try {
    const target = notebookPasswordTarget(c.req.param("nodeId"), userIdOf(c));
    if (!target.access.capabilities.canView) {
      return c.json({ error: "没有查看权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN" }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const password = typeof body.password === "string" ? body.password : "";
    const row = target.db.prepare("SELECT passwordHash, passwordVersion FROM notebook_passwords WHERE notebookId = ?")
      .get(target.notebookId) as { passwordHash: string; passwordVersion: number } | undefined;
    if (!row) {
      return c.json({
        success: true,
        isPasswordProtected: false,
        unlockToken: signFolderUnlockToken({
          userId: userIdOf(c),
          nodeId: c.req.param("nodeId"),
          notebookId: target.notebookId,
          passwordVersion: 0,
        }),
      });
    }
    if (!password || !(await bcrypt.compare(passwordDigest(password), row.passwordHash))) {
      return c.json({ error: "密码错误", code: "FOLDER_PASSWORD_INVALID" }, 403);
    }
    return c.json({
      success: true,
      isPasswordProtected: true,
      unlockToken: signFolderUnlockToken({
        userId: userIdOf(c),
        nodeId: c.req.param("nodeId"),
        notebookId: target.notebookId,
        passwordVersion: row.passwordVersion,
      }),
    });
  } catch (error) {
    return mapError(c, error);
  }
});

app.put("/nodes/:nodeId/password", async (c) => {
  try {
    const target = notebookPasswordTarget(c.req.param("nodeId"), userIdOf(c));
    if (!target.access.capabilities.canManageMembers) {
      return c.json({ error: "没有密码管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN" }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    if (newPassword.length < 4 || newPassword.length > 64 || !newPassword.trim()) {
      return c.json({ error: "密码长度需为 4–64 个字符", code: "FOLDER_PASSWORD_INVALID_LENGTH" }, 400);
    }
    const current = target.db.prepare("SELECT passwordHash, passwordVersion FROM notebook_passwords WHERE notebookId = ?")
      .get(target.notebookId) as { passwordHash: string; passwordVersion: number } | undefined;
    if (current && (!currentPassword || !(await bcrypt.compare(passwordDigest(currentPassword), current.passwordHash)))) {
      return c.json({ error: "当前密码错误", code: "FOLDER_PASSWORD_CURRENT_INVALID" }, 403);
    }
    const passwordHash = await bcrypt.hash(passwordDigest(newPassword), 10);
    const nextVersion = (current?.passwordVersion || 0) + 1;
    target.db.transaction(() => {
      target.db.prepare(`
        INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion, updatedAt)
        VALUES (?, ?, ?, datetime('now'))
        ON CONFLICT(notebookId) DO UPDATE SET
          passwordHash = excluded.passwordHash,
          passwordVersion = excluded.passwordVersion,
          updatedAt = datetime('now')
      `).run(target.notebookId, passwordHash, nextVersion);
      target.db.prepare("UPDATE knowledge_tree_nodes SET isExpanded = 0, updatedAt = datetime('now') WHERE id = ?")
        .run(c.req.param("nodeId"));
      target.db.prepare("UPDATE notebooks SET isExpanded = 0, updatedAt = datetime('now') WHERE id = ?")
        .run(target.notebookId);
    })();
    return c.json({ success: true, isPasswordProtected: true });
  } catch (error) {
    return mapError(c, error);
  }
});

app.delete("/nodes/:nodeId/password", async (c) => {
  try {
    const target = notebookPasswordTarget(c.req.param("nodeId"), userIdOf(c));
    if (!target.access.capabilities.canManageMembers) {
      return c.json({ error: "没有密码管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN" }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const current = target.db.prepare("SELECT passwordHash FROM notebook_passwords WHERE notebookId = ?")
      .get(target.notebookId) as { passwordHash: string } | undefined;
    if (!current) {
      return c.json({ success: true, isPasswordProtected: false });
    }
    if (!currentPassword || !(await bcrypt.compare(passwordDigest(currentPassword), current.passwordHash))) {
      return c.json({ error: "当前密码错误", code: "FOLDER_PASSWORD_CURRENT_INVALID" }, 403);
    }
    const removed = target.db.prepare(`
      DELETE FROM notebook_passwords
      WHERE notebookId = ? AND passwordHash = ?
    `).run(target.notebookId, current.passwordHash);
    if (removed.changes === 0) {
      return c.json({
        error: "文件夹密码已变更，请重新输入当前密码",
        code: "FOLDER_PASSWORD_CHANGED",
      }, 409);
    }
    return c.json({ success: true, isPasswordProtected: false });
  } catch (error) {
    return mapError(c, error);
  }
});

app.get("/nodes/:nodeId/permissions", (c) => {
  try {
    const nodeId = c.req.param("nodeId");
    const access = resolveKnowledgeNodeAccess(nodeId, userIdOf(c));
    if (!access.capabilities.canManageMembers) {
      return c.json({ error: "没有成员管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canManageMembers" }, 403);
    }
    return c.json({ ...listKnowledgeNodeRoles(nodeId), currentUserAccess: access });
  } catch (error) {
    return mapError(c, error);
  }
});

app.put("/nodes/:nodeId/permissions", async (c) => {
  try {
    const nodeId = c.req.param("nodeId");
    const actorUserId = userIdOf(c);
    const access = resolveKnowledgeNodeAccess(nodeId, actorUserId);
    if (!access.capabilities.canManageMembers) {
      return c.json({ error: "没有成员管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canManageMembers" }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const preset = parseKnowledgeRolePreset(body.rolePreset);
    if (!preset) return c.json({ error: "无效角色预设", code: "KNOWLEDGE_ROLE_INVALID" }, 400);
    const subject = resolveKnowledgePermissionSubject(String(body.subject || body.userId || ""));
    if (!subject) return c.json({ error: "用户不存在", code: "KNOWLEDGE_PERMISSION_USER_NOT_FOUND" }, 404);
    const row = setKnowledgeNodeRole({
      nodeId,
      targetUserId: subject.id,
      rolePreset: preset,
      actorUserId,
    });
    const db = getDb();
    const scope = db.prepare("SELECT workspaceId FROM knowledge_tree_nodes WHERE id=?").get(nodeId) as { workspaceId: string | null } | undefined;
    if (scope?.workspaceId) {
      notifyWorkspaceGroupAclChanged(db, scope.workspaceId);
      // Explicit share targets can intentionally be outside the workspace.
      broadcastToUser(subject.id, { type: "workspace:permissions-changed", workspaceId: scope.workspaceId });
    }
    return c.json({ ...row, user: subject, effective: resolveKnowledgeNodeAccess(nodeId, subject.id) });
  } catch (error) {
    return mapError(c, error);
  }
});

app.delete("/nodes/:nodeId/permissions/:userId", (c) => {
  try {
    const nodeId = c.req.param("nodeId");
    const actorUserId = userIdOf(c);
    const access = resolveKnowledgeNodeAccess(nodeId, actorUserId);
    if (!access.capabilities.canManageMembers) {
      return c.json({ error: "没有成员管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canManageMembers" }, 403);
    }
    const targetUserId = c.req.param("userId");
    const removed = clearKnowledgeNodeRole({ nodeId, targetUserId, actorUserId });
    const db = getDb();
    const scope = db.prepare("SELECT workspaceId FROM knowledge_tree_nodes WHERE id=?").get(nodeId) as { workspaceId: string | null } | undefined;
    if (scope?.workspaceId && removed) notifyWorkspaceGroupAclChanged(db, scope.workspaceId);
    return c.json({
      success: true,
      removed,
      effective: resolveKnowledgeNodeAccess(nodeId, targetUserId),
    });
  } catch (error) {
    return mapError(c, error);
  }
});

// P2：按工作区用户组批量授予目录权限
app.post("/nodes/:nodeId/permissions/grant-group", async (c) => {
  try {
    const nodeId = c.req.param("nodeId");
    const actorUserId = userIdOf(c);
    const access = resolveKnowledgeNodeAccess(nodeId, actorUserId);
    if (!access.capabilities.canManageMembers) {
      return c.json({ error: "没有成员管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canManageMembers" }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
    const preset = parseKnowledgeRolePreset(body.rolePreset);
    if (!groupId || !preset) {
      return c.json({ error: "请选择有效的用户组和角色预设", code: "INVALID_PAYLOAD" }, 400);
    }

    const db = getDb();
    const nodeRow = db
      .prepare("SELECT id, workspaceId FROM knowledge_tree_nodes WHERE id = ? AND isDeleted = 0")
      .get(nodeId) as { id: string; workspaceId: string | null } | undefined;
    if (!nodeRow || !nodeRow.workspaceId) {
      return c.json({ error: "仅工作区内的目录支持按用户组授权", code: "WORKSPACE_NODE_REQUIRED" }, 400);
    }

    if (isWorkspaceGroupReplica(db, nodeRow.workspaceId)) {
      return c.json({ error: "团队用户组由同步服务器管理，请在线登录服务端操作。", code: "WORKSPACE_GROUP_REQUIRES_SERVER" }, 409);
    }

    const groupRow = db
      .prepare("SELECT id, name, workspaceId FROM workspace_groups WHERE id = ? AND workspaceId = ?")
      .get(groupId, nodeRow.workspaceId) as { id: string; name: string; workspaceId: string } | undefined;
    if (!groupRow) {
      return c.json({ error: "用户组不存在或不属于当前工作区", code: "GROUP_NOT_FOUND" }, 404);
    }
    if (!db.prepare(`SELECT 1 FROM knowledge_tree_nodes n JOIN workspace_groups g ON g.workspaceId=n.workspaceId
      WHERE n.id=? AND g.id=? AND ${canonicalGroupNodeScopeSql("n", "g")}`).get(nodeId, groupId)) {
      return c.json({ error: "目录所属工作区已变更，请刷新后重试。", code: "WORKSPACE_GROUP_SCOPE_CHANGED" }, 409);
    }


    const members = db
      .prepare(
        `SELECT gm.userId
         FROM workspace_group_members gm
         JOIN workspace_members wm ON wm.workspaceId = ? AND wm.userId = gm.userId
         JOIN users u ON u.id = gm.userId
         WHERE gm.groupId = ? AND u.isDisabled = 0`,
      )
      .all(nodeRow.workspaceId, groupId) as Array<{ userId: string }>;

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO knowledge_tree_group_acl(nodeId,groupId,rolePreset,grantedBy)
        VALUES (?,?,?,?)
        ON CONFLICT(nodeId,groupId) DO UPDATE SET
          rolePreset=excluded.rolePreset,grantedBy=excluded.grantedBy,updatedAt=datetime('now')
      `).run(nodeId, groupId, preset, actorUserId);
      restrictKnowledgeNodeAccess({ nodeId, actorUserId, db });
      db.prepare(`
        INSERT INTO knowledge_tree_history(id,nodeId,action,actorUserId,metadata)
        VALUES (?,?,'permission_set',?,?)
      `).run(randomUUID(), nodeId, actorUserId, JSON.stringify({ groupId, groupName: groupRow.name, rolePreset: preset, dynamicGroup: true }));
    });
    tx();
    notifyWorkspaceGroupAclChanged(db, nodeRow.workspaceId);

    return c.json({
      success: true,
      groupId: groupRow.id,
      groupName: groupRow.name,
      rolePreset: preset,
      appliedCount: members.length,
    });
  } catch (error) {
    return mapError(c, error);
  }
});

/** Remove only the group contribution; individual ACL rows are independent. */
app.delete("/nodes/:nodeId/permissions/group/:groupId", (c) => {
  try {
    const nodeId = c.req.param("nodeId");
    const groupId = c.req.param("groupId");
    const actorUserId = userIdOf(c);
    if (!resolveKnowledgeNodeAccess(nodeId, actorUserId).capabilities.canManageMembers) {
      return c.json({ error: "没有成员管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canManageMembers" }, 403);
    }
    const db = getDb();
    const grant = db.prepare(`
      SELECT g.workspaceId,g.name FROM knowledge_tree_group_acl a
      JOIN workspace_groups g ON g.id=a.groupId
      JOIN knowledge_tree_nodes n ON n.id=a.nodeId AND n.workspaceId=g.workspaceId AND n.isDeleted=0
      WHERE a.nodeId=? AND a.groupId=?
    `).get(nodeId, groupId) as { workspaceId: string; name: string } | undefined;
    if (!grant) return c.json({ success: true, removed: false });
    if (isWorkspaceGroupReplica(db, grant.workspaceId)) {
      return c.json({ error: "团队用户组由同步服务器管理，请在线登录服务端操作。", code: "WORKSPACE_GROUP_REQUIRES_SERVER" }, 409);
    }
    db.transaction(() => {
      db.prepare("DELETE FROM knowledge_tree_group_acl WHERE nodeId=? AND groupId=?").run(nodeId, groupId);
      // A restricted boundary must not reopen implicitly when the last group grant disappears.
      // Owners can explicitly restore inheritance from the existing access-mode controls.
      db.prepare("UPDATE knowledge_tree_access_policies SET isExplicit=1, updatedAt=datetime('now') WHERE nodeId=? AND accessMode='restricted'").run(nodeId);
      db.prepare(`
        INSERT INTO knowledge_tree_history(id,nodeId,action,actorUserId,metadata)
        VALUES (?,?,'permission_clear',?,?)
      `).run(randomUUID(), nodeId, actorUserId, JSON.stringify({ groupId, groupName: grant.name, dynamicGroup: true }));
    })();
    notifyWorkspaceGroupAclChanged(db, grant.workspaceId);
    return c.json({ success: true, removed: true });
  } catch (error) {
    return mapError(c, error);
  }
});

// P2：查询指定成员在当前节点上的最终生效权限诊断（仅管理员可查）
app.get("/nodes/:nodeId/permissions/effective", (c) => {
  try {
    const nodeId = c.req.param("nodeId");
    const actorUserId = userIdOf(c);
    const actorAccess = resolveKnowledgeNodeAccess(nodeId, actorUserId);
    if (!actorAccess.capabilities.canManageMembers) {
      return c.json({ error: "没有成员管理权限", code: "KNOWLEDGE_CAPABILITY_FORBIDDEN", required: "canManageMembers" }, 403);
    }
    const targetUserId = (c.req.query("userId") || "").trim();
    if (!targetUserId) {
      return c.json({ error: "缺少 userId 参数", code: "INVALID_PAYLOAD" }, 400);
    }

    const db = getDb();
    const userRow = db
      .prepare("SELECT id, username, displayName FROM users WHERE id = ?")
      .get(targetUserId) as { id: string; username: string; displayName: string | null } | undefined;
    if (!userRow) {
      return c.json({ error: "用户不存在", code: "USER_NOT_FOUND" }, 404);
    }

    const nodeRow = db
      .prepare("SELECT id, workspaceId FROM knowledge_tree_nodes WHERE id = ?")
      .get(nodeId) as { id: string; workspaceId: string | null } | undefined;
    const effective = resolveKnowledgeNodeAccess(nodeId, targetUserId, db);
    const workspaceRoleRow = nodeRow?.workspaceId
      ? (db
          .prepare("SELECT role FROM workspace_members WHERE workspaceId = ? AND userId = ?")
          .get(nodeRow.workspaceId, targetUserId) as { role: string } | undefined)
      : undefined;
    const sourceNode = effective.sourceNodeId
      ? (db
          .prepare(
            `SELECT CASE
               WHEN n.resourceType = 'notebook' THEN COALESCE(nb.name, '未命名文件夹')
               WHEN n.resourceType = 'note' THEN COALESCE(note.title, '无标题笔记')
               WHEN n.resourceType = 'mindmap' THEN COALESCE(mm.title, n.resourceId)
               WHEN n.resourceType = 'file' THEN COALESCE(f.filename, n.resourceId)
               ELSE n.resourceId
             END AS title
             FROM knowledge_tree_nodes n
             LEFT JOIN notebooks nb ON n.resourceType = 'notebook' AND nb.id = n.resourceId
             LEFT JOIN notes note ON n.resourceType = 'note' AND note.id = n.resourceId
             LEFT JOIN mindmaps mm ON n.resourceType = 'mindmap' AND mm.id = n.resourceId
             LEFT JOIN files f ON n.resourceType = 'file' AND f.id = n.resourceId
             WHERE n.id = ?`,
          )
          .get(effective.sourceNodeId) as { title: string } | undefined)
      : undefined;

    let explanation = "无访问权限";
    if (effective.source === "owner") {
      explanation = "作为资源所有者或空间管理员，拥有全部管理权限";
    } else if (!effective.capabilities.canView && (effective.source === "direct" || effective.source === "inherited")) {
      explanation = `已被显式禁止访问（来源：${sourceNode?.title || "当前节点"}）`;
    } else if (effective.sourceGroupId) {
      const group = db.prepare("SELECT name FROM workspace_groups WHERE id=?").get(effective.sourceGroupId) as { name: string } | undefined;
      explanation = `来自动态用户组「${group?.name || ""}」的${effective.source === "direct" ? "当前节点" : "上级目录"}授权（预设：${effective.rolePreset}）`;
    } else if (effective.source === "direct") {
      explanation = `来自当前节点的独立授权（预设：${effective.rolePreset}），覆盖工作区默认角色`;
    } else if (effective.source === "inherited") {
      explanation = `继承自上级目录「${sourceNode?.title || "父目录"}」的授权（预设：${effective.rolePreset}）`;
    } else if (effective.source === "legacy") {
      explanation = workspaceRoleRow
        ? `沿用工作区基础角色「${workspaceRoleRow.role}」的默认权限`
        : "沿用历史共享权限";
    }

    return c.json({
      user: { id: userRow.id, username: userRow.username, displayName: userRow.displayName },
      workspaceRole: workspaceRoleRow?.role ?? null,
      effective,
      sourceNodeTitle: sourceNode?.title ?? null,
      explanation,
    });
  } catch (error) {
    return mapError(c, error);
  }
});

app.get("/nodes/:nodeId/history", (c) => {
  try {
    return c.json({ history: listKnowledgeTreeHistory(c.req.param("nodeId"), userIdOf(c)) });
  } catch (error) {
    return mapError(c, error);
  }
});

export default app;
