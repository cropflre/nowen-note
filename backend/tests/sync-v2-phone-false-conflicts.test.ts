/**
 * 手机端真实的本机仓库和 MobileSyncEngine 对着真实的同步接口：
 * 服务器上的内容其实就是本机这份（或本机修改的起点）时，不能记成冲突，也不能因此停下上传。
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { diskAttachmentStore, openSyncClient, type Client } from "./sync-v2-native-client";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-phone-conflicts-"));
process.env.DB_PATH = path.join(root, "server", "nowen-note.db");
process.env.ELECTRON_USER_DATA = path.join(root, "server");
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";
fs.mkdirSync(path.join(root, "server"));
Object.assign(globalThis, { window: new EventTarget() });

const user = "phone-owner", clients: Client[] = [];
let schema: typeof import("../src/db/schema"), server: ReturnType<typeof serve>, url = "";
/** 让文件上传失败；在交出下一页全量内容之前先做一件事。 */
let refuseUploads = false, beforeSnapshot: (() => Promise<unknown>) | null = null;

before(async () => {
  schema = await import("../src/db/schema");
  schema.getDb().prepare("INSERT INTO users(id,username,passwordHash) VALUES (?,?,'fixture')").run(user, user);
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.req.raw.headers.set("X-User-Id", c.req.header("Authorization")?.replace("Bearer ", "") || "");
    if (refuseUploads && c.req.method === "PUT" && c.req.path.startsWith("/api/sync/v2/blob/")) return c.body(null, 503);
    if (beforeSnapshot && c.req.path.endsWith("/snapshot")) { const work = beforeSnapshot; beforeSnapshot = null; await work(); }
    await next();
  });
  app.route("/api/sync/v2/blob", (await import("../src/routes/sync-v2-blob")).default);
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);
  server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  for (const { db } of clients) await db.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  schema.closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});
beforeEach(() => { refuseUploads = false; beforeSnapshot = null; });

async function phone() {
  const name = `phone-${randomUUID()}`, client = await openSyncClient(root, url, user, name, diskAttachmentStore(root, name));
  clients.push(client);
  return client;
}
/** 一篇带文件的笔记，还没同步。 */
async function noteWithFile(client: Client) {
  const id = randomUUID(), file = randomUUID(), bytes = randomBytes(2048);
  await client.repository.createPersonalTreeNote({ id, title: "带图", content: `![图](/api/attachments/${file})`, contentFormat: "markdown" }, null);
  await client.repository.attachments.save({ id: file, noteId: id, filename: "图.png", mimeType: "image/png", blob: new Blob([bytes]) });
  return { id, file, hash: createHash("sha256").update(bytes).digest("hex") };
}
/** 1.6.6 及更早版本第一次登录时，给同一个文件又排了一次队，而且排在所属笔记前面。 */
const queueAgain = (client: Client, file: string, status = "pending", error: string | null = null) => client.db.run(
  `INSERT INTO sync_outbox (id,mutationId,profileId,deviceId,scopeKey,entityType,entityId,operation,payload,status,lastError,createdAt)
   SELECT ?,?,p.profileId,p.deviceId,'personal','attachment',a.id,'upsert',
     json_object('id',a.id,'scopeKey',a.scopeKey,'workspaceId',a.workspaceId,'noteId',a.noteId,'userId',a.userId,'filename',a.filename,
       'mimeType',a.mimeType,'size',a.size,'hash',a.hash,'createdAt',a.createdAt),?,?,'2026-01-01T00:00:00.000Z'
   FROM attachments a, sync_devices p WHERE a.id=?`, [randomUUID(), randomUUID(), status, error, file]);
const conflicts = (client: Client) => client.db.query<{ entityType: string; entityId: string }>(
  "SELECT entityType,entityId FROM sync_conflicts WHERE status='unresolved'");
const waiting = async (client: Client) => (await client.db.query("SELECT 1 FROM sync_outbox")).length;
const transfer = async (client: Client, file: string) => (await client.db.query<{ transferStatus: string }>(
  "SELECT transferStatus FROM attachments WHERE id=?", [file]))[0].transferStatus;
/** 同一个账号的另一台手机改了这篇并已经传到服务器。 */
async function editElsewhere(id: string, content: string) {
  const other = await phone();
  await other.sync();
  await other.repository.notes.update(id, { content });
  await other.sync();
}
/** 服务器上这个文件的真实内容；还没传上去时为 null。 */
const uploaded = async (file: string) => {
  const reply = await fetch(`${url}/api/sync/v2/blob/${file}?scopeKey=personal`, { headers: { Authorization: `Bearer ${user}` } });
  return reply.ok ? createHash("sha256").update(Buffer.from(await reply.arrayBuffer())).digest("hex") : null;
};

