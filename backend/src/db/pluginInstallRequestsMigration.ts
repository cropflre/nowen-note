import type { Migration } from "./migrations.impl.js";

/** 普通成员的插件安装申请。安装本身仍走管理员的授权流程，这里只记录申请和结果。 */
export const pluginInstallRequestsMigration: Migration = {
  version: 167,
  name: "plugin-install-requests",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS plugin_install_requests (
        id TEXT PRIMARY KEY,
        pluginId TEXT NOT NULL,
        pluginName TEXT NOT NULL,
        requestedBy TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
        decidedBy TEXT REFERENCES users(id) ON DELETE SET NULL,
        decidedAt TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_install_requests_pending
        ON plugin_install_requests(pluginId, requestedBy) WHERE status = 'pending';
      CREATE INDEX IF NOT EXISTS idx_plugin_install_requests_user
        ON plugin_install_requests(requestedBy, createdAt DESC);
    `);
  },
};
