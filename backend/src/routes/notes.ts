import { permanentlyDeleteNote } from "../services/trash/noteTrashAdapter.js";
import encryptedNoteConversionRoutes from "./encrypted-note-conversion.js";
import { inspectEncryptedNoteConversion } from "../services/encryptedNoteConversionPreflight.js";
import { withEncryptedBlockWrite } from "../lib/encryptedBlockWrites.js";
import { Hono } from "hono";
import { collectionVisibility, filterVisibleResourceIds } from "../middleware/knowledgeCapabilityGuard.js";
import { EncryptedNotePayloadError, guardEncryptedBlockWriter, guardEncryptedNoteMutation, isEncryptedNoteFormat, parseEncryptedNote } from "../lib/encryptedNotes.js";
import { createKnowledgeChild, KnowledgeTreeError } from "../services/knowledgeTree.js";
import { projectMarkdownNoteForUser } from "../lib/markdownUserContent";
import { getDb } from "../db/schema";
import { isLegacyWeChatHtmlImport } from "../lib/legacyWeChatHtmlFormat.js";
import { diagnoseTiptapContent } from "../lib/tiptap-note-format.js";
import { v4 as uuid } from "uuid";
import { emitWebhook } from "../services/webhook";
import { unlockedNoteFilter } from "../services/folderUnlockRequirement";
import { logAudit } from "../services/audit";
import { logNoteWrite, normalizeNoteWriteSource } from "../services/note-write-observability";
import {
  resolveNotePermission,
  resolveTrashedNotePermission,
  resolveNotebookPermission,
  hasPermission,
  getUserWorkspaceRole,
  hasRole,
} from "../middleware/acl";
import { broadcastNoteUpdated, broadcastNoteDeleted, broadcastNotesDeleted, broadcastYjsUpdate, broadcastToUser } from "../services/realtime";
import {
  yAdvanceRoomBaseVersion,
  yApplySubdocumentUpdate,
  yDestroyDoc,
  yFlush,
  yFollowStoredContent,
  yGetSubdocumentState,
  yPrepareSubdocuments,
  yReplaceContentAsUpdate,
} from "../services/yjs";
import {
  isYjsSubdocumentsEnabled,
  SubdocumentGenerationConflictError,
} from "../services/yjs-subdocuments";
import { deleteAttachmentFilesByNoteIds, extractInlineBase64Images } from "./attachments";
import { mayReferenceAttachments, syncReferences as syncAttachmentReferences } from "../lib/attachmentRefs";
import { syncNoteLinks, getBacklinks } from "../lib/noteLinks";
import { syncNoteBlocks } from "../lib/noteBlocks";
import {
  readAuthoritativeNoteContent,
  readBlockAuthorityHistory,
  rebuildBlockAuthorityStore,
} from "../lib/blockAuthorityStore";
import { resolveBlockAuthorityMode, selectBlockAuthorityRead } from "../lib/blockAuthorityMode";
import { extractSearchableText } from "../lib/searchIndex";
import {
  synchronizeLegacyNoteHierarchy,
  synchronizeLegacyNotebookHierarchy,
} from "../services/legacyKnowledgeHierarchy";
import { syncAutomaticNoteLinkTitles } from "../lib/noteLinkTitles";
import { noteTagsRepository, noteVersionsRepository, favoritesRepository, noteYsnapshotsRepository, noteYupdatesRepository } from "../repositories";
import { rebuildYjsSubdocumentsIfEnabled } from "../services/yjs-subdocuments";
import { reclaimSpace } from "../lib/reclaimSpace";
import { buildFtsSearchTerm } from "../lib/searchQuery";
import { databaseStamp } from "../lib/databaseStamp";
import { changedNoteListJson, isNoteListSettled } from "../lib/noteListBuckets";
import { resolveNotebookNoteScopeIds } from "../lib/notebookNoteScope";
import { resolveKnowledgeTreeNoteScopeIds } from "../lib/knowledgeTreeNoteScope";
import { TOKEN_NOTEBOOK_SCOPE_HEADER, tokenNotebookScopeFromHeader } from "../services/apiTokenNotebookAccess";
import { isRebasedNoteVersion } from "../sync/localNoteBridge";
import {
  reportTransientPersistedImageSource,
  stabilizePersistedNoteContent,
  TransientPersistedImageSourceError,
} from "../lib/noteContentAttachmentIdentity";
import { duplicateNote, DuplicateNoteError } from "../services/noteDuplicates";
import { NOTE_FILES_IN_USE_ERROR, notesOwnMindmapAttachments } from "../services/mindmapAttachments";
import { isValidNoteColorMarkInput, normalizeNoteColorMark } from "../lib/noteColorMark";

const app = new Hono();
app.route("/:id/encryption", encryptedNoteConversionRoutes);
const reportedInvalidTiptapNotes = new Set<string>();
function reportInvalidTiptapNoteOnce(noteId: string, version: number, reason: string): void {
  const key = `${noteId}:${version}:${reason}`;
  if (reportedInvalidTiptapNotes.has(key)) return;
  if (reportedInvalidTiptapNotes.size >= 256) reportedInvalidTiptapNotes.clear();
  reportedInvalidTiptapNotes.add(key);
  console.warn("[notes.get] skipped block authority read repair", { noteId, version, reason });
}

type TrashScope = { workspaceId: string | null; value: string };

function resolveTrashScope(userId: string, requestedWorkspaceId?: string): TrashScope | null {
  if (!requestedWorkspaceId || requestedWorkspaceId === "personal") {
    return { workspaceId: null, value: userId };
  }
  const role = getUserWorkspaceRole(requestedWorkspaceId, userId);
  if (!hasRole(role, "admin")) return null;
  return { workspaceId: requestedWorkspaceId, value: requestedWorkspaceId };
}

function trashScopeWhere(scope: TrashScope, alias = ""): string {
  const prefix = alias ? `${alias}.` : "";
  return scope.workspaceId
    ? `${prefix}workspaceId = ?`
    : `${prefix}userId = ? AND ${prefix}workspaceId IS NULL`;
}

function wantsInternalNoteContent(c: any): boolean {
  return (c.req.header("Accept") || "")
    .toLowerCase()
    .includes("application/vnd.nowen.internal-note+json");
}

function presentNoteForResponse(db: any, c: any, note: any): any {
  if (!note || wantsInternalNoteContent(c)) return note;
  return projectMarkdownNoteForUser(db, note);
}

/**
 * 获取笔记列表
 *
 * workspaceId 查询参数（Phase 1 新增）：
 *   未传       → 兼容模式，返回用户个人空间笔记
 *   'personal' → 显式个人空间
 *   <id>       → 指定工作区（要求成员身份）
 */
