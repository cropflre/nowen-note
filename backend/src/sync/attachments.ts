import type Database from "better-sqlite3";
import type { EnabledFeaturesConfig } from "../middleware/acl";
import { getAttachmentStorageInfo } from "../services/attachment-storage";
import { isSyncErrorCode } from "./errors";
import { syncRetryDelayMs } from "./constants";
import { logSyncInfo, logSyncWarn } from "./log";

/**
 * 附件 Local-first 同步（Phase 9）。
 *
 * 核心规则：**本地存在即可用**。
 *
 * 附件的元数据走 Sync V2（作为 attachment 实体），
 * 二进制走独立的上传/下载通道。两者分离的原因：
 * - 把二进制塞进 mutation 会让 push 请求体不可控；
 * - 上传失败不该阻塞元数据同步，更不该阻塞本地阅读。
 *
 * 状态流转：
 *   local ──(开启同步)──> pending ──> uploading ──> synced
 *                            ↑            │
 *                            └── failed ──┘（保留重试，绝不丢弃）
 */

export type AttachmentSyncStatus =
  | "local"
  | "pending"
  | "uploading"
  | "synced"
  | "failed";

export interface AttachmentSyncRow {
  attachmentId: string;
  profileId: string | null;
  status: AttachmentSyncStatus;
  remoteOnly: 0 | 1;
  retryCount: number;
  lastAttemptAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

/**
 * 登记一个新建的本地附件。
 *
 * 必须与附件落盘在同一事务内调用：否则会出现"文件已存在但同步状态缺失"，
 * 那个附件将永远不会被上传，用户在其他设备上看到破图。
 *
 * 未开启同步时状态为 local；开启同步后由 promoteLocalAttachments
 * 统一转成 pending，这样关闭同步期间产生的附件不会丢。
 */
export function registerLocalAttachment(
  db: Database.Database,
  attachmentId: string,
  profileId: string | null,
): void {
  db.prepare(`
    INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly, updatedAt)
    VALUES (?, ?, ?, 0, datetime('now'))
    ON CONFLICT(attachmentId) DO UPDATE SET
      profileId = COALESCE(excluded.profileId, attachment_sync_state.profileId),
      -- 只把 local 提升为 pending，其余状态一律不动。
      --
      -- 为什么需要这条提升：v84 的触发器会在 INSERT INTO attachments 时先建好
      -- 状态行，此时若尚无 active profile 则为 local。之后调用方带着 profileId
      -- 再次登记（例如附件路由在事务内显式登记、或刚开启同步）时，
      -- 如果不提升状态，这个附件会永远停在 local 而从不进入上传队列 ——
      -- 表现为其他设备上永久破图，且没有任何错误提示。
      --
      -- 为什么只提升 local：
      --   synced   已上传完成，重置会导致无意义的重复上传；
      --   uploading 正在传输中，改状态会让本轮结果写回时状态错乱；
      --   failed   已有 retryCount 记录，重置会丢失重试历史；
      --   remoteOnly=1 的行是"远端已有待下载"，误判成待上传会把空文件推回服务器。
      status = CASE
        WHEN attachment_sync_state.status = 'local'
          AND attachment_sync_state.remoteOnly = 0
          AND excluded.profileId IS NOT NULL
        THEN 'pending'
        ELSE attachment_sync_state.status
      END,
      updatedAt = datetime('now')
  `).run(attachmentId, profileId, profileId ? "pending" : "local");
}

/**
 * 登记一个"远端已有、本地还没下载"的附件。
 *
 * Pull 到 attachment 元数据时调用。remoteOnly=1 让 UI 能显示
 * "正在获取图片"而不是破图，也让下载队列知道该抓哪些文件。
 */
export function registerRemoteAttachment(
  db: Database.Database,
  attachmentId: string,
  profileId: string | null,
): void {
  db.prepare(`
    INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly, updatedAt)
    VALUES (?, ?, 'synced', 1, datetime('now'))
    ON CONFLICT(attachmentId) DO UPDATE SET
      profileId = COALESCE(excluded.profileId, attachment_sync_state.profileId),
      remoteOnly = 1,
      updatedAt = datetime('now')
  `).run(attachmentId, profileId);
}

/** 切换同步服务器时，若本地已存在同哈希/同大小的附件文件，直接接管 profileId 而不重置 remoteOnly。 */
export function rebindAttachmentProfile(
  db: Database.Database,
  attachmentId: string,
  profileId: string | null,
): void {
  if (!profileId) return;
  db.prepare(`
    INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly, updatedAt)
    VALUES (?, ?, 'synced', 0, datetime('now'))
    ON CONFLICT(attachmentId) DO UPDATE SET
      -- 换了服务器：旧服务器确认过内容，不代表新服务器也有。
      remoteConfirmed = CASE WHEN attachment_sync_state.profileId IS excluded.profileId
        THEN attachment_sync_state.remoteConfirmed ELSE 0 END,
      profileId = excluded.profileId,
      updatedAt = datetime('now')
  `).run(attachmentId, profileId);
}

/** 二进制下载完成：不再是 remoteOnly。 */
export function markAttachmentDownloaded(
  db: Database.Database,
  attachmentId: string,
  profileId?: string | null,
): void {
  db.prepare(`
    UPDATE attachment_sync_state
    SET remoteOnly = 0,
        status = 'synced',
        remoteConfirmed = 1,
        profileId = COALESCE(?, profileId),
        retryCount = 0,
        lastError = NULL,
        updatedAt = datetime('now')
    WHERE attachmentId = ?
  `).run(profileId ?? null, attachmentId);
}

/**
 * 远端附件二进制尚未就绪（409 BLOB_NOT_READY）：
 * 不标为 failed（保持 remoteOnly=1 与原 status，等对端上传），
 * 但递增 retryCount 并刷新时间把它轮转到下载队尾，避免队头少数未就绪附件永久饿死后续附件。
 */
export function markAttachmentDownloadDeferred(
  db: Database.Database,
  attachmentId: string,
): void {
  db.prepare(`
    UPDATE attachment_sync_state
    SET retryCount = retryCount + 1,
        lastAttemptAt = datetime('now'),
        updatedAt = datetime('now')
    WHERE attachmentId = ? AND remoteOnly = 1
  `).run(attachmentId);
}

/** 是否仍有从未尝试过（retryCount=0）的待下载附件。 */
export function hasUntouchedPendingDownloads(
  db: Database.Database,
  workspaceId?: string | null,
): boolean {
  const row = workspaceId !== undefined
    ? db.prepare(`SELECT 1 FROM attachment_sync_state s
        JOIN attachments a ON a.id=s.attachmentId JOIN notes n ON n.id=a.noteId
        WHERE s.remoteOnly=1 AND s.retryCount=0 AND n.workspaceId IS ?
        LIMIT 1`).get(workspaceId)
    : db.prepare(`SELECT 1 FROM attachment_sync_state
        WHERE remoteOnly=1 AND retryCount=0
        LIMIT 1`).get();
  return Boolean(row);
}

/**
 * 开启同步时把历史 local 附件转入待上传。
 *
 * 关闭同步期间用户可能插入了大量图片，它们的状态是 local。
 * 若不做这一步，这些附件永远不会上传，其他设备上全是破图。
 */
export function promoteLocalAttachments(
  db: Database.Database,
  profileId: string,
  userId: string,
): number {
  // 旧库或导入时可能只有附件行。仅接管当前本机用户、未绑定其他服务器的个人原件。
  const result = db.prepare(`
    INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly)
    SELECT a.id, @profileId, 'pending', 0 FROM attachments a JOIN notes n ON n.id=a.noteId
    LEFT JOIN attachment_sync_state s ON s.attachmentId=a.id
    WHERE a.userId=@userId AND n.userId=@userId AND a.workspaceId IS NULL AND n.workspaceId IS NULL
      AND a.path<>'' AND a.path NOT LIKE 'pending-sync:%'
      AND (s.attachmentId IS NULL OR (s.status='local' AND s.remoteOnly=0 AND (s.profileId IS NULL OR s.profileId=@profileId)))
    ON CONFLICT(attachmentId) DO UPDATE SET
      status='pending', profileId=excluded.profileId, updatedAt=datetime('now')
  `).run({ profileId, userId });
  if (result.changes > 0) {
    logSyncInfo("attachment.promoted", {
      profileId,
      pendingCount: result.changes,
    });
  }
  return result.changes;
}

/**
 * 取出待上传附件。
 *
 * failed 一并取出——它不是终态，只是暂时推不上去。
 * 按 retryCount 升序，让新失败的优先重试，避免一个长期失败的大文件
 * 一直占住队头把后面的小图片饿死。
 */
export function listPendingUploads(
  db: Database.Database,
  limit: number,
  workspaceId?: string | null,
): AttachmentSyncRow[] {
  if (workspaceId !== undefined) {
    return db.prepare(`SELECT s.* FROM attachment_sync_state s
      JOIN attachments a ON a.id=s.attachmentId JOIN notes n ON n.id=a.noteId
      WHERE s.status IN ('pending','failed') AND s.remoteOnly=0 AND n.workspaceId IS ?
        AND NOT EXISTS (SELECT 1 FROM sync_outbox o
          WHERE o.profileId=s.profileId AND o.entityType='attachment' AND o.entityId=s.attachmentId
            AND o.status IN ('pending','inflight','failed'))
      ORDER BY s.retryCount ASC,s.updatedAt ASC LIMIT ?`).all(workspaceId,limit) as AttachmentSyncRow[];
  }
  return db.prepare(`
    SELECT s.* FROM attachment_sync_state s
    WHERE s.status IN ('pending', 'failed') AND s.remoteOnly = 0
      AND NOT EXISTS (SELECT 1 FROM sync_outbox o
        WHERE o.profileId=s.profileId AND o.entityType='attachment' AND o.entityId=s.attachmentId
          AND o.status IN ('pending','inflight','failed'))
    ORDER BY s.retryCount ASC, s.updatedAt ASC
    LIMIT ?
  `).all(limit) as AttachmentSyncRow[];
}

// ---------------------------------------------------------------------------
// 按当前账号和空间筛选附件
// ---------------------------------------------------------------------------

export interface WorkspaceUploadTarget {
  profileId: string;
  workspaceId: string;
  /** 空间功能开关（/scopes 下发）；缺省视为开启，旧版服务端不下发。 */
  features?: EnabledFeaturesConfig;
}

/**
 * 换多少次请求也不会成功、要等权限或内容变化的失败。按失败次数退避（每次加 1 小时，最多 6 小时），
 * 不在每轮同步里重发整个文件；网络与服务端错误仍按周期重试。
 */
const BACKOFF_UPLOAD_ERRORS = "'SCOPE_FORBIDDEN','ACCESS_REVOKED','VALIDATION_FAILED','INVALID_PAYLOAD','LOCAL_BLOB_MISSING'";

const DUE_UPLOAD_SQL = `s.status IN ('pending','failed') AND NOT (
  s.status = 'failed' AND COALESCE(s.lastError, '') IN (${BACKOFF_UPLOAD_ERRORS})
  AND datetime(COALESCE(s.lastAttemptAt, '1970-01-01'), '+' || MIN(s.retryCount, 6) || ' hours') > datetime('now'))`;

const UNCONFIRMED_SQL = "s.status = 'synced' AND s.remoteConfirmed = 0";

export interface PersonalTransferTarget {
  profileId: string;
  userId: string;
}

const PERSONAL_FILES = `
  FROM attachment_sync_state s
  JOIN attachments a ON a.id=s.attachmentId JOIN notes n ON n.id=a.noteId
  WHERE s.profileId=@profileId AND a.userId=@userId AND n.userId=@userId
    AND a.workspaceId IS NULL AND n.workspaceId IS NULL`;

// 已回流的元数据不证明服务器收到过文件。没有确认的原件也进入 HEAD → 必要时 PUT 的通道。
export function listPersonalTransfers(
  db: Database.Database, target: PersonalTransferTarget, direction: "upload" | "download", limit: number,
): AttachmentSyncRow[] {
  const filter = direction === "download" ? "s.remoteOnly=1" : `
    s.remoteOnly=0 AND ((${DUE_UPLOAD_SQL}) OR (${UNCONFIRMED_SQL}))
    AND a.path<>'' AND a.path NOT LIKE 'pending-sync:%'
    AND NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.profileId=s.profileId
      AND o.entityType='attachment' AND o.entityId=s.attachmentId AND o.status IN ('pending','inflight','failed'))
    AND NOT EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.profileId=s.profileId
      AND c.entityType='attachment' AND c.entityId=s.attachmentId AND c.status='unresolved')`;
  return db.prepare(`SELECT s.* ${PERSONAL_FILES} AND ${filter}
    ORDER BY s.retryCount, (a.size >= 8388608), s.updatedAt LIMIT @limit`).all({ ...target, limit }) as AttachmentSyncRow[];
}

export function personalUploadSummary(db: Database.Database, target: PersonalTransferTarget) {
  const counts = db.prepare(`SELECT
    COUNT(*) FILTER (WHERE s.status IN ('pending','uploading')) AS pending,
    COUNT(*) FILTER (WHERE s.status='failed') AS failed,
    COUNT(*) FILTER (WHERE ${UNCONFIRMED_SQL}) AS unconfirmed
    ${PERSONAL_FILES} AND s.remoteOnly=0`).get(target) as { pending: number; failed: number; unconfirmed: number };
  if (!counts.failed) return counts;
  const code = db.prepare(`SELECT s.lastError ${PERSONAL_FILES} AND s.remoteOnly=0 AND s.status='failed'
    ORDER BY s.updatedAt DESC LIMIT 1`).pluck().get(target);
  // 复制诊断只包含已知错误码，不携带路径、正文或代理返回的原文。
  return { ...counts, lastError: isSyncErrorCode(code) || code === "LOCAL_BLOB_MISSING" ? code : "UNKNOWN" };
}

export interface PersonalAttachmentDiagnostics {
  totalNotes: number;
  totalAttachments: number;
  untracked: number;
  otherProfile: number;
  placeholderPaths: number;
  storageDriver: "local" | "s3" | "do-sqlite" | "other";
  byState: {
    localOnly: number;
    localPending: number;
    localUploading: number;
    localFailed: number;
    localUnconfirmed: number;
    localConfirmed: number;
    remotePending: number;
    remoteDeferred: number;
    remoteFailed: number;
    remoteLocalMissing: number;
    remoteSynced: number;
  };
  errorBreakdown: Record<string, number>;
}

const DEFERRED_DOWNLOAD_RETRY_THRESHOLD = 3;

function sanitizeAttachmentErrorCode(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "UNKNOWN";
  if (isSyncErrorCode(raw) || raw === "LOCAL_FILE_MISSING" || raw === "LOCAL_BLOB_MISSING") {
    return raw;
  }
  return "UNKNOWN";
}

/**
 * 个人空间附件全量状态分布（纯统计、脱敏错误码，绝不暴露文件名、路径或正文）。
 * 用于一键诊断，快速定位“为何有附件未上传/为何卡在某百分比/是否重复记录”。
 */
export function personalAttachmentDiagnostics(
  db: Database.Database,
  target: { profileId: string | null; userId: string },
): PersonalAttachmentDiagnostics {
  const totalNotes = Number((db.prepare(`
    SELECT COUNT(*) AS count FROM notes
    WHERE userId = ? AND workspaceId IS NULL AND COALESCE(isTrashed, 0) = 0
  `).get(target.userId) as { count: number } | undefined)?.count ?? 0);

  const rows = db.prepare(`
    SELECT a.path, s.attachmentId AS trackedId, s.profileId, s.status, s.remoteOnly,
           s.remoteConfirmed, s.retryCount, s.lastError
    FROM attachments a
    JOIN notes n ON n.id = a.noteId
    LEFT JOIN attachment_sync_state s ON s.attachmentId = a.id
    WHERE a.userId = ? AND n.userId = ?
      AND a.workspaceId IS NULL AND n.workspaceId IS NULL
      AND COALESCE(n.isTrashed, 0) = 0
  `).all(target.userId, target.userId) as Array<{
    path: string | null;
    trackedId: string | null;
    profileId: string | null;
    status: string | null;
    remoteOnly: number | null;
    remoteConfirmed: number | null;
    retryCount: number | null;
    lastError: string | null;
  }>;

  const byState = {
    localOnly: 0,
    localPending: 0,
    localUploading: 0,
    localFailed: 0,
    localUnconfirmed: 0,
    localConfirmed: 0,
    remotePending: 0,
    remoteDeferred: 0,
    remoteFailed: 0,
    remoteLocalMissing: 0,
    remoteSynced: 0,
  };
  let untracked = 0;
  let otherProfile = 0;
  let placeholderPaths = 0;
  const errorCounts = new Map<string, number>();

  for (const row of rows) {
    if (!row.path || row.path.startsWith("pending-sync:")) {
      placeholderPaths += 1;
    }
    if (!row.trackedId) {
      untracked += 1;
      continue;
    }
    if (target.profileId && row.profileId && row.profileId !== target.profileId) {
      otherProfile += 1;
      continue;
    }
    if (row.lastError) {
      const code = sanitizeAttachmentErrorCode(row.lastError);
      errorCounts.set(code, (errorCounts.get(code) ?? 0) + 1);
    }
    if (row.remoteOnly === 1) {
      if (row.status === "failed") {
        if (row.lastError === "LOCAL_FILE_MISSING") byState.remoteLocalMissing += 1;
        else byState.remoteFailed += 1;
      } else if (row.status === "synced") {
        byState.remoteSynced += 1;
      } else if ((row.retryCount ?? 0) >= DEFERRED_DOWNLOAD_RETRY_THRESHOLD) {
        byState.remoteDeferred += 1;
      } else {
        byState.remotePending += 1;
      }
    } else if (row.status === "local") {
      byState.localOnly += 1;
    } else if (row.status === "pending") {
      byState.localPending += 1;
    } else if (row.status === "uploading") {
      byState.localUploading += 1;
    } else if (row.status === "failed") {
      byState.localFailed += 1;
    } else if (row.status === "synced") {
      if (row.remoteConfirmed === 1) byState.localConfirmed += 1;
      else byState.localUnconfirmed += 1;
    }
  }

  const errorBreakdown: Record<string, number> = {};
  for (const [code, count] of [...errorCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    errorBreakdown[code] = count;
  }
  const rawDriver = getAttachmentStorageInfo().driver;
  const storageDriver = rawDriver === "local" || rawDriver === "s3" || rawDriver === "do-sqlite" ? rawDriver : "other";

  return {
    totalNotes,
    totalAttachments: rows.length,
    untracked,
    otherProfile,
    placeholderPaths,
    storageDriver,
    byState,
    errorBreakdown,
  };
}

/** 本 Profile 登记、属于该团队空间、空间功能开着、元数据已推送完的本机附件。 */
function selectWorkspaceUploads(
  db: Database.Database,
  target: WorkspaceUploadTarget,
  columns: string,
  condition: string,
  suffix = "",
): unknown[] {
  const files = target.features?.files !== false;
  const notes = target.features?.notes !== false;
  if (!files && !notes) return [];
  // 文件管理里手动上传的归「文件」功能，其余是笔记附件。
  const featureFilter = !files ? "AND a.uploadSource IS NOT 'file_manager'" : !notes ? "AND a.uploadSource IS 'file_manager'" : "";
  return db.prepare(`
    SELECT ${columns} FROM attachment_sync_state s
    JOIN attachments a ON a.id = s.attachmentId
    JOIN notes n ON n.id = a.noteId
    WHERE s.profileId = ? AND n.workspaceId = ? AND s.remoteOnly = 0 ${featureFilter}
      AND NOT EXISTS (SELECT 1 FROM sync_outbox o
        WHERE o.profileId = s.profileId AND o.entityType = 'attachment' AND o.entityId = s.attachmentId
          AND o.status IN ('pending','inflight','failed'))
      AND (${condition})
    ${suffix}
  `).all(target.profileId, target.workspaceId);
}

export function listWorkspaceUploads(db: Database.Database, target: WorkspaceUploadTarget, limit: number): AttachmentSyncRow[] {
  return selectWorkspaceUploads(db, target, "s.*", DUE_UPLOAD_SQL,
    `ORDER BY s.retryCount ASC, s.updatedAt ASC LIMIT ${Math.max(1, Math.floor(limit))}`) as AttachmentSyncRow[];
}

/** 状态是 synced、但从未确认过服务端有内容的行。核对失败过的排到后面。 */
export function listUnconfirmedUploads(db: Database.Database, target: WorkspaceUploadTarget, limit: number): AttachmentSyncRow[] {
  return selectWorkspaceUploads(db, target, "s.*", UNCONFIRMED_SQL,
    `ORDER BY s.retryCount ASC, s.updatedAt ASC LIMIT ${Math.max(1, Math.floor(limit))}`) as AttachmentSyncRow[];
}

/** 现在就能处理的团队附件数量（待核对 + 到期的待上传）。 */
export function countWorkspaceUploadBacklog(db: Database.Database, target: WorkspaceUploadTarget): number {
  const rows = selectWorkspaceUploads(db, target, "COUNT(*) AS count", `(${UNCONFIRMED_SQL}) OR (${DUE_UPLOAD_SQL})`);
  return Number((rows[0] as { count: number } | undefined)?.count ?? 0);
}

export function markRemoteConfirmed(db: Database.Database, attachmentId: string): void {
  db.prepare("UPDATE attachment_sync_state SET remoteConfirmed = 1, updatedAt = datetime('now') WHERE attachmentId = ?")
    .run(attachmentId);
}

/** 服务端没有内容：改回待上传。 */
export function markRemoteMissing(db: Database.Database, attachmentId: string): void {
  db.prepare(`
    UPDATE attachment_sync_state
    SET status = 'pending', retryCount = 0, lastError = NULL, updatedAt = datetime('now')
    WHERE attachmentId = ? AND status = 'synced'
  `).run(attachmentId);
}

export function markRemoteCheckFailed(db: Database.Database, attachmentId: string): void {
  db.prepare(`
    UPDATE attachment_sync_state
    SET retryCount = retryCount + 1, lastAttemptAt = datetime('now'), updatedAt = datetime('now')
    WHERE attachmentId = ?
  `).run(attachmentId);
}

/** 取出待下载附件（远端已有、本地缺二进制）。 */
export function listPendingDownloads(
  db: Database.Database,
  limit: number,
  workspaceId?: string | null,
): AttachmentSyncRow[] {
  if (workspaceId !== undefined) {
    return db.prepare(`SELECT s.* FROM attachment_sync_state s
      JOIN attachments a ON a.id=s.attachmentId JOIN notes n ON n.id=a.noteId
      WHERE s.remoteOnly=1 AND n.workspaceId IS ?
      ORDER BY s.retryCount ASC,s.updatedAt ASC LIMIT ?`).all(workspaceId,limit) as AttachmentSyncRow[];
  }
  return db.prepare(`
    SELECT * FROM attachment_sync_state
    WHERE remoteOnly = 1
    ORDER BY retryCount ASC, updatedAt ASC
    LIMIT ?
  `).all(limit) as AttachmentSyncRow[];
}

export function markUploading(db: Database.Database, attachmentId: string): void {
  db.prepare(`
    UPDATE attachment_sync_state
    SET status = 'uploading', lastAttemptAt = datetime('now'), updatedAt = datetime('now')
    WHERE attachmentId = ?
  `).run(attachmentId);
}

export function markUploaded(db: Database.Database, attachmentId: string): void {
  db.prepare(`
    UPDATE attachment_sync_state
    SET status = 'synced', remoteConfirmed = 1, retryCount = 0, lastError = NULL, updatedAt = datetime('now')
    WHERE attachmentId = ?
  `).run(attachmentId);
}

/**
 * 上传失败。
 *
 * 与 Outbox 同理：retryCount 只增，**永不因次数用尽而删除**。
 * 附件二进制只存在于本机时，删除记录等于永久丢失用户的图片。
 */
export function markUploadFailed(
  db: Database.Database,
  attachmentId: string,
  errorCode: string,
): void {
  db.prepare(`
    UPDATE attachment_sync_state
    SET status = 'failed',
        retryCount = retryCount + 1,
        lastAttemptAt = datetime('now'),
        lastError = ?,
        updatedAt = datetime('now')
    WHERE attachmentId = ?
  `).run(errorCode, attachmentId);
}

/**
 * 崩溃恢复：把 uploading 退回 pending。
 *
 * 进程被强杀时正在上传的附件会永久停留在 uploading，
 * 之后再也不会被 listPendingUploads 取出。启动时必须复位。
 */
export function recoverStuckUploads(db: Database.Database): number {
  const result = db.prepare(`
    UPDATE attachment_sync_state
    SET status = 'pending', updatedAt = datetime('now')
    WHERE status = 'uploading'
  `).run();
  if (result.changes > 0) {
    logSyncWarn("attachment.recovered-uploading", { pendingCount: result.changes });
  }
  return result.changes;
}

/** 下次重试的建议等待时间，与 Outbox 共用同一套退避节奏。 */
export function nextUploadDelayMs(row: AttachmentSyncRow): number {
  return syncRetryDelayMs(row.retryCount);
}

export interface AttachmentSyncSummary {
  local: number;
  pending: number;
  uploading: number;
  synced: number;
  failed: number;
  remoteOnly: number;
}

/** 供设置页展示附件同步概况。 */
export function summarizeAttachmentSync(db: Database.Database): AttachmentSyncSummary {
  const rows = db.prepare(`
    SELECT status, COUNT(*) AS count FROM attachment_sync_state GROUP BY status
  `).all() as Array<{ status: AttachmentSyncStatus; count: number }>;

  const summary: AttachmentSyncSummary = {
    local: 0, pending: 0, uploading: 0, synced: 0, failed: 0, remoteOnly: 0,
  };
  for (const row of rows) summary[row.status] = row.count;

  const remote = db.prepare(
    "SELECT COUNT(*) AS count FROM attachment_sync_state WHERE remoteOnly = 1",
  ).get() as { count: number };
  summary.remoteOnly = remote.count;
  return summary;
}

/**
 * 附件在本地是否可读。
 *
 * remoteOnly=1 表示二进制还没下载完，UI 应显示占位而非破图；
 * 其余状态（含 failed）都意味着本地文件已在，可以正常打开——
 * 这正是 Local-first 的关键：上传失败不影响阅读。
 */
export function isLocallyReadable(row: AttachmentSyncRow | undefined): boolean {
  if (!row) return true; // 没有同步记录说明是纯本地附件，直接可读
  return row.remoteOnly === 0;
}
