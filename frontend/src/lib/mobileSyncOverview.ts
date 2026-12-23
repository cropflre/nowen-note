import type { NativeAttachmentStore } from "./nativeAttachmentStore";
import type { NativeDatabase } from "./nativeDatabase";
import { readRememberedAttachmentLimit } from "./attachmentLimitMemory";
import type { AttachmentUploadOverview } from "./syncLocalApi";

type NoteRef = { id: string; notebookId: string; workspaceId: string | null; title: string };
/** 按目录密码筛出当前可以显示标题的笔记。 */
export type ReadableNotes = (notes: NoteRef[], workspaceId: string) => Promise<NoteRef[]>;

let readableNotes: ReadableNotes | null = null;
/** 由手机本机库的接线处提供；还没接好时当作全部锁着。 */
export const setReadableNotes = (next: ReadableNotes | null): void => { readableNotes = next; };

const FAILED_UPLOAD = "a.transferStatus='failed' AND (a.available=1 OR a.transferError='LOCAL_FILE_MISSING')";
const PENDING_UPLOAD = "a.transferStatus IN ('pending_upload','uploading')";
/** 服务器连续拒绝这么多次的修改，不再当作“正在同步”。 */
const REJECTED_ATTEMPTS = 3;
const LIST_LIMIT = 50;

/** 只查数据库，不读任何附件文件：状态显示会频繁调用。 */
export async function readMobileSyncCounts(db: NativeDatabase, profileId: string) {
  const count = async (sql: string, values: string[] = []) => (await db.query<{ count: number }>(sql, values))[0]?.count || 0;
  const pendingMutations = await count("SELECT COUNT(*) AS count FROM sync_outbox WHERE profileId=? AND status IN ('pending','inflight','failed')", [profileId]);
  const conflictCount = await count("SELECT COUNT(*) AS count FROM sync_conflicts WHERE profileId=? AND status='unresolved'", [profileId]);
  const files = (await db.query<Record<"pendingUploads" | "failedUploads" | "pendingDownloads" | "failedDownloads" | "noSpaceDownloads", number | null>>(`SELECT
    SUM(${PENDING_UPLOAD}) AS pendingUploads, SUM(${FAILED_UPLOAD}) AS failedUploads,
    SUM(a.available=0 AND a.transferStatus IN ('remote','pending_download','downloading')) AS pendingDownloads,
    SUM(a.available=0 AND a.transferStatus='failed' AND COALESCE(a.transferError,'')<>'LOCAL_FILE_MISSING') AS failedDownloads,
    SUM(a.available=0 AND a.transferError='STORAGE_WRITE_FAILED') AS noSpaceDownloads
    FROM attachments a`))[0];
  return {
    pendingMutations, conflictCount,
    pendingAttachments: (files?.pendingUploads || 0) + (files?.pendingDownloads || 0),
    attachmentUploads: { pending: files?.pendingUploads || 0, failed: files?.failedUploads || 0, unconfirmed: 0 },
    attachmentDownloads: { pending: files?.pendingDownloads || 0, failed: files?.failedDownloads || 0, noSpace: files?.noSpaceDownloads || 0 },
    lastError: await readMobileSyncError(db, profileId),
  };
}

async function readMobileSyncError(db: NativeDatabase, profileId: string): Promise<string | null> {
  const error = async (sql: string, values: Array<string | number>) => (await db.query<{ lastError: string | null }>(sql, values))[0]?.lastError || null;
  return await error(`SELECT lastError FROM sync_state WHERE profileId=? AND lastError IS NOT NULL
      AND (scopeKey='personal' OR accessStatus<>'access_revoked') ORDER BY scopeKey='personal' DESC LIMIT 1`, [profileId])
    ?? await error("SELECT COALESCE(lastError,'SERVER_ERROR') AS lastError FROM sync_outbox WHERE profileId=? AND status='failed' AND retryCount>=? LIMIT 1", [profileId, REJECTED_ATTEMPTS])
    // 没有写入权限的工作区不会再上传，里面的修改要说明白，不能一直显示“正在同步”。
    ?? await error(`SELECT 'WORKSPACE_READ_ONLY' AS lastError FROM sync_workspace_scopes s
      WHERE s.profileId=? AND (s.accessStatus='access_revoked' OR s.canWrite=0) AND (
        EXISTS (SELECT 1 FROM sync_outbox o WHERE o.profileId=s.profileId AND o.scopeKey=s.scopeKey)
        OR EXISTS (SELECT 1 FROM attachments a WHERE a.scopeKey=s.scopeKey AND ${PENDING_UPLOAD})) LIMIT 1`, [profileId]);
}

