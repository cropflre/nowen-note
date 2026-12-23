import { filterOrganizedAssets, parseAssetFilters } from "../services/asset-organization.js";
import type { Context, Next } from "hono";

import { getDb } from "../db/schema.js";
import { fileExplorerFilters } from "../services/file-explorer-filters.js";
import { createUserAttachmentAccessUrls } from "../lib/attachment-signed-url.js";
import { attachmentExternalAccessStates } from "../services/attachment-link-policy.js";
import { activeStableFileShareAttachmentIds } from "../services/file-shares.js";
import { ATTACHMENT_REFERENCED_SQL, mindmapAttachmentIdsJson, mindmapsByAttachment } from "../services/mindmapAttachments.js";
import {
  hasKnowledgeCapability,
  resolveResourceKnowledgeAccess,
  resolveResourceKnowledgeAccessForTombstone,
} from "../services/knowledgeCapabilities.js";
import { canViewNoteThroughFolderPasswords, resolveUnlockedFolderNodeIds } from "../lib/knowledgeTreePasswordAccess.js";
import {
  isManualFileManagerUpload,
  resolveFileAttachmentAccess,
  type FileAttachmentAccessRow,
} from "../services/fileAttachmentAccess.js";

type FileScope = {
  scope: "personal" | "workspace";
  workspaceId: string | null;
};

type FileListDbRow = {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  path: string;
  createdAt: string;
  noteId: string;
  userId: string;
  workspaceId: string | null;
  uploadSource: string | null;
  folderId: string | null;
  hash: string | null;
  noteTitle: string | null;
  notebookId: string | null;
  isTrashed: number | null;
  notebookName: string | null;
  notebookIcon: string | null;
  folderName: string | null;
};

const THUMBNAILABLE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/bmp",
  "image/gif",
]);

function replaceJsonResponse(c: Context, payload: unknown, status = c.res.status): void {
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json; charset=UTF-8");
  headers.set("cache-control", "private, no-store");
  c.res = new Response(JSON.stringify(payload), {
    status,
    statusText: c.res.statusText,
    headers,
  });
}

async function readJsonResponse(c: Context): Promise<any | null> {
  if (!c.res.ok) return null;
  const contentType = c.res.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) return null;
  try {
    return await c.res.clone().json();
  } catch {
    return null;
  }
}

function attachmentAccessRow(attachmentId: string): FileAttachmentAccessRow | null {
  const row = getDb().prepare(
    "SELECT id, noteId, userId, workspaceId, uploadSource FROM attachments WHERE id = ?",
  ).get(attachmentId) as FileAttachmentAccessRow | undefined;
  return row || null;
}

function noteIdFromFileRow(row: any): string | null {
  if (typeof row?.noteId === "string") return row.noteId;
  if (typeof row?.primaryNote?.id === "string") return row.primaryNote.id;
  const attachmentId = typeof row?.id === "string" ? row.id : "";
  return attachmentId ? attachmentAccessRow(attachmentId)?.noteId || null : null;
}

function accessForNote(noteId: string, userId: string) {
  return resolveResourceKnowledgeAccess("note", noteId, userId);
}

function canViewFileRow(row: any, userId: string): boolean {
  const attachmentId = typeof row?.id === "string" ? row.id : "";
  if (attachmentId) {
    const accessRow = attachmentAccessRow(attachmentId);
    if (accessRow) return resolveFileAttachmentAccess(accessRow, userId).canView;
  }
  const noteId = noteIdFromFileRow(row);
  return Boolean(noteId && hasKnowledgeCapability(accessForNote(noteId, userId), "canView"));
}

function canDownloadAttachment(attachmentId: string, userId: string): boolean {
  const row = attachmentAccessRow(attachmentId);
  return Boolean(row && resolveFileAttachmentAccess(row, userId).canDownload);
}

function filterAccessUrls(value: unknown, userId: string): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(([attachmentId, url]) =>
      typeof url === "string" && canDownloadAttachment(attachmentId, userId),
    ),
  ) as Record<string, string>;
}

