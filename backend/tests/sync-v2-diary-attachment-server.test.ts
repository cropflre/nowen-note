/**
 * 说说附件同步通道（/api/sync/v2/diary-blobs）的服务端回归（1.6.5）。
 *
 * 真实的路由和真实的二进制通道客户端。修复前说说只同步 JSON，附件行和文件没有任何通道，
 * 另一台设备上图片永远打不开。
 */
import "./setup-db-isolation";
import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const OWNER = "diary-sync-owner";
const OTHER = "diary-sync-other";
const ADMIN = "diary-sync-admin";
const EDITOR = "diary-sync-editor";
const VIEWER = "diary-sync-viewer";
const TEAM = "diary-sync-team";
const TEAM_SCOPE = `workspace:${TEAM}`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0n0AAAAASUVORK5CYII=",
  "base64",
);

let db: Database.Database;
let app: Hono;
let BlobClient: typeof import("../src/sync/blob").SyncBlobClient;

test.before(async () => {
  db = (await import("../src/db/schema")).getDb();
  BlobClient = (await import("../src/sync/blob")).SyncBlobClient;
  app = new Hono();
  app.route("/api/sync/v2/diary-blobs", (await import("../src/routes/sync-v2-diary-blob")).default);
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);
  for (const id of [OWNER, OTHER, ADMIN, EDITOR, VIEWER]) {
    db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(id, id);
  }
});

after(async () => (await import("../src/db/schema")).closeDb());

beforeEach(() => {
  db.exec("DELETE FROM diary_attachments; DELETE FROM diaries;");
  db.prepare("DELETE FROM workspaces WHERE id=?").run(TEAM);
  db.prepare("INSERT INTO workspaces(id,name,ownerId) VALUES (?, 'Team', ?)").run(TEAM, ADMIN);
  const member = db.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES (?, ?, ?)");
  for (const [user, role] of [[ADMIN, "owner"], [OWNER, "editor"], [EDITOR, "editor"], [VIEWER, "viewer"]]) member.run(TEAM, user, role);
});

function client(userId: string) {
  return new BlobClient({
    serverUrl: "http://server",
    credential: { serverUrl: "http://server", token: "token" },
    fetchImpl: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("X-User-Id", userId);
      return app.request(String(input).slice("http://server".length), { ...init, headers });
    },
  });
}

function insertDiary(userId: string, references: { media?: string[]; files?: string[]; workspaceId?: string } = {}): string {
  const id = randomUUID();
  db.prepare("INSERT INTO diaries (id, userId, contentText, mood, images, media, attachments, workspaceId) VALUES (?, ?, '说说', '', ?, ?, ?, ?)")
    .run(
      id, userId,
      JSON.stringify(references.media || []),
      JSON.stringify((references.media || []).map((item) => ({ id: item, type: "image" }))),
      JSON.stringify((references.files || []).map((item) => ({ id: item, filename: "f.pdf", mimeType: "application/pdf", size: 1 }))),
      references.workspaceId ?? null,
    );
  return id;
}

interface Upload { kind?: "media" | "file"; mime?: string; bytes?: Buffer; filename?: string; scope?: string }

async function put(userId: string, id: string, diaryId: string, options: Upload = {}) {
  const response = await client(userId).diaryRequest(id, "PUT", options.scope || "personal", {
    headers: {
      "Content-Type": options.mime || "image/png",
      "X-Diary-Id": diaryId,
      "X-Diary-Kind": options.kind || "media",
      "X-Blob-Filename": encodeURIComponent(options.filename || ""),
    },
    body: new Uint8Array(options.bytes || PNG),
  });
  return { status: response.status, body: await response.json() as { code?: string; stored?: boolean } };
}

const get = (userId: string, id: string, scope = "personal") => client(userId).diaryRequest(id, "GET", scope);
const row = (id: string) => db.prepare("SELECT * FROM diary_attachments WHERE id=?").get(id) as
  { diaryId: string; userId: string; workspaceId: string | null; path: string; kind: string; filename: string | null } | undefined;