/** 正在上传的附件和传不上去的附件。锁着的笔记不给标题、文件名和笔记编号。 */
export async function readAttachmentUploads(options: {
  db: NativeDatabase; userId: string; apiBaseUrl: string;
  current: { id: string; done: number } | null;
}): Promise<AttachmentUploadOverview> {
  const { db, userId, current } = options;
  const count = async (where: string) => (await db.query<{ count: number }>(`SELECT COUNT(*) AS count FROM attachments a WHERE a.userId=? AND ${where}`, [userId]))[0]?.count || 0;
  type Row = { id: string; filename: string; transferError: string | null; transferStatus: string; noteId: string; notebookId: string; workspaceId: string | null; title: string };
  const rows = await db.query<Row>(`SELECT a.id,a.filename,a.transferError,a.transferStatus,a.noteId,n.notebookId,n.workspaceId,n.title
    FROM attachments a JOIN notes n ON n.scopeKey=a.scopeKey AND n.id=a.noteId
    WHERE a.userId=? AND (a.id=? OR (${FAILED_UPLOAD})) ORDER BY a.id=? DESC,a.updatedAt DESC,a.id LIMIT ?`,
  [userId, current?.id ?? "", current?.id ?? "", LIST_LIMIT + (current ? 1 : 0)]);
  const readable = new Set<string>();
  for (const workspaceId of new Set(rows.map((row) => row.workspaceId))) {
    const notes = new Map(rows.filter((row) => row.workspaceId === workspaceId)
      .map((row) => [row.noteId, { id: row.noteId, notebookId: row.notebookId, workspaceId, title: row.title }]));
    // 确认不了目录密码时按锁着处理。
    const visible = await readableNotes?.([...notes.values()], workspaceId ?? "personal").catch(() => []) ?? [];
    for (const note of visible) readable.add(note.id);
  }
  const active = current && rows.find((row) => row.id === current.id && row.transferStatus !== "failed");
  const failed = rows.filter((row) => row.transferStatus === "failed").slice(0, LIST_LIMIT);
  return {
    uploading: active && current ? {
      filename: readable.has(active.noteId) ? active.filename : null,
      index: current.done + 1, total: current.done + await count(PENDING_UPLOAD),
    } : null,
    failed: {
      total: await count(`(${FAILED_UPLOAD})`),
      items: failed.map((row) => readable.has(row.noteId)
        ? { id: row.id, code: row.transferError, filename: row.filename, noteId: row.noteId, noteTitle: row.title }
        : { id: row.id, code: row.transferError, filename: null, noteId: null, noteTitle: null }),
    },
    maxSizeBytes: readRememberedAttachmentLimit(options.apiBaseUrl),
  };
}

/** 改回待传，返回真正可以再试的附件；手机里已经没有原文件的保持失败。 */
export async function restoreFailedUploads(
  db: NativeDatabase, attachments: Pick<NativeAttachmentStore, "exists">, userId: string, ids?: string[],
): Promise<string[]> {
  if (ids && !ids.length) return [];
  const rows = await db.query<{ id: string; scopeKey: string; transferError: string | null; localPath: string | null }>(`SELECT a.id,a.scopeKey,a.transferError,a.localPath
    FROM attachments a WHERE a.userId=? AND ${FAILED_UPLOAD} ${ids ? `AND a.id IN (${ids.map(() => "?").join(",")})` : ""}`, [userId, ...(ids ?? [])]);
  const restored: string[] = [];
  for (const row of rows) {
    if (row.transferError === "LOCAL_FILE_MISSING" && !(row.localPath && await attachments.exists(row.id))) continue;
    // 保留上次的错误码：重试前会先问服务器是不是已经收到过。
    await db.run(`UPDATE attachments SET transferStatus='pending_upload',available=1,updatedAt=? WHERE scopeKey=? AND id=? AND userId=? AND transferStatus='failed'`,
      [new Date().toISOString(), row.scopeKey, row.id, userId]);
    restored.push(row.id);
  }
  return restored;
}
