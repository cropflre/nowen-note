import type Database from "better-sqlite3";
import { ensureKnowledgeTreeTables } from "../db/knowledgeTreeMigration.js";
import { ensureKnowledgeTreePasswordTable } from "../db/knowledgeTreePasswordMigration.js";
import {
  hasAnyPasswordProtectedFolders,
  listLockedFolderNodeIdsForTreeNode,
  resolveUnlockedFolderNodeIds,
} from "../lib/knowledgeTreePasswordAccess.js";
import { resolveKnowledgeNodeAccess } from "./knowledgeCapabilities.js";

const ACTION_LABELS = {
  create: "创建了内容",
  move: "移动了位置",
  reorder: "调整了位置",
  delete_subtree: "删除了目录或文档",
  delete_promote: "移除了目录",
  restore: "恢复了内容",
  permission_set: "更新了目录权限",
  permission_clear: "移除了目录权限",
  issue_created: "创建了议题",
  issue_commented: "回复了议题",
  issue_closed: "关闭了议题",
  issue_reopened: "重新打开了议题",
  issue_started: "开始处理了议题",
  issue_returned: "将议题退回待处理",
  member_joined: "加入了工作区",
  member_added: "添加了成员",
  member_removed: "移除了成员",
  member_left: "退出了工作区",
  member_role_changed: "调整了成员角色",
  owner_transferred: "转让了所有权",
  group_created: "创建了用户组",
  group_updated: "更新了用户组",
  group_deleted: "删除了用户组",
  group_member_added: "向用户组添加了成员",
  group_member_removed: "从用户组移除了成员",
} as const;

export type WorkspaceActivityCategory = "all" | "docs" | "issues" | "members" | "permissions";
type ActionCode = keyof typeof ACTION_LABELS;

interface ActivityRow {
  id: string;
  category: Exclude<WorkspaceActivityCategory, "all">;
  actionCode: ActionCode;
  actorId: string | null;
  actorName: string;
  targetTitle: string;
  detailName: string | null;
  createdAt: string;
  nodeId: string | null;
  canonicalWorkspaceId: string | null;
  isDeleted: number;
}

export interface WorkspaceActivityOptions {
  db: Database.Database;
  workspaceId: string;
  userId: string;
  canViewPermissions: boolean;
  category: WorkspaceActivityCategory;
  limit: number;
  offset: number;
  actorId?: string;
  since?: string;
  until?: string;
  unlockTokens?: string;
}

/**
 * Activity is a secondary metadata listing, never an additional grant of document
 * read access. Restrict the real business identity AND the tree mirror, and use
 * the same current effective ACL and signed, versioned unlock tokens as the
 * document routes before emitting even a title or an event ID.
 */