function sanitizeFileRow(row: any, userId: string, unlockedFolderNodeIds: Set<string> = new Set()): any | null {
  if (!canViewFileRow(row, userId)) return null;
  const attachmentId = typeof row?.id === "string" ? row.id : "";
  const downloadable = attachmentId ? canDownloadAttachment(attachmentId, userId) : false;
  const references = Array.isArray(row?.references)
    ? row.references.filter((reference: any) => {
        const noteId = typeof reference?.id === "string"
          ? reference.id
          : (typeof reference?.noteId === "string" ? reference.noteId : "");
        return noteId && hasKnowledgeCapability(accessForNote(noteId, userId), "canView");
      })
    : row?.references;
  const db = getDb();
  const diagramReferences = Array.isArray(row?.diagramReferences)
    ? row.diagramReferences.filter((reference: any) => {
        const diagramId = typeof reference?.id === "string" ? reference.id : "";
        if (!diagramId) return false;
        const hasNode = Boolean(
          db.prepare("SELECT 1 FROM knowledge_tree_nodes WHERE resourceType = 'mindmap' AND resourceId = ? LIMIT 1").get(diagramId),
        );
        if (!hasNode) return true;
        return hasKnowledgeCapability(resolveResourceKnowledgeAccessForTombstone("mindmap", diagramId, userId, db), "canView")
          && canViewNoteThroughFolderPasswords(db, diagramId, unlockedFolderNodeIds, { includeDeleted: true, resourceType: "mindmap" });
      })
    : row?.diagramReferences;

  if (downloadable) return { ...row, references, ...(diagramReferences !== undefined ? { diagramReferences } : {}), downloadAllowed: true };
  const sanitized = { ...row, references, ...(diagramReferences !== undefined ? { diagramReferences } : {}), downloadAllowed: false };
  delete sanitized.url;
  delete sanitized.thumbnailUrl;
  delete sanitized.downloadUrl;
  return sanitized;
}

function visibleAttachmentStats(workspaceId: string | null, userId: string) {
  const db = getDb();
  const mapIds = mindmapAttachmentIdsJson(db, workspaceId, userId);
  const rows = workspaceId
    ? db.prepare(`
        SELECT a.id, a.noteId, a.userId, a.workspaceId, a.uploadSource, a.mimeType, a.size,
          ${ATTACHMENT_REFERENCED_SQL} AS isReferenced
        FROM attachments a
        WHERE a.trashedAt IS NULL AND a.workspaceId = ?
      `).all(mapIds, workspaceId)
    : db.prepare(`
        SELECT a.id, a.noteId, a.userId, a.workspaceId, a.uploadSource, a.mimeType, a.size,
          ${ATTACHMENT_REFERENCED_SQL} AS isReferenced
        FROM attachments a
        WHERE a.trashedAt IS NULL AND a.workspaceId IS NULL AND a.userId = ?
      `).all(mapIds, userId);

  const byMime = new Map<string, { count: number; bytes: number }>();
  let total = 0;
  let totalBytes = 0;
  let imageCount = 0;
  let imageBytes = 0;
  let fileCount = 0;
  let fileBytes = 0;
  let manualCount = 0;
  let manualReferenced = 0;

  for (const row of rows as Array<FileAttachmentAccessRow & { mimeType: string; size: number; isReferenced: number }>) {
    if (!resolveFileAttachmentAccess(row, userId).canView) continue;
    if (isManualFileManagerUpload(row)) {
      manualCount += 1;
      if (row.isReferenced) manualReferenced += 1;
    }
    total += 1;
    totalBytes += Number(row.size || 0);
    const mime = row.mimeType || "application/octet-stream";
    const stats = byMime.get(mime) || { count: 0, bytes: 0 };
    stats.count += 1;
    stats.bytes += Number(row.size || 0);
    byMime.set(mime, stats);
    if (mime.toLowerCase().startsWith("image/")) {
      imageCount += 1;
      imageBytes += Number(row.size || 0);
    } else {
      fileCount += 1;
      fileBytes += Number(row.size || 0);
    }
  }

  return {
    total,
    totalBytes,
    images: { count: imageCount, bytes: imageBytes },
    files: { count: fileCount, bytes: fileBytes },
    byMime: [...byMime.entries()].map(([mime, value]) => ({ mime, ...value })),
    myUploads: { total: manualCount, referenced: manualReferenced, unreferenced: manualCount - manualReferenced },
  };
}

