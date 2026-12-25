import { ensureNotebookAclOverridesTable } from "../queries/memberQueryService";
import { ensureMindmapShareSchema } from "../lib/mindmap-share-schema";
import { hasPermission, resolveNotebookPermission } from "../middleware/acl";

export type ShareEffectiveStatus = "active" | "disabled" | "expired" | "exhausted";

export interface ShareManagementQuery {
  q?: string;
  status?: ShareEffectiveStatus;
  permission?: "view" | "comment" | "edit" | "edit_auth";
  hasPassword?: boolean;
  sort?: "createdAt" | "updatedAt" | "expiresAt" | "noteTitle";
  order?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export interface ShareManagementRawRow {
  id: string;
  resourceType?: "note" | "mindmap" | "notebook";
  noteId: string | null;
  mindmapId?: string | null;
  ownerId: string;
  shareToken: string;
  shareType: string;
  permission: string;
  password: string | null;
  expiresAt: string | null;
  maxViews: number | null;
  viewCount: number;
  isActive: number;
  createdAt: string;
  updatedAt: string;
  noteTitle: string | null;
  noteOwnerId: string | null;
  notebookId: string | null;
  notebookName: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  noteIsTrashed: number | null;
}

export interface ShareManagementAccessContext {
  notebookRoleById: Map<string, string>;
  notePermissionById: Map<string, string>;
  workspaceRoleById: Map<string, string>;
  /** 当前用户有管理权的目录；目录链接只看这一项，创建者失去管理权后也不再可见。 */
  manageableNotebookIds?: Set<string>;
}

const STATUS_VALUES = new Set<ShareEffectiveStatus>(["active", "disabled", "expired", "exhausted"]);
const PERMISSION_VALUES = new Set(["view", "comment", "edit", "edit_auth"]);
const SORT_VALUES = new Set(["createdAt", "updatedAt", "expiresAt", "noteTitle"]);

function positiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export function parseShareManagementQuery(input: Record<string, string | undefined>): ShareManagementQuery {
  const status = STATUS_VALUES.has(input.status as ShareEffectiveStatus)
    ? input.status as ShareEffectiveStatus
    : undefined;
  const permission = PERMISSION_VALUES.has(input.permission || "")
    ? input.permission as ShareManagementQuery["permission"]
    : undefined;
  const hasPassword = input.hasPassword === "1" || input.hasPassword === "true"
    ? true
    : input.hasPassword === "0" || input.hasPassword === "false"
      ? false
      : undefined;
  const sort = SORT_VALUES.has(input.sort || "")
    ? input.sort as ShareManagementQuery["sort"]
    : "updatedAt";
  return {
    q: input.q?.trim() || undefined,
    status,
    permission,
    hasPassword,
    sort,
    order: input.order === "asc" ? "asc" : "desc",
    page: positiveInt(input.page, 1, 1_000_000),
    pageSize: positiveInt(input.pageSize, 20, 100),
  };
}

export function resolveShareEffectiveStatus(
  share: Pick<ShareManagementRawRow, "isActive" | "expiresAt" | "maxViews" | "viewCount">,
  nowMs = Date.now(),
): ShareEffectiveStatus {
  if (!Number(share.isActive)) return "disabled";
  if (share.expiresAt) {
    const expiresAt = Date.parse(share.expiresAt);
    if (Number.isFinite(expiresAt) && expiresAt <= nowMs) return "expired";
  }
  if (share.maxViews !== null && Number(share.viewCount || 0) >= Number(share.maxViews)) {
    return "exhausted";
  }
  return "active";
}

function canManageShare(
  row: ShareManagementRawRow,
  userId: string,
  access: ShareManagementAccessContext,
): boolean {
  if (row.resourceType === "notebook") {
    return Boolean(row.notebookId && access.manageableNotebookIds?.has(row.notebookId));
  }
  if (row.ownerId === userId) return true;
  if (!row.noteOwnerId) return false;
  if (row.noteOwnerId === userId) return true;

  if (row.notebookId && access.notebookRoleById.has(row.notebookId)) {
    const role = access.notebookRoleById.get(row.notebookId);
    return role === "owner" || role === "admin" || role === "manage";
  }

  if (!row.workspaceId) return false;
  if (row.noteId && access.notePermissionById.has(row.noteId)) {
    return access.notePermissionById.get(row.noteId) === "manage";
  }
  const workspaceRole = access.workspaceRoleById.get(row.workspaceId);
  return workspaceRole === "owner" || workspaceRole === "admin";
}

function compareNullableDate(a: string | null, b: string | null, direction: number): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return (Date.parse(a) - Date.parse(b)) * direction;
}

