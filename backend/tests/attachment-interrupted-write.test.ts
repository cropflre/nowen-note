import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const OWNER = "interrupted-write-owner";
const original = Buffer.alloc(64 * 1024, 7);
const sha256 = (bytes: Buffer) => crypto.createHash("sha256").update(bytes).digest("hex");
const blobUrl = (id: string) => `/api/sync/v2/blob/${id}?scopeKey=personal`;
let app: Hono;
let schema: typeof import("../src/db/schema");
let storage: typeof import("../src/services/attachment-storage");

test.before(async () => {
  schema = await import("../src/db/schema");
  storage = await import("../src/services/attachment-storage");
  storage.ensureAttachmentsDir();
  const db = schema.getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(OWNER, OWNER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('interrupted-book', ?, 'book')").run(OWNER);
  db.prepare("INSERT INTO notes (id, userId, notebookId, title, content) VALUES ('interrupted-note', ?, 'interrupted-book', 'note', '{}')").run(OWNER);
  app = new Hono();
  app.use("*", async (c, next) => { c.req.raw.headers.set("X-User-Id", OWNER); await next(); });
  app.route("/api/sync/v2/blob", (await import("../src/routes/sync-v2-blob")).default);
});
test.after(() => schema?.closeDb());

function addAttachment(size = original.length, hash: string | null = sha256(original)): { id: string; file: string } {
  const id = crypto.randomUUID(), relative = `2026/12/${id}.bin`;
  schema.getDb().prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, hash)
    VALUES (?, 'interrupted-note', ?, 'file.bin', 'application/octet-stream', ?, ?, ?)`).run(id, OWNER, size, relative, hash);
  return { id, file: storage.getLocalAttachmentPath(relative) };
}
const probe = async (id: string) => (await app.request(blobUrl(id), { method: "HEAD" })).status;
const put = (id: string, body: Buffer) => app.request(blobUrl(id), { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array(body) });

test("DCC-007: 重写附件时磁盘写满，原来完好的文件保持不变，也不留下半截文件", async (t) => {
  const { id, file } = addAttachment();
  assert.equal((await put(id, original)).status, 200);

  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", ((target: string, data: Buffer, options?: fs.WriteFileOptions) => {
    write(target, data.subarray(0, data.length / 2), options);
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  }) as typeof fs.writeFileSync);
  assert.equal((await put(id, original)).status, 500);
  t.mock.restoreAll();

  assert.deepEqual(fs.readFileSync(file), original);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith(id)), [path.basename(file)]);
  assert.equal(await probe(id), 200);
});

test("DCC-003: 服务器上只有半截文件时探测回答没有收到，重传后修复", async () => {
  const { id, file } = addAttachment();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, original.subarray(0, 1000));
  assert.equal(await probe(id), 404);
  assert.equal((await put(id, original)).status, 200);
  assert.equal(await probe(id), 200);
  assert.deepEqual(fs.readFileSync(file), original);
});

test("DCC-003: 旧记录的大小不准但内容正确时，探测仍回答已收到，不引起重传", async () => {
  const wrongSize = addAttachment(1), noHash = addAttachment(1, null);
  for (const { file } of [wrongSize, noHash]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, original);
  }
  assert.equal(await probe(wrongSize.id), 200);
  assert.equal(await probe(noHash.id), 200);
});
