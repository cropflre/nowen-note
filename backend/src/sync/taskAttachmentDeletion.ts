import type Database from "better-sqlite3";
import { deleteAttachmentObject } from "../services/attachment-storage";

/** 用户明确删除时才调用。级联清理、快照重建、缺少文件都不生成删除意图。 */
export async function deleteTaskAttachment(
  db: Database.Database,
  row: { id: string; taskId: string | null; path: string },
  userId: string,
  remote = false,
): Promise<void> {
  db.transaction(() => {
    const removed = db.prepare("DELETE FROM task_attachments WHERE id=? AND taskId IS ? AND path=?")
      .run(row.id, row.taskId, row.path).changes;
    if (!removed || !row.taskId) return;
    db.prepare(`
      INSERT INTO task_attachment_sync(id,taskId,userId,profileId,status)
      VALUES (?,?,?,(SELECT id FROM sync_profiles WHERE enabled=1 AND (localUserId IS NULL OR localUserId=?) LIMIT 1),'deleted')
      ON CONFLICT(id) DO UPDATE SET status='deleted', retryCount=0, userId=excluded.userId, taskId=excluded.taskId
    `).run(row.id, row.taskId, userId, userId);
    if (!remote) db.prepare("UPDATE task_attachment_sync SET status='deleting' WHERE id=? AND profileId IS NOT NULL").run(row.id);
  })();
  if (!db.prepare("SELECT 1 FROM task_attachments WHERE path=?").get(row.path)) {
    await deleteAttachmentObject(row.path).catch(() => {});
  }
}
