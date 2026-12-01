import { DurableObject } from "cloudflare:workers";

// 只由本地 Miniflare 测试经绑定调用，数据均为合成样本。
export class StorageFixture extends DurableObject {
  initialize(serialized) {
    const objects = JSON.parse(serialized);
    return this.ctx.storage.transactionSync(() => {
      for (const object of objects) {
        try {
          this.ctx.storage.sql.exec(object.sql).toArray();
        } catch (error) {
          throw new Error(`无法创建数据库对象 ${object.name}：${error.message}`);
        }
      }
      return objects.length;
    });
  }

  seed() {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      sql.exec("INSERT INTO sync_v2_suppression(id, suppressed) VALUES (1, 0)");
      sql.exec("INSERT INTO users(id, username, passwordHash) VALUES (?, ?, ?)", "fixture-user", "fixture-user", "fixture-only");
      sql.exec("INSERT INTO notebooks(id, userId, name) VALUES (?, ?, ?)", "fixture-book", "fixture-user", "合成测试目录");
    });
    return this.counts();
  }

  noteWriteError() {
    const { sql } = this.ctx.storage;
    try {
      this.ctx.storage.transactionSync(() => {
        sql.exec("UPDATE notebooks SET name = ? WHERE id = ?", "应回滚", "fixture-book");
        sql.exec(
          "INSERT INTO notes(id, userId, notebookId, title, content, contentFormat) VALUES (?, ?, ?, ?, ?, ?)",
          "fixture-note", "fixture-user", "fixture-book", "合成测试笔记", "测试正文", "markdown",
        );
      });
      return "";
    } catch (error) {
      return error.message;
    }
  }

  useApplicationSearchProjection() {
    this.ctx.storage.sql.exec(`
      DROP TRIGGER notes_search_ai;
      DROP TRIGGER notes_search_au;
      DROP TRIGGER notes_search_ad;
    `);
    return true;
  }

  insertWithSearchProjection(serialized) {
    const { title, body, searchableTitle, searchableBody } = JSON.parse(serialized);
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      const note = sql.exec(`
        INSERT INTO notes(id, userId, notebookId, title, content, contentText, contentFormat)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING rowid
      `, "fixture-note", "fixture-user", "fixture-book", title, body, body, "markdown").one();
      sql.exec("INSERT INTO notes_search_fts(rowid, title, contentText) VALUES (?, ?, ?)", note.rowid, searchableTitle, searchableBody);
    });
    return true;
  }

  findProjectedNote(query) {
    return this.ctx.storage.sql.exec(`
      SELECT n.title FROM notes_search_fts
      JOIN notes n ON n.rowid = notes_search_fts.rowid
      WHERE notes_search_fts MATCH ? AND n.userId = ?
    `, query, "fixture-user").one().title;
  }

  counts() {
    return JSON.stringify(this.ctx.storage.sql.exec(`
      SELECT (SELECT COUNT(*) FROM users) AS users,
             (SELECT COUNT(*) FROM notebooks) AS notebooks,
             (SELECT COUNT(*) FROM notes) AS notes,
             (SELECT COUNT(*) FROM sync_changes_v2 WHERE entityType = 'note') AS changes
    `).one());
  }

  readNotebook() {
    return this.ctx.storage.sql.exec("SELECT name FROM notebooks WHERE id = ?", "fixture-book").one().name;
  }

  hasNotebooksTable() {
    return this.ctx.storage.sql.exec(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'notebooks'",
    ).toArray().length === 1;
  }
}

export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};
