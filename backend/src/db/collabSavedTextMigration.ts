import type { Migration } from "./migrations.impl.js";

/**
 * 协同快照记下房间最后一次写进 notes 的正文（只存指纹）。
 * 重新打开时据此分得清：是房间里有字没来得及写回，还是别处改过 notes。
 */
export const collabSavedTextMigration: Migration = {
  version: 171,
  name: "collab-saved-text",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(note_ysnapshots)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "savedHash")) {
      db.exec("ALTER TABLE note_ysnapshots ADD COLUMN savedHash TEXT");
    }
  },
};