function normalizePositiveInteger(value: string | undefined, fallback: number, max?: number): number {
  const parsed = Number(value);
  const normalized = Number.isFinite(parsed) ? Math.max(1, Math.floor(parsed)) : fallback;
  return max ? Math.min(max, normalized) : normalized;
}

function resolveOrderBy(sort: string): string {
  switch (sort.toLowerCase()) {
    case "name_asc":
      return "a.filename COLLATE NOCASE ASC";
    case "name_desc":
      return "a.filename COLLATE NOCASE DESC";
    case "size_asc":
      return "a.size ASC";
    case "size_desc":
      return "a.size DESC";
    case "created_asc":
      return "a.createdAt ASC";
    case "created_desc":
    default:
      return "a.createdAt DESC";
  }
}

function fileScope(c: Context): FileScope {
  const rawWorkspaceId = (c.req.query("workspaceId") || "").trim();
  return rawWorkspaceId && rawWorkspaceId !== "personal"
    ? { scope: "workspace", workspaceId: rawWorkspaceId }
    : { scope: "personal", workspaceId: null };
}

function buildUnreferencedSet(scope: FileScope, userId: string): Set<string> {
  const db = getDb();
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  const contentRows = (scope.scope === "workspace"
    ? db.prepare(`
        SELECT content
        FROM notes
        WHERE workspaceId = ? AND content IS NOT NULL AND content <> ''
      `).all(scope.workspaceId!)
    : db.prepare(`
        SELECT content
        FROM notes
        WHERE userId = ? AND workspaceId IS NULL
          AND content IS NOT NULL AND content <> ''
      `).all(userId)) as Array<{ content: string }>;
  const haystack = contentRows.map((row) => row.content).join("\n");
  const usedByMaps = mindmapsByAttachment(db, { workspaceId: scope.workspaceId, userId });

  const candidates = (scope.scope === "workspace"
    ? db.prepare(`
        SELECT a.id, a.createdAt
        FROM attachments a
        INNER JOIN notes n ON n.id = a.noteId
        WHERE a.trashedAt IS NULL AND a.workspaceId = ?
      `).all(scope.workspaceId!)
    : db.prepare(`
        SELECT a.id, a.createdAt
        FROM attachments a
        INNER JOIN notes n ON n.id = a.noteId
        WHERE a.trashedAt IS NULL AND a.userId = ? AND a.workspaceId IS NULL
      `).all(userId)) as Array<{ id: string; createdAt: string }>;

  const ids = new Set<string>();
  for (const row of candidates) {
    const timestamp = new Date(
      row.createdAt && row.createdAt.includes("T")
        ? row.createdAt
        : `${(row.createdAt || "").replace(" ", "T")}Z`,
    ).getTime();
    if (Number.isFinite(timestamp) && timestamp > cutoffMs) continue;
    // 只找附件编号：旧版手机写进正文的是本机路径，不含 `/api/attachments/`。
    if (haystack.includes(row.id) || usedByMaps.has(row.id)) continue;
    ids.add(row.id);
  }
  return ids;
}

function toFileOut(row: FileListDbRow): Record<string, unknown> {
  const mime = (row.mimeType || "").toLowerCase();
  const image = mime.startsWith("image/");
  const output: Record<string, unknown> = {
    id: row.id,
    filename: row.filename,
    mimeType: row.mimeType,
    size: row.size,
    createdAt: row.createdAt,
    category: image ? "image" : "file",
    url: `/api/attachments/${row.id}`,
    hash: row.hash ?? null,
    folderId: row.folderId ?? null,
    folderName: row.folderName ?? null,
    primaryNote: row.noteId
      ? {
          id: row.noteId,
          title: row.noteTitle ?? "",
          notebookId: row.notebookId,
          notebookName: row.notebookName,
          notebookIcon: row.notebookIcon,
          isTrashed: row.isTrashed ?? 0,
        }
      : null,
  };
  if (image && THUMBNAILABLE_MIMES.has(mime)) {
    output.thumbnailUrl = `/api/attachments/${row.id}?w=240`;
  }
  return output;
}

