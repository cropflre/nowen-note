import type { Migration } from "./migrations.impl.js";

/** Only operations observed from this version onward are recorded. No synthetic backfill. */
export const workspaceAuditMigration: Migration = {
  version: 180,
  name: "workspace-operation-audit",
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workspace_operation_audit (
        id TEXT PRIMARY KEY,
        workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        action TEXT NOT NULL CHECK(action IN (
          'member_added','member_joined','member_removed','member_left',
          'member_role_changed','owner_transferred','group_created','group_updated',
          'group_deleted','group_member_added','group_member_removed'
        )),
        actorId TEXT NOT NULL,
        targetUserId TEXT,
        groupId TEXT,
        groupName TEXT,
        beforeRole TEXT,
        afterRole TEXT,
        createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_operation_audit_time
        ON workspace_operation_audit(workspaceId, createdAt DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_workspace_operation_audit_actor
        ON workspace_operation_audit(workspaceId, actorId, createdAt DESC);
    `);
  },
};
