import type { Migration } from "./migrations.impl.js";

/** 文件本身是上传队列。保留首次绑定的 Profile，只有显式删除才能产生墓碑。 */
export const taskAttachmentSyncMigration: Migration = {
  version: 165,
  name: "task-attachment-sync",
  up(db) {
    // 老库的 localUserId 由 profile.ts 首次使用时补列。触发器在首次登录之前也会运行。
    const columns = db.prepare("PRAGMA table_info(sync_profiles)").all() as { name: string }[];
    if (!columns.some(column => column.name === "localUserId")) {
      db.exec("ALTER TABLE sync_profiles ADD COLUMN localUserId TEXT");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_attachment_sync (
        id TEXT PRIMARY KEY,
        taskId TEXT,
        userId TEXT NOT NULL,
        profileId TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','synced','download','deleting','deleted')),
        retryCount INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_task_attachment_sync_status ON task_attachment_sync(status, taskId);
      INSERT OR IGNORE INTO task_attachment_sync(id,taskId,userId,profileId,status)
        SELECT a.id,a.taskId,a.userId,p.id,'pending'
        FROM task_attachments a JOIN sync_profiles p ON p.enabled=1 AND (p.localUserId IS NULL OR p.localUserId=a.userId);

      CREATE TRIGGER IF NOT EXISTS task_attachment_capture AFTER INSERT ON task_attachments
      BEGIN
        INSERT OR IGNORE INTO task_attachment_sync(id,taskId,userId,profileId,status)
          SELECT NEW.id,NEW.taskId,NEW.userId,id,'pending' FROM sync_profiles
          WHERE enabled=1 AND (localUserId IS NULL OR localUserId=NEW.userId);
      END;
      CREATE TRIGGER IF NOT EXISTS task_attachment_bind AFTER UPDATE OF taskId ON task_attachments
      WHEN NEW.taskId IS NOT OLD.taskId
      BEGIN
        UPDATE task_attachment_sync SET taskId=NEW.taskId WHERE id=NEW.id;
      END;
    `);
  },
};
