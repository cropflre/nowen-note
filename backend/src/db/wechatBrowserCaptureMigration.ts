import type { Migration } from "./migrations.impl.js";

export const wechatBrowserCaptureMigration: Migration = {
  version: 160,
  name: "wechat-browser-capture",
  up(db) {
    db.exec(`
      ALTER TABLE wechat_assistant_items ADD COLUMN browserNoteId TEXT;
      ALTER TABLE wechat_assistant_items ADD COLUMN browserStartedAt INTEGER;
      ALTER TABLE wechat_assistant_items ADD COLUMN accountId TEXT;
      ALTER TABLE wechat_assistant_items ADD COLUMN accountName TEXT;
      ALTER TABLE wechat_assistant_items ADD COLUMN alternateUrlKey TEXT;
      CREATE INDEX wechat_assistant_items_owner_alternate_url ON wechat_assistant_items(userId,alternateUrlKey)
        WHERE alternateUrlKey IS NOT NULL;
    `);
  },
};