export function listWorkspaceActivity(options: WorkspaceActivityOptions) {
  const { db, userId, workspaceId, category, canViewPermissions, limit, offset } = options;
  ensureKnowledgeTreeTables(db);
  ensureKnowledgeTreePasswordTable(db);

  const queries: string[] = [];
  const params: unknown[] = [];
  const includeDocs = category === "docs" || category === "all";
  const includePermissions = canViewPermissions && (category === "permissions" || category === "all");
  if (includeDocs || includePermissions) {
    const actions = [
      ...(includeDocs ? ["create", "move", "reorder", "delete_subtree", "delete_promote", "restore"] : []),
      ...(includePermissions ? ["permission_set", "permission_clear"] : []),
    ];
    queries.push(`SELECT 'kth:' || h.id AS id,
      CASE WHEN h.action IN ('permission_set', 'permission_clear') THEN 'permissions' ELSE 'docs' END AS category,
      h.action AS actionCode, h.actorUserId AS actorId,
      COALESCE(NULLIF(u.displayName, ''), u.username, '未知用户') AS actorName,
      CASE n.resourceType WHEN 'notebook' THEN nb.name WHEN 'note' THEN note.title
        WHEN 'mindmap' THEN mm.title WHEN 'file' THEN f.filename END AS targetTitle,
      CASE WHEN h.action IN ('permission_set','permission_clear') THEN
        COALESCE(NULLIF(tu.displayName,''),tu.username,
          CASE WHEN json_valid(h.metadata) THEN
            CASE WHEN json_type(h.metadata,'$.groupName')='text'
              THEN substr(json_extract(h.metadata,'$.groupName'),1,60) END
          END)
        ELSE NULL END AS detailName, h.createdAt,
      n.id AS nodeId, CASE n.resourceType WHEN 'notebook' THEN nb.workspaceId
        WHEN 'note' THEN note.workspaceId WHEN 'mindmap' THEN mm.workspaceId
        WHEN 'file' THEN f.workspaceId END AS canonicalWorkspaceId, n.isDeleted
      FROM knowledge_tree_history h
      JOIN knowledge_tree_nodes n ON n.id = h.nodeId
      LEFT JOIN notebooks nb ON n.resourceType = 'notebook' AND nb.id = n.resourceId
      LEFT JOIN notes note ON n.resourceType = 'note' AND note.id = n.resourceId
      LEFT JOIN mindmaps mm ON n.resourceType = 'mindmap' AND mm.id = n.resourceId
      LEFT JOIN attachments f ON n.resourceType = 'file' AND f.id = n.resourceId
      LEFT JOIN users u ON u.id = h.actorUserId
      LEFT JOIN users tu ON tu.id = h.targetUserId
      WHERE n.workspaceId = ? AND n.scopeKey = ? AND h.action IN (${actions.map(() => "?").join(",")})`);
    params.push(workspaceId, `workspace:${workspaceId}`, ...actions);
  }
  if (category === "all" || category === "issues") {
    // Status and comment events have their own actor and timestamp. Never copy
    // comment text, related-note identifiers, or document title into this stream.
    queries.push(`SELECT 'issue:' || i.id AS id, 'issues' AS category, 'issue_created' AS actionCode,
      i.createdBy AS actorId, COALESCE(NULLIF(u.displayName, ''), u.username, '未知用户') AS actorName,
      i.title AS targetTitle, NULL AS detailName, i.createdAt, NULL AS nodeId,
      NULL AS canonicalWorkspaceId, 0 AS isDeleted
      FROM workspace_issues i LEFT JOIN users u ON u.id = i.createdBy WHERE i.workspaceId = ?`);
    params.push(workspaceId);
    queries.push(`SELECT 'issue-event:' || e.id AS id, 'issues' AS category,
      CASE e.type WHEN 'closed' THEN 'issue_closed' ELSE 'issue_reopened' END AS actionCode,
      e.userId AS actorId, COALESCE(NULLIF(u.displayName, ''), u.username, '未知用户') AS actorName,
      i.title AS targetTitle, NULL AS detailName, e.createdAt, NULL AS nodeId,
      NULL AS canonicalWorkspaceId, 0 AS isDeleted
      FROM workspace_issue_events e JOIN workspace_issues i ON i.id = e.issueId
      LEFT JOIN users u ON u.id = e.userId WHERE i.workspaceId = ?`);
    params.push(workspaceId);
    queries.push(`SELECT 'issue-workflow:' || e.id AS id, 'issues' AS category,
      CASE e.type WHEN 'started' THEN 'issue_started' ELSE 'issue_returned' END AS actionCode,
      e.userId AS actorId, COALESCE(NULLIF(u.displayName, ''), u.username, '未知用户') AS actorName,
      i.title AS targetTitle, NULL AS detailName, e.createdAt, NULL AS nodeId,
      NULL AS canonicalWorkspaceId, 0 AS isDeleted
      FROM workspace_issue_workflow_events e JOIN workspace_issues i ON i.id = e.issueId
      LEFT JOIN users u ON u.id = e.userId WHERE i.workspaceId = ?`);
    params.push(workspaceId);
    queries.push(`SELECT 'issue-comment:' || c.id AS id, 'issues' AS category, 'issue_commented' AS actionCode,
      c.userId AS actorId, COALESCE(NULLIF(u.displayName, ''), u.username, '未知用户') AS actorName,
      i.title AS targetTitle, NULL AS detailName, c.createdAt, NULL AS nodeId,
      NULL AS canonicalWorkspaceId, 0 AS isDeleted
      FROM workspace_issue_comments c JOIN workspace_issues i ON i.id = c.issueId
      LEFT JOIN users u ON u.id = c.userId WHERE i.workspaceId = ?`);
    params.push(workspaceId);
  }
  // Persisted membership changes are management audit, not retrospective guesses
  // based on a member's current role or username. Ordinary members see only actual
  // self-join events; administrative events and group changes remain private.
  if (category === "all" || category === "members" || includePermissions) {
    const memberActions = category === "all" || category === "members";
    const clauses = [
      ...(memberActions ? [canViewPermissions ? "a.action NOT LIKE 'group_%'" : "a.action='member_joined'"] : []),
      ...(includePermissions ? ["a.action LIKE 'group_%'"] : []),
    ];
    queries.push(`SELECT 'audit:' || a.id AS id,
      CASE WHEN a.action LIKE 'group_%' THEN 'permissions' ELSE 'members' END AS category,
      a.action AS actionCode, a.actorId,
      COALESCE(NULLIF(u.displayName,''),u.username,'未知用户') AS actorName,
      COALESCE(a.groupName,NULLIF(tu.displayName,''),tu.username,'未知用户') AS targetTitle,
      CASE WHEN a.groupName IS NOT NULL THEN COALESCE(NULLIF(tu.displayName,''),tu.username)
        ELSE CASE WHEN a.beforeRole IS NOT NULL AND a.afterRole IS NOT NULL THEN a.beforeRole || ' → ' || a.afterRole
          ELSE COALESCE(a.beforeRole,a.afterRole) END END AS detailName,
      a.createdAt, NULL AS nodeId, NULL AS canonicalWorkspaceId, 0 AS isDeleted
      FROM workspace_operation_audit a
      LEFT JOIN users u ON u.id=a.actorId LEFT JOIN users tu ON tu.id=a.targetUserId
      WHERE a.workspaceId=? AND (${clauses.join(" OR ")})`);
    params.push(workspaceId);
  }
  const filters: string[] = [];
  if (options.actorId) { filters.push("actorId = ?"); params.push(options.actorId); }
  if (options.since) { filters.push("julianday(createdAt) >= julianday(?)"); params.push(options.since); }
  if (options.until) { filters.push("julianday(createdAt) < julianday(?)"); params.push(options.until); }
  const pageQuery = db.prepare(`SELECT * FROM (${queries.join(" UNION ALL ")})
    ${filters.length ? "WHERE " + filters.join(" AND ") : ""}
    ORDER BY julianday(createdAt) DESC, id DESC LIMIT ? OFFSET ?`);

  const hasPasswords = hasAnyPasswordProtectedFolders(db);
  const unlocked = hasPasswords ? resolveUnlockedFolderNodeIds(db, userId, options.unlockTokens) : new Set<string>();
  const accessByNode = new Map<string, boolean>();
  const rows: ActivityRow[] = [];
  let visibleCount = 0;
  const batchSize = 200;
  // Filter *before* pagination and never return unfiltered counts. Query in
  // bounded batches to avoid materializing an entire activity stream or holding
  // a SQLite cursor open while evaluating the shared ACL service (which lazily
  // prepares DB tables on first use).
  outer: for (let cursor = 0; ; cursor += batchSize) {
    const batch = pageQuery.all(...params, batchSize, cursor) as ActivityRow[];
    for (const row of batch) {
      if (row.nodeId !== null) {
        if (row.canonicalWorkspaceId !== workspaceId) continue;
        let canView = accessByNode.get(row.nodeId);
        if (canView === undefined) {
          // Recycle-bin metadata is not a regular read. For deleted resources,
          // only workspace managers may see the event, with the title redacted.
          canView = (row.isDeleted ? canViewPermissions : resolveKnowledgeNodeAccess(row.nodeId, userId, db).capabilities.canView)
            && (!hasPasswords || !listLockedFolderNodeIdsForTreeNode(db, row.nodeId, unlocked).length);
          accessByNode.set(row.nodeId, canView);
        }
        if (!canView) continue;
      }
      if (visibleCount++ < offset) continue;
      rows.push(row);
      if (rows.length > limit) break outer;
    }
    if (batch.length < batchSize) break;
  }
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map((row) => ({
    id: row.id,
    category: row.category,
    actionCode: row.actionCode,
    action: ACTION_LABELS[row.actionCode],
    actorName: row.actorName,
    actorId: row.actorId,
    targetTitle: row.isDeleted ? "已删除内容" : row.targetTitle || "未命名节点",
    ...(row.detailName && !row.isDeleted && (row.category === "permissions" || (row.category === "members" && canViewPermissions))
      ? { detail: row.detailName } : {}),
    createdAt: row.createdAt,
  }));
  return { items, canViewPermissions, hasMore, nextOffset: hasMore ? offset + items.length : null };
}

/** Audit CSV: formula-safe even after a spreadsheet trims leading whitespace. */
export function workspaceActivityCsv(items: ReturnType<typeof listWorkspaceActivity>["items"]): string {
  const quote = (input: string | null | undefined) => {
    const value = input ?? "";
    const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return "\uFEFF" + [
    "timestamp,category,action,actorId,actor,target,detail",
    ...items.map(item => [item.createdAt,item.category,item.actionCode,item.actorId,item.actorName,item.targetTitle,item.detail].map(quote).join(",")),
  ].join("\r\n");
}