export function buildShareManagementResult(
  rows: ShareManagementRawRow[],
  userId: string,
  access: ShareManagementAccessContext,
  query: ShareManagementQuery,
  nowMs = Date.now(),
) {
  const manageable = rows
    .filter((row) => canManageShare(row, userId, access))
    .map((row) => ({ ...row, effectiveStatus: resolveShareEffectiveStatus(row, nowMs) }));

  const stats = manageable.reduce(
    (acc, row) => {
      acc.total += 1;
      acc[row.effectiveStatus] += 1;
      return acc;
    },
    { total: 0, active: 0, disabled: 0, expired: 0, exhausted: 0 },
  );

  const normalizedQuery = query.q?.toLocaleLowerCase() || "";
  const filtered = manageable.filter((row) => {
    if (query.status && row.effectiveStatus !== query.status) return false;
    if (query.permission && row.permission !== query.permission) return false;
    if (query.hasPassword !== undefined && Boolean(row.password) !== query.hasPassword) return false;
    if (!normalizedQuery) return true;
    return [row.noteTitle, row.shareToken, row.notebookName, row.workspaceName]
      .some((value) => String(value || "").toLocaleLowerCase().includes(normalizedQuery));
  });

  const direction = query.order === "asc" ? 1 : -1;
  const sort = query.sort || "updatedAt";
  filtered.sort((a, b) => {
    if (sort === "noteTitle") {
      return String(a.noteTitle || "").localeCompare(String(b.noteTitle || ""), "zh-CN") * direction;
    }
    if (sort === "expiresAt") return compareNullableDate(a.expiresAt, b.expiresAt, direction);
    const result = (Date.parse(a[sort]) - Date.parse(b[sort])) * direction;
    return result || a.id.localeCompare(b.id);
  });

  const page = Math.max(1, query.page || 1);
  const pageSize = Math.max(1, Math.min(100, query.pageSize || 20));
  const total = filtered.length;
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize).map((row) => {
    const { password, noteOwnerId, ...safe } = row;
    return {
      ...safe,
      hasPassword: Boolean(password),
      noteMissing: !noteOwnerId,
      noteIsTrashed: Boolean(row.noteIsTrashed),
    };
  });

  return { items, total, page, pageSize, stats };
}

/**
 * 目录的两种分享链接：公开链接（publication）和登录后加入的邀请链接（invite）。
 *
 * - 只列还开着的链接（含已过期、人数已满）：关闭后重新开启会换新链接，旧链接不会恢复，留着只是一条删不掉的记录。
 * - 目录在回收站时两种链接都打不开，也不能管理，恢复后再列出。
 * - 邀请链接的 maxViews / viewCount 是人数上限和已加入人数；公开链接没有访问计数。
 */
function listNotebookShareRows(db: any): ShareManagementRawRow[] {
  const location = `
    nb.name AS noteTitle, nb.userId AS noteOwnerId, nb.id AS notebookId, nb.workspaceId AS workspaceId,
    0 AS noteIsTrashed, parent.name AS notebookName, w.name AS workspaceName`;
  const joins = `
    LEFT JOIN notebooks parent ON parent.id = nb.parentId
    LEFT JOIN workspaces w ON w.id = nb.workspaceId`;
  const invites = db.prepare(`
    SELECT
      l.id, 'notebook' AS resourceType, NULL AS noteId, NULL AS mindmapId, l.createdBy AS ownerId,
      l.token AS shareToken, 'invite' AS shareType,
      CASE WHEN l.role = 'editor' THEN 'edit_auth' ELSE 'view' END AS permission,
      NULL AS password, l.expiresAt, l.maxUses AS maxViews, l.useCount AS viewCount,
      l.enabled AS isActive, l.createdAt, l.updatedAt, ${location}
    FROM notebook_share_links l
    JOIN notebooks nb ON nb.id = l.notebookId AND nb.isDeleted = 0 ${joins}
    WHERE l.enabled = 1
  `).all() as ShareManagementRawRow[];

  // 发布表由目录发布运行时按需创建，从未加载过它的数据库里没有这张表。
  const hasPublications = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notebook_publications'",
  ).get();
  if (!hasPublications) return invites;
  const publications = db.prepare(`
    SELECT
      p.id, 'notebook' AS resourceType, NULL AS noteId, NULL AS mindmapId, p.ownerId,
      p.token AS shareToken, 'publication' AS shareType,
      CASE WHEN p.allowEdit = 1 THEN 'edit_auth'
        WHEN p.allowComment = 1 OR p.permission <> 'read' THEN 'comment' ELSE 'view' END AS permission,
      p.accessSecret AS password, p.expiresAt, NULL AS maxViews, 0 AS viewCount,
      p.isActive, p.createdAt, p.updatedAt, ${location}
    FROM notebook_publications p
    JOIN notebooks nb ON nb.id = p.notebookId AND nb.isDeleted = 0 ${joins}
    WHERE p.isActive = 1
  `).all() as ShareManagementRawRow[];
  return [...publications, ...invites];
}

