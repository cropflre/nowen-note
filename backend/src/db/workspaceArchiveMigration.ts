import type { Migration } from "./migrations.impl.js";

/** Archive is an organizational marker, not an access/sync grant. */
export const workspaceArchiveMigration: Migration = {
  version: 178,
  name: "workspace-archive-marker",
  up: (db) => {
    const exists = (db.prepare("PRAGMA table_info(workspaces)").all() as Array<{ name: string }>).some(c => c.name === "archivedAt");
    if (!exists) db.exec("ALTER TABLE workspaces ADD COLUMN archivedAt TEXT");
  },
};
