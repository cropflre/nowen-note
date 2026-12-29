import type { Migration } from "./migrations.impl.js";

/** Account-specific attention preferences, not notification data or sync entities. */
export const workspaceNotificationPreferencesMigration: Migration = {
  version: 181,
  name: "workspace-notification-preferences",
  up: (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS workspace_notification_preferences (
      workspaceId TEXT NOT NULL,
      userId TEXT NOT NULL,
      subscription TEXT NOT NULL DEFAULT 'all' CHECK(subscription IN ('all','direct')),
      mutedUntil TEXT,
      PRIMARY KEY(workspaceId, userId),
      FOREIGN KEY(workspaceId, userId) REFERENCES workspace_members(workspaceId, userId) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_notification_preferences_user ON workspace_notification_preferences(userId);`);
  },
};
