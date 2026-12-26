import type { Migration } from "./migrations.impl.js";

/**
 * 用户的数据库从不运行 ANALYZE，查询规划器只能把任何"等于"条件都当成剩十来行。
 *
 * - isTrashed、isDeleted 这类几乎每行都相同的列一旦有索引，就常被选来代替真正能筛选的索引，
 *   找一个下级目录也要把全部目录翻一遍。因此只给少数行建部分索引，或不建；
 * - 永久删除时要按外键找从属的行，外键列没有索引就会每删一行整表扫描一次。
 *
 * 以后给取值很少的列建索引前，先在没有统计信息的库上核对执行计划（tests/query-plan-without-statistics.test.ts）。
 */
export const queryIndexMigration: Migration = {
  version: 174,
  name: "query-indexes-without-statistics",
  up(db) {
    db.exec(`
      DROP INDEX IF EXISTS idx_notes_trashed;
      CREATE INDEX IF NOT EXISTS idx_notes_in_trash ON notes(workspaceId, userId) WHERE isTrashed = 1;
      DROP INDEX IF EXISTS idx_notebooks_isDeleted;
      -- 首次同步按编号翻页专用。索引表达式而不是 workspaceId 本身，免得别的语句误选它。
      CREATE INDEX IF NOT EXISTS idx_notes_snapshot ON notes(COALESCE(workspaceId, 'personal'), id, userId);
      CREATE INDEX IF NOT EXISTS idx_attachments_note ON attachments(noteId);
      CREATE INDEX IF NOT EXISTS idx_knowledge_tree_parent ON knowledge_tree_nodes(parentId);
      CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(targetNoteId);
      CREATE INDEX IF NOT EXISTS idx_tasks_note ON tasks(noteId);
    `);
  },
};
