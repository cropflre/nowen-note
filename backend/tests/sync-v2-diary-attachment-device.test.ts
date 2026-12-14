/**
 * 说说附件在电脑一侧的传输回归（1.6.5）。
 *
 * getDb() 是一台电脑的本机库（改动经真实触发器进 Outbox），真实的传输代码对着按
 * routes/sync-v2-diary-blob.ts 应答的服务端。
 */
import "./setup-db-isolation";
import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const USER = "diary-device-user";
const TEAM = "diary-device-team";

let db: Database.Database;
let sync: typeof import("../src/sync/index.js");
let diaryBlobs: typeof import("../src/sync/diaryBlobs");
let storage: typeof import("../src/services/attachment-storage");
let BlobClient: typeof import("../src/sync/blob").SyncBlobClient;
let profileId = "";

test.before(async () => {
  db = (await import("../src/db/schema")).getDb();
  sync = await import("../src/sync/index.js");
  diaryBlobs = await import("../src/sync/diaryBlobs");
  storage = await import("../src/services/attachment-storage");
  BlobClient = (await import("../src/sync/blob")).SyncBlobClient;
  storage.ensureAttachmentsDir();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
  db.prepare("INSERT INTO workspaces(id,name,ownerId) VALUES (?, 'Team', ?)").run(TEAM, USER);
  profileId = sync.createProfile(db, { name: "NAS", serverUrl: "http://nas.test" }).id;
  sync.switchActiveProfile(db, profileId);
  sync.ensureDevice(db, { profileId, platform: "darwin" });
  sync.markBootstrapReady(db, profileId, 0);
});

after(async () => (await import("../src/db/schema")).closeDb());

beforeEach(() => {
  db.exec("DELETE FROM diary_attachments; DELETE FROM diaries; DELETE FROM diary_attachment_sync_state; DELETE FROM sync_outbox;");
});

interface Stored { bytes: Buffer; kind: string; mime: string; diaryId: string; filename: string }

class FakeServer {
  files = new Map<string, Stored>();
  requests: string[] = [];
  failUploads = 0;

  client() {
    return new BlobClient({
      serverUrl: "http://nas.test",
      credential: { serverUrl: "http://nas.test", token: "token" },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        assert.match(url.pathname, /^\/api\/sync\/v2\/diary-blobs\//);
        const id = decodeURIComponent(url.pathname.split("/").pop()!);
        const method = init!.method!;
        const headers = new Headers(init!.headers);
        this.requests.push(`${method} ${id}`);
        const file = this.files.get(id);
        if (method === "PUT") {
          if (this.failUploads > 0) { this.failUploads -= 1; return Response.json({ code: "SERVER_ERROR" }, { status: 500 }); }
          this.files.set(id, {
            bytes: Buffer.from(init!.body as Uint8Array), kind: headers.get("X-Diary-Kind")!, mime: headers.get("Content-Type")!,
            diaryId: headers.get("X-Diary-Id")!, filename: decodeURIComponent(headers.get("X-Blob-Filename")!),
          });
          return Response.json({ id, stored: true });
        }
        if (!file) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
        return new Response(method === "HEAD" ? null : new Uint8Array(file.bytes), { headers: {
          "Content-Type": file.mime, "X-Diary-Id": file.diaryId, "X-Diary-Kind": file.kind,
          "X-Blob-Size": String(file.bytes.length), "X-Blob-Filename": encodeURIComponent(file.filename),
        } });
      },
    });
  }
}

const personal = () => ({ profileId, userId: USER, workspaceId: null, scopeKey: "personal", upload: true });
const team = (upload: boolean) => ({ profileId, userId: USER, workspaceId: TEAM, scopeKey: `workspace:${TEAM}`, upload });
const run = (server: FakeServer, target = personal()) => diaryBlobs.syncDiaryBlobs(db, server.client(), target);
const state = (id: string) => db.prepare("SELECT status, retryCount, lastError FROM diary_attachment_sync_state WHERE profileId=? AND attachmentId=?")
  .get(profileId, id) as { status: string; retryCount: number; lastError: string | null } | undefined;
const local = (id: string) => db.prepare("SELECT diaryId, userId, mimeType, path, kind, filename, size FROM diary_attachments WHERE id=?")
  .get(id) as { diaryId: string; userId: string; mimeType: string; path: string; kind: string; filename: string | null; size: number } | undefined;

function insertDiary(media: string[], files: string[] = [], workspaceId: string | null = null): string {
  const id = randomUUID();
  db.prepare("INSERT INTO diaries (id, userId, contentText, mood, images, media, attachments, workspaceId) VALUES (?, ?, '说说', '', ?, ?, ?, ?)")
    .run(id, USER, JSON.stringify(media), JSON.stringify(media.map((item) => ({ id: item, type: "image" }))),
      JSON.stringify(files.map((item) => ({ id: item, filename: "f.pdf", mimeType: "application/pdf", size: 1 }))), workspaceId);
  return id;
}

