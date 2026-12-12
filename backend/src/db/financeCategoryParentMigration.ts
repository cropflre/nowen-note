import type { Migration } from "./migrations.impl.js";

export const financeCategoryParentMigration: Migration = {
  version: 161,
  name: "finance-category-parent",
  up(db) {
    db.exec(`
      ALTER TABLE finance_categories ADD COLUMN parentId TEXT REFERENCES finance_categories(id);
      CREATE INDEX idx_finance_categories_parent ON finance_categories(userId, parentId, deletedAt);
    `);
  },
};
