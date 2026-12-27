import type { Migration } from "./migrations.impl.js";

/**
 * 1.6.2–1.6.6 的同步不认识演示文稿和日记，会把它们记成普通笔记：演示文稿打开是一屏 JSON，
 * 日记从日记列表里消失。正文格式和日记日期都还在，按它们改回来。
 */
export const syncedNoteTypeRepairMigration: Migration = {
  version: 170,
  name: "synced-note-type-repair",
  up(db) {
    // 每台设备各自修正：不涨版本号，也不当成一次修改同步出去。
    const suppress = db.prepare("UPDATE sync_v2_suppression SET suppressed = ? WHERE id = 1");
    suppress.run(1);
    db.prepare("UPDATE notes SET note_type = 'ppt' WHERE contentFormat = 'ppt-json' AND note_type = 'normal'").run();
    // 类型丢失后用户可能又打开过那天的日记，日期已被新的一篇占用时不动旧的。
    // 先用已有的 (userId, note_type, journal_date) 覆盖索引找行号，
    // 避免 UPDATE 为几篇日记再次遍历含长正文的整张表。
    db.prepare(`
      UPDATE notes SET note_type = 'journal'
      WHERE rowid IN (
        SELECT rowid FROM notes
        WHERE note_type = 'normal' AND journal_date IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM notes other
          WHERE other.userId = notes.userId AND other.note_type = 'journal' AND other.journal_date = notes.journal_date
        )
      )
    `).run();
    suppress.run(0);
  },
};
