import { DurableObject } from "cloudflare:workers";
import { DoDatabase } from "../../backend/src/cloudflare/doSqlite";
import { drainSearchProjection } from "../../backend/src/cloudflare/searchProjection";
import { attachRuntimeDatabase, getDb, getDbSchemaVersion, getCodeSchemaVersion } from "../../backend/src/db/schema";

// 用真实 schema.ts / 迁移 / 搜索投影驱动 DO，仅用合成数据。
export class MigrateFixture extends DurableObject {
  private ready = false;

  private ensure() {
    if (this.ready) return;
    attachRuntimeDatabase(new DoDatabase(this.ctx.storage as any, { afterWrite: db => drainSearchProjection(db as any) }) as any);
    this.ready = true;
  }

  migrate() {
    this.ensure();
    return JSON.stringify({ version: getDbSchemaVersion(), target: getCodeSchemaVersion() });
  }

  seed() {
    this.ensure();
    const db = getDb();
    db.transaction(() => {
      db.prepare("INSERT INTO users(id, username, passwordHash) VALUES ('u1','u1','x')").run();
      db.prepare("INSERT INTO notebooks(id, userId, name) VALUES ('b1','u1','nb')").run();
    })();
    return true;
  }

  addNote(id: string, title: string, body: string, fail = false) {
    this.ensure();
    const db = getDb();
    try {
      db.transaction(() => {
        db.prepare(
          "INSERT INTO notes(id, userId, notebookId, title, content, contentText, contentFormat) VALUES (?, 'u1', 'b1', ?, ?, ?, 'markdown')",
        ).run(id, title, body, body);
        if (fail) throw new Error("boom");
      })();
      return "ok";
    } catch (e: any) { return e.message; }
  }

  updateTitle(id: string, title: string) {
    this.ensure();
    getDb().prepare("UPDATE notes SET title = ? WHERE id = ?").run(title, id);
    return true;
  }

  deleteNote(id: string) {
    this.ensure();
    getDb().prepare("DELETE FROM notes WHERE id = ?").run(id);
    return true;
  }

  search(q: string) {
    this.ensure();
    return JSON.stringify(getDb().prepare(
      "SELECT n.id FROM notes_search_fts f JOIN notes n ON n.rowid = f.rowid WHERE notes_search_fts MATCH ? ORDER BY n.id",
    ).all(q).map((r: any) => r.id));
  }

  counts() {
    this.ensure();
    return JSON.stringify(getDb().prepare(
      `SELECT (SELECT COUNT(*) FROM notes) AS notes,
              (SELECT COUNT(*) FROM sync_changes_v2 WHERE entityType='note') AS changes,
              (SELECT COUNT(*) FROM notes_search_pending) AS pending`,
    ).get());
  }
}
export default { fetch: () => new Response(null, { status: 404 }) };
