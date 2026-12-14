import type Database from "better-sqlite3";
import { getDb } from "../db/schema";
import { attachmentDeletionRisk } from "./attachment-deletion-safety";
import { setAttachmentExternalAccessEnabled } from "./attachment-link-policy";
import { resolveFileAttachmentAccess, type FileAttachmentAccessRow } from "./fileAttachmentAccess";
import { hasKnowledgeCapability, resolveResourceKnowledgeAccessForTombstone } from "./knowledgeCapabilities";

/** 回收站页面与桌面端同步共用同一条管理权限规则。 */
export const canManageAttachmentTrash = (row: FileAttachmentAccessRow, userId: string): boolean => row.userId === userId
  && (row.uploadSource === "file_manager"
    ? resolveFileAttachmentAccess(row, userId).canWrite
    : hasKnowledgeCapability(resolveResourceKnowledgeAccessForTombstone("note", row.noteId, userId), "canEdit"));

/** Caller rechecks management permission and deletion risk in this transaction. */
export function retainAttachmentInTrash(id: string, userId: string, originalFolderId: string | null = null): void {
  getDb().prepare(`UPDATE attachments SET trashedAt=datetime('now'),trashedBy=?,originalFolderId=COALESCE(?,folderId),folderId=NULL
    WHERE id=? AND trashedAt IS NULL`).run(userId, originalFolderId, id);
  // Old public links remain revoked after restoration; sharing requires a new explicit action.
  setAttachmentExternalAccessEnabled(id, false);
}

/** 同步推送不维护引用索引（只有网页保存会），判断风险前先去掉明文笔记里已经不存在的引用。 */
export function syncedDeletionRisk(db: Database.Database, id: string, options: { allowTrashed?: boolean } = {}) {
  db.prepare(`DELETE FROM attachment_references WHERE attachmentId=? AND noteId IN (SELECT id FROM notes
    WHERE contentFormat NOT LIKE 'encrypted-%' AND instr(lower(content),'nowen-encrypted')=0 AND instr(lower(content),lower(?))=0)`)
    .run(id, `/api/attachments/${id}`);
  return attachmentDeletionRisk(id, options);
}

/** 让同步的删除请求带上“用户明确彻底删除”，服务端回收站里的那份才会一起删。 */
function markSyncPurge(db: Database.Database, id: string, pendingBase: number | null | undefined): void {
  db.prepare("UPDATE sync_outbox SET payload=? WHERE entityType='attachment' AND entityId=? AND operation='delete'")
    .run(JSON.stringify(pendingBase === undefined ? { purge: true } : { purge: true, pendingBase: pendingBase ?? 0 }), id);
}

/** Caller rechecks management permission and deletion risk in this transaction. Returns thumbnail owners. */
export function purgeTrashedRows(db: Database.Database, rows: { id: string }[]): string[] {
  const cacheOwners = new Set<string>();
  for (const row of rows) {
    cacheOwners.add(row.id);
    for (const relation of db.prepare("SELECT sourceAttachmentId FROM attachment_media_variants WHERE variantAttachmentId=?").all(row.id) as { sourceAttachmentId: string }[]) {
      cacheOwners.add(relation.sourceAttachmentId);
    }
    db.prepare("DELETE FROM attachment_media_variants WHERE variantAttachmentId=?").run(row.id);
    // 移入回收站这一步还没发给服务端时，带上它当时看到的整理版本：服务端没变化才算数。
    const unsent = db.prepare("SELECT baseVersion FROM sync_outbox WHERE entityType='attachment_organization' AND entityId=? ORDER BY rowid LIMIT 1")
      .get(`file:${row.id}`) as { baseVersion: number | null } | undefined;
    // Clear the retention marker only within the explicit purge transaction.
    db.prepare("UPDATE attachments SET trashedAt=NULL WHERE id=?").run(row.id);
    db.prepare("DELETE FROM attachments WHERE id=?").run(row.id);
    markSyncPurge(db, row.id, unsent?.baseVersion);
  }
  return [...cacheOwners];
}
