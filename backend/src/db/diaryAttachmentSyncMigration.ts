import type { Migration } from "./migrations.impl.js";

/**
 * v164: 说说附件的传输状态。
 *
 * 说说附件没有同步实体，由 /api/sync/v2/diary-blobs 按原 ID 搬运。
 * synced：服务端已有（上传成功或本机下载所得）；failed：上次失败，保留重试次数用于轮转。
 */
export const diaryAttachmentSyncMigration: Migration = {
  version: 164,
  name: "diary-attachment-sync-state",
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS diary_attachment_sync_state (
        profileId TEXT NOT NULL,
        attachmentId TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('synced', 'failed')),
        retryCount INTEGER NOT NULL DEFAULT 0,
        lastError TEXT,
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (profileId, attachmentId)
      )
    `);
  },
};
