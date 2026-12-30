import type { Migration } from "./migrations.impl";

// Remote deletes cannot be part of a SQLite transaction. Keep a receipt until the
// exact object is gone. A retry requires another user-confirmed preview.
export const attachmentCleanupMigration: Migration = {
  version: 182,
  name: "attachment-cleanup-retry",
  up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS attachment_cleanup_pending (
      storage TEXT NOT NULL, path TEXT NOT NULL, ownerId TEXT NOT NULL,
      adminOnly INTEGER NOT NULL, identity TEXT NOT NULL,
      PRIMARY KEY(storage, path)
    )`);
  },
};
