// 说说附件的客户端传输：本机有而服务端没有的上传，说说引用而本机没有的下载。
// 服务端接口见 routes/sync-v2-diary-blob.ts。任何失败都不删除本机数据。

import crypto from "node:crypto";
import type Database from "better-sqlite3";

import { classifyBlobHttpFailure, type SyncBlobClient } from "./blob";
import { diaryReferences, type DiaryReference } from "./diaryReferences";
import { SyncError } from "./errors";
import { logSyncWarn } from "./log";
import { checkDiaryUpload } from "../lib/diary-upload-policy";
import {
  deleteAttachmentObject,
  getUploadMonthPath,
  readAttachmentObject,
  writeAttachmentObject,
} from "../services/attachment-storage";

/** 每轮上传、下载各处理的数量上限。 */
const BATCH = 4;

export interface DiaryBlobTarget {
  profileId: string;
  userId: string;
  workspaceId: string | null;
  scopeKey: string;
  /** 只读成员不上传。 */
  upload: boolean;
}

interface LocalUpload {
  id: string;
  kind: "media" | "file";
  mimeType: string;
  filename: string | null;
  path: string;
  diaryId: string;
  images: string;
  media: string | null;
  attachments: string | null;
}

type MissingDownload = DiaryReference & { diaryId: string; retryCount: number };

function mark(db: Database.Database, profileId: string, id: string, errorCode: string | null): void {
  db.prepare(`
    INSERT INTO diary_attachment_sync_state (profileId, attachmentId, status, retryCount, lastError)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(profileId, attachmentId) DO UPDATE SET
      status = excluded.status,
      retryCount = CASE WHEN excluded.status = 'failed' THEN retryCount + 1 ELSE 0 END,
      lastError = excluded.lastError,
      updatedAt = datetime('now')
  `).run(profileId, id, errorCode ? "failed" : "synced", errorCode ? 1 : 0, errorCode);
}

/** 只传本账号自己的文件，且说说的修改已经推送完（服务端要先认得这条引用）。 */
function listUploads(db: Database.Database, target: DiaryBlobTarget): LocalUpload[] {
  const rows = db.prepare(`
    SELECT a.id, a.kind, a.mimeType, a.filename, a.path, d.id AS diaryId, d.images, d.media, d.attachments
      FROM diary_attachments a
      JOIN diaries d ON d.id = a.diaryId
      LEFT JOIN diary_attachment_sync_state s ON s.profileId = @profileId AND s.attachmentId = a.id
     WHERE a.userId = @userId
       AND d.workspaceId IS @workspaceId AND (@workspaceId IS NOT NULL OR d.userId = @userId)
       AND COALESCE(s.status, '') <> 'synced'
       AND NOT EXISTS (SELECT 1 FROM sync_outbox o
         WHERE o.profileId = @profileId AND o.scopeKey = @scopeKey AND o.entityType = 'diary' AND o.entityId = d.id)
     ORDER BY COALESCE(s.retryCount, 0), a.createdAt
  `).all({
    profileId: target.profileId, userId: target.userId, workspaceId: target.workspaceId, scopeKey: target.scopeKey,
  }) as LocalUpload[];
  return rows.filter((row) => diaryReferences(row).some((ref) => ref.id === row.id && ref.kind === row.kind));
}

function listDownloads(db: Database.Database, target: DiaryBlobTarget): MissingDownload[] {
  const diaries = db.prepare(`
    SELECT id, images, media, attachments FROM diaries WHERE workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
  `).all(target.workspaceId, target.workspaceId, target.userId) as
    Array<{ id: string; images: string; media: string | null; attachments: string | null }>;
  const local = db.prepare("SELECT 1 FROM diary_attachments WHERE id = ?");
  const state = db.prepare("SELECT retryCount FROM diary_attachment_sync_state WHERE profileId = ? AND attachmentId = ? AND status = 'failed'");
  const missing = new Map<string, MissingDownload>();
  for (const diary of diaries) {
    for (const ref of diaryReferences(diary)) {
      if (missing.has(ref.id) || local.get(ref.id)) continue;
      const failed = state.get(target.profileId, ref.id) as { retryCount: number } | undefined;
      missing.set(ref.id, { ...ref, diaryId: diary.id, retryCount: failed?.retryCount ?? 0 });
    }
  }
  return [...missing.values()].sort((a, b) => a.retryCount - b.retryCount);
}

