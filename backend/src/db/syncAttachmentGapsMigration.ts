import type { Migration } from "./migrations.impl.js";
import { UNKNOWN_UPLOAD_SOURCE } from "../lib/attachmentUploadSource.js";
import { installSyncChangesV2Triggers } from "./syncChangesV2Migration.js";
import { installSyncOutboxCaptureTriggers } from "./syncOutboxCaptureMigration.js";

type MigrationDb = Parameters<Migration["up"]>[0];

/**
 * 升级前同步过来的附件没有来源，分不清是手动上传的文件还是没人引用的内嵌图片，
 * 一律标成「来源未知」，不再自动清理（DCC-007）。
 *
 * 只标有同步痕迹的行：
 * - 电脑：附件同步状态里出现过服务器，或文件还在等下载；
 * - 服务端：幂等台账里有设备推送过这个附件。
 * 从未同步过的行是本机自己写入的，来源为空就是「不是手动上传」，真正的孤儿仍可清理。
 */
function protectSyncedAttachmentsWithoutSource(db: MigrationDb): void {
  // 只改本机的保护标记：先停掉附件的更新触发器，否则整库附件都会重新推送、通知一遍。
  const triggers = db.prepare(`
    SELECT name, sql FROM sqlite_master
    WHERE type = 'trigger' AND tbl_name = 'attachments'
      AND name IN ('sync_outbox_attachments_update', 'sync_v2_attachments_update', 'offline_sync_attachments_update')
  `).all() as Array<{ name: string; sql: string }>;
  for (const trigger of triggers) db.exec(`DROP TRIGGER ${trigger.name}`);
  db.prepare(`
    UPDATE attachments SET uploadSource = ?
    WHERE COALESCE(uploadSource, '') = '' AND (
      path LIKE 'pending-sync:%'
      OR id IN (
        SELECT attachmentId FROM attachment_sync_state
        WHERE profileId IS NOT NULL OR status <> 'local' OR remoteOnly = 1
      )
      OR id IN (
        SELECT entityId FROM sync_v2_applied_mutations
        WHERE entityType = 'attachment' AND operation = 'upsert'
      )
    )
  `).run(UNKNOWN_UPLOAD_SOURCE);
  for (const trigger of triggers) db.exec(trigger.sql);
}

/**
 * 团队空间附件的内容以前从不上传：v84 的触发器只登记个人空间，元数据回流时又把团队附件直接记成
 * synced。这里补上登记与回填，并记录「服务端确认过内容」：旧行默认未确认，由引擎逐个核对。
 * 只处理当前账号有写权限的团队空间（DCC-006），个人空间的规则不变。
 */
function registerWorkspaceUploads(db: MigrationDb): void {
  const columns = db.prepare("PRAGMA table_info(attachment_sync_state)").all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === "remoteConfirmed")) {
    db.exec("ALTER TABLE attachment_sync_state ADD COLUMN remoteConfirmed INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    DROP TRIGGER IF EXISTS sync_v2_workspace_attachment_state_insert;
    CREATE TRIGGER sync_v2_workspace_attachment_state_insert
    AFTER INSERT ON attachments
    WHEN NEW.workspaceId IS NOT NULL
      AND (SELECT enabled FROM sync_v2_should_log) = 1
      AND EXISTS (SELECT 1 FROM sync_workspace_scopes
        WHERE profileId = (SELECT profileId FROM sync_v2_active_profile)
          AND workspaceId = NEW.workspaceId AND canWrite = 1 AND accessStatus <> 'access_revoked')
    BEGIN
      INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly, updatedAt)
      VALUES (NEW.id, (SELECT profileId FROM sync_v2_active_profile), 'pending', 0, datetime('now'))
      ON CONFLICT(attachmentId) DO UPDATE SET
        profileId = COALESCE(excluded.profileId, attachment_sync_state.profileId),
        updatedAt = datetime('now');
    END;

    INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly, updatedAt)
    SELECT a.id, s.profileId, 'pending', 0, datetime('now')
    FROM attachments a
    JOIN sync_workspace_scopes s
      ON s.profileId = (SELECT profileId FROM sync_v2_active_profile) AND s.workspaceId = a.workspaceId
    WHERE s.canWrite = 1 AND s.accessStatus <> 'access_revoked'
      AND a.path <> '' AND a.path NOT LIKE 'pending-sync:%'
      AND NOT EXISTS (SELECT 1 FROM attachment_sync_state state WHERE state.attachmentId = a.id);
  `);
}

/**
 * v162: 两个附件同步缺口。
 *
 * 1. attachments.uploadSource 决定文件能否被「清理未引用文件」自动删除，以前不进同步载荷，
 *    另一台电脑会把手动上传的文件当成孤儿删掉，再把删除同步回来。
 * 2. 团队空间附件的内容从不上传（见 registerWorkspaceUploads）。
 */
export const syncAttachmentGapsMigration: Migration = {
  version: 162,
  name: "attachment-sync-source-and-workspace-uploads",
  up: (db) => {
    protectSyncedAttachmentsWithoutSource(db);
    // 重装触发器：来源进入 Outbox 载荷，只改来源也会通知其他设备。
    installSyncChangesV2Triggers(db);
    installSyncOutboxCaptureTriggers(db);
    // 放在来源标记之后：新回填的行不能被当成「已经同步过」。
    registerWorkspaceUploads(db);
  },
};
