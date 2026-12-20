import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { classifyBlobHttpFailure, type SyncBlobClient } from "./blob";
import { SyncError } from "./errors";
import { logSyncWarn } from "./log";
import { getActiveProfile } from "./profile";
import { deleteTaskAttachment } from "./taskAttachmentDeletion";
import { getTaskAttachmentExtension, getTaskAttachmentMaxSizeBytes, isBlockedTaskAttachment } from "../lib/task-attachment-policy";
import {
  checkAttachmentObjectExists, deleteAttachmentObject, getAttachmentStorageInfo, getUploadMonthPath,
  readAttachmentObject, writeAttachmentObject,
} from "../services/attachment-storage";
import type { TaskAttachmentRecord } from "../repositories/taskAttachmentsRepository";

const BATCH = 4;
interface Target {
  userId: string;
  profileId: string;
  scopeKey: string;
  workspaceId: string | null;
  upload: boolean;
  stopped: () => boolean;
}
interface Entry { id: string; taskId: string; deleted: 0 | 1 }
type Local = TaskAttachmentRecord & { taskId: string; status: "pending" | "synced"; retryCount: number };
type PendingDelete = { id: string; taskId: string; status: "deleting"; retryCount: number };

function invalid(): never {
  throw new SyncError("VALIDATION_FAILED", "待办附件与声明不一致");
}

async function manifest(client: SyncBlobClient, scopeKey: string, active: () => boolean): Promise<Entry[]> {
  const result: Entry[] = [];
  let after = "";
  while (active()) {
    const response = await client.taskRequest("manifest", "GET", scopeKey, { headers: { "X-After-Id": after } });
    if (!response.ok) throw await classifyBlobHttpFailure(response, "待办附件清单失败");
    const page = await response.json() as { items: Entry[]; more: boolean };
    if (!Array.isArray(page.items) || typeof page.more !== "boolean" || (page.more && !page.items.length)) invalid();
    for (const item of page.items) {
      if (typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || item.id <= after || typeof item.taskId !== "string"
        || (item.deleted !== 0 && item.deleted !== 1)) invalid();
      result.push(item);
      after = item.id;
    }
    if (!page.more) return result;
  }
  return [];
}