app.get("/", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const workspaceId = c.req.query("workspaceId");
  const notebookId = c.req.query("notebookId");
  const treeParentIdParam = c.req.query("treeParentId");
  const hasKnowledgeTreeScope = treeParentIdParam !== undefined;
  const treeParentId = treeParentIdParam === "root" ? null : treeParentIdParam || null;
  // 三栏式目录默认传 0：只显示当前文件夹直属笔记；未传时保持历史递归行为。
  const includeDescendants = c.req.query("includeDescendants") !== "0";
  const isFavorite = c.req.query("isFavorite");
  const isTrashed = c.req.query("isTrashed");
  const search = c.req.query("search");
  const tagId = c.req.query("tagId");
  // TAG-FILTER-MULTI-01: 支持多标签联合筛选
  // 优先使用 tagIds（逗号分隔），回退到单个 tagId
  const tagIdsRaw = c.req.query("tagIds");
  const tagIds: string[] = tagIdsRaw
    ? tagIdsRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : tagId
    ? [tagId]
    : [];
  const tagMode = c.req.query("tagMode") || "and"; // "and"（默认）或 "or"
  const dateFrom = c.req.query("dateFrom"); // YYYY-MM-DD
  const dateTo = c.req.query("dateTo");     // YYYY-MM-DD
  // 排序：sortBy ∈ {manual, updatedAt, createdAt, title}；sortOrder ∈ {asc, desc}
  // - manual（默认）：保持历史行为 isPinned DESC, sortOrder ASC, updatedAt DESC，
  //   保留拖拽排序结果；
  // - 其他字段：忽略 sortOrder 字段（不影响置顶），按选定字段方向排序，置顶仍优先；
  //   title 排序对中文用 NOCASE 仅做大小写不敏感，中文按 UTF-8 字节序——可接受。
  const sortByRaw = c.req.query("sortBy");
  const sortOrderRaw = c.req.query("sortOrder");
  // recent：只按最后更新时间倒序，不让置顶笔记占位（工作台“最近笔记”等摘要视图使用）。
  const sortBy: "manual" | "updatedAt" | "createdAt" | "title" | "recent" =
    sortByRaw === "updatedAt" || sortByRaw === "createdAt" || sortByRaw === "title" || sortByRaw === "recent"
      ? sortByRaw
      : "manual";
  const sortDir: "ASC" | "DESC" = sortOrderRaw === "asc" ? "ASC" : "DESC";
  // 可选 limit（1–100）：摘要视图只取少量条目；未传或非法时保持历史行为返回全部。
  const limitRaw = Number.parseInt(c.req.query("limit") || "", 10);
  const limit = Number.isSafeInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : null;
  const tokenNotebookScope = tokenNotebookScopeFromHeader(c.req.header(TOKEN_NOTEBOOK_SCOPE_HEADER));

  // 仅“所有笔记”的时间排序显式请求分页。旧客户端和同步快照仍取完整数组。
  const pageSize = Number(c.req.query("listPageSize") || 0);
  const after = c.req.query("pageAfter");
  if (c.req.query("listPageSize") !== undefined || after !== undefined) {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500 || limit !== null
      || (sortBy !== "updatedAt" && sortBy !== "createdAt") || notebookId || hasKnowledgeTreeScope
      || search || isTrashed === "1" || isFavorite === "1" || tagIds.length || dateFrom || dateTo) {
      return c.json({ error: "Invalid note page" }, 400);
    }
  }
  const projection = c.req.query("projection");
  const textColumn = projection === "metadata" ? "''" :
    pageSize || projection === "preview" ? "substr(notes.contentText, 1, 2000)" : "notes.contentText";

  // Phase 2/Y1: isFavorite 不再来自 notes 列，而是按"当前请求用户是否在 favorites 表中收藏"
  // 动态计算（EXISTS 子查询，结果仍是 0/1，前端契约 Note.isFavorite: number 不变）。
  // 这样同一条工作区笔记在不同成员视角下的收藏状态互不影响。
  //
  // creatorName: LEFT JOIN users 取创建者用户名。
  //   - 工作区下笔记可由不同成员创建，前端列表需要标注"谁建的"，避免每个客户端再
  //     按 userId 反查成员表；
  //   - LEFT JOIN（而非 INNER JOIN）兜底"用户已被删除但 ON DELETE CASCADE 还没跑完"
  //     的极端窗口期 → 名字给 null，前端按"未知用户"渲染；
  //   - users.username 已有 UNIQUE 索引，单行 join 代价可忽略。
  const useFavoriteJoin = !search && isTrashed !== "1" && isFavorite === "1";
  const selectNotes = `SELECT notes.id, notes.userId, notes.notebookId, notes.workspaceId, notes.title,
    ${textColumn} AS contentText, notes.isPinned,
    ${useFavoriteJoin ? "1" : "CASE WHEN EXISTS(SELECT 1 FROM favorites f WHERE f.noteId = notes.id AND f.userId = ?) THEN 1 ELSE 0 END"} AS isFavorite,
    notes.isLocked, notes.isArchived, notes.isTrashed, notes.version, notes.sortOrder,
    notes.createdAt, notes.updatedAt,
    notes.contentFormat, notes.note_type AS noteType, notes.colorMark,
    (SELECT tree.parentId
       FROM knowledge_tree_nodes tree
      WHERE tree.resourceType = 'note' AND tree.resourceId = notes.id AND tree.isDeleted = 0
      ORDER BY tree.updatedAt DESC
      LIMIT 1) AS treeParentId,
    users.username AS creatorName
    FROM ${useFavoriteJoin ? "favorites fav_filter CROSS JOIN notes ON notes.id = fav_filter.noteId AND fav_filter.userId = ?" : "notes"}
    LEFT JOIN users ON users.id = notes.userId`;
  let query = " WHERE 1=1";
  const params: unknown[] = [];
  const useKnowledgeTreeScope =
    hasKnowledgeTreeScope
    && !search
    && isTrashed !== "1"
    && isFavorite !== "1"
    && tagIds.length === 0;
  const useNotebookScope =
    !hasKnowledgeTreeScope
    && Boolean(notebookId)
    && !search
    && isTrashed !== "1"
    && isFavorite !== "1"
    && tagIds.length === 0;

  // Scope 过滤
  if (useKnowledgeTreeScope) {
    // Knowledge-tree access is checked per node below. Do not apply the physical
    // notebook filter here: root documents deliberately live in a hidden notebook.
  } else if (useNotebookScope && notebookId) {
    const { permission } = resolveNotebookPermission(notebookId, userId);
    if (!hasPermission(permission, "read")) {
      return c.json({ error: "Notebook not found or forbidden" }, 404);
    }
  } else if (workspaceId && workspaceId !== "personal") {
    // 指定工作区：必须是成员
    const role = getUserWorkspaceRole(workspaceId, userId);
    if (!role) return c.json({ error: "无权访问该工作区" }, 403);
    query += " AND notes.workspaceId = ?";
    params.push(workspaceId);
  } else if (!tokenNotebookScope || workspaceId === "personal") {
    // 个人空间（默认或 'personal'）
    query += " AND notes.userId = ? AND notes.workspaceId IS NULL";
    params.push(userId);
  }
  // restricted API Token：只查询它被授权且当前仍有效的笔记本；未指定空间时可跨个人与团队空间。
  if (tokenNotebookScope) {
    if (tokenNotebookScope.length === 0) return c.json([]);
    query += ` AND notes.notebookId IN (${tokenNotebookScope.map(() => "?").join(",")})`;
    params.push(...tokenNotebookScope);
  }

  if (search) {
    const searchTerm = buildFtsSearchTerm(search);
    if (!searchTerm) return c.json([]);
    const ftsResults = db.prepare(`
      SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?
    `).all(searchTerm) as { rowid: number }[];
    if (ftsResults.length === 0) return c.json([]);
    const rowids = ftsResults.map((r) => r.rowid).join(",");
    query += ` AND notes.rowid IN (${rowids})`;
  } else if (isTrashed === "1") {
    query += " AND notes.isTrashed = 1";
  } else if (isFavorite === "1") {
    // Y1: 收藏过滤已前置为 INNER JOIN favorites fav_filter（走 idx_favorites_user 驱动，避免全表扫描数万篇笔记）。
    query += " AND notes.isTrashed = 0";
  } else if (tagIds.length > 0) {
    query += " AND notes.isTrashed = 0";
    const filteredNoteIds = noteTagsRepository.listNoteIdsByTagFilter(tagIds, tagMode as "and" | "or");
    if (filteredNoteIds.length === 0) {
      // 无匹配标签，直接返回空
      return c.json([]);
    }
    const placeholders = filteredNoteIds.map(() => "?").join(",");
    query += ` AND notes.id IN (${placeholders})`;
    params.push(...filteredNoteIds);
  } else if (useKnowledgeTreeScope) {
    const noteIds = resolveKnowledgeTreeNoteScopeIds(
      db,
      userId,
      workspaceId && workspaceId !== "personal" ? workspaceId : null,
      treeParentId,
      includeDescendants,
    );
    if (noteIds === null) return c.json({ error: "Folder not found or forbidden" }, 404);
    if (noteIds.length === 0) return c.json([]);
    const placeholders = noteIds.map(() => "?").join(",");
    query += ` AND notes.id IN (${placeholders}) AND notes.isTrashed = 0`;
    params.push(...noteIds);
  } else if (notebookId) {
    const ids = resolveNotebookNoteScopeIds(db, notebookId, includeDescendants);
    if (ids.length === 0) {
      // 给的 notebookId 不存在 → 直接返回空，避免 IN () 语法错误
      return c.json([]);
    }
    const placeholders = ids.map(() => "?").join(",");
    query += ` AND notes.notebookId IN (${placeholders}) AND notes.isTrashed = 0`;
    params.push(...ids);
  } else {
    query += " AND notes.isTrashed = 0";
  }

  // 日期范围筛选
  if (dateFrom) {
    query += " AND notes.updatedAt >= ?";
    params.push(dateFrom + " 00:00:00");
  }
  if (dateTo) {
    query += " AND notes.updatedAt <= ?";
    params.push(dateTo + " 23:59:59");
  }

  if (pageSize) {
    // 游标仅提供排序边界。每一页重新应用上面的账号、工作区和 Token 授权。
    const pinned = c.req.query("pinnedFirst") !== "0";
    const order = ` ORDER BY ${pinned ? "notes.isPinned DESC, " : ""}notes.${sortBy} ${sortDir}, notes.id ASC`;
    if (after !== undefined) {
      let cursor: unknown;
      try { cursor = JSON.parse(after); } catch { return c.json({ error: "Invalid note cursor" }, 400); }
      if (!Array.isArray(cursor) || cursor.length !== 3 || ![0, 1].includes(cursor[0])
        || typeof cursor[1] !== "string" || typeof cursor[2] !== "string") {
        return c.json({ error: "Invalid note cursor" }, 400);
      }
      const [pin, time, id] = cursor;
      const later = `(notes.${sortBy} ${sortDir === "ASC" ? ">" : "<"} ? OR (notes.${sortBy} = ? AND notes.id > ?))`;
      query += pinned ? ` AND (notes.isPinned < ? OR (notes.isPinned = ? AND ${later}))` : ` AND ${later}`;
      if (pinned) params.push(pin, pin);
      params.push(time, time, id);
    }

    // 先批量检查候选 ID，隐藏行不占页、不出现在游标或计数中，也不读取正文。
    const candidates = db.prepare(`SELECT notes.id FROM notes ${query} ${order} LIMIT ? OFFSET ?`);
    const ids: string[] = [];
    const batchSize = Math.max(pageSize + 1, 128);
    for (let offset = 0; ids.length <= pageSize; offset += batchSize) {
      const batch = candidates.all(...params, batchSize, offset) as Array<{ id: string }>;
      const visible = filterVisibleResourceIds(
        c,
        "note",
        batch.map((row) => ({ id: row.id, includeDeleted: false })),
      );
      for (const row of batch) {
        if (visible.has(`${row.id}:0`)) ids.push(row.id);
        if (ids.length > pageSize) break;
      }
      if (batch.length < batchSize) break;
    }
    if (!ids.length) return c.json({ items: [], nextCursor: null });
    const more = ids.length > pageSize;
    if (more) ids.pop();
    const placeholders = ids.map(() => "?").join(",");
    const items = db.prepare(`${selectNotes} WHERE notes.id IN (${placeholders}) ${order}`)
      .all(userId, ...ids) as Array<Record<string, unknown>>;
    const last = items[items.length - 1];
    const nextCursor = more ? JSON.stringify([Number(last.isPinned), last[sortBy], last.id]) : null;
    return c.json({ items, nextCursor });
  }

  query = selectNotes + query;
  // 拼接 ORDER BY：
  //   - 置顶笔记永远在最前（不参与按字段排序），符合"置顶=固定置顶"语义；
  //   - manual 模式回退到历史行为；
  //   - title 用 COLLATE NOCASE 让 ABC/abc 不分大小写；中文为 UTF-8 字节序，足够稳定；
  //   - 兜底再加 id 让相等键的顺序不抖动。
  if (sortBy === "manual") {
    query += " ORDER BY notes.isPinned DESC, notes.sortOrder ASC, notes.updatedAt DESC, notes.id ASC";
  } else if (sortBy === "title") {
    query += ` ORDER BY notes.isPinned DESC, notes.title COLLATE NOCASE ${sortDir}, notes.id ASC`;
  } else if (sortBy === "recent") {
    query += " ORDER BY notes.updatedAt DESC, notes.id ASC";
  } else {
    // updatedAt | createdAt
    query += ` ORDER BY notes.isPinned DESC, notes.${sortBy} ${sortDir}, notes.id ASC`;
  }
  if (limit !== null) {
    query += " LIMIT ?";
    params.push(limit);
  }
  // 客户端刷新本地缓存时带上已有的分组标记，只取变化的部分。标记必须按本次可见的结果计算。
  const listTags = tokenNotebookScope ? undefined : c.req.query("listTags");
  if (listTags !== undefined) {
    c.header("Cache-Control", "private, no-store");
    c.header("Content-Type", "application/json; charset=UTF-8");
    // 目录解锁会自己过期，和数据库内容无关，带解锁信息时每次都重算。
    const stamp = c.req.header("X-Folder-Unlock-Tokens")
      ? null
      : databaseStamp(db, "note-list", userId, { ...c.req.query(), listTags: null });
    if (isNoteListSettled(stamp, listTags)) return c.body(`{"tags":"${listTags}","items":[]}`);
    const canView = collectionVisibility(c, "note");
    const visible = (db.prepare(query).all(userId, ...params) as Array<Record<string, unknown>>)
      .filter((note) => canView(String(note.id), Number(note.isTrashed) === 1));
    return c.body(changedNoteListJson(visible, listTags, stamp));
  }
  const notes = db.prepare(query).all(userId, ...params) as Array<Record<string, unknown>>;
  if (useKnowledgeTreeScope && !includeDescendants) {
    return c.json(notes.map((note) => ({ ...note, treeParentId })));
  }
  return c.json(notes);
});

// 回收站摘要（必须在 /:id 路由之前注册，否则 'trash' 会被当作 :id 参数匹配）。
// 确认清空前只返回数量，避免为了显示确认文案把几万条笔记元数据传到浏览器。
app.get("/trash/summary", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const scope = resolveTrashScope(userId, c.req.query("workspaceId"));
  if (!scope) return c.json({ error: "仅工作区管理员可清空回收站", code: "FORBIDDEN" }, 403);
  const row = db.prepare(`
    SELECT
      SUM(CASE WHEN isLocked = 0 THEN 1 ELSE 0 END) AS count,
      SUM(CASE WHEN isLocked = 1 THEN 1 ELSE 0 END) AS skipped
    FROM notes
    WHERE ${trashScopeWhere(scope)} AND isTrashed = 1
  `).get(scope.value) as { count: number | null; skipped: number | null } | undefined;
  return c.json({ count: Number(row?.count || 0), skipped: Number(row?.skipped || 0) });
});

