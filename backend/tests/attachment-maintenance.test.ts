import "./setup-db-isolation";
import assert from "node:assert/strict";
import test, { before, afterEach } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Hono } from "hono";
import Database from "better-sqlite3";
import { getDb, getDbPath } from "../src/db/schema";
import dataFile from "../src/routes/data-file";
import attachments, { ensureAttachmentsDir } from "../src/routes/attachments";
import { ensureFileSharesTable } from "../src/services/file-shares";
import { writeAttachmentObject, readAttachmentObject } from "../src/services/attachment-storage";

const app = new Hono().route("/data", dataFile).route("/attachments", attachments);
const db = getDb(),
  dir = ensureAttachmentsDir();
const sql = (query: string, ...values: unknown[]) => db.prepare(query).run(...values);
const filename = () => randomUUID() + ".txt";
const file = (p: string) => path.join(dir, p);
function add(p = filename(), content = "abc", source = "editor", age = "-2 days") {
  const id = randomUUID();
  sql(
    `INSERT INTO attachments(id,userId,noteId,path,size,hash,filename,mimeType,createdAt,uploadSource)
    VALUES(?,'admin','note',?,?,?,'test','text/plain',datetime('now',?),?)`,
    id,
    p,
    content.length,
    createHash("sha256").update(content).digest("hex"),
    age,
    source,
  );
  return id;
}
const exists = (id: string) => !!db.prepare("SELECT 1 FROM attachments WHERE id=?").get(id);
async function call(url: string, body?: object, status = 200, user = "admin") {
  const res = await app.request(url, {
    method: body ? "POST" : "GET",
    headers: { "X-User-Id": user, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = (await res.json()) as any;
  assert.equal(res.status, status, JSON.stringify(data));
  return data;
}
const preview = () => call("/data/cleanup-orphans?dryRun=1&graceHours=0", {});
const execute = (revision: string, status = 200, user = "admin") =>
  call("/data/cleanup-orphans?graceHours=0", { revision }, status, user);

before(() => {
  ensureFileSharesTable();
  for (const user of ["admin", "user"])
    sql("INSERT INTO users(id,username,passwordHash,role) VALUES(?,?,'test',?)", user, user, user);
  sql("INSERT INTO notebooks(id,userId,name) VALUES('book','admin','test')");
  sql("INSERT INTO notes(id,userId,notebookId,title,content) VALUES('note','admin','book','test','')");
});

afterEach(() => {
  sql("DELETE FROM file_shares");
  sql("DELETE FROM attachment_references");
  sql("DELETE FROM attachments");
  sql("UPDATE notes SET content='' WHERE id='note'");
  assert.equal(dir, path.join(path.dirname(getDbPath()), "attachments"));
  for (const name of fs.readdirSync(dir)) if (name.endsWith(".txt")) fs.unlinkSync(file(name));
});

test("DCC-007: recovery jobs and shared paths survive both cleanup routes", async () => {
  const p = filename();
  fs.writeFileSync(file(p), "abc");
  sql(
    "INSERT INTO sync_note_deletion_cleanup VALUES('job','gone',?)",
    JSON.stringify([{ id: randomUUID(), path: p }]),
  );
  const a = await preview();
  assert.equal(a.totalRemovedItems, 0);
  await execute(a.revision);
  const duplicate = add(p);
  const url = "/attachments/_orphans/clean";
  const b = await call(url, { dryRun: true, graceHours: 0 });
  await call(url, { dryRun: false, graceHours: 0, revision: b.revision });
  assert.equal(fs.readFileSync(file(p), "utf8"), "abc");
  sql("DELETE FROM sync_note_deletion_cleanup");
  sql("DELETE FROM attachments WHERE id=?", duplicate);
  fs.unlinkSync(file(p));
});

test("DCC-006 / DCC-007: cleanup requires the exact approved files and scope, even for equal byte counts", async () => {
  const p = filename(),
    q = filename();
  fs.writeFileSync(file(p), "abc");
  const a = await preview();
  assert.ok(a.revision);
  assert.equal(a.totalRemovedItems, 1);
  await call("/data/cleanup-orphans", {}, 409);
  await call("/attachments/_orphans/clean", { dryRun: false }, 409);
  await execute(a.revision, 409, "user");
  await call("/data/cleanup-orphans", { revision: a.revision }, 409);
  fs.renameSync(file(p), file(q));
  await execute(a.revision, 409);
  const b = await preview();
  fs.unlinkSync(file(q));
  fs.writeFileSync(file(q), "xyz");
  await execute(b.revision, 409);
  assert.equal(fs.readFileSync(file(q), "utf8"), "xyz");
  const c = await preview();
  assert.equal(c.totalRemovedItems, 1);
  const id = add(q, "xyz");
  sql("INSERT INTO attachment_references(attachmentId,noteId) VALUES(?,'note')", id);
  await execute(c.revision, 409);
  assert.ok(exists(id) && fs.existsSync(file(q)));
});

test("DCC-007: scan, health and preview agree on shares, registered references, UTC grace and deduplication", async () => {
  const p = filename();
  fs.writeFileSync(file(p), "abc");
  const s = add(p),
    orphan = add(p);
  const indexed = add(p);
  sql("INSERT INTO attachment_references(attachmentId,noteId) VALUES(?,'note')", indexed);
  sql("INSERT INTO file_shares(id,token,attachmentId,noteId,ownerId) VALUES('share','share',?,'note','admin')", s);
  const prev = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    const young = add(p, "abc", "editor", "-20 hours");
    const scan = await call("/attachments/_orphans/scan");
    const health = await call("/attachments/_health/report");
    const plan = await call("/data/cleanup-orphans?dryRun=1", {});
    for (const items of [scan, health.orphans]) {
      assert.deepEqual(
        items.contentOrphans.map((x: any) => x.id),
        [orphan],
      );
      assert.equal(items.reclaimableBytes, 0);
    }
    assert.equal(plan.totalFreedBytes, 0);
    assert.equal(plan.totalRemovedItems, 1);
    await call("/data/cleanup-orphans", { revision: plan.revision });
    assert.ok(!exists(orphan) && exists(s) && exists(young) && fs.existsSync(file(p)));
    sql("UPDATE attachments SET uploadSource='file_manager' WHERE id=?", young);
  } finally {
    if (prev) process.env.TZ = prev;
    else delete process.env.TZ;
  }
});

test("DCC-007: scan and unlink failures are explicit, never discard the last recovery record", async (t) => {
  const p = filename();
  fs.writeFileSync(file(p), "abc");
  const id = add(p);
  const read = fs.readdirSync;
  const spy = t.mock.method(fs, "readdirSync", (...args: any[]) => {
    if (args[0] === dir) throw new Error("fixture cannot read");
    return Reflect.apply(read, fs, args);
  });
  await call("/data/cleanup-orphans?dryRun=1", {}, 503);
  await call("/attachments/_orphans/scan", undefined, 503);
  await call("/attachments/_health/report", undefined, 503);
  spy.mock.restore();
  const a = await preview();
  const unlink = fs.unlinkSync;
  const denied = t.mock.method(fs, "unlinkSync", (target: fs.PathLike) => {
    if (target === file(p)) throw new Error("fixture cannot delete");
    unlink(target);
  });
  await execute(a.revision, 503);
  assert.ok(exists(id) && fs.existsSync(file(p)));
  denied.mock.restore();
  const done = await execute((await preview()).revision);
  assert.equal(done.totalFreedBytes, 3);
  assert.ok(!exists(id) && !fs.existsSync(file(p)));
});

test("health distinguishes missing, truncated, same-size corruption and pending downloads", async () => {
  const p = filename(),
    id = add(p, "abc", "file_manager");
  const pending = add("pending-sync:" + randomUUID());
  const report = () => call("/attachments/_health/report");
  const first = await report();
  assert.ok(first.missingPhysicalFiles.some((x: any) => x.id === id));
  assert.ok(first.pendingAttachments.some((x: any) => x.id === pending));
  for (const text of ["", "xyz"]) {
    fs.writeFileSync(file(p), text);
    const h = await report();
    assert.equal(h.ok, false);
    assert.ok(h.corruptFiles.some((x: any) => x.id === id));
  }
  fs.writeFileSync(file(p), "abc");
  sql("DELETE FROM attachments WHERE id=?", pending);
  assert.equal((await report()).ok, true);
});

test("VACUUM reports real file sizes, busy checkpoints and denies non-admin", async () => {
  await call("/data/vacuum", {}, 403, "user");
  db.exec(
    "CREATE TABLE reclaim_fixture(b BLOB); INSERT INTO reclaim_fixture VALUES(zeroblob(4194304)); DELETE FROM reclaim_fixture",
  );
  db.pragma("wal_checkpoint(TRUNCATE)");
  const stats = await call("/data/vacuum", {});
  assert.ok(stats.freed > 0 && stats.freed === stats.before.total - stats.after.total);
  const reader = new Database(getDbPath(), { readonly: true });
  const timeout = db.pragma("busy_timeout", { simple: true });
  try {
    reader.exec("BEGIN");
    reader.prepare("SELECT * FROM reclaim_fixture").all();
    db.pragma("busy_timeout=30");
    db.exec("INSERT INTO reclaim_fixture VALUES(zeroblob(4096))");
    const busy = await call("/data/vacuum", {}, 409);
    assert.equal(busy.code, "VACUUM_BUSY");
  } finally {
    reader.close();
    db.pragma("busy_timeout=" + timeout);
  }
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
});

test("DCC-007: S3 health reads the actual object, failed deletes can be retried and replacement is protected", async () => {
  const objects = new Map<string, Buffer>();
  let deny = false,
    unavailable = false;
  const server = createServer(async (req, res) => {
    const key = req.url!.split("?")[0];
    if (unavailable) {
      res.writeHead(503).end();
      return;
    }
    if (req.method === "PUT") {
      const parts = [];
      for await (const b of req) parts.push(b);
      objects.set(key, Buffer.concat(parts));
      res.end();
      return;
    }
    const obj = objects.get(key);
    if (!obj) {
      res.writeHead(404).end();
      return;
    }
    const etag = '"' + createHash("sha256").update(obj).digest("hex") + '"';
    if (req.method === "DELETE") {
      if (deny) {
        res.writeHead(403).end();
        return;
      }
      if (req.headers["if-match"] !== etag) {
        res.writeHead(412).end();
        return;
      }
      objects.delete(key);
      res.writeHead(204).end();
      return;
    }
    res.setHeader("etag", etag);
    res.setHeader("content-length", obj.length);
    res.end(obj);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const config = {
    ATTACHMENT_STORAGE: "s3",
    S3_ENDPOINT: "http://127.0.0.1:" + address.port,
    S3_BUCKET: "fixture",
    S3_ACCESS_KEY_ID: "fixture",
    S3_SECRET_ACCESS_KEY: "fixture",
    S3_PREFIX: "",
  };
  const previous = { ...process.env };
  Object.assign(process.env, config);
  try {
    const p = filename(),
      id = add(p);
    await writeAttachmentObject(p, Buffer.from("abc"));
    const health = await call("/attachments/_health/report");
    assert.ok(!health.missingPhysicalFiles.some((x: any) => x.id === id));
    unavailable = true;
    await call("/attachments/_health/report", undefined, 503);
    unavailable = false;
    const a = await preview();
    await writeAttachmentObject(p, Buffer.from("xyz"));
    await execute(a.revision, 409);
    assert.ok(exists(id));
    await writeAttachmentObject(p, Buffer.from("abc"));
    deny = true;
    await execute((await preview()).revision, 503);
    assert.equal((await readAttachmentObject(p))?.toString(), "abc");
    deny = false;
    const retry = await preview();
    assert.equal(retry.totalFreedBytes, 3);
    await writeAttachmentObject(p, Buffer.from("xyz"));
    await execute(retry.revision, 409);
    assert.equal((await preview()).totalRemovedItems, 0);
    assert.equal((await readAttachmentObject(p))?.toString(), "xyz");
    await writeAttachmentObject(p, Buffer.from("abc"));
    assert.equal((await execute(retry.revision)).totalFreedBytes, 3);
    assert.equal(await readAttachmentObject(p), null);
    assert.ok(!exists(id));
  } finally {
    for (const key of Object.keys(config)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    server.close();
  }
});

test("DCC-007: a failed transaction commit preserves both metadata and file bytes", async () => {
  const p = filename(),
    id = add(p);
  fs.writeFileSync(file(p), "abc");
  db.exec(`CREATE TABLE fixture_deferred(id TEXT REFERENCES attachments(id) DEFERRABLE INITIALLY DEFERRED)`);
  try {
    sql("INSERT INTO fixture_deferred VALUES(?)", id);
    await execute((await preview()).revision, 503);
    assert.ok(exists(id));
    assert.equal(fs.readFileSync(file(p), "utf8"), "abc");
  } finally {
    db.exec("DROP TABLE fixture_deferred");
  }
});

test("DCC-007: unregistered file referenced by a note, a pending binary and symlinks are never disk orphans", async () => {
  const p = filename(),
    q = add("pending-sync:" + filename()) + ".txt",
    link = filename();
  fs.writeFileSync(file(p), "abc");
  fs.writeFileSync(file(q), "abc");
  fs.symlinkSync(file(p), file(link));
  sql("UPDATE notes SET content=? WHERE id='note'", "/api/attachments/" + p.split(".")[0]);

  const a = await preview();
  await execute(a.revision);
  for (const item of [p, q, link]) assert.equal(fs.readFileSync(file(item), "utf8"), "abc");
});

test("DCC-006: non-admin cannot access global reports, disk files or another account's attachments", async () => {
  const p = filename();
  fs.writeFileSync(file(p), "abc");
  const id = add();
  await call("/attachments/_health/report", undefined, 403, "user");
  await call("/attachments/_orphans/scan", undefined, 403, "user");
  await call("/attachments/_orphans/clean", { dryRun: true }, 403, "user");
  await call("/data/cleanup-orphans", {}, 401, "");
  const plan = await call("/data/cleanup-orphans?dryRun=1&graceHours=0", {}, 200, "user");
  assert.equal(plan.totalRemovedItems, 0);
  assert.equal(plan.diskScanSkipped, true);
  await execute(plan.revision, 200, "user");
  assert.ok(exists(id) && fs.existsSync(file(p)));
});

test("DCC-007: approval cannot be replayed or race a new share", async () => {
  const p = filename(),
    id = add(p);
  fs.writeFileSync(file(p), "abc");
  const a = await preview();
  sql(
    "INSERT INTO file_shares(id,token,attachmentId,noteId,ownerId) VALUES('share','share',?,'note','admin')",
    id,
  );
  await execute(a.revision, 409);
  assert.equal(fs.readFileSync(file(p), "utf8"), "abc");
  sql("DELETE FROM file_shares");
  const b = await preview();
  const send = () =>
    app.request("/data/cleanup-orphans?graceHours=0", {
      method: "POST",
      headers: { "X-User-Id": "admin", "Content-Type": "application/json" },
      body: JSON.stringify({ revision: b.revision }),
    });
  const responses = await Promise.all([send(), send()]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.ok(!exists(id) && !fs.existsSync(file(p)));
});

test("DCC-007: a synced flag without confirmation of the remote binary does not authorize cleanup", async () => {
  const p = filename(),
    id = add(p);
  fs.writeFileSync(file(p), "abc");
  sql("UPDATE attachment_sync_state SET status='synced',remoteOnly=0,remoteConfirmed=0 WHERE attachmentId=?", id);
  const a = await preview();
  assert.equal(a.totalRemovedItems, 0);
  await execute(a.revision);
  assert.ok(exists(id));
  assert.equal(fs.readFileSync(file(p), "utf8"), "abc");
  sql("UPDATE attachment_sync_state SET remoteConfirmed=1 WHERE attachmentId=?", id);
  assert.equal((await preview()).totalRemovedItems, 1);
});

test("DCC-007: a same-path overwrite on a coarse timestamp filesystem invalidates cleanup", async (t) => {
  const p = filename(),
    id = add(p);
  fs.writeFileSync(file(p), "abc");
  const lstat = fs.lstatSync;
  const unchanged = lstat(file(p));
  t.mock.method(fs, "lstatSync", (...args: any[]) =>
    args[0] === file(p) ? unchanged : Reflect.apply(lstat, fs, args),
  );
  const a = await preview();
  assert.equal(a.totalRemovedItems, 1);
  fs.writeFileSync(file(p), "xyz");
  await execute(a.revision, 409);
  assert.ok(exists(id));
  assert.equal(fs.readFileSync(file(p), "utf8"), "xyz");
});
