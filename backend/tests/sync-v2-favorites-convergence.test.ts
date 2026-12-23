/** 手机真实的本机仓库和同步引擎，配真实的服务端路由：收藏在手机和电脑之间双向同步。 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { openSyncClient, type Client } from "./sync-v2-native-client";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-favorites-"));
process.env.DB_PATH = path.join(tmpDir, "server.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";
Object.assign(globalThis, { window: new EventTarget() });

const USER = "favorite-user", OTHER = "favorite-other";
let db: Database.Database;
let closeDb: () => void;
let server: ReturnType<typeof serve>;
let serverUrl = "";
const clients: Client[] = [];

const phone = async (name: string, user = USER) => {
  const client = await openSyncClient(tmpDir, serverUrl, user, name);
  clients.push(client);
  return client;
};
/** 电脑端（网页）的真实请求。 */
const web = async (user: string, method: string, pathname: string, body?: unknown) => {
  const response = await fetch(`${serverUrl}${pathname}`, {
    method, headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as any };
};
const star = async (client: Client, id: string) => (await client.repository.notes.get(id))?.isFavorite;
const pending = (client: Client) => client.db.query<{ entityType: string }>("SELECT entityType FROM sync_outbox ORDER BY createdAt,rowid");
const conflicts = (client: Client) => client.db.query("SELECT id FROM sync_conflicts WHERE status='unresolved'");

async function createNote(client: Client, title: string) {
  const book = randomUUID(), id = randomUUID();
  await client.repository.notebooks.create({ id: book, name: "本子" });
  await client.repository.notes.create({ id, notebookId: book, title, content: "正文", contentFormat: "markdown" });
  await client.sync();
  return id;
}

test.before(async () => {
  const schema = await import("../src/db/schema");
  db = schema.getDb(); closeDb = schema.closeDb;
  for (const user of [USER, OTHER]) db.prepare("INSERT INTO users (id,username,passwordHash,createdAt,updatedAt) VALUES (?,?,'x','now','now')").run(user, user);
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.req.raw.headers.set("X-User-Id", c.req.header("Authorization")?.replace("Bearer ", "") || "");
    await next();
  });
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);
  app.route("/api/knowledge-tree/", (await import("../src/routes/knowledge-tree")).default);
  app.route("/api/notes", (await import("../src/routes/notes")).default);
  server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  serverUrl = `http://127.0.0.1:${address.port}`;
});
test.after(async () => {
  for (const client of clients) { client.engine.stop(); await client.db.close().catch(() => undefined); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("DCC-004: 手机和电脑收藏、取消收藏，两个方向都收敛且不改笔记版本", async () => {
  const a = await phone("both-ways"), id = await createNote(a, "两边都能收藏");
  const version = (await a.repository.notes.get(id))!.version;

  await a.repository.notes.update(id, { isFavorite: 1 });
  await a.sync();
  const remote = await web(USER, "GET", `/api/notes/${id}`);
  assert.equal(remote.status, 200);
  assert.equal(remote.body.isFavorite, 1);
  assert.equal(remote.body.version, version);

  assert.equal((await web(USER, "PUT", `/api/notes/${id}`, { isFavorite: 0 })).status, 200);
  await a.sync();
  assert.equal(await star(a, id), 0);
  assert.equal((await web(USER, "PUT", `/api/notes/${id}`, { isFavorite: 1 })).status, 200);
  await a.sync();
  assert.equal(await star(a, id), 1);
  assert.equal((await a.repository.notes.get(id))!.version, version);

  await a.repository.notes.update(id, { isFavorite: 0 });
  await a.sync();
  assert.equal((await web(USER, "GET", `/api/notes/${id}`)).body.isFavorite, 0);
  assert.deepEqual(await conflicts(a), []);
  assert.deepEqual(await pending(a), []);
});

test("DCC-002: 断网时的收藏重启后还在，联网后推上去，第二台手机也能看到", async () => {
  const a = await phone("offline"), id = await createNote(a, "断网收藏");
  await a.repository.notes.update(id, { isFavorite: 1 });
  await a.db.close();
  const reopened = await phone("offline");
  assert.equal(await star(reopened, id), 1);
  assert.deepEqual((await pending(reopened)).map((row) => row.entityType), ["favorite"]);
  await reopened.sync();
  const b = await phone("offline-peer");
  await b.sync();
  assert.equal(await star(b, id), 1);
});

test("DCC-004: 两端同时改同一篇的收藏，不进冲突中心并最终一致", async () => {
  const a = await phone("race"), id = await createNote(a, "同时改");
  await a.repository.notes.update(id, { isFavorite: 1 });
  await web(USER, "PUT", `/api/notes/${id}`, { isFavorite: 1 });
  await web(USER, "PUT", `/api/notes/${id}`, { isFavorite: 0 });
  await a.sync(); await a.sync();
  assert.deepEqual(await conflicts(a), []);
  assert.equal(await star(a, id), (await web(USER, "GET", `/api/notes/${id}`)).body.isFavorite);
});

test("DCC-006: 另一个用户看不到我的收藏，也不能收藏无权访问的笔记", async () => {
  const a = await phone("owner"), id = await createNote(a, "我的");
  await a.repository.notes.update(id, { isFavorite: 1 });
  await a.sync();
  const other = await phone("stranger", OTHER);
  await other.sync();
  assert.deepEqual(await other.db.query("SELECT noteId FROM favorites"), []);
  const push = await web(OTHER, "POST", "/api/sync/v2/push", { scopeKey: "personal", deviceId: "stranger", mutations: [
    { mutationId: randomUUID(), entityType: "favorite", entityId: `${OTHER}:${id}`, operation: "upsert", payload: { userId: OTHER, noteId: id } },
    // 冒用别人的用户编号也只会作用到自己，而自己没有这篇笔记。
    { mutationId: randomUUID(), entityType: "favorite", entityId: `${USER}:${id}`, operation: "delete" },
  ] });
  assert.ok(push.body.results.every((result: { status: string }) => result.status !== "applied"), JSON.stringify(push.body));
  assert.deepEqual(db.prepare("SELECT userId FROM favorites WHERE noteId=?").all(id), [{ userId: USER }]);
});

test("DCC-004: 笔记在电脑上彻底删除后，手机待推送的收藏被丢弃，同步继续", async () => {
  const a = await phone("deleted"), id = await createNote(a, "会被删"), next = await createNote(a, "之后的");
  await a.repository.notes.update(id, { isFavorite: 1 });
  db.prepare("DELETE FROM notes WHERE id=?").run(id);
  await a.repository.notes.update(next, { isFavorite: 1 });
  await a.sync(); await a.sync();
  assert.deepEqual(await pending(a), []);
  assert.deepEqual(await conflicts(a), []);
  assert.equal((await web(USER, "GET", `/api/notes/${next}`)).body.isFavorite, 1);
});