test("DCC-001: a diary attachment is stored only for a synced diary that references it, and is never overwritten", async () => {
  const id = randomUUID();
  const early = await put(OWNER, id, randomUUID());
  assert.deepEqual([early.status, early.body.code], [409, "MISSING_DEPENDENCY"]);
  const diaryId = insertDiary(OWNER, { media: [id] });
  const unreferenced = await put(OWNER, randomUUID(), diaryId);
  assert.deepEqual([unreferenced.status, unreferenced.body.code], [409, "MISSING_DEPENDENCY"]);
  assert.equal((await client(OWNER).diaryRequest(id, "HEAD", "personal")).status, 404);

  assert.deepEqual(await put(OWNER, id, diaryId), { status: 200, body: { id, stored: true } });
  assert.deepEqual([row(id)!.diaryId, row(id)!.userId, row(id)!.kind], [diaryId, OWNER, "media"]);
  assert.equal((await client(OWNER).diaryRequest(id, "HEAD", "personal")).status, 200);
  const downloaded = await get(OWNER, id);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(
    [downloaded.headers.get("Content-Type"), downloaded.headers.get("X-Diary-Id"), downloaded.headers.get("X-Diary-Kind")],
    ["image/png", diaryId, "media"],
  );
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), PNG);

  assert.equal((await put(OWNER, id, diaryId, { bytes: Buffer.from("other content") })).status, 200);
  assert.deepEqual(Buffer.from(await (await get(OWNER, id)).arrayBuffer()), PNG);
});

test("DCC-006: another account cannot read, write or take over a personal diary attachment", async () => {
  const id = randomUUID();
  const diaryId = insertDiary(OWNER, { media: [id] });
  assert.equal((await put(OWNER, id, diaryId)).status, 200);

  assert.equal((await get(OTHER, id)).status, 404);
  assert.equal((await client(OTHER).diaryRequest(id, "HEAD", "personal")).status, 404);
  assert.equal((await put(OTHER, id, diaryId)).status, 409, "别人的说说不在自己的空间里");
  const stolen = await put(OTHER, id, insertDiary(OTHER, { media: [id] }));
  assert.deepEqual([stolen.status, stolen.body.code], [403, "SCOPE_FORBIDDEN"]);
  assert.equal(row(id)!.userId, OWNER);
});

test("DCC-006: team diary attachments follow membership and the web edit permission", async () => {
  const id = randomUUID();
  const diaryId = insertDiary(OWNER, { media: [id], workspaceId: TEAM });
  const scope = TEAM_SCOPE;
  assert.equal((await put(VIEWER, id, diaryId, { scope })).status, 403);
  assert.equal((await put(EDITOR, id, diaryId, { scope })).status, 403, "编辑者不能改别人的说说");
  assert.equal((await put(OWNER, id, diaryId, { scope })).status, 200);
  assert.equal(row(id)!.workspaceId, TEAM);
  assert.equal((await get(VIEWER, id, scope)).status, 200);
  assert.equal((await get(OWNER, id)).status, 404, "团队说说不能按个人空间读取");
  assert.equal((await get(OTHER, id, scope)).status, 403);

  db.prepare("UPDATE workspaces SET enabledFeatures=? WHERE id=?").run(JSON.stringify({ diaries: false }), TEAM);
  assert.equal((await get(VIEWER, id, scope)).status, 403);
  db.prepare("UPDATE workspaces SET enabledFeatures='{}' WHERE id=?").run(TEAM);
  db.prepare("DELETE FROM workspace_members WHERE workspaceId=? AND userId=?").run(TEAM, VIEWER);
  assert.equal((await get(VIEWER, id, scope)).status, 403);
});

test("the diary sync channel applies the same type rules as the web upload", async () => {
  const media = randomUUID();
  const file = randomUUID();
  const diaryId = insertDiary(OWNER, { media: [media], files: [file] });
  assert.equal((await put(OWNER, media, diaryId, { mime: "text/html", bytes: Buffer.from("<script>") })).status, 415);
  assert.equal((await put(OWNER, media, diaryId, { mime: "image/svg+xml", bytes: Buffer.from("<svg/>") })).status, 415);
  assert.equal((await put(OWNER, file, diaryId, { kind: "file", mime: "text/plain", filename: "run.sh" })).status, 415);
  assert.equal((await put(OWNER, "..%2Fescape", diaryId)).status, 400);
  assert.equal((await put(OWNER, file, diaryId, { kind: "file", mime: "application/pdf", filename: "说明 书.pdf" })).status, 200);
  assert.equal(row(file)!.filename, "说明 书.pdf");
  assert.match(row(file)!.path, /^\d{4}\/\d{2}\/diary-[0-9a-f-]{36}\.pdf$/);
  assert.equal(row(media), undefined);
});

test("the server tells clients that the diary channel exists", async () => {
  const response = await app.request("/api/sync/v2/scopes", { headers: { "X-User-Id": OWNER } });
  const { items } = await response.json() as { items: Array<{ diaryAttachments?: string }> };
  assert.ok(items.length >= 2 && items.every((item) => item.diaryAttachments === "v1"));
});