test("DCC-012: 同一个文件重复排队时，服务器收下的那份不算冲突，文件照样传上去", async () => {
  const client = await phone(), { file, hash } = await noteWithFile(client);
  await queueAgain(client, file);

  await client.sync();

  assert.deepEqual(await conflicts(client), []);
  assert.equal(await waiting(client), 0);
  assert.equal(await transfer(client, file), "uploaded");
  assert.equal(await uploaded(file), hash);
});

test("DCC-012: 旧版本留下的假冲突会自己解开，卡住的文件接着上传", async () => {
  const client = await phone(), { file, hash } = await noteWithFile(client);
  refuseUploads = true;
  await client.sync();
  assert.equal(await uploaded(file), null);
  await queueAgain(client, file, "failed", "MISSING_DEPENDENCY");
  const [local] = await client.db.query("SELECT * FROM attachments WHERE id=?", [file]);
  const remote = schema.getDb().prepare("SELECT id,noteId,userId,filename,mimeType,size,createdAt,workspaceId,hash,uploadSource FROM attachments WHERE id=?").get(file);
  await client.db.run(`INSERT INTO sync_conflicts (id,profileId,scopeKey,entityType,entityId,localPayload,remotePayload,status,createdAt)
    VALUES (?,?,'personal','attachment',?,?,?,'unresolved','2026-01-01T00:00:00.000Z')`, [randomUUID(), client.profileId, file, JSON.stringify(local), JSON.stringify(remote)]);
  refuseUploads = false;

  await client.sync();

  assert.deepEqual(await conflicts(client), []);
  assert.equal(await waiting(client), 0);
  assert.equal(await uploaded(file), hash);
});

test("DCC-004: 文件在两边的名字不一样时仍然是冲突，不替用户选", async () => {
  const client = await phone(), { file } = await noteWithFile(client);
  await client.sync();
  const [local] = await client.db.query<Record<string, unknown>>("SELECT * FROM attachments WHERE id=?", [file]);
  await client.db.run(`INSERT INTO sync_conflicts (id,profileId,scopeKey,entityType,entityId,localPayload,remotePayload,status,createdAt)
    VALUES (?,?,'personal','attachment',?,?,?,'unresolved','2026-01-01T00:00:00.000Z')`,
  [randomUUID(), client.profileId, file, JSON.stringify(local), JSON.stringify({ ...local, filename: "别处改的名字.png" })]);

  await client.sync();

  assert.deepEqual((await conflicts(client)).map((row) => row.entityId), [file]);
});

test("DCC-004: 重新下载全部内容时正好在写，服务器上还是修改前的那版，不误报冲突，写的内容照样送到", async () => {
  const client = await phone(), { id } = await noteWithFile(client);
  await client.sync();
  // 最后一次修改来自另一台设备，本机没有自己提交过这个版本的凭据。
  await editElsewhere(id, "别处改过");
  await client.sync();
  assert.equal((await client.repository.notes.get(id))?.content, "别处改过");
  await client.db.run("UPDATE sync_state SET lastSequence=0");
  beforeSnapshot = () => client.repository.notes.update(id, { content: "下载期间写的" });

  await client.sync();
  assert.equal(beforeSnapshot, null);
  assert.deepEqual(await conflicts(client), []);
  assert.equal((await client.repository.notes.get(id))?.content, "下载期间写的");

  await client.sync();
  assert.deepEqual(await conflicts(client), []);
  assert.equal(await waiting(client), 0);
  assert.equal((schema.getDb().prepare("SELECT content FROM notes WHERE id=?").get(id) as { content: string }).content, "下载期间写的");
});

test("DCC-004: 重新下载全部内容时正好在写，而别处已经改过，两份都留给用户选", async () => {
  const client = await phone(), { id } = await noteWithFile(client);
  await client.sync();
  await client.db.run("UPDATE sync_state SET lastSequence=0");
  beforeSnapshot = async () => {
    await client.repository.notes.update(id, { content: "下载期间写的" });
    await editElsewhere(id, "别处改过");
  };

  await client.sync();

  assert.deepEqual((await conflicts(client)).map((row) => row.entityId), [id]);
  assert.equal((await client.repository.notes.get(id))?.content, "下载期间写的");
});