async function uploadOne(db: Database.Database, client: SyncBlobClient, target: DiaryBlobTarget, row: LocalUpload): Promise<void> {
  const head = await client.diaryRequest(row.id, "HEAD", target.scopeKey);
  if (head.status === 200) return;
  if (head.status !== 404) throw await classifyBlobHttpFailure(head, "HEAD 失败");
  const buffer = await readAttachmentObject(row.path).catch(() => null);
  if (!buffer?.length) throw new SyncError("VALIDATION_FAILED", "本机说说附件文件缺失");
  const res = await client.diaryRequest(row.id, "PUT", target.scopeKey, {
    headers: {
      "Content-Type": row.mimeType || "application/octet-stream",
      "X-Diary-Id": row.diaryId,
      "X-Diary-Kind": row.kind,
      "X-Blob-Filename": encodeURIComponent(row.filename || ""),
    },
    body: new Uint8Array(buffer),
  });
  if (!res.ok) throw await classifyBlobHttpFailure(res, "上传失败");
}

async function downloadOne(db: Database.Database, client: SyncBlobClient, target: DiaryBlobTarget, ref: MissingDownload): Promise<void> {
  const res = await client.diaryRequest(ref.id, "GET", target.scopeKey);
  // 原设备还没传上来。
  if (res.status === 404 || res.status === 409) throw new SyncError("BLOB_NOT_READY", "服务端还没有该附件");
  if (!res.ok) throw await classifyBlobHttpFailure(res, "下载失败");
  const buffer = Buffer.from(await res.arrayBuffer());
  let filename = "";
  try { filename = decodeURIComponent(res.headers.get("X-Blob-Filename") || ""); } catch { /* 按无文件名处理 */ }
  // 与直传同一套类型规则（大小以服务端为准）：本机不落盘能在页面里执行的内容。
  const checked = checkDiaryUpload(ref.kind, res.headers.get("Content-Type") || "", 0, filename);
  if ("error" in checked || res.headers.get("X-Diary-Kind") !== ref.kind
    || Number(res.headers.get("X-Blob-Size")) !== buffer.length) {
    throw new SyncError("VALIDATION_FAILED", "说说附件内容与声明不一致");
  }
  const relPath = `${getUploadMonthPath()}/diary-${crypto.randomUUID()}.${checked.ext}`;
  await writeAttachmentObject(relPath, buffer, checked.mime);
  const inserted = db.prepare(`
    INSERT OR IGNORE INTO diary_attachments (id, diaryId, userId, workspaceId, mimeType, size, path, kind, filename)
    SELECT ?, id, ?, workspaceId, ?, ?, ?, ?, ? FROM diaries WHERE id = ?
  `).run(ref.id, target.userId, checked.mime, buffer.length, relPath, ref.kind,
    ref.kind === "file" ? filename || "attachment" : null, ref.diaryId).changes;
  // 下载期间说说被删除，或别处已写入同一附件。
  if (!inserted) await deleteAttachmentObject(relPath).catch(() => {});
}

export async function syncDiaryBlobs(
  db: Database.Database,
  client: SyncBlobClient,
  target: DiaryBlobTarget,
): Promise<{ progressed: boolean; remaining: boolean }> {
  const uploads = target.upload ? listUploads(db, target) : [];
  const downloads = listDownloads(db, target);
  const tasks = [
    ...uploads.slice(0, BATCH).map((row) => ({ id: row.id, run: () => uploadOne(db, client, target, row) })),
    ...downloads.slice(0, BATCH).map((ref) => ({ id: ref.id, run: () => downloadOne(db, client, target, ref) })),
  ];
  let progressed = false;
  for (const task of tasks) {
    try {
      await task.run();
      mark(db, target.profileId, task.id, null);
      progressed = true;
    } catch (error) {
      const code = error instanceof SyncError ? error.code : "SERVER_ERROR";
      mark(db, target.profileId, task.id, code);
      if (code !== "BLOB_NOT_READY") logSyncWarn("diary-blob.failed", { entityId: task.id, errorCode: code });
      // 断网时其余的也会超时，下一轮再说。
      if (code === "NETWORK_UNAVAILABLE") break;
    }
  }
  return { progressed, remaining: uploads.length > BATCH || downloads.length > BATCH };
}
