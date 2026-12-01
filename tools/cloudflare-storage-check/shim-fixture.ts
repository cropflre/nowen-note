import { DurableObject } from "cloudflare:workers";
import { DoDatabase } from "../../backend/src/cloudflare/doSqlite";

// 只由本地 Miniflare 测试调用，用于验证 better-sqlite3 垫片语义。
export class ShimFixture extends DurableObject {
  private db = new DoDatabase(this.ctx.storage as any);

  run(script: string) {
    const out: Record<string, unknown> = {};
    const db = this.db;
    db.exec("CREATE TABLE IF NOT EXISTS t(id INTEGER PRIMARY KEY, v TEXT UNIQUE)");
    const ins = db.prepare("INSERT INTO t(v) VALUES (?)");
    const r = ins.run("a");
    out.run = { changes: r.changes, rowid: Number(r.lastInsertRowid) };
    db.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY, content TEXT); CREATE TABLE projection(id INTEGER PRIMARY KEY)");
    const projected = new DoDatabase(this.ctx.storage as any, {
      afterWrite: adapter => adapter.exec("INSERT INTO projection VALUES (100), (101)"),
    });
    const noteWrite = projected.prepare("INSERT INTO notes(content) VALUES (?)").run("browser edit");
    out.afterWrite = {
      changes: noteWrite.changes,
      rowid: Number(noteWrite.lastInsertRowid),
      indexed: db.prepare("SELECT count(*) AS n FROM projection").get(),
    };
    out.get = db.prepare("SELECT v FROM t WHERE id = ?").get(1);
    out.getMissing = db.prepare("SELECT v FROM t WHERE id = ?").get(99) ?? null;
    out.all = db.prepare("SELECT v FROM t").all();
    out.iterate = [...db.prepare("SELECT v FROM t").iterate()];
    out.bool = db.prepare("SELECT ? AS b").get(true);
    out.pragmaFk = db.pragma("foreign_keys", { simple: true });
    out.pragmaNoop = db.pragma("journal_mode = WAL");

    const add = db.transaction((v: string) => { ins.run(v); return db.inTransaction; });
    out.txnInside = add("b");
    out.txnAfter = db.inTransaction;
    try {
      db.transaction(() => { ins.run("c"); ins.run("a"); })();
    } catch (e: any) { out.rollbackError = String(e.message).includes("UNIQUE"); }
    out.afterRollback = db.prepare("SELECT COUNT(*) AS n FROM t").get();
    // 嵌套事务：内层失败只回滚内层，外层继续提交。
    db.transaction(() => {
      ins.run("d");
      try { db.transaction(() => { ins.run("e"); throw new Error("x"); })(); } catch {}
    })();
    out.nested = db.prepare("SELECT v FROM t ORDER BY id").all().map((x: any) => x.v);
    out.immediate = db.transaction(() => 1).immediate();
    for (const bad of ["BEGIN", "COMMIT", "SAVEPOINT x"]) {
      try { db.exec(bad); out[bad] = "no-error"; } catch (e: any) { out[bad] = "rejected"; }
    }
    try { db.function(); } catch { out.fn = "rejected"; }
    return JSON.stringify(out);
  }
}
export default { fetch: () => new Response(null, { status: 404 }) };
