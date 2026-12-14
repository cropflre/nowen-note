/**
 * 团队空间附件内容在服务端一侧的回归（1.6.5）：真实的 Sync V2 路由和二进制通道。
 *
 * 覆盖谁能上传、谁能下载、功能开关，以及下载方拿到的内容与上传方逐字节一致。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const OWNER = "blob-owner";
const EDITOR = "blob-editor";
const LIMITED = "blob-limited-editor";
const COMMENTER = "blob-commenter";
const VIEWER = "blob-viewer";
const OUTSIDER = "blob-outsider";
const WORKSPACE = "blob-workspace";
const SCOPE = `workspace:${WORKSPACE}`;

let db: Database.Database;
let app: Hono;
let noteId = "";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const blobUrl = (id: string) => `http://localhost/api/sync/v2/blob/${id}?scopeKey=${encodeURIComponent(SCOPE)}`;

async function scopes(userId: string) {
  const response = await app.request("http://localhost/api/sync/v2/scopes", { headers: { "X-User-Id": userId } });
  assert.equal(response.status, 200);
  return (await response.json() as { items: Array<{ scopeKey: string; canWrite: boolean; features?: Record<string, boolean> }> }).items;
}

function setFeatures(features: Record<string, boolean> | null) {
  db.prepare("UPDATE workspaces SET enabledFeatures = ?, updatedAt = datetime('now') WHERE id = ?")
    .run(features ? JSON.stringify(features) : "", WORKSPACE);
}

/** 上传方先推元数据（与电脑的顺序一致），返回附件 id 和原始内容。 */
async function pushMetadata(userId: string, uploadSource: string | null = null) {
  const id = randomUUID();
  const bytes = randomBytes(2048);
  const response = await app.request(`http://localhost/api/sync/v2/push?scopeKey=${encodeURIComponent(SCOPE)}`, {
    method: "POST",
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: JSON.stringify({
      scopeKey: SCOPE, deviceId: `device-${userId}`,
      mutations: [{
        mutationId: randomUUID(), entityType: "attachment", entityId: id, operation: "upsert", baseVersion: null,
        payload: {
          id, noteId, filename: "team.bin", mimeType: "application/octet-stream", size: bytes.length, hash: sha256(bytes),
          workspaceId: WORKSPACE, createdAt: "2026-12-01 00:00:00", uploadSource,
        },
      }],
    }),
  });
  assert.equal(response.status, 200);
  const result = (await response.json() as { results: Array<{ status: string }> }).results[0];
  assert.equal(result.status, "applied", JSON.stringify(result));
  return { id, bytes };
}

async function put(userId: string, id: string, bytes: Buffer) {
  const response = await app.request(blobUrl(id), {
    method: "PUT", headers: { "X-User-Id": userId, "Content-Type": "application/octet-stream" }, body: new Uint8Array(bytes),
  });
  return { status: response.status, body: await response.json() as { code?: string } };
}

const head = async (userId: string, id: string) => (await app.request(blobUrl(id), { method: "HEAD", headers: { "X-User-Id": userId } })).status;

async function download(userId: string, id: string) {
  const response = await app.request(blobUrl(id), { headers: { "X-User-Id": userId } });
  return { status: response.status, hash: response.status === 200 ? sha256(Buffer.from(await response.arrayBuffer())) : null };
}

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  const schema = await import("../src/db/schema");
  db = schema.getDb();
  app = new Hono();
  app.route("/api/sync/v2/blob", (await import("../src/routes/sync-v2-blob")).default);
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);

  for (const id of [OWNER, EDITOR, LIMITED, COMMENTER, VIEWER, OUTSIDER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(id, id);
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '团队', ?)").run(WORKSPACE, OWNER);
  for (const [userId, role] of [[OWNER, "owner"], [EDITOR, "editor"], [LIMITED, "editor"], [COMMENTER, "commenter"], [VIEWER, "viewer"]]) {
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(WORKSPACE, userId, role);
  }
  const notebookId = randomUUID();
  noteId = randomUUID();
  db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES (?, ?, ?, '团队')").run(notebookId, OWNER, WORKSPACE);
  db.prepare(`INSERT INTO notes (id, userId, workspaceId, notebookId, title, content, contentText)
    VALUES (?, ?, ?, ?, '团队笔记', '{}', '')`).run(noteId, OWNER, WORKSPACE, notebookId);
  // 角色是编辑者，但这篇笔记只给了只读。
  db.prepare("INSERT INTO note_acl (noteId, userId, permission) VALUES (?, ?, 'read')").run(noteId, LIMITED);
});

test("DCC-001: an editor's upload reaches other members with identical content", async () => {
  const file = await pushMetadata(EDITOR);
  assert.equal(await head(EDITOR, file.id), 404, "只有元数据时不能算已上传");
  assert.equal((await download(OWNER, file.id)).status, 409);
  assert.equal((await put(EDITOR, file.id, file.bytes)).status, 200);
  assert.equal(await head(EDITOR, file.id), 200);
  for (const userId of [OWNER, VIEWER, COMMENTER]) {
    assert.deepEqual(await download(userId, file.id), { status: 200, hash: sha256(file.bytes) });
  }
  assert.equal((await download(OUTSIDER, file.id)).status, 403);
});

test("DCC-006: viewers, commenters, non-members and members who cannot edit the note cannot upload", async () => {
  const file = await pushMetadata(EDITOR);
  for (const userId of [VIEWER, COMMENTER, OUTSIDER]) {
    const result = await put(userId, file.id, file.bytes);
    assert.deepEqual([result.status, result.body.code], [403, "SCOPE_FORBIDDEN"], userId);
  }
  assert.equal((await put(LIMITED, file.id, file.bytes)).status, 404);
  assert.equal(await head(OWNER, file.id), 404, "被拒绝的上传没有落盘");
});

test("DCC-006: the scope list tells each member which features the team turned off", async () => {
  setFeatures(null);
  let items = await scopes(EDITOR);
  assert.deepEqual(items.find((item) => item.scopeKey === SCOPE)?.features, {});
  assert.equal(items.find((item) => item.scopeKey === "personal")?.features, undefined);
  setFeatures({ files: false, notes: true });
  items = await scopes(EDITOR);
  assert.deepEqual(items.find((item) => item.scopeKey === SCOPE)?.features, { files: false, notes: true });
  setFeatures(null);
});

test("DCC-006: a team with file management turned off refuses file manager uploads but not note attachments", async () => {
  const manual = await pushMetadata(EDITOR, "file_manager");
  const inline = await pushMetadata(EDITOR);
  setFeatures({ files: false });
  const refused = await put(EDITOR, manual.id, manual.bytes);
  assert.deepEqual([refused.status, refused.body.code], [403, "FEATURE_DISABLED"]);
  assert.equal(await head(OWNER, manual.id), 404);
  assert.equal((await put(EDITOR, inline.id, inline.bytes)).status, 200);
  setFeatures(null);
  assert.equal((await put(EDITOR, manual.id, manual.bytes)).status, 200);
});
