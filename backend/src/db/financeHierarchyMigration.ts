import type Database from "better-sqlite3";
import type { Migration } from "./migrations.impl.js";

/**
 * v158: 财务中心 · 多级分类、记账时分、物品地点与多笔记关联。
 *
 * - finance_categories.parentId：最多三级，同用户、同 kind、防环、深度由服务层校验；
 *   父分类软删除前必须先处理在用子分类，所以这里不建自引用外键。
 * - finance_transactions.occurredTime：可空 HH:mm，occurredOn 保持 YYYY-MM-DD 不变，旧数据只显示日期。
 * - finance_asset_items.location：使用/存放地点，自由文本。
 * - finance_asset_notes：物品 ↔ 笔记多对多；旧 linkedNoteId 迁入（仅迁仍存在的笔记），旧列保留兼容老客户端。
 *
 * 全部幂等：列存在则跳过，建表建索引均 IF NOT EXISTS，迁入用 INSERT OR IGNORE。
 */
export const FINANCE_HIERARCHY_SCHEMA_VERSION = 158;

function addMissingColumns(db: Database.Database, table: string, columns: Array<[string, string]>): void {
  const existing = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((col) => col.name),
  );
  for (const [name, ddl] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  }
}

export const financeHierarchyMigration: Migration = {
  version: FINANCE_HIERARCHY_SCHEMA_VERSION,
  name: "finance-hierarchy-time-location-notes",
  up: (db) => {
    addMissingColumns(db, "finance_categories", [["parentId", "TEXT"]]);
    addMissingColumns(db, "finance_transactions", [["occurredTime", "TEXT"]]);
    addMissingColumns(db, "finance_asset_items", [["location", "TEXT NOT NULL DEFAULT ''"]]);

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_finance_categories_user_parent
        ON finance_categories(userId, kind, parentId, deletedAt, sortOrder);

      CREATE TABLE IF NOT EXISTS finance_asset_notes (
        assetId TEXT NOT NULL,
        noteId TEXT NOT NULL,
        sortOrder INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (assetId, noteId),
        FOREIGN KEY (assetId) REFERENCES finance_asset_items(id) ON DELETE CASCADE,
        FOREIGN KEY (noteId) REFERENCES notes(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_finance_asset_notes_asset
        ON finance_asset_notes(assetId, sortOrder);
      CREATE INDEX IF NOT EXISTS idx_finance_asset_notes_note
        ON finance_asset_notes(noteId);

      INSERT OR IGNORE INTO finance_asset_notes (assetId, noteId, sortOrder)
        SELECT i.id, i.linkedNoteId, 0
        FROM finance_asset_items i
        WHERE i.linkedNoteId IS NOT NULL
          AND i.linkedNoteId <> ''
          AND EXISTS (SELECT 1 FROM notes n WHERE n.id = i.linkedNoteId);
    `);
  },
};