async function upload(client: SyncBlobClient, target: Target, row: Local | PendingDelete) {
  const headers = { "X-Task-Id": row.taskId };
  if (row.status === "deleting") {
    const response = await client.taskRequest(row.id, "DELETE", target.scopeKey, { headers });
    if (!response.ok) throw await classifyBlobHttpFailure(response, "待办附件删除失败");
    const ack = await response.json() as { id: string; taskId: string; deleted: boolean };
    if (ack.id !== row.id || ack.taskId !== row.taskId || ack.deleted !== true) invalid();
    return;
  }
  const bytes = await readAttachmentObject(row.path);
  if (!bytes || bytes.length !== row.size || target.stopped()) invalid();
  const hash = createHash("sha256").update(bytes).digest("hex");
  const response = await client.taskRequest(row.id, "PUT", target.scopeKey, {
    headers: { ...headers, "Content-Type": row.mimeType, "X-Blob-Filename": encodeURIComponent(row.filename), "X-Blob-Sha256": hash },
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw await classifyBlobHttpFailure(response, "待办附件上传失败");
  const ack = await response.json() as { id: string; taskId: string; hash: string };
  if (ack.id !== row.id || ack.taskId !== row.taskId || ack.hash !== hash) invalid();
}

async function download(db: Database.Database, client: SyncBlobClient, target: Target, item: Entry, previous?: Local) {
  const res = await client.taskRequest(item.id, "GET", target.scopeKey);
  if (!res.ok) throw await classifyBlobHttpFailure(res, "待办附件下载失败");
  const filename = decodeURIComponent(res.headers.get("X-Blob-Filename") || "");
  const mime = res.headers.get("Content-Type") || "";
  const size = Number(res.headers.get("X-Blob-Size"));
  const createdAt = res.headers.get("X-Blob-Created");
  if (!filename || !mime || !createdAt || !res.headers.has("X-Blob-Size") || !Number.isSafeInteger(size)
    || size < 0 || size > getTaskAttachmentMaxSizeBytes() || res.headers.get("X-Task-Id") !== item.taskId
    || isBlockedTaskAttachment(filename, mime)) invalid();
  if (previous && (previous.filename !== filename || previous.mimeType !== mime || previous.size !== size)) invalid();
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length !== size || createHash("sha256").update(bytes).digest("hex") !== res.headers.get("X-Blob-Sha256")) invalid();
  const path = `${getUploadMonthPath()}/task-${randomUUID()}.${getTaskAttachmentExtension(filename, mime)}`;
  await writeAttachmentObject(path, bytes, mime);
  let saved = false;
  try {
    if (target.stopped()) return false;
    saved = db.transaction(() => {
      const { profileId, userId, workspaceId } = target;
      if (!db.prepare(`SELECT 1 FROM tasks t JOIN task_attachment_sync s ON t.id=s.taskId
        WHERE t.id=? AND t.workspaceId IS ? AND (? IS NOT NULL OR t.userId=?)
          AND s.id=? AND s.profileId=? AND s.userId=? AND s.status IN ('download','synced','pending')`)
        .get(item.taskId, workspaceId, workspaceId, userId, item.id, profileId, userId)) return false;
      const changed = previous
        ? db.prepare("UPDATE task_attachments SET path=? WHERE id=? AND taskId=? AND path=? AND size=?")
          .run(path, item.id, item.taskId, previous.path, size).changes
        : db.prepare(`INSERT OR IGNORE INTO task_attachments(id,taskId,userId,workspaceId,filename,mimeType,size,path,createdAt)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(item.id, item.taskId, userId, workspaceId, filename, mime, size, path, createdAt).changes;
      if (changed) db.prepare("UPDATE task_attachment_sync SET status='synced',retryCount=0 WHERE id=?").run(item.id);
      return !!changed;
    })();
    return saved;
  } finally {
    if (!saved) await deleteAttachmentObject(path).catch(() => {});
  }
}

/** 只处理已绑定到本机任务的附件。相同 ID 不换账号、不换任务、不覆盖已有内容。 */
export async function syncTaskBlobs(db: Database.Database, client: SyncBlobClient, target: Target) {
  const { profileId, userId, workspaceId, scopeKey } = target;
  const changed = new Set<string>();
  const active = () => {
    const profile = getActiveProfile(db);
    return !target.stopped() && profile?.id === profileId && (!profile.localUserId || profile.localUserId === userId);
  };
  const hasTask = db.prepare("SELECT 1 FROM tasks WHERE workspaceId IS ? AND (? IS NOT NULL OR userId=?) LIMIT 1");
  if (!active() || !hasTask.get(workspaceId, workspaceId, userId)) return { changed, remaining: false };
  const remote = await manifest(client, scopeKey, active);
  if (!active()) return { changed, remaining: false };
  // 升级前已有的文件（包括正文没有引用的独立附件）也进入同一队列。
  db.prepare(`INSERT OR IGNORE INTO task_attachment_sync(id,taskId,userId,profileId,status)
    SELECT a.id,a.taskId,a.userId,?,'pending' FROM task_attachments a JOIN tasks t ON t.id=a.taskId
    WHERE a.userId=? AND NOT EXISTS (SELECT 1 FROM task_attachment_sync WHERE id=a.id)
      AND t.workspaceId IS ? AND (? IS NOT NULL OR t.userId=?)`)
    .run(profileId, userId, workspaceId, workspaceId, userId);
  const local = db.prepare(`
    SELECT a.*,s.status,s.retryCount FROM task_attachments a JOIN task_attachment_sync s ON s.id=a.id
    JOIN tasks t ON t.id=a.taskId WHERE a.userId=@userId AND s.profileId=@profileId AND s.userId=@userId
      AND t.workspaceId IS @workspaceId AND (@workspaceId IS NOT NULL OR t.userId=@userId)
  `).all({ profileId, userId, workspaceId }) as Local[];
  const byId = new Map(local.map(row => [row.id, row]));
  const blocked = new Set((db.prepare("SELECT entityId FROM sync_outbox WHERE profileId=? AND scopeKey=? AND entityType='task'")
    .all(profileId, scopeKey) as { entityId: string }[]).map(row => row.entityId));
  const pendingDeletes = db.prepare(`SELECT s.* FROM task_attachment_sync s JOIN tasks t ON t.id=s.taskId
    WHERE s.profileId=? AND s.userId=? AND s.status='deleting' AND t.workspaceId IS ? AND (? IS NOT NULL OR t.userId=?)`)
    .all(profileId, userId, workspaceId, workspaceId, userId) as PendingDelete[];
  const remoteById = new Map(remote.map(item => [item.id, item]));
  // 从未上传过的本机文件无需请求删除；迟到的上传若出现在清单中，仍会匹配删除意图。
  const deletes = pendingDeletes.filter(row => remoteById.get(row.id)?.taskId === row.taskId);
  const downloads: { item: Entry; previous?: Local; retryCount: number }[] = [];
  const hasParent = db.prepare("SELECT 1 FROM tasks WHERE id=? AND workspaceId IS ? AND (? IS NOT NULL OR userId=?)");
  const claim = db.prepare(`INSERT OR IGNORE INTO task_attachment_sync(id,taskId,userId,profileId,status)
    SELECT ?,?,?,?,'download' WHERE NOT EXISTS (SELECT 1 FROM task_attachments WHERE id=?)`);
  const retry = db.prepare(`SELECT retryCount FROM task_attachment_sync s
    WHERE s.id=? AND s.taskId=? AND s.userId=? AND s.profileId=? AND s.status IN ('download','synced')
      AND NOT EXISTS (SELECT 1 FROM task_attachments a WHERE a.id=s.id)`);
  const localStorage = getAttachmentStorageInfo().driver === "local";
  for (const item of remote) {
    if (target.stopped()) break;
    const row = byId.get(item.id);
    if (row && row.taskId !== item.taskId) continue;
    if (item.deleted) {
      if (row?.status === "synced" && active()) {
        await deleteTaskAttachment(db, row, userId, true);
        changed.add(item.taskId);
      }
    } else if (row) {
      if (!localStorage) continue;
      const state = await checkAttachmentObjectExists(row.path);
      if (!state.exists && !state.error) downloads.push({ item, previous: row, retryCount: row.retryCount });
    } else {
      if (!hasParent.get(item.taskId, workspaceId, workspaceId, userId)) continue;
      claim.run(item.id, item.taskId, userId, profileId, item.id);
      const state = retry.get(item.id, item.taskId, userId, profileId) as { retryCount: number } | undefined;
      if (state) downloads.push({ item, retryCount: state.retryCount });
    }
  }
  // 升级前只剩元数据的记录也会标为 pending。仅在确认本机文件缺失时从同一任务恢复。
  const repairs = new Set(downloads.filter(job => job.previous).map(job => job.item.id));
  const uploads = target.upload ? [
    ...deletes, ...local.filter(row => row.status === "pending" && !repairs.has(row.id) && !remoteById.get(row.id)?.deleted),
  ].filter(row => !blocked.has(row.taskId)).sort((a, b) => a.retryCount - b.retryCount) : [];
  downloads.sort((a, b) => a.retryCount - b.retryCount);
  let progressed = false;
  const transfer = { ...target, stopped: () => !active() };
  const jobs = [
    ...uploads.slice(0, BATCH).map(row => ({ id: row.id, run: async () => {
      if (!db.prepare("SELECT 1 FROM task_attachment_sync WHERE id=? AND taskId=? AND profileId=? AND status=?")
        .get(row.id, row.taskId, profileId, row.status)) return;
      await upload(client, transfer, row);
      db.prepare("UPDATE task_attachment_sync SET status=?,retryCount=0 WHERE id=? AND taskId=? AND profileId=? AND status=?")
        .run(row.status === "deleting" ? "deleted" : "synced", row.id, row.taskId, profileId, row.status);
    } })),
    ...downloads.slice(0, BATCH).map(({ item, previous }) => ({ id: item.id, run: async () => {
      if (await download(db, client, transfer, item, previous)) changed.add(item.taskId);
    } })),
  ];
  for (const job of jobs) {
    if (!active()) break;
    try {
      await job.run();
      progressed = true;
    } catch (error) {
      db.prepare("UPDATE task_attachment_sync SET retryCount=retryCount+1 WHERE id=? AND profileId=?").run(job.id, profileId);
      const errorCode = error instanceof SyncError ? error.code : "SERVER_ERROR";
      logSyncWarn("task-blob.failed", { entityId: job.id, errorCode });
      if (errorCode === "NETWORK_UNAVAILABLE" || errorCode === "AUTH_EXPIRED") break;
    }
  }
  return { changed, remaining: progressed && (uploads.length > BATCH || downloads.length > BATCH) };
}