/** 本机发布的说说附件：文件落盘，行绑定到说说。 */
async function addFile(diaryId: string, id: string, options: { userId?: string; workspaceId?: string | null } = {}) {
  const bytes = randomBytes(32);
  const path = `${id}.png`;
  await storage.writeAttachmentObject(path, bytes);
  db.prepare("INSERT INTO diary_attachments (id, diaryId, userId, workspaceId, mimeType, size, path, kind) VALUES (?, ?, ?, ?, 'image/png', ?, ?, 'media')")
    .run(id, diaryId, options.userId || USER, options.workspaceId ?? null, bytes.length, path);
  return bytes;
}

test("DCC-001: a desktop uploads its diary files after the diary change has been pushed, once", async () => {
  const server = new FakeServer();
  const id = randomUUID();
  const diaryId = insertDiary([id]);
  const bytes = await addFile(diaryId, id);
  assert.ok(db.prepare("SELECT 1 FROM sync_outbox WHERE entityType='diary' AND entityId=?").get(diaryId));
  await run(server);
  assert.deepEqual(server.requests, [], "说说还没推送，服务端认不出这条引用");

  db.exec("DELETE FROM sync_outbox");
  await run(server);
  assert.deepEqual(server.requests, [`HEAD ${id}`, `PUT ${id}`]);
  assert.deepEqual(server.files.get(id), { bytes, kind: "media", mime: "image/png", diaryId, filename: "" });
  assert.equal(state(id)?.status, "synced");
  await run(server);
  assert.equal(server.requests.length, 2);
});

test("a failed upload keeps the local file and is retried", async () => {
  const server = new FakeServer();
  const id = randomUUID();
  await addFile(insertDiary([id]), id);
  db.exec("DELETE FROM sync_outbox");
  server.failUploads = 1;
  await run(server);
  assert.deepEqual([state(id)?.status, state(id)?.retryCount, state(id)?.lastError], ["failed", 1, "SERVER_ERROR"]);
  assert.ok((await storage.readAttachmentObject(local(id)!.path))?.length);
  await run(server);
  assert.equal(state(id)?.status, "synced");
  assert.ok(server.files.has(id));
});

test("DCC-006: files of another local account or a read-only team are not uploaded", async () => {
  const server = new FakeServer();
  const foreign = randomUUID();
  const own = randomUUID();
  const diaryId = insertDiary([foreign, own], [], TEAM);
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES ('someone-else', 'someone-else', 'x')").run();
  await addFile(diaryId, foreign, { userId: "someone-else", workspaceId: TEAM });
  await addFile(diaryId, own, { workspaceId: TEAM });
  db.exec("DELETE FROM sync_outbox");
  await run(server);
  await run(server, team(false));
  assert.deepEqual(server.requests, []);
  await run(server, team(true));
  assert.deepEqual(server.requests, [`HEAD ${own}`, `PUT ${own}`]);
});

test("DCC-001: missing diary files are downloaded; ones the server lacks are retried later", async () => {
  const server = new FakeServer();
  const image = randomUUID();
  const file = randomUUID();
  const diaryId = insertDiary([image], [file]);
  db.exec("DELETE FROM sync_outbox");
  const bytes = randomBytes(48);
  server.files.set(image, { bytes, kind: "media", mime: "image/jpeg", diaryId, filename: "" });
  await run(server);
  assert.deepEqual([local(image)?.diaryId, local(image)?.userId, local(image)?.mimeType, local(image)?.size], [diaryId, USER, "image/jpeg", 48]);
  assert.match(local(image)!.path, /\/diary-[0-9a-f-]{36}\.jpg$/);
  assert.deepEqual(await storage.readAttachmentObject(local(image)!.path), bytes);
  assert.equal(local(file), undefined);
  assert.deepEqual([state(file)?.status, state(file)?.retryCount, state(file)?.lastError], ["failed", 1, "BLOB_NOT_READY"]);

  server.files.set(file, { bytes: Buffer.from("%PDF"), kind: "file", mime: "application/pdf", diaryId, filename: "合同.pdf" });
  await run(server);
  assert.deepEqual([local(file)?.kind, local(file)?.filename, state(file)?.status], ["file", "合同.pdf", "synced"]);
});

test("DCC-006: a download that does not match its declared type is not stored", async () => {
  const server = new FakeServer();
  const html = randomUUID();
  const swapped = randomUUID();
  const diaryId = insertDiary([html, swapped]);
  db.exec("DELETE FROM sync_outbox");
  server.files.set(html, { bytes: Buffer.from("<script>alert(1)</script>"), kind: "media", mime: "text/html", diaryId, filename: "" });
  server.files.set(swapped, { bytes: Buffer.from("x"), kind: "file", mime: "application/pdf", diaryId, filename: "a.pdf" });
  await run(server);
  assert.equal(local(html), undefined);
  assert.equal(local(swapped), undefined);
  assert.equal(state(html)?.lastError, "VALIDATION_FAILED");
});
