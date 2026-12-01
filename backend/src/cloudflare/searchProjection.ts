import { normalizeSearchText } from "../lib/searchQuery";

interface ProjectionDb {
  prepare(sql: string): {
    all(...params: unknown[]): Array<Record<string, unknown>>;
    run(...params: unknown[]): unknown;
  };
}

let draining = false;

/**
 * 把触发器写入 notes_search_pending 的变更，用 JS 规范化后写入 FTS。
 * 由 DoDatabase 在每次写 notes 之后调用，与该写入处于同一个同步事务。
 */
export function drainSearchProjection(db: ProjectionDb): void {
  if (draining) return;
  draining = true;
  try {
    let rows: Array<Record<string, unknown>>;
    try {
      rows = db.prepare("SELECT seq, op, noteRowid, title, contentText FROM notes_search_pending ORDER BY seq").all();
    } catch (error) {
      if (String((error as Error).message).includes("no such table")) return; // 触发器尚未创建
      throw error;
    }
    if (rows.length === 0) return;
    const insert = db.prepare("INSERT INTO notes_search_fts(rowid, title, contentText) VALUES (?, ?, ?)");
    const remove = db.prepare(
      "INSERT INTO notes_search_fts(notes_search_fts, rowid, title, contentText) VALUES ('delete', ?, ?, ?)",
    );
    for (const row of rows) {
      const title = normalizeSearchText(String(row.title ?? ""));
      const body = normalizeSearchText(String(row.contentText ?? ""));
      if (row.op === "delete") remove.run(row.noteRowid, title, body);
      else insert.run(row.noteRowid, title, body);
    }
    db.prepare("DELETE FROM notes_search_pending WHERE seq <= ?").run(rows[rows.length - 1].seq);
  } finally {
    draining = false;
  }
}