// 清空回收站：一次 HTTP 请求 + 集合式 SQL 永久删除当前用户所有未锁定笔记。
// 附件物理文件仍需逐个 unlink，但数据库查询会分块，不受 SQLite 参数上限影响。
app.delete("/trash/empty", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const scope = resolveTrashScope(userId, c.req.query("workspaceId"));
  if (!scope) return c.json({ error: "仅工作区管理员可清空回收站", code: "FORBIDDEN" }, 403);

  const targets = db.prepare(
    `SELECT id FROM notes WHERE ${trashScopeWhere(scope)} AND isTrashed = 1 AND isLocked = 0`
  ).all(scope.value) as { id: string }[];

  const skipped = (db.prepare(
    `SELECT COUNT(*) as count FROM notes WHERE ${trashScopeWhere(scope)} AND isTrashed = 1 AND isLocked = 1`
  ).get(scope.value) as { count: number }).count;

  if (targets.length === 0) {
    return c.json({ success: true, count: 0, skipped, noteIds: [] });
  }

  const ids = targets.map((r) => r.id);

  for (const id of ids) {
    if (db.prepare("SELECT 1 FROM attachments WHERE noteId=? AND trashedAt IS NOT NULL LIMIT 1").get(id)) {
      return c.json({ error: "请先恢复或永久删除这些笔记的文件回收站内容", code: "ATTACHMENT_TRASH_RETAINED" }, 409);
    }
  }
  if (notesOwnMindmapAttachments(db, ids)) return c.json({ error: NOTE_FILES_IN_USE_ERROR, code: "FILE_IN_USE" }, 409);

  // ⚠ 必须在 DELETE FROM notes 之前清理磁盘附件文件：
  // attachments 表的 ON DELETE CASCADE 只会删 DB 行，磁盘 data/attachments/*.png
  // 不会被自动清理。删完 DB 就再也查不到 path 了。
  let removedFiles = 0;
  try {
    removedFiles = deleteAttachmentFilesByNoteIds(ids);
  } catch (e) {
    console.warn("[notes.trash/empty] deleteAttachmentFilesByNoteIds failed:", e);
  }

  // ⚠ 同理：算"将释放的字节数"也必须在 DELETE 之前，CASCADE 一执行就查不到了。
  // 用 attachments.size + notes 正文长度共同估算，作为 VACUUM 阈值的判定依据。
  let freedBytesEstimate = 0;
  try {
    const attBytes = db
      .prepare(
        `SELECT COALESCE(SUM(a.size), 0) AS bytes
         FROM attachments a
         JOIN notes n ON n.id = a.noteId
         WHERE ${trashScopeWhere(scope, "n")} AND n.isTrashed = 1 AND n.isLocked = 0`,
      )
      .get(scope.value) as { bytes: number } | undefined;
    freedBytesEstimate += attBytes?.bytes || 0;
    const noteBytes = db
      .prepare(
        `SELECT COALESCE(SUM(
           COALESCE(LENGTH(content), 0) +
           COALESCE(LENGTH(contentText), 0) +
           COALESCE(LENGTH(title), 0)
         ), 0) AS bytes
         FROM notes
         WHERE ${trashScopeWhere(scope)} AND isTrashed = 1 AND isLocked = 0`,
      )
      .get(scope.value) as { bytes: number } | undefined;
    freedBytesEstimate += noteBytes?.bytes || 0;
  } catch {
    /* ignore — 估算失败就按 0 处理，后续不会触发 VACUUM */
  }

  const deleteMany = db.transaction(() => {
    db.prepare(`
      DELETE FROM notes
      WHERE ${trashScopeWhere(scope)} AND isTrashed = 1 AND isLocked = 0
    `).run(scope.value);
  });
  deleteMany();

  // TAG-PRUNE-UNUSED-ON-NOTE-DELETE-01: 清空回收站后清理未使用的标签
  try {
    if (scope.workspaceId) {
      db.prepare(`
        DELETE FROM tags
        WHERE workspaceId = ?
          AND id NOT IN (
            SELECT DISTINCT nt.tagId
            FROM note_tags nt
            JOIN notes n ON n.id = nt.noteId
            WHERE n.workspaceId = ? AND n.isTrashed = 0
          )
      `).run(scope.workspaceId, scope.workspaceId);
    } else {
      db.prepare(`
        DELETE FROM tags
        WHERE userId = ?
          AND workspaceId IS NULL
          AND id NOT IN (
            SELECT DISTINCT nt.tagId
            FROM note_tags nt
            JOIN notes n ON n.id = nt.noteId
            WHERE n.userId = ? AND n.isTrashed = 0
          )
      `).run(userId, userId);
    }
  } catch (e) {
    console.warn("[notes.trash/empty] prune unused tags failed:", e);
  }

  // Phase 3: 释放所有被删笔记的内存 Y.Doc（外键 CASCADE 已清数据，这里只清内存）
  for (const id of ids) {
    try { yDestroyDoc(id); } catch {}
  }

  // ---- 回收磁盘空间 ----
  // 背景：SQLite 的 DELETE 只把 page 标成 free，不会归还给操作系统。用户
  // 反馈"清空回收站后占用没减少"，根因就在这里。
  //
  // 策略（由 reclaimSpace 统一实现）：
  //   1) 总是 wal_checkpoint(TRUNCATE)：-wal 文件立刻归零。
  //   2) 总是 incremental_vacuum：把主库里空闲 page 归还给 OS，
  //      .db 文件尺寸真正缩小（依赖连接初始化时的 auto_vacuum=INCREMENTAL）。
  //   3) 仅在本次释放量超过阈值（默认 50MB）时才做全量 VACUUM，避免小删除
  //      背负重写整库的代价。
  const { walTruncated, incrementalVacuumed, vacuumed } = reclaimSpace(db, {
    freedBytesEstimate,
    tag: "notes.trash/empty",
  });

  // 一条批量事件替代 N 条 note:deleted，避免数万次 WebSocket 发送和前端渲染。
  try {
    broadcastNotesDeleted(ids, {
      actorUserId: userId,
      workspaceId: scope.workspaceId || undefined,
      trashed: false,
    });
  } catch {}

  emitWebhook("note.trash_emptied", userId, { count: ids.length, removedFiles, vacuumed });
  logAudit(userId, "note", "trash_empty", {
    count: ids.length,
    workspaceId: scope.workspaceId,
    // 审计保留样本即可；把数万个 UUID 全塞入单条 JSON 会徒增数据库和序列化开销。
    noteIdSample: ids.slice(0, 100),
    noteIdsTruncated: ids.length > 100,
    removedFiles,
    vacuumed,
  });

  return c.json({
    success: true,
    count: ids.length,
    skipped,
    noteIds: ids,
    removedFiles,
    // 让前端能感知"确实做了 checkpoint / VACUUM"，用于 toast 提示
    walTruncated,
    incrementalVacuumed,
    vacuumed,
    freedBytesEstimate,
  });
});

// 批量更新笔记排序（仅对有 write 权限的笔记生效）
app.put("/reorder/batch", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json();
  const items: { id: string; sortOrder: number }[] = body.items;
  if (!Array.isArray(items)) return c.json({ error: "items is required" }, 400);

  const stmt = db.prepare("UPDATE notes SET sortOrder = ? WHERE id = ?");
  const updateMany = db.transaction((list: { id: string; sortOrder: number }[]) => {
    for (const item of list) {
      const { permission } = resolveNotePermission(item.id, userId);
      if (hasPermission(permission, "write")) {
        stmt.run(item.sortOrder, item.id);
        synchronizeLegacyNoteHierarchy({
          db,
          noteId: item.id,
          actorUserId: userId,
          reason: "reorder",
          parentMode: "preserve",
        });
      }
    }
  });
  updateMany(items);
  return c.json({ success: true });
});

// 查询 Block 写入历史，只允许具备 read 权限的用户访问。
app.get("/:id/block-history", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("id");
  const { permission } = resolveNotePermission(noteId, userId);
  if (!hasPermission(permission, "read")) {
    return c.json({ error: "Note not found or forbidden" }, 404);
  }
  const limit = Number(c.req.query("limit"));
  const offset = Number(c.req.query("offset"));
  try {
    return c.json(readBlockAuthorityHistory(db, noteId, {
      limit: Number.isFinite(limit) ? limit : undefined,
      offset: Number.isFinite(offset) ? offset : undefined,
    }));
  } catch (error) {
    console.warn("[notes.block-history] corrupted history:", error instanceof Error ? error.message : error);
    return c.json({ error: "Block history is corrupted", code: "BLOCK_HISTORY_CORRUPTED" }, 500);
  }
});

// 获取单个笔记（完整内容）
//
// 性能说明：
//   notes.content 可能包含大量 base64 内联图片（粘贴图片 / 旧数据），单篇可达
//   几十 MB。对于"只想拿 version / 元数据"的场景（比如乐观锁冲突重试），应
//   传 ?slim=1，此时不 SELECT content，也跳过 yFlush，大幅降低延迟和阻塞。
app.get("/:id", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const slim = c.req.query("slim") === "1";

  const { permission } = resolveNotePermission(id, userId);
  if (!hasPermission(permission, "read")) {
    // Keep the public 404 opaque, but distinguish a missing row from ACL denial
    // in server diagnostics so support can identify sync/permission failures.
    const exists = !!db.prepare("SELECT 1 FROM notes WHERE id = ?").get(id);
    console.warn("[notes.get] unavailable", {
      noteId: id,
      reason: exists ? "access-denied" : "record-missing",
      authenticated: Boolean(userId),
    });
    return c.json({ error: "Note not found or forbidden" }, 404);
  }

  // Phase 3: 若该笔记有活跃 Y.Doc，先把内存里的最新内容 flush 到磁盘
  // slim 模式不需要 content，因此跳过 flush（flush 本身也要读写大字段，很慢）。
  if (!slim) {
    try { yFlush(id); } catch {}
  }

  // slim 模式：只取元数据字段，不含 content / contentText。
  //   前端在"只想要 version"的路径（optimisticLockApi.makeFetchLatestNoteVersion、
  //   EditorPane 的 409 重试）用这个。
  // Y1: isFavorite 统一按 per-user 动态计算（EXISTS favorites 表），
  //   物理列 notes.isFavorite 已停止写入，不再用作来源。
  const favExpr = `CASE WHEN EXISTS(SELECT 1 FROM favorites f WHERE f.noteId = notes.id AND f.userId = ?) THEN 1 ELSE 0 END AS isFavorite`;
  const selectCols = slim
    ? `id, userId, notebookId, workspaceId, title, isPinned, ${favExpr}, isLocked,
       isArchived, isTrashed, version, sortOrder, createdAt, updatedAt, trashedAt, contentFormat, note_type AS noteType, colorMark`
    : `id, userId, notebookId, workspaceId, title, content, contentText, isPinned, ${favExpr},
       isLocked, isArchived, isTrashed, version, sortOrder, createdAt, updatedAt, trashedAt, contentFormat, note_type AS noteType, colorMark`;
  const note = db.prepare(`SELECT ${selectCols} FROM notes WHERE id = ?`).get(userId, id) as any;
  if (!note) return c.json({ error: "Note not found" }, 404);

  // Early URL imports wrote HTML into a row with SQLite's default
  // contentFormat='tiptap-json'. Repair only its exact WeChat source-marker
  // signature, before block-authority read-repair attempts JSON.parse("<...").
  // This corrects metadata only; do not touch body, version or timestamps.
  if (!slim && isLegacyWeChatHtmlImport(note.content, note.contentFormat)) {
    try {
      const changed = db.prepare(`
        UPDATE notes SET contentFormat = 'html'
        WHERE id = ? AND contentFormat = 'tiptap-json' AND content = ?
      `).run(id, note.content);
      if (changed.changes > 0) {
        note.contentFormat = "html";
        console.info("[notes.get] repaired legacy WeChat HTML contentFormat", { noteId: id });
      }
    } catch (error) {
      console.warn("[notes.get] legacy WeChat contentFormat repair failed:", error);
      // Preserve the correct read-only renderer even when metadata write is denied.
      note.contentFormat = "html";
    }
  }

  if (!slim && typeof note.content === "string") {
    const authoritative = readAuthoritativeNoteContent(db, id, note.content);
    const selected = selectBlockAuthorityRead(resolveBlockAuthorityMode(), authoritative, note.content);
    note.content = selected.content;
    note.blockAuthority = { source: selected.source, status: selected.status };
    const formatDiagnosis = note.contentFormat === "tiptap-json"
      ? diagnoseTiptapContent(note.content) : "valid";
    if (selected.shouldRepair && formatDiagnosis !== "valid") {
      // Keep legacy raw content and metadata unchanged; block repair is not a format migration.
      reportInvalidTiptapNoteOnce(id, note.version, formatDiagnosis);
    } else if (selected.shouldRepair && ["tiptap-json", "markdown"].includes(note.contentFormat)) {
      try {
        const synced = syncNoteBlocks(db, id, note.content, note.contentFormat);
        if (synced.changed) {
          db.prepare("UPDATE notes SET content = ?, contentText = ? WHERE id = ?")
            .run(synced.content, synced.contentText, id);
          yFollowStoredContent(id);
          note.content = synced.content;
          note.contentText = synced.contentText;
        }
        rebuildBlockAuthorityStore(db, id, note.content, note.contentFormat, {
          noteVersion: note.version,
          operationType: "read-repair",
        });
        rebuildYjsSubdocumentsIfEnabled(db, id, note.content, note.contentFormat);
        note.blockAuthority.repaired = true;
      } catch (error) {
        console.warn("[notes.get] block authority read repair failed:", error instanceof Error ? error.message : error);
      }
    }
  }

  const tags = noteTagsRepository.listTagsByNoteId(id);

  const responseNote = presentNoteForResponse(db, c, note);
  return c.json({ ...responseNote as any, tags, permission });
});