/**
 * Rebuild the root file list from the complete candidate set. The legacy route applies
 * LIMIT/OFFSET before the knowledge-tree guard runs, so filtering only payload.items can
 * produce empty pages and a false total. Access must be resolved before pagination.
 */
function visibleFileList(c: Context, userId: string) {
  const db = getDb();
  const scope = fileScope(c);
  const category = (c.req.query("category") || "all").toLowerCase();
  const filter = (c.req.query("filter") || "").toLowerCase();
  const mime = (c.req.query("mime") || "").toLowerCase();
  const notebookId = c.req.query("notebookId") || "";
  const noteId = c.req.query("noteId") || "";
  const folderId = c.req.query("folderId") || "";
  const q = (c.req.query("q") || "").trim();
  const page = normalizePositiveInteger(c.req.query("page"), 1);
  const pageSize = normalizePositiveInteger(c.req.query("pageSize"), 50, 200);
  const whereParts: string[] = [];
  const params: Array<string | number> = [];
  const explorer = fileExplorerFilters(c.req.query("fileKind"), c.req.query("createdAfter"), c.req.query());
  whereParts.push(...explorer.conditions);
  params.push(...explorer.params);

  if (scope.scope === "workspace") {
    whereParts.push("a.workspaceId = ?");
    params.push(scope.workspaceId!);
  } else {
    whereParts.push("a.userId = ?", "a.workspaceId IS NULL");
    params.push(userId);
  }

  if (category === "image") whereParts.push("a.mimeType LIKE 'image/%'");
  if (category === "file") whereParts.push("(a.mimeType IS NULL OR a.mimeType NOT LIKE 'image/%')");
  if (mime) {
    whereParts.push("a.mimeType = ?");
    params.push(mime);
  }
  if (notebookId) {
    whereParts.push("n.notebookId = ?");
    params.push(notebookId);
  }
  if (q) {
    whereParts.push("(a.filename LIKE ? COLLATE NOCASE OR EXISTS (SELECT 1 FROM asset_descriptions ad WHERE ad.attachmentId=a.id AND ad.description LIKE ? COLLATE NOCASE) OR EXISTS (SELECT 1 FROM asset_tag_relations ar JOIN asset_tags at ON at.id=ar.tagId WHERE ar.attachmentId=a.id AND at.name LIKE ? COLLATE NOCASE))");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (noteId) {
    whereParts.push(
      "(a.noteId = ? OR EXISTS(SELECT 1 FROM attachment_references ar WHERE ar.attachmentId = a.id AND ar.noteId = ?))",
    );
    params.push(noteId, noteId);
  }
  if (folderId === "__unarchived") {
    whereParts.push("a.folderId IS NULL");
  } else if (folderId) {
    whereParts.push("a.folderId = ?");
    params.push(folderId);
  }
  if (filter === "unreferenced") {
    const ids = [...buildUnreferencedSet(scope, userId)];
    if (ids.length === 0) {
      whereParts.push("1 = 0");
    } else {
      whereParts.push(`a.id IN (${ids.map(() => "?").join(",")})`);
      params.push(...ids);
    }
  }
  if (filter === "myuploads") {
    whereParts.push("a.uploadSource = ?");
    params.push("file_manager");
    const referenceFilter = (c.req.query("myUploadsRef") || "").toLowerCase();
    if (referenceFilter === "referenced" || referenceFilter === "unreferenced") {
      whereParts.push(`${referenceFilter === "referenced" ? "" : "NOT "}${ATTACHMENT_REFERENCED_SQL}`);
      params.push(mindmapAttachmentIdsJson(db, scope.workspaceId, userId));
    }
  }

  const rows = db.prepare(`
    SELECT a.id, a.filename, a.mimeType, a.size, a.path, a.createdAt, a.hash,
           a.noteId, a.userId, a.workspaceId, a.uploadSource, a.folderId,
           n.title AS noteTitle, n.notebookId, n.isTrashed,
           nb.name AS notebookName, nb.icon AS notebookIcon,
           af.name AS folderName
    FROM attachments a
    LEFT JOIN notes n ON n.id = a.noteId
    LEFT JOIN notebooks nb ON nb.id = n.notebookId
    LEFT JOIN attachment_folders af ON af.id = a.folderId
    WHERE ${whereParts.join(" AND ")}
    ORDER BY ${resolveOrderBy(c.req.query("sort") || "created_desc")}
  `).all(...params) as FileListDbRow[];

  const accessCache = new Map<string, { canView: boolean; canDownload: boolean; canWrite: boolean }>();
  const permissions = (row: FileListDbRow) => {
    const cached = accessCache.get(row.id);
    if (cached) return cached;
    const access = resolveFileAttachmentAccess(row, userId);
    const resolved = {
      canView: access.canView,
      canDownload: access.canDownload,
      canWrite: row.userId === userId && access.canWrite,
    };
    accessCache.set(row.id, resolved);
    return resolved;
  };

  const visibleRows = filterOrganizedAssets(rows.filter((row) => permissions(row).canView), parseAssetFilters(c.req.query()), userId);
  const start = (page - 1) * pageSize;
  const pageRows = visibleRows.slice(start, start + pageSize);
  const pageIds = pageRows.map((row) => row.id);
  const externalAccess = attachmentExternalAccessStates(pageIds);
  // Only the caller's own active links count; another member's share is never revealed.
  const publicLinks = activeStableFileShareAttachmentIds(pageIds, userId);
  const items = pageRows.map((row) => {
    const output = toFileOut(row);
    output.canManage = permissions(row).canWrite;
    output.externalAccessEnabled = externalAccess.get(row.id) !== false;
    output.publicLinkActive = output.externalAccessEnabled === true && publicLinks.has(row.id);
    if (permissions(row).canDownload) return { ...output, downloadAllowed: true };
    delete output.url;
    delete output.thumbnailUrl;
    return { ...output, downloadAllowed: false };
  });
  const downloadableRows = pageRows.filter((row) => permissions(row).canDownload);

  return {
    items,
    accessUrls: createUserAttachmentAccessUrls(userId, downloadableRows),
    total: visibleRows.length,
    page,
    pageSize,
  };
}

/** Filter file-manager metadata and signed URLs through the owning note's access. */
export async function enforceKnowledgeFilesVisibility(c: Context, next: Next): Promise<void> {
  if (c.req.method.toUpperCase() !== "GET") {
    await next();
    return;
  }

  await next();
  const payload = await readJsonResponse(c);
  if (!payload || typeof payload !== "object") return;
  const userId = c.req.header("X-User-Id") || "";
  const path = c.req.path.replace(/\/+$/, "");

  if (path === "/api/files") {
    replaceJsonResponse(c, visibleFileList(c, userId));
    return;
  }

  if (path.endsWith("/stats")) {
    const rawWorkspaceId = (c.req.query("workspaceId") || "").trim();
    const workspaceId = rawWorkspaceId && rawWorkspaceId !== "personal" ? rawWorkspaceId : null;
    const stats = visibleAttachmentStats(workspaceId, userId);
    replaceJsonResponse(c, {
      ...payload,
      ...stats,
      unreferenced: { count: 0, bytes: 0 },
    });
    return;
  }

  const unlockedFolderNodeIds = resolveUnlockedFolderNodeIds(
    getDb(),
    userId,
    c.req.header("X-Folder-Unlock-Tokens"),
  );

  if (Array.isArray(payload.items)) {
    const items = payload.items
      .map((row: any) => sanitizeFileRow(row, userId, unlockedFolderNodeIds))
      .filter(Boolean);
    replaceJsonResponse(c, {
      ...payload,
      items,
      accessUrls: filterAccessUrls(payload.accessUrls, userId),
      total: items.length,
    });
    return;
  }

  if (typeof payload.id === "string") {
    const sanitized = sanitizeFileRow(payload, userId, unlockedFolderNodeIds);
    if (!sanitized) {
      replaceJsonResponse(c, { error: "文件不存在", code: "FILE_NOT_FOUND" }, 404);
      return;
    }
    replaceJsonResponse(c, {
      ...sanitized,
      accessUrls: filterAccessUrls(payload.accessUrls, userId),
    });
  }
}
