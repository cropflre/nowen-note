import type { Migration } from "./migrations.impl.js";

/**
 * 绑定快照会话记住最近一页的请求游标：外网断流把某一页的响应弄丢时，
 * 客户端可以原样重拉这一页，而不是从第一页重新下载整个知识库。
 */
export const syncV2SnapshotRepeatPageMigration: Migration = {
  version: 154,
  name: "sync-v2-snapshot-repeat-page",
  up: (db) => {
    db.exec("ALTER TABLE sync_v2_snapshot_sessions ADD COLUMN previousCursor TEXT;");
  },
};