// 创建完整独立副本：正文、标签和本地附件由服务端统一复制。
app.post("/:id/duplicate", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const sourceNoteId = c.req.param("id");
  let body: { placement?: "sibling" | "child" };
  try {
    const text = await c.req.text();
    body = text.trim() ? JSON.parse(text) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)
      || (body.placement !== undefined && body.placement !== "sibling" && body.placement !== "child")) {
      throw new Error("Invalid placement");
    }
  } catch {
    return c.json({ error: "无效的副本位置", code: "NOTE_DUPLICATE_PLACEMENT_INVALID" }, 400);
  }
  try {
    const result = await duplicateNote({ userId, noteId: sourceNoteId, placement: body.placement });
    const responseNote = presentNoteForResponse(db, c, result.note);
    logAudit(userId, "note", "duplicate", {
      sourceNoteId,
      noteId: result.node.resourceId,
    }, { targetType: "note", targetId: result.node.resourceId });
    return c.json({
      ...responseNote as any,
      tags: result.tags,
      treeNodeId: result.node.id,
      treeParentId: result.node.parentId,
    }, 201);
  } catch (error) {
    if (error instanceof DuplicateNoteError) {
      return c.json({ error: error.message, code: error.code }, error.status);
    }
    console.error("[notes.duplicate] failed:", error);
    return c.json({ error: "创建副本失败", code: "NOTE_DUPLICATE_FAILED" }, 500);
  }
});