export function queryShareManagement(
  db: any,
  userId: string,
  query: ShareManagementQuery,
  nowMs = Date.now(),
) {
  ensureNotebookAclOverridesTable();
  ensureMindmapShareSchema(db);

  const rows = db.prepare(`
    SELECT
      s.id, 'note' AS resourceType, s.noteId, NULL AS mindmapId, s.ownerId, s.shareToken, s.shareType,
      -- 访客不能编辑的类型显示访客实际得到的权限，见 effectiveSharePermission
      CASE WHEN s.permission IN ('edit', 'edit_auth')
          AND (n.note_type IN ('ppt', 'sheet', 'excel') OR n.contentFormat IN ('ppt-json', 'html'))
        THEN 'comment' ELSE s.permission END AS permission,
      s.password, s.expiresAt, s.maxViews, s.viewCount, s.isActive, s.createdAt, s.updatedAt,
      n.title AS noteTitle,
      n.userId AS noteOwnerId,
      n.notebookId AS notebookId,
      n.workspaceId AS workspaceId,
      n.isTrashed AS noteIsTrashed,
      nb.name AS notebookName,
      w.name AS workspaceName
    FROM shares s
    LEFT JOIN notes n ON n.id = s.noteId
    LEFT JOIN notebooks nb ON nb.id = n.notebookId
    LEFT JOIN workspaces w ON w.id = n.workspaceId
    UNION ALL
    SELECT
      ms.id, 'mindmap' AS resourceType, NULL AS noteId, ms.mindmapId, ms.ownerId, ms.shareToken, ms.shareType,
      ms.permission, ms.password, ms.expiresAt, ms.maxViews, ms.viewCount, ms.isActive, ms.createdAt, ms.updatedAt,
      m.title AS noteTitle,
      m.userId AS noteOwnerId,
      NULL AS notebookId,
      m.workspaceId AS workspaceId,
      CASE WHEN EXISTS (
        SELECT 1 FROM knowledge_tree_nodes kt
        WHERE kt.resourceType = 'mindmap' AND kt.resourceId = m.id AND kt.isDeleted = 1
      ) THEN 1 ELSE 0 END AS noteIsTrashed,
      NULL AS notebookName,
      w.name AS workspaceName
    FROM mindmap_shares ms
    LEFT JOIN mindmaps m ON m.id = ms.mindmapId
    LEFT JOIN workspaces w ON w.id = m.workspaceId
  `).all() as ShareManagementRawRow[];

  const notebookRows = listNotebookShareRows(db);
  const manageableNotebookIds = new Set(
    [...new Set(notebookRows.map((row) => row.notebookId as string))]
      .filter((id) => hasPermission(resolveNotebookPermission(id, userId).permission, "manage")),
  );

  const notebookRoles = db.prepare(`
    WITH RECURSIVE ancestors(targetNotebookId, id, parentId, depth) AS (
      SELECT id, id, parentId, 0
      FROM notebooks
      WHERE isDeleted = 0
      UNION ALL
      SELECT ancestors.targetNotebookId, parent.id, parent.parentId, ancestors.depth + 1
      FROM ancestors
      JOIN notebooks parent ON parent.id = ancestors.parentId
      WHERE parent.isDeleted = 0
    ), candidates AS (
      SELECT ancestors.targetNotebookId, acl.permission AS role, ancestors.depth, 0 AS sourcePriority
      FROM ancestors
      JOIN notebook_acl_overrides acl
        ON acl.notebookId = ancestors.id AND acl.userId = ?
      UNION ALL
      SELECT ancestors.targetNotebookId, nm.role AS role, ancestors.depth, 1 AS sourcePriority
      FROM ancestors
      JOIN notebook_members nm
        ON nm.notebookId = ancestors.id
       AND nm.userId = ?
       AND nm.status = 'active'
    ), ranked AS (
      SELECT targetNotebookId, role,
        ROW_NUMBER() OVER (PARTITION BY targetNotebookId ORDER BY depth ASC, sourcePriority ASC) AS rowNumber
      FROM candidates
    )
    SELECT targetNotebookId, role FROM ranked WHERE rowNumber = 1
  `).all(userId, userId) as Array<{ targetNotebookId: string; role: string }>;

  const notePermissions = db.prepare(
    "SELECT noteId, permission FROM note_acl WHERE userId = ?",
  ).all(userId) as Array<{ noteId: string; permission: string }>;
  const workspaceRoles = db.prepare(
    "SELECT workspaceId, role FROM workspace_members WHERE userId = ?",
  ).all(userId) as Array<{ workspaceId: string; role: string }>;

  return buildShareManagementResult(
    [...rows, ...notebookRows],
    userId,
    {
      notebookRoleById: new Map(notebookRoles.map((row) => [row.targetNotebookId, row.role])),
      notePermissionById: new Map(notePermissions.map((row) => [row.noteId, row.permission])),
      workspaceRoleById: new Map(workspaceRoles.map((row) => [row.workspaceId, row.role])),
      manageableNotebookIds,
    },
    query,
    nowMs,
  );
}