// 创建笔记
app.post("/", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json();
  if (!isEncryptedNoteFormat(body.contentFormat)) {
    try { guardEncryptedNoteMutation(body); guardEncryptedBlockWriter(body); }
    catch (error) {
      if (error instanceof EncryptedNotePayloadError) return c.json({ error: error.message, code: error.code }, 400);
      throw error;
    }
  }
  if (isEncryptedNoteFormat(body.contentFormat)) {
    try {
      guardEncryptedNoteMutation(body);
      const identity = parseEncryptedNote(body.content);
      const encryptedNoteId = typeof body.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id) ? body.id : undefined;
      if (encryptedNoteId && db.prepare("SELECT 1 FROM notes WHERE id = ?").get(encryptedNoteId)) {
        return c.json({ error: "笔记 ID 已存在", code: "NOTE_ID_CONFLICT" }, 409);
      }
      const node = createKnowledgeChild({
        actorUserId: userId, workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : null,
        parentId: typeof body.treeParentId === "string" ? body.treeParentId : null,
        nodeType: identity.originalFormat === "markdown" ? "markdown" : "note",
        title: typeof body.title === "string" ? body.title : "加密笔记",
        encryptedContent: body.content, encryptedNoteId, db,
      });
      const note = db.prepare("SELECT * FROM notes WHERE id = ?").get(node.resourceId) as any;
      return c.json({ ...note, tags: [], permission: resolveNotePermission(node.resourceId, userId).permission, treeNodeId: node.id }, 201);
    } catch (error) {
      if (error instanceof EncryptedNotePayloadError) return c.json({ error: error.message, code: error.code }, 400);
      if (error instanceof KnowledgeTreeError) return c.json({ error: error.message, code: error.code }, error.status);
      throw error;
    }
  }
  if (body.colorMark !== undefined && !isValidNoteColorMarkInput(body.colorMark)) {
    return c.json({ error: "无效的笔记颜色标记", code: "INVALID_NOTE_COLOR_MARK" }, 400);
  }
  const initialColorMark = body.colorMark === undefined ? null : normalizeNoteColorMark(body.colorMark);
  if (typeof body.notebookId !== "string" || !body.notebookId.trim()) {
    return c.json({ error: "创建笔记需要笔记本 ID", code: "NOTEBOOK_ID_REQUIRED" }, 400);
  }

  // 如果指定了 notebookId，必须对其有 write 权限，并从笔记本继承 workspaceId；
  // 个人空间共享目录中新建笔记时归属目录所有者（与 knowledgeTreeCore 一致），避免产生跨用户外键断裂。
  let inheritedWorkspaceId: string | null = null;
  let noteOwnerUserId = userId;
  if (body.notebookId) {
    const nb = db
      .prepare("SELECT userId, workspaceId, isDeleted FROM notebooks WHERE id = ?")
      .get(body.notebookId) as
      | { userId: string; workspaceId: string | null; isDeleted: number }
      | undefined;
    if (!nb) return c.json({ error: "笔记本不存在" }, 404);
    // v14：软删的笔记本在回收站里等待永久清理，不允许下发新笔记。
    if (nb.isDeleted === 1) {
      return c.json(
        { error: "笔记本已删除，无法在其下创建笔记", code: "NOTEBOOK_TRASHED" },
        400,
      );
    }
    inheritedWorkspaceId = nb.workspaceId;
    if (!nb.workspaceId) noteOwnerUserId = nb.userId;

    const { permission } = resolveNotebookPermission(body.notebookId, userId);
    if (!hasPermission(permission, "write")) {
      return c.json({ error: "您在该笔记本无创建权限" }, 403);
    }
  }

  // Phase D: 接受 client 提供的 id（用于离线创建场景，前端用 UUID v4 直接生成）。
  //   - 仅校验格式：必须是 UUID v4（避免被注入恶意值，比如路径片段）
  //   - INSERT 时若 id 已存在，SQLite UNIQUE 约束会抛错，下方 try/catch 转 409
  let id: string;
  if (typeof body.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.id)) {
    id = body.id;
  } else {
    id = uuid();
  }
  // contentText 由服务端从正文派生，客户端提交值不再作为索引真源。
  const contentFormat = body.contentFormat === "plaintext" ? "plaintext"
    : body.contentFormat === "markdown" ? "markdown"
    : body.contentFormat === "html" ? "html"
    : body.contentFormat === "ppt-json" ? "ppt-json"
    : "tiptap-json";
  const defaultContent = contentFormat === "plaintext" ? "" : contentFormat === "markdown" ? "# 无标题 Markdown\n\n" : "{}";
  let initialContent = typeof body.content === "string" ? body.content : defaultContent;
  try {
    initialContent = stabilizePersistedNoteContent(initialContent, contentFormat);
  } catch (error) {
    if (!(error instanceof TransientPersistedImageSourceError)) throw error;
    reportTransientPersistedImageSource(error, { operation: "createNote", userId });
    return c.json({
      error: "图片仍是临时地址，已保留原内容，请重新插入或等待附件上传完成",
      code: "TRANSIENT_IMAGE_SOURCE",
    }, 400);
  }

  const noteType = body.noteType === "word" ? "word" : body.noteType === "ppt" ? "ppt" : "normal";
  const effectiveContentFormat = noteType === "ppt" ? "ppt-json" : contentFormat;
  const legacyNoteCreateTx = db.transaction(() => {
    db.prepare(`
      INSERT INTO notes (id, userId, workspaceId, notebookId, title, content, contentText, contentFormat, note_type, colorMark)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, noteOwnerUserId, inheritedWorkspaceId, body.notebookId,
      body.title || (noteType === "word" ? "无标题 Word 文档" : noteType === "ppt" ? "无标题 PPT 演示文稿" : "无标题笔记"), initialContent,
      extractSearchableText(initialContent, effectiveContentFormat), effectiveContentFormat, noteType, initialColorMark,
    );
    synchronizeLegacyNoteHierarchy({
      db,
      noteId: id,
      actorUserId: userId,
      reason: "create",
      parentMode: "resource",
    });
  });
  try {
    legacyNoteCreateTx();
  } catch (e: any) {
    if (["SQLITE_CONSTRAINT_PRIMARYKEY", "SQLITE_CONSTRAINT_UNIQUE"].includes(e?.code)
      && e?.message === "UNIQUE constraint failed: notes.id") {
      return c.json({ error: "笔记 ID 已存在", code: "NOTE_ID_CONFLICT" }, 409);
    }
    if (String(e?.code || "").startsWith("SQLITE_CONSTRAINT")) {
      return c.json({ error: "笔记数据不满足保存约束", code: "NOTE_CONSTRAINT_VIOLATION" }, 400);
    }
    throw e;
  }

  // A2: 自动抽取 content 里的内联 data:image base64 → attachments 表 + 物理文件。
  // 创建路径同样可能携带 base64（如：富文本编辑器粘贴图片后立即新建笔记保存）。
  // 必须放在 INSERT 之后，attachments.noteId 外键要求 note 行先存在。
  // 短路保证常规无内联图的创建零额外成本。
  let finalContent = initialContent;
  if (contentFormat !== "plaintext" && typeof body.content === "string" && /data:(?:image|audio)\//i.test(body.content)) {
    try {
      const r = extractInlineBase64Images(body.content, noteOwnerUserId, id, inheritedWorkspaceId);
      if (r.replacedCount > 0) {
        withEncryptedBlockWrite(db, id, r.content, contentFormat, () =>
          db.prepare("UPDATE notes SET content = ? WHERE id = ?").run(r.content, id));
        finalContent = r.content;
      }
    } catch (e) {
      // 抽取失败不阻断创建——base64 仍在 content 里，未来某次 PUT 会再尝试。
      console.warn("[notes.post] extractInlineBase64Images failed:", e instanceof Error ? e.message : e);
    }
  }

  // v11: 维护 attachment_references 倒排索引（写时维护）。
  // 失败仅打日志，不阻断笔记创建——倒排表行缺失只会让"反查引用"暂时不准，
  // 不影响主流程；下次该笔记 PUT 时会被重新 sync。
  if (typeof finalContent === "string" && mayReferenceAttachments(finalContent)) {
    try {
      syncAttachmentReferences(db, id, finalContent);
    } catch (e) {
      console.warn("[notes.post] syncAttachmentReferences failed:", e instanceof Error ? e.message : e);
    }
  }

  // BLOCK-INDEX-01: 先规范化块 ID 和派生索引，再同步链接关系。
  // 顺序不能反过来，否则 Markdown 首次保存时 sourceBlockId 仍为空。
  let normalizedLinkContent: string | null = null;
  try {
    const stored = db.prepare("SELECT content, contentFormat FROM notes WHERE id = ?").get(id) as
      | { content: string; contentFormat: string }
      | undefined;
    if (stored) {
      const synced = syncNoteBlocks(db, id, stored.content || "", stored.contentFormat || "tiptap-json");
      db.prepare("UPDATE notes SET content = ?, contentText = ? WHERE id = ?")
        .run(synced.content, synced.contentText, id);
      normalizedLinkContent = synced.content;
      finalContent = synced.content;
      if (["tiptap-json", "markdown"].includes(stored.contentFormat || "tiptap-json")) {
        rebuildBlockAuthorityStore(db, id, synced.content, stored.contentFormat || "tiptap-json", {
          noteVersion: 1,
          operationType: "create",
        });
        rebuildYjsSubdocumentsIfEnabled(db, id, synced.content, stored.contentFormat || "tiptap-json");
      }
    }
  } catch (e) {
    console.warn("[notes.post] syncNoteBlocks failed:", e instanceof Error ? e.message : e);
  }
  if (normalizedLinkContent !== null) {
    try {
      syncNoteLinks(db, userId, id, normalizedLinkContent);
    } catch (e) {
      console.warn("[notes.post] syncNoteLinks failed:", e instanceof Error ? e.message : e);
    }
  }

  // Y1: SELECT 时 isFavorite 按当前用户动态计算；新建笔记当前用户尚未收藏，结果必为 0。
  const note = db.prepare(`
    SELECT id, userId, notebookId, workspaceId, title, content, contentText, isPinned,
      CASE WHEN EXISTS(SELECT 1 FROM favorites f WHERE f.noteId = notes.id AND f.userId = ?) THEN 1 ELSE 0 END AS isFavorite,
      isLocked, isArchived, isTrashed, version, sortOrder, createdAt, updatedAt, trashedAt, contentFormat, note_type AS noteType, colorMark
    FROM notes WHERE id = ?
  `).get(userId, id);
  logAudit(userId, "note", "create", { noteId: id, title: body.title }, { targetType: "note", targetId: id });

  const responseNote = presentNoteForResponse(db, c, note);
  return c.json({ ...responseNote as any, tags: [] }, 201);
});

// M4 preparation only: disclose counts, never content or a conversion permit.
app.get("/:id/encryption-preflight", (c) => {
  c.header("Cache-Control", "no-store");
  const db = getDb(); const id = c.req.param("id");
  const userId = c.req.header("X-User-Id") || "";
  const note = db.prepare("SELECT userId FROM notes WHERE id = ?").get(id) as { userId: string } | undefined;
  if (!note) return c.json({ error: "笔记不存在", code: "NOT_FOUND" }, 404);
  const { permission } = resolveNotePermission(id, userId);
  if (note.userId !== userId || !hasPermission(permission, "manage")) {
    return c.json({ error: "仅笔记所有者可检查加密转换", code: "FORBIDDEN" }, 403);
  }
  return c.json(inspectEncryptedNoteConversion(db, id));
});

// 更新笔记
app.put("/:id", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");
  const body = await c.req.json();
  const writeSource = normalizeNoteWriteSource(body.writeSource);
  delete body.writeSource;
  // 只改标题的客户端可以带上改之前看到的标题；只供下面的版本检查使用，不落库。
  const baseTitle = body.baseTitle;
  delete body.baseTitle;

  // 权限校验。恢复操作发生时知识树节点已经是 tombstone，必须显式使用
  // 删除生命周期权限桥；其它编辑/软删仍保持普通严格权限。
  const notePermissionResolver = body.isTrashed === 0
    ? resolveTrashedNotePermission
    : resolveNotePermission;
  const { permission, workspaceId: noteWorkspaceId } = notePermissionResolver(id, userId);

  // 根据变更字段决定所需权限
  const writeFields = ["title", "content", "contentText", "contentFormat", "notebookId", "isPinned", "isFavorite",
                       "isArchived", "isTrashed", "sortOrder", "colorMark"];
  const manageFields = ["isLocked"]; // 锁定需要 manage 权限
  const needsManage = manageFields.some((f) => body[f] !== undefined);
  const needsWrite = writeFields.some((f) => body[f] !== undefined);
  if (body.colorMark !== undefined && !isValidNoteColorMarkInput(body.colorMark)) {
    return c.json({ error: "无效的笔记颜色标记", code: "INVALID_NOTE_COLOR_MARK" }, 400);
  }

  if (needsManage && !hasPermission(permission, "manage")) {
    return c.json({ error: "需要 manage 权限", code: "FORBIDDEN" }, 403);
  }
  if (needsWrite && !hasPermission(permission, "write")) {
    return c.json({ error: "权限不足", code: "FORBIDDEN" }, 403);
  }

  try {
    const existing = db.prepare("SELECT content, contentFormat FROM notes WHERE id = ?").get(id) as { content: string; contentFormat: string } | undefined;
    guardEncryptedNoteMutation(body, existing);
    const protectedWrite = guardEncryptedBlockWriter(body, existing);
    if (protectedWrite && existing && (!Number.isSafeInteger(body.version) || body.version < 1)) throw new EncryptedNotePayloadError();
    if (isEncryptedNoteFormat(existing?.contentFormat) && body.content !== undefined
      && (!Number.isSafeInteger(body.version) || body.version < 1)) throw new EncryptedNotePayloadError();
  } catch (error) {
    if (error instanceof EncryptedNotePayloadError) return c.json({ error: error.message, code: error.code }, 400);
    throw error;
  }

  if (typeof body.content === "string") {
    const currentFormat = db.prepare("SELECT contentFormat FROM notes WHERE id = ?").get(id) as
      | { contentFormat: string }
      | undefined;
    const effectiveFormat = typeof body.contentFormat === "string"
      ? body.contentFormat
      : currentFormat?.contentFormat || "tiptap-json";
    try {
      body.content = stabilizePersistedNoteContent(body.content, effectiveFormat);
    } catch (error) {
      if (!(error instanceof TransientPersistedImageSourceError)) throw error;
      reportTransientPersistedImageSource(error, { operation: "updateNote", noteId: id, userId });
      return c.json({
        error: "图片仍是临时地址，数据库已保留上一份有效内容",
        code: "TRANSIENT_IMAGE_SOURCE",
      }, 400);
    }
  }

  // H4: 乐观锁——对"内容类"变更强制要求 version 字段，防止客户端在未感知他人改动的
  //     情况下直接覆盖。元数据操作（isPinned / isFavorite / isArchived / isTrashed /
  //     isLocked / sortOrder / notebookId）不强制 version，这样右键菜单的快捷操作
  //     不会被阻塞。
  const versionRequiredFields = ["title", "content", "contentText", "contentFormat"];
  const needsVersion = versionRequiredFields.some((f) => body[f] !== undefined);

  // whole-save 校验版本前先落盘活动 Y.Doc。否则已 ACK、仍在 1.5 秒 debounce
  // 中的 Live 修改尚未增加 notes.version，外部写入会错误地通过旧版本校验。
  if (needsVersion) {
    try { yFlush(id); } catch (error) {
      console.warn("[notes.put] preflight yFlush failed:", error);
    }
  }

  if (needsVersion && body.version === undefined) {
    const current = db.prepare("SELECT version FROM notes WHERE id = ?").get(id) as
      | { version: number }
      | undefined;
    logNoteWrite({
      noteId: id,
      source: writeSource,
      baseVersion: null,
      oldVersion: current?.version ?? null,
      newVersion: null,
      outcome: "rejected",
      reason: "version-required",
    });
    return c.json(
      { error: "缺少 version 字段，无法安全保存", code: "VERSION_REQUIRED" },
      400,
    );
  }

  // 乐观锁：检查版本号（body.version 存在时始终校验；内容类变更已在上面强制带上）
  // 桌面端同步推送确认会把本机版本号改成服务端版本号（正文不变）；编辑器收到改号通知前
  // 仍带着改号前的版本号保存，只要笔记此后没再被改过，两者是同一份正文，放行。
  // 协同房间写回正文时版本号会自己往前走（上面的 yFlush 也可能刚推进一次），只改标题的编辑器并不知道。
  // 标题仍是它改之前看到的那一份、格式也没变，说明没人动过标题，只写标题不会盖掉任何改动，同样放行。
  if (body.version !== undefined) {
    const current = db.prepare("SELECT version, title, contentFormat FROM notes WHERE id = ?").get(id) as
      | { version: number; title: string; contentFormat: string }
      | undefined;
    const untouchedTitleWrite = typeof baseTitle === "string" && typeof body.title === "string"
      && body.content === undefined && body.contentText === undefined
      && current?.title === baseTitle
      && (body.contentFormat === undefined || body.contentFormat === current.contentFormat);
    if (current && current.version !== body.version && !untouchedTitleWrite
      && !isRebasedNoteVersion(db, id, body.version, current.version)) {
      logNoteWrite({
        noteId: id,
        source: writeSource,
        baseVersion: body.version,
        oldVersion: current.version,
        newVersion: null,
        outcome: "rejected",
        reason: "version-conflict",
      });
      return c.json(
        { error: "Version conflict", code: "VERSION_CONFLICT", currentVersion: current.version },
        409,
      );
    }
  }

  // P0: 空内容监控——记录非空→空的内容更新，便于排查数据丢失问题。
  // 前端已通过 noteId 快照 + isSettingContent 守卫防止竞态导致的误保存，
  // 后端仅做日志监控，不拦截（避免阻塞用户主动清空文档的合法操作）。
  if (body.content !== undefined) {
    const existing = db.prepare("SELECT content, contentText FROM notes WHERE id = ?").get(id) as { content: string; contentText: string } | undefined;
    if (existing) {
      const oldContentPlain = (existing.content || "").replace(/<[^>]+>/g, "").replace(/\s+/g, "").trim();
      const newContentPlain = (body.content || "").replace(/<[^>]+>/g, "").replace(/\s+/g, "").trim();
      if (oldContentPlain.length > 0 && newContentPlain.length === 0) {
        console.warn("[notes.put] Suspicious empty content update (allowed)", {
          noteId: id, userId, oldLen: existing.content.length, newLen: (body.content || "").length,
          contentTextLen: (body.contentText || "").length,
        });
      }
    }
  }

  // 锁定保护：锁定状态下禁止修改内容（但允许切换 isLocked 本身和元数据操作）
  const contentFields = ["title", "content", "contentText", "contentFormat", "notebookId"];
  const isContentChange = contentFields.some((f) => body[f] !== undefined);
  const isOnlyLockToggle = body.isLocked !== undefined && Object.keys(body).filter(k => k !== "isLocked" && k !== "version").length === 0;

  if (isContentChange && !isOnlyLockToggle) {
    const note = db.prepare("SELECT isLocked FROM notes WHERE id = ?").get(id) as { isLocked: number } | undefined;
    if (note && note.isLocked === 1) {
      return c.json({ error: "Note is locked", code: "NOTE_LOCKED" }, 403);
    }
  }

  // 移动笔记到其他笔记本（改 notebookId）——严格的工作区隔离
  //
  // 规则：**源笔记所在的 workspace 必须与目标 notebook 所在的 workspace 完全一致**
  //       （含"都为 null = 个人空间"的情形）。跨工作区移动一律 400 拒绝。
  //
  // 背景：历史实现只检查"目标 notebook 存在 + 当前用户对其有 write 权限"，然后就
  //       把 notes.workspaceId 同步改成目标 notebook 的 workspaceId。对于同时是
  //       "个人空间 owner"和"某工作区 editor"的用户，两个 write 条件会同时成立，
  //       从而出现"在个人空间视图里把工作站工作区的笔记拖进个人笔记本 → 笔记被
  //       过户到个人空间"这类跨空间污染。
  //
  // 对照：notebooks.ts:179 的 /:id/move 路由已经正确做了同空间校验，此处补齐，
  //       让 notes 与 notebooks 的保护对称。
  //
  // 归一：个人空间在 DB 中以 workspaceId = NULL 表示；`|| null` 把 undefined/""
  //       也归一到 null 再比较，避免 "null !== undefined" 的字符串假阳性。
  let newWorkspaceId: string | null | undefined = undefined;
  if (body.notebookId !== undefined) {
    const nb = db
      .prepare("SELECT userId, workspaceId, isDeleted FROM notebooks WHERE id = ?")
      .get(body.notebookId) as
      | { userId: string; workspaceId: string | null; isDeleted: number }
      | undefined;
    if (!nb) return c.json({ error: "目标笔记本不存在" }, 404);
    // v14：不允许移到软删的笔记本。这个分支也负责拦住
    // "从回收站恢复笔记「顺便指向原父」" 的场景——还原之前前端会
    // 明确传一个未被软删的 notebookId。
    if (nb.isDeleted === 1) {
      return c.json(
        { error: "目标笔记本已删除", code: "NOTEBOOK_TRASHED" },
        400,
      );
    }
    newWorkspaceId = nb.workspaceId;

    // ★ 严格空间隔离：源/目标必须同 workspace（都为 null = 个人空间 也算同）
    const srcWs = noteWorkspaceId || null;
    const dstWs = nb.workspaceId || null;
    if (srcWs !== dstWs) {
      return c.json(
        {
          error: "不能跨工作区移动笔记",
          code: "CROSS_WORKSPACE_MOVE_FORBIDDEN",
          sourceWorkspaceId: srcWs,
          targetWorkspaceId: dstWs,
        },
        400,
      );
    }
    if (!srcWs) {
      const srcOwner = db.prepare("SELECT userId FROM notes WHERE id = ?").get(id) as
        | { userId: string }
        | undefined;
      if (srcOwner && nb.userId !== srcOwner.userId) {
        return c.json(
          {
            error: "不能跨用户移动个人笔记",
            code: "CROSS_OWNER_MOVE_FORBIDDEN",
          },
          400,
        );
      }
    }

    // 目标笔记本必须有 write 权限
    const targetPerm = resolveNotebookPermission(body.notebookId, userId);
    if (!hasPermission(targetPerm.permission, "write")) {
      return c.json({ error: "您对目标笔记本无权限" }, 403);
    }
  }

  // 防御性：即使前端误传 workspaceId 字段也一律忽略——workspaceId 的唯一合法
  // 来源是"目标 notebook 的归属"（见上），不允许客户端直接改写，以免绕过上面
  // 的同空间校验。writeFields 白名单里本就没有 workspaceId，这里只是显式说明。
  if ("workspaceId" in body) {
    // 不 return，只是清掉，不污染后续 UPDATE 字段收集
    delete (body as Record<string, unknown>).workspaceId;
  }

  // Y1: 返回值里 isFavorite 按当前用户动态计算（EXISTS favorites 表），
  // 物理列 notes.isFavorite 已停止写入。
  const readResponseNote = () => db.prepare(`
    SELECT id, userId, notebookId, workspaceId, title, content, contentText, isPinned,
      CASE WHEN EXISTS(SELECT 1 FROM favorites f WHERE f.noteId = notes.id AND f.userId = ?) THEN 1 ELSE 0 END AS isFavorite,
      isLocked, isArchived, isTrashed, version, sortOrder, createdAt, updatedAt, trashedAt, contentFormat, note_type AS noteType, colorMark
    FROM notes WHERE id = ?
  `).get(userId, id);

  // Phase 3: 保存版本历史（仅在内容有实质变更时）
  const VERSION_MERGE_WINDOW_MS = 5 * 60 * 1000; // 5 分钟
  if (body.content !== undefined || body.contentText !== undefined || body.title !== undefined || body.contentFormat !== undefined) {
    const currentNote = db.prepare("SELECT title, content, contentText, contentFormat, version, userId FROM notes WHERE id = ?").get(id) as any;
    if (currentNote) {
      // An editor can repeat the same save after reconnecting. Only short-circuit
      // exact current-version content writes, after ACL, lock and Live checks.
      // Mixed requests must still apply metadata, moves and favorite changes.
      if (body.version === currentNote.version && typeof body.content === "string"
        && body.content === currentNote.content
        && (body.title === undefined || body.title === currentNote.title)
        && (body.contentFormat === undefined || body.contentFormat === currentNote.contentFormat)
        && Object.keys(body).every((key) => key === "version" || versionRequiredFields.includes(key))
        && !/data:(?:image|audio)\//i.test(body.content)
        && extractSearchableText(body.content, currentNote.contentFormat) === currentNote.contentText) {
        const note = presentNoteForResponse(db, c, readResponseNote());
        return c.json({ ...note, tags: noteTagsRepository.listTagsByNoteId(id) });
      }
      const hasContentChange = (body.content !== undefined && body.content !== currentNote.content)
        || (body.contentText !== undefined && body.contentText !== currentNote.contentText)
        || (body.title !== undefined && body.title !== currentNote.title)
        || (body.contentFormat !== undefined && body.contentFormat !== currentNote.contentFormat);
      if (hasContentChange) {
        const lastEdit = noteVersionsRepository.getLastEditByNoteId(id);
        // 格式转换是有损改写（如 HTML → 富文本会丢样式），不受合并窗口限制，始终先存一份转换前的快照。
        const formatChanged = body.contentFormat !== undefined && body.contentFormat !== currentNote.contentFormat;

        let shouldInsert = true;
        if (lastEdit && !formatChanged) {
          const normalized = /Z$|[+-]\d{2}:?\d{2}$/.test(lastEdit.createdAt)
            ? lastEdit.createdAt
            : lastEdit.createdAt.replace(" ", "T") + "Z";
          const lastTs = new Date(normalized).getTime();
          if (!Number.isNaN(lastTs) && Date.now() - lastTs < VERSION_MERGE_WINDOW_MS) {
            shouldInsert = false;
          }
        }

        if (shouldInsert) {
          const versionId = uuid();
          // 版本历史里记录实际编辑者（可能与笔记所有者不同）
          noteVersionsRepository.create({
            id: versionId,
            noteId: id,
            userId,
            title: currentNote.title,
            content: currentNote.content,
            contentText: currentNote.contentText,
            contentFormat: currentNote.contentFormat,
            version: currentNote.version,
            changeType: 'edit',
          });
        }
      }
    }
  }

  const previousTitleRow = typeof body.title === "string"
    ? db.prepare("SELECT title FROM notes WHERE id = ?").get(id) as { title: string } | undefined
    : undefined;
  const fields: string[] = [];
  const params: any[] = [];

  // A2: 自动抽取 body.content 里的内联 data:image base64 为 attachments。
  // 必须先做：UPDATE 拼参数前替换掉 data URI，避免再把 MB 级 blob 写进 notes.content。
  // 注意：
  //   - 仅当本次 PUT 真的带了 content 才尝试（短路 indexOf("data:image")）；
  //   - extractInlineBase64Images 内部会 INSERT attachments 行，要求 noteId 已存在
  //     ——PUT 自然成立；
  //   - 失败保留原 data URI 不阻断保存；
  //   - 抽取改写后会让 contentText 与 content 体积出现"不对称变化"——但 contentText 是
  //     纯文本不含 base64，本身不受影响，FTS 重排逻辑（notes_au）也不会被打扰。
  const imageSourceFormat = body.contentFormat ?? (db.prepare("SELECT contentFormat FROM notes WHERE id = ?").get(id) as { contentFormat: string }).contentFormat;
  if (imageSourceFormat !== "plaintext" && typeof body.content === "string" && /data:(?:image|audio)\//i.test(body.content)) {
    try {
      const r = extractInlineBase64Images(body.content, userId, id, noteWorkspaceId);
      if (r.replacedCount > 0) {
        body.content = r.content;
      }
    } catch (e) {
      console.warn("[notes.put] extractInlineBase64Images failed:", e instanceof Error ? e.message : e);
    }
  }

  // Ignore untrusted client contentText and derive the searchable text after any
  // inline-image rewrite, using the effective stored content and format.
  if (body.content !== undefined || body.contentFormat !== undefined) {
    const currentSearchSource = db.prepare(
      "SELECT content, contentFormat FROM notes WHERE id = ?",
    ).get(id) as { content: string; contentFormat: string } | undefined;
    const effectiveContent = typeof body.content === "string"
      ? body.content
      : currentSearchSource?.content || "";
    const effectiveFormat = typeof body.contentFormat === "string"
      ? body.contentFormat
      : currentSearchSource?.contentFormat || "tiptap-json";
    body.contentText = extractSearchableText(effectiveContent, effectiveFormat);
  } else if (body.contentText !== undefined) {
    delete body.contentText;
  }

  if (body.title !== undefined) { fields.push("title = ?"); params.push(body.title); }
  if (body.content !== undefined) { fields.push("content = ?"); params.push(body.content); }
  if (body.contentText !== undefined) { fields.push("contentText = ?"); params.push(body.contentText); }
  if (body.contentFormat !== undefined) { fields.push("contentFormat = ?"); params.push(body.contentFormat); }
  if (body.notebookId !== undefined) {
    fields.push("notebookId = ?"); params.push(body.notebookId);
    // 同步 workspaceId
    fields.push("workspaceId = ?"); params.push(newWorkspaceId ?? null);
  }
  if (body.isPinned !== undefined) { fields.push("isPinned = ?"); params.push(body.isPinned); }
  if (body.colorMark !== undefined) { fields.push("colorMark = ?"); params.push(normalizeNoteColorMark(body.colorMark)); }
  // Y1: isFavorite 不再写 notes 列，改为操作 favorites 表（per-user 语义）。
  // 权限检查已在上面的 writeFields 里做过（仍需 write 权限才能切换自己的收藏）。
  // 幂等：truthy → INSERT OR IGNORE；falsy → DELETE。
  // 同一笔记的 workspaceId 从 notes 取，保持 favorites.workspaceId 与笔记同步，便于工作区维度统计。
  if (body.isFavorite !== undefined) {
    const favRow = db.prepare("SELECT workspaceId FROM notes WHERE id = ?").get(id) as
      | { workspaceId: string | null }
      | undefined;
    const favWsId = favRow?.workspaceId ?? null;
    if (body.isFavorite) {
      favoritesRepository.addFavorite(userId, id, favWsId);
    } else {
      favoritesRepository.removeFavorite(userId, id);
    }
  }
  if (body.isLocked !== undefined) { fields.push("isLocked = ?"); params.push(body.isLocked); }
  if (body.isArchived !== undefined) { fields.push("isArchived = ?"); params.push(body.isArchived); }
  const restoredAncestorNotebookIds: string[] = [];
  if (body.isTrashed !== undefined) {
    // v14：从回收站恢复笔记时（isTrashed=1 → 0），若其父笔记本被软删，
    // 还原后笔记会「看不见」（被侧边栏 isDeleted=0 过滤）。
    //
    // 用户预期 = macOS Notes 的"还原文件夹"语义：
    //   恢复笔记 ⇒ 顺带把它的整条祖先笔记本链一起从笔记本回收站里取出来。
    //
    // 我们这样做：
    //   1) 查到当前笔记的 notebookId 及该笔记本的 isDeleted 状态；
    //   2) 若 isDeleted=1，沿 parentId 向上递归把所有还在软删态的祖先笔记本
    //      统一标记为 isDeleted=0、deletedAt=NULL；
    //   3) 然后正常完成笔记 isTrashed=0 的还原。
    // 这样用户一次操作即可恢复"笔记 + 笔记本树"，无 dead-end。
    if (body.isTrashed === 0 && body.notebookId === undefined) {
      try {
        const cur = db
          .prepare(
            `SELECT nb.id AS nbId, nb.isDeleted FROM notes n
               JOIN notebooks nb ON nb.id = n.notebookId
              WHERE n.id = ?`,
          )
          .get(id) as { nbId: string; isDeleted: number } | undefined;
        if (cur && cur.isDeleted === 1) {
          // 收集需要一并恢复的祖先笔记本 id（含自身），仅限当前是软删的
          const restoreIds = (db
            .prepare(
              `WITH RECURSIVE anc(id) AS (
                 SELECT id FROM notebooks WHERE id = ? AND isDeleted = 1
                 UNION ALL
                 SELECT n.id FROM notebooks n
                   JOIN anc ON n.id = (SELECT parentId FROM notebooks WHERE id = anc.id)
                  WHERE n.isDeleted = 1
               )
               SELECT id FROM anc`,
            )
            .all(cur.nbId) as { id: string }[]).map((r) => r.id);
          if (restoreIds.length > 0) {
            const placeholders = restoreIds.map(() => "?").join(",");
            restoredAncestorNotebookIds.push(...restoreIds);
          }
        }
      } catch (e) {
        console.warn(
          "[notes.put] auto-restore ancestor notebooks failed:",
          (e as Error).message,
        );
      }
    }
    fields.push("isTrashed = ?"); params.push(body.isTrashed);
    if (body.isTrashed) { fields.push("trashedAt = datetime('now')"); }
  }
  if (body.sortOrder !== undefined) { fields.push("sortOrder = ?"); params.push(body.sortOrder); }

  const contentFieldNames = ["title", "content", "contentText", "contentFormat", "notebookId"];
  const hasContentFieldChange = contentFieldNames.some((f) => body[f] !== undefined);

  // Y1: 判断本次 PUT 是否"只切换了 favorites"——此时 fields 数组会是空的。
  // 切换 favorites 属于 per-user 操作，不应该 bump notes.version（会误触发其他协作者
  // 的乐观锁刷新），也不应广播 note.updated。因此仅当确有 notes 列要改时才 UPDATE。
  const hasNoteColumnChange = fields.length > 0;
  const beforeUpdate = hasNoteColumnChange
    ? db.prepare("SELECT version, contentFormat FROM notes WHERE id = ?").get(id) as
        | { version: number; contentFormat: string }
        | undefined
    : undefined;
  const oldVersion = beforeUpdate?.version ?? null;

  const needsLegacyHierarchySync = body.notebookId !== undefined
    || body.sortOrder !== undefined
    || body.isTrashed !== undefined
    || body.contentFormat !== undefined;

  if (hasNoteColumnChange) {
    fields.push("version = version + 1");
    if (hasContentFieldChange) {
      fields.push("updatedAt = datetime('now')");
    }
    params.push(id);
    const legacyNoteUpdateTx = db.transaction(() => {
      if (restoredAncestorNotebookIds.length > 0) {
        const placeholders = restoredAncestorNotebookIds.map(() => "?").join(",");
        db.prepare(
          `UPDATE notebooks
              SET isDeleted = 0,
                  deletedAt = NULL,
                  updatedAt = datetime('now')
            WHERE id IN (${placeholders})`,
        ).run(...restoredAncestorNotebookIds);
        for (const notebookId of restoredAncestorNotebookIds) {
          synchronizeLegacyNotebookHierarchy({
            db,
            notebookId,
            actorUserId: userId,
            reason: "restore",
            parentMode: "preserve",
          });
        }
      }

      db.prepare(`UPDATE notes SET ${fields.join(", ")} WHERE id = ?`).run(...params);
      if (needsLegacyHierarchySync) {
        const reason = body.notebookId !== undefined
          ? "move"
          : body.isTrashed === 1
            ? "delete"
            : body.isTrashed === 0
              ? "restore"
              : body.sortOrder !== undefined
                ? "reorder"
                : "metadata";
        synchronizeLegacyNoteHierarchy({
          db,
          noteId: id,
          actorUserId: userId,
          reason,
          parentMode: body.notebookId !== undefined ? "resource" : "preserve",
        });
      }
    });
    if (typeof body.content === "string") {
      const format = db.prepare("SELECT contentFormat FROM notes WHERE id = ?").get(id) as { contentFormat: string };
      withEncryptedBlockWrite(db, id, body.content, body.contentFormat ?? format.contentFormat, legacyNoteUpdateTx, body.encryptedBlocksVersion);
    } else legacyNoteUpdateTx();
  }

  // v11: 同步 attachment_references 倒排（仅在 content 字段被改动时；非内容字段
  // 修改不影响附件引用关系）。失败仅打日志不阻断保存。
  if (body.content !== undefined && typeof body.content === "string") {
    try {
      syncAttachmentReferences(db, id, body.content);
    } catch (e) {
      console.warn("[notes.put] syncAttachmentReferences failed:", e instanceof Error ? e.message : e);
    }
  }

  // BLOCK-INDEX-01: 内容更新时先规范化块 ID，再从规范化正文同步链接。
  if (body.content !== undefined && typeof body.content === "string") {
    let normalizedLinkContent = body.content;
    try {
      const stored = db.prepare("SELECT content, contentText, contentFormat, version FROM notes WHERE id = ?").get(id) as
        | { content: string; contentText: string; contentFormat: string; version: number }
        | undefined;
      if (stored) {
        const synced = syncNoteBlocks(db, id, stored.content || "", stored.contentFormat || "tiptap-json");
        // syncNoteBlocks 在 synced.changed=true 时已把规范化正文与 contentText 落库；
        // 仅当正文未变但 contentText 存在差异时再补写，避免无意义重复触发 FTS5 触发器。
        if (!synced.changed && (synced.content !== stored.content || synced.contentText !== stored.contentText)) {
          db.prepare("UPDATE notes SET content = ?, contentText = ? WHERE id = ?")
            .run(synced.content, synced.contentText, id);
        }
        normalizedLinkContent = synced.content;
        body.content = synced.content;
        body.contentText = synced.contentText;
        if (["tiptap-json", "markdown"].includes(stored.contentFormat || "tiptap-json")) {
          rebuildBlockAuthorityStore(db, id, synced.content, stored.contentFormat || "tiptap-json", {
            noteVersion: stored.version,
            operationType: "whole-save",
            indexedBlocks: synced.blocks,
          });
          rebuildYjsSubdocumentsIfEnabled(db, id, synced.content, stored.contentFormat || "tiptap-json");
        }
      }
    } catch (e) {
      console.warn("[notes.put] syncNoteBlocks failed:", e instanceof Error ? e.message : e);
    }
    try {
      syncNoteLinks(db, userId, id, normalizedLinkContent);
    } catch (e) {
      console.warn("[notes.put] syncNoteLinks failed:", e instanceof Error ? e.message : e);
    }
  }

  if (previousTitleRow && typeof body.title === "string" && previousTitleRow.title !== body.title) {
    try {
      syncAutomaticNoteLinkTitles(db, id, previousTitleRow.title, body.title);
    } catch (e) {
      console.warn("[notes.put] syncAutomaticNoteLinkTitles failed:", e instanceof Error ? e.message : e);
    }
  }

  const note = readResponseNote();

  if (hasNoteColumnChange) {
    const newVersion = typeof (note as any)?.version === "number" ? (note as any).version : null;
    logNoteWrite({
      noteId: id,
      source: writeSource,
      baseVersion: typeof body.version === "number" ? body.version : null,
      oldVersion,
      newVersion,
      outcome: "committed",
    });
    // 不能看 body.contentText：客户端存标题总会带 contentFormat，上面会据此重算它，
    // 房间基线就再也跟不上，之后写的正文都会被当成过期房间丢在 notes 之外。
    // 换了格式的不推进：旧房间手里还是 Markdown，不能写进转换后的笔记。
    if (
      typeof oldVersion === "number"
      && typeof newVersion === "number"
      && body.content === undefined
      && (note as any)?.contentFormat === beforeUpdate?.contentFormat
    ) {
      yAdvanceRoomBaseVersion(id, oldVersion, newVersion);
    }
  }

  // Markdown whole-save 必须统一同步写入 y room 的 yText。不能只依赖某个调用方
  // 记得传 syncToYjs，否则普通 API/旧 MCP 路径仍会留下可回写旧正文的活动 Y.Doc。
  // 这里必须在 REST 落库成功之后才做，因为：
  //   1. 权限 / 乐观锁 / 版本历史都跑完了，失败已经早返回。
  //   2. 若 REST 成功而 yjs 失败，notes.content 与 yDoc 暂不一致——但客户端下次 room
  //      空闲销毁重启时，loadDocFromDb 会从 note_yupdates 恢复，最坏情况是 MD 编辑器
  //      里短暂看到旧内容；客户端仍可从 REST 拉 notes.content 得到正确值作为后备 UX。
  //     （对"彻底解决切换看不到最新内容"的主诉求已经不致命。）
  //
  // 只在本次 PUT 带了新的 markdown 内容时触发；syncToYjs 保留为旧客户端兼容字段。
  // updateBase64 拿到后调用 realtime 广播给房间内其它连接，使它们的 yDoc 一次性对齐。
  if ((note as any)?.contentFormat === "markdown" && typeof body.content === "string") {
    try {
      const result = yReplaceContentAsUpdate(id, body.content, userId || null);
      if (result) {
        try {
          broadcastYjsUpdate(id, result.updateBase64);
        } catch (e) {
          console.warn("[notes.put] broadcastYjsUpdate failed:", e);
        }
      }
    } catch (e) {
      console.warn("[notes.put] yReplaceContentAsUpdate failed:", e);
    }
  }

  const tags = noteTagsRepository.listTagsByNoteId(id);

  // Phase 2: 实时广播（失败不阻塞返回）
  // Y1: 仅切换 favorites 时不广播——per-user 操作对其他协作者无意义，广播会引发
  // 不必要的前端重渲染/乐观锁刷新。
  if (hasNoteColumnChange) {
    try {
      const n = note as any;
      // 自回声排除（P0-3 修复）：
      //   前端发起 PUT 的同时通过 X-Connection-Id 头声明自己的 WebSocket 连接 id，
      //   broadcastNoteUpdated 接受 actorConnectionId 并在房间分发时跳过该连接。
      //   不传该 header 时（如离线队列回放、外部自动化脚本）行为退化为旧逻辑，
      //   广播给包括发起者在内的所有订阅者，由前端 selfUserId 守卫兜底。
      //
      // 没有这一步会发生：
      //   1) 用户敲字 → debounce 500ms → PUT 200
      //   2) 服务端广播 note:updated 给当前用户自己的同 tab
      //   3) useRealtimeNote 虽然按 actorUserId 过滤了横幅，但 selfUserId 在 WS
      //      建立窗口期可能尚未就绪 → 横幅误弹 / 触发"重新加载"覆盖未派发的输入。
      const actorConnectionId = c.req.header("X-Connection-Id") || undefined;
      if (body.isTrashed === 1) {
        // 放入回收站，视作"删除"
        broadcastNoteDeleted(id, {
          actorUserId: userId,
          trashed: true,
        }, actorConnectionId);
      } else {
        broadcastNoteUpdated(id, {
          version: n.version,
          updatedAt: n.updatedAt,
          title: n.title,
          contentText: n.contentText,
          actorUserId: userId,
        }, actorConnectionId);
      }

      // 同账号多端列表同步：note:<id> 房间只覆盖“正在打开这篇笔记”的客户端，
      // 手机停留在列表页/其它笔记时不会收到。向当前用户所有连接额外广播轻量列表项，
      // 前端可直接 updateNoteInList，无需每次保存都全量 refresh。
      broadcastToUser(userId, {
        type: "note:list-updated" as any,
        note: {
          id: n.id,
          title: n.title,
          contentText: n.contentText,
          updatedAt: n.updatedAt,
          version: n.version,
          isPinned: n.isPinned,
          isTrashed: n.isTrashed,
          notebookId: n.notebookId,
          workspaceId: n.workspaceId,
          colorMark: n.colorMark ?? null,
        },
        actorUserId: userId,
        actorConnectionId: actorConnectionId || null,
      } as any);
    } catch (e) {
      console.warn("[notes.put] broadcast failed:", e);
    }
  }

  const responseNote = presentNoteForResponse(db, c, note);
  return c.json({ ...responseNote as any, tags });
});

// BACKLINKS-02: 获取笔记的反向链接（哪些笔记引用了当前笔记）
app.get("/:id/backlinks", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const targetNoteId = c.req.param("id");

  // 权限校验：用户必须对目标笔记有 read 权限
  const { permission } = resolveNotePermission(targetNoteId, userId);
  if (!hasPermission(permission, "read")) {
    return c.json({ error: "笔记不存在或无权限", code: "NOT_FOUND" }, 404);
  }

  // 检查目标笔记是否存在且未被删除
  const targetNote = db.prepare(
    "SELECT id, isTrashed FROM notes WHERE id = ?"
  ).get(targetNoteId) as { id: string; isTrashed: number } | undefined;

  if (!targetNote) {
    return c.json({ error: "笔记不存在", code: "NOT_FOUND" }, 404);
  }

  const limitParam = parseInt(c.req.query("limit") || "50", 10);
  const limit = Math.min(Math.max(1, isNaN(limitParam) ? 50 : limitParam), 200);

  const unlocked = unlockedNoteFilter(c);
  const backlinks = getBacklinks(db, userId, targetNoteId, limit).filter((link) => unlocked(link.sourceNoteId));

  return c.json({ backlinks });
});

// BLOCK-LINKS-UI-01: 获取笔记的标题块列表（用于块级引用选择）
app.get("/:id/headings", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const targetNoteId = c.req.param("id");

  // 权限校验：用户必须对目标笔记有 read 权限
  const { permission } = resolveNotePermission(targetNoteId, userId);
  if (!hasPermission(permission, "read")) {
    return c.json({ error: "笔记不存在或无权限", code: "NOT_FOUND" }, 404);
  }

  // 检查目标笔记是否存在且未被删除
  const targetNote = db.prepare(
    "SELECT id, title, content, contentFormat, isTrashed FROM notes WHERE id = ?"
  ).get(targetNoteId) as { id: string; title: string; content: string; contentFormat: string; isTrashed: number } | undefined;

  if (!targetNote) {
    return c.json({ error: "笔记不存在", code: "NOT_FOUND" }, 404);
  }

  if (targetNote.isTrashed) {
    return c.json({ error: "笔记已删除", code: "NOT_FOUND" }, 404);
  }

  // 从 content 中提取 heading 节点
  const headings: Array<{ blockId: string; level: number; text: string; order: number }> = [];

  try {
    if (targetNote.contentFormat === "tiptap-json" && targetNote.content) {
      const content = JSON.parse(targetNote.content);

      // 递归遍历 TipTap JSON 提取 heading 节点
      let order = 0;
      const extractHeadings = (nodes: any[]) => {
        for (const node of nodes) {
          if (node.type === "heading" && node.attrs?.blockId) {
            // 提取 heading 文本
            let text = "";
            if (node.content) {
              for (const child of node.content) {
                if (child.type === "text") {
                  text += child.text;
                }
              }
            }

            if (text.trim()) {
              headings.push({
                blockId: node.attrs.blockId,
                level: node.attrs.level || 1,
                text: text.trim(),
                order: order++,
              });
            }
          }

          // 递归遍历子节点
          if (node.content) {
            extractHeadings(node.content);
          }
        }
      };

      extractHeadings(content.content || []);

      // 限制返回数量
      if (headings.length > 100) {
        headings.length = 100;
      }
    }
  } catch (e) {
    console.warn("[getHeadings] failed to parse content:", e instanceof Error ? e.message : e);
    // 解析失败返回空列表，不报错
  }

  return c.json({ headings });
});

/**
 * 释放 Y.js 房间（MD↔RTE 切换用）
 * ---------------------------------------------------------------------------
 * 语义：让客户端能够"断舍离"——在从 MD 切到 RTE 的瞬间主动请求服务端：
 *   1) 立即销毁内存中的 Y.Doc（否则要等 ROOM_IDLE_TIMEOUT 才销毁）
 *   2) 删除 note_yupdates / note_ysnapshots（否则下次 loadDocFromDb 会恢复
 *      出"上次 MD 会话的 yDoc"，盖掉 RTE 期间经由 REST 写入的 notes.content）
 *
 * 为什么是"切换后而非切换前"：
 *   - RTE→MD 切换时走 syncToYjs=true，让 yDoc 与 notes.content 对齐；
 *   - MD→RTE 则相反：接下来的编辑走 REST PUT 覆盖 notes.content，yDoc 不再
 *     代表权威内容，必须清理，否则再次切回 MD 会拿到旧 yDoc 的残留。
 *
 * 权限：
 *   - 必须对笔记有 write 权限；read-only 用户没有修改内容的能力，自然也不
 *     应该能清理房间（会影响其他协作者）。
 *
 * 并发 / 协作影响：
 *   - 若有其他客户端正订阅此 room，yDestroyDoc 会中断它们的 yCollab 连接；
 *     它们下次 y:join 会从 notes.content 冷启动 seed 到新 yDoc，看到的是
 *     切换用户 RTE 编辑前的那份 markdown，但随后自己的新编辑会被 yCollab
 *     正常合并。主流场景（单人 / 异步协作）表现为"干净重置"；极端场景
 *     （两个用户实时协作时其中一人切到 RTE）相当于"切换者退出协作"，我们
 *     接受这一代价以换取数据正确性。
 */
app.post("/:id/yjs/release-room", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  // 权限校验
  const { permission } = resolveNotePermission(id, userId);
  if (!hasPermission(permission, "write")) {
    return c.json({ error: "需要 write 权限", code: "FORBIDDEN" }, 403);
  }

  // 1) 销毁内存 Y.Doc（若存在）
  try { yDestroyDoc(id); } catch (e) {
    console.warn("[notes.releaseYjsRoom] yDestroyDoc failed:", e);
  }

  // 2) 删除持久化 yjs 增量与快照，防止下次 loadDocFromDb 恢复旧状态
  //    顺序：先删 updates 再删 snapshots（两表独立，但用事务更安全）
  try {
    db.transaction(() => {
      noteYupdatesRepository.deleteByNoteId(id);
      noteYsnapshotsRepository.deleteByNoteId(id);
    })();
  } catch (e) {
    console.warn("[notes.releaseYjsRoom] delete yjs rows failed:", e);
    return c.json({ error: "release failed" }, 500);
  }

  return c.json({ success: true });
});

/** 超大富文本章节清单；章节快照按需读取，避免首次打开传输整篇 CRDT。 */
app.get("/:id/yjs/subdocuments", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("id");
  const { permission } = resolveNotePermission(noteId, userId);
  if (!hasPermission(permission, "read")) {
    return c.json({ error: "需要 read 权限", code: "FORBIDDEN" }, 403);
  }
  if (!isYjsSubdocumentsEnabled()) {
    return c.json({ error: "Subdocument 功能未启用", code: "SUBDOCUMENTS_DISABLED" }, 409);
  }
  const manifest = yPrepareSubdocuments(noteId);
  if (!manifest) {
    return c.json({ error: "笔记不支持 Subdocument", code: "SUBDOCUMENTS_UNAVAILABLE" }, 409);
  }
  return c.json(manifest);
});

/** 按需返回单个章节快照。 */
app.get("/:id/yjs/subdocuments/:sectionId", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("id");
  const { permission } = resolveNotePermission(noteId, userId);
  if (!hasPermission(permission, "read")) {
    return c.json({ error: "需要 read 权限", code: "FORBIDDEN" }, 403);
  }
  if (!isYjsSubdocumentsEnabled()) {
    return c.json({ error: "Subdocument 功能未启用", code: "SUBDOCUMENTS_DISABLED" }, 409);
  }
  const state = yGetSubdocumentState(noteId, c.req.param("sectionId"));
  return state
    ? c.json(state)
    : c.json({ error: "章节不存在", code: "SUBDOCUMENT_NOT_FOUND" }, 404);
});

/** 原子应用单章节 Y.js update，并同步整篇兼容快照和 Block 权威存储。 */
app.post("/:id/yjs/subdocuments/:sectionId", async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const noteId = c.req.param("id");
  const { permission } = resolveNotePermission(noteId, userId);
  if (!hasPermission(permission, "write")) {
    return c.json({ error: "需要 write 权限", code: "FORBIDDEN" }, 403);
  }
  if (!isYjsSubdocumentsEnabled()) {
    return c.json({ error: "Subdocument 功能未启用", code: "SUBDOCUMENTS_DISABLED" }, 409);
  }
  const declaredLength = Number(c.req.header("Content-Length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > 1_600_000) {
    return c.json({ error: "章节更新过大", code: "SUBDOCUMENT_UPDATE_TOO_LARGE" }, 413);
  }
  let updateBase64 = "";
  let generation = 0;
  try {
    const rawBody = await c.req.text();
    if (rawBody.length > 1_600_000) {
      return c.json({ error: "章节更新过大", code: "SUBDOCUMENT_UPDATE_TOO_LARGE" }, 413);
    }
    const body = JSON.parse(rawBody);
    updateBase64 = typeof body?.updateBase64 === "string" ? body.updateBase64 : "";
    generation = Number(body?.generation);
  } catch {
    return c.json({ error: "无效章节更新", code: "INVALID_SUBDOCUMENT_UPDATE" }, 400);
  }
  if (
    !updateBase64
    || updateBase64.length > 1_500_000
    || updateBase64.length % 4 !== 0
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(updateBase64)
    || !Number.isInteger(generation)
    || generation < 1
  ) {
    return c.json({ error: "无效章节更新", code: "INVALID_SUBDOCUMENT_UPDATE" }, 400);
  }
  try {
    const result = yApplySubdocumentUpdate(
      noteId,
      c.req.param("sectionId"),
      updateBase64,
      userId,
      generation,
    );
    if (!result) {
      return c.json({ error: "Subdocument 功能未启用", code: "SUBDOCUMENTS_DISABLED" }, 409);
    }
    const note = getDb().prepare(`
      SELECT version, updatedAt, title, contentText FROM notes WHERE id = ?
    `).get(noteId) as { version: number; updatedAt: string; title: string; contentText: string } | undefined;
    if (note) {
      broadcastNoteUpdated(noteId, { ...note, actorUserId: userId });
    }
    return c.json({ success: true, ...result });
  } catch (error) {
    console.warn("[notes.applySubdocumentUpdate] rejected:", error instanceof Error ? error.message : error);
    if (error instanceof SubdocumentGenerationConflictError) {
      return c.json({
        error: "章节代际已更新，请重新加载清单",
        code: error.code,
        manifest: error.manifest,
      }, 409);
    }
    if (error instanceof Error && error.message === "SUBDOCUMENT_NOT_FOUND") {
      return c.json({ error: "章节不存在", code: "SUBDOCUMENT_NOT_FOUND" }, 404);
    }
    if (error instanceof Error && error.message === "SUBDOCUMENT_LEGACY_ROOM_ACTIVE") {
      return c.json({
        error: "旧版协同会话仍在活动，请关闭旧编辑器后重试",
        code: "SUBDOCUMENT_LEGACY_ROOM_ACTIVE",
      }, 409);
    }
    if (error instanceof Error && error.message === "INVALID_SUBDOCUMENT_UPDATE_SIZE") {
      return c.json({ error: "章节更新过大", code: "SUBDOCUMENT_UPDATE_TOO_LARGE" }, 413);
    }
    return c.json({ error: "无效章节更新", code: "INVALID_SUBDOCUMENT_UPDATE" }, 400);
  }
});

// 两个永久删除入口都要求先进入回收站；旧入口保留兼容且不会隐式软删。
app.on("DELETE", ["/:id/permanent", "/:id"], (c) => {
  try {
    permanentlyDeleteNote(c.req.param("id"), c.req.header("X-User-Id") || "");
    return c.json({ success: true });
  } catch (error) {
    if (error instanceof KnowledgeTreeError) return c.json({ error: error.message, code: error.code }, error.status);
    throw error;
  }
});

export default app;
