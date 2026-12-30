/**
 * 附件来源（attachments.uploadSource）在服务端一侧的同步回归（1.6.5）。
 *
 * 电脑 A 在文件管理里手动上传的文件推到服务端后丢了来源标记：服务端自己和拉到它的
 * 其他电脑都把它当成没人引用的孤儿，「清理未引用文件」会删掉它，删除再同步回 A。
 * 这里走真实的 /api/sync/v2 路由、真实的清理路由和 SQLite。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const OWNER = "source-owner";
const EDITOR = "source-editor";
const VIEWER = "source-viewer";
const ADMIN = "source-admin";
const WORKSPACE = "source-workspace";
const SCOPE = `workspace:${WORKSPACE}`;
const OLD = "2020-01-01 00:00:00";

let db: Database.Database;
let app: Hono;
let personalNote = "";
let teamNote = "";

async function json(path: string, userId: string, body?: unknown) {
  const response = await app.request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

/** 一台设备推送附件元数据；payload 里有没有 uploadSource 这个键由用例决定。 */
async function push(userId: string, scopeKey: string, id: string, noteId: string, extra: Record<string, unknown>) {
  const response = await json(`/api/sync/v2/push?scopeKey=${encodeURIComponent(scopeKey)}`, userId, {
    scopeKey,
    deviceId: `device-${userId}`,
    mutations: [{
      mutationId: randomUUID(), entityType: "attachment", entityId: id, operation: "upsert", baseVersion: null,
      payload: {
        id, noteId, filename: "file.bin", mimeType: "application/octet-stream", size: 3, hash: "a".repeat(64),
        createdAt: OLD, workspaceId: scopeKey === "personal" ? null : WORKSPACE, ...extra,
      },
    }],
  });
  return { status: response.status, result: response.body.results?.[0] as { status: string; code?: string } | undefined };
}

async function pushOk(userId: string, scopeKey: string, id: string, noteId: string, extra: Record<string, unknown>) {
  const { status, result } = await push(userId, scopeKey, id, noteId, extra);
  assert.equal(status, 200);
  assert.equal(result?.status, "applied", JSON.stringify(result));
}

const source = (id: string) => (db.prepare("SELECT uploadSource FROM attachments WHERE id=?").get(id) as
  { uploadSource: string | null } | undefined)?.uploadSource;
const exists = (id: string) => Boolean(db.prepare("SELECT 1 FROM attachments WHERE id=?").get(id));

/** 另一台设备看到的快照条目（增量拉取也是按实体定位同一个接口）。 */
async function snapshotAttachments(userId: string, scopeKey: string) {
  const items = new Map<string, Record<string, unknown>>();
  let cursor = "attachment:";
  for (let page = 0; page < 50 && cursor; page += 1) {
    const { status, body } = await json(
      `/api/sync/v2/snapshot?scopeKey=${encodeURIComponent(scopeKey)}&limit=50&cursor=${encodeURIComponent(cursor)}`, userId,
    );
    assert.equal(status, 200);
    for (const item of body.items) if (item.entityType === "attachment") items.set(item.entityId, item.payload);
    cursor = body.nextCursor?.startsWith("attachment:") ? body.nextCursor : "";
  }
  return items;
}

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  const schema = await import("../src/db/schema");
  db = schema.getDb();
  app = new Hono();
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);
  app.route("/api/data-file", (await import("../src/routes/data-file")).default);
  app.route("/api/attachments", (await import("../src/routes/attachments")).default);

  for (const id of [OWNER, EDITOR, VIEWER, ADMIN]) {
    db.prepare("INSERT INTO users (id, username, passwordHash, role) VALUES (?, ?, 'x', ?)").run(id, id, id === ADMIN ? "admin" : "user");
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '团队', ?)").run(WORKSPACE, OWNER);
  for (const [userId, role] of [[OWNER, "owner"], [EDITOR, "editor"], [VIEWER, "viewer"]]) {
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(WORKSPACE, userId, role);
  }
  const note = (userId: string, workspaceId: string | null) => {
    const notebookId = randomUUID();
    const noteId = randomUUID();
    db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES (?, ?, ?, '附件来源')").run(notebookId, userId, workspaceId);
    db.prepare(`INSERT INTO notes (id, userId, workspaceId, notebookId, title, content, contentText)
      VALUES (?, ?, ?, ?, '附件来源', '{}', '')`).run(noteId, userId, workspaceId, notebookId);
    return noteId;
  };
  personalNote = note(OWNER, null);
  teamNote = note(OWNER, WORKSPACE);
});

test("DCC-007: a pushed upload source is stored and handed to other devices through the snapshot", async () => {
  const manual = randomUUID();
  const inline = randomUUID();
  const split = randomUUID();
  await pushOk(OWNER, "personal", manual, personalNote, { uploadSource: "file_manager" });
  await pushOk(OWNER, "personal", inline, personalNote, { uploadSource: null });
  await pushOk(OWNER, "personal", split, personalNote, { uploadSource: "note-split" });

  assert.deepEqual([source(manual), source(inline), source(split)], ["file_manager", null, "note-split"]);
  const snapshot = await snapshotAttachments(OWNER, "personal");
  assert.equal(snapshot.get(manual)?.uploadSource, "file_manager");
  assert.equal(snapshot.get(split)?.uploadSource, "note-split");
  // 明确的「不是手动上传」也要带这个键：对端据此区分「没有来源」和「旧服务端没说」。
  assert.equal(Object.hasOwn(snapshot.get(inline) ?? {}, "uploadSource"), true);
  assert.equal(snapshot.get(inline)?.uploadSource, null);
});

test("DCC-007: a change that only touches the upload source reaches other devices through the change feed", async () => {
  const id = randomUUID();
  await pushOk(OWNER, "personal", id, personalNote, { uploadSource: null });
  const before = (await json("/api/sync/v2/plan", OWNER)).body.serverSequence;
  db.prepare("UPDATE attachments SET uploadSource='file_manager' WHERE id=?").run(id);
  const changes = (await json(`/api/sync/v2/changes?after=${before}`, OWNER)).body.items as Array<{ entityType: string; entityId: string }>;
  assert.deepEqual(changes.map((item) => [item.entityType, item.entityId]), [["attachment", id]]);
});

test("DCC-007: the server's orphan cleanup keeps manual uploads and files whose source an older client did not send", async () => {
  const manual = randomUUID();
  const legacy = randomUUID();
  const inline = randomUUID();
  await pushOk(OWNER, "personal", manual, personalNote, { uploadSource: "file_manager" });
  await pushOk(OWNER, "personal", legacy, personalNote, {});
  await pushOk(OWNER, "personal", inline, personalNote, { uploadSource: null });

  // 未传完二进制时不能清理。模拟服务器收到文件后再验证上传来源保护。
  const waiting = await json("/api/data-file/cleanup-orphans?dryRun=1&graceHours=0", OWNER, {});
  assert.equal(waiting.body.totalRemovedItems, 0);
  db.prepare("UPDATE attachments SET path=id||'.bin' WHERE path=''").run();
  const preview = await json("/api/data-file/cleanup-orphans?dryRun=1&graceHours=0", OWNER, {});
  assert.equal(preview.status, 200);
  const cleanup = await json("/api/data-file/cleanup-orphans?graceHours=0", OWNER, { revision: preview.body.revision });
  assert.equal(cleanup.status, 200);
  assert.equal(exists(manual), true, "手动上传的文件保留");
  assert.equal(exists(legacy), true, "来源未知的文件不自动清理");
  assert.equal(exists(inline), false, "真正的孤儿仍然清理");
  assert.equal(cleanup.body.contentOrphansRemoved, preview.body.contentOrphansRemoved, "预览数量与实际清理一致");

  // 未知不能冒充「没有来源」继续往下传，否则另一台电脑还是会清掉它。
  const snapshot = await snapshotAttachments(OWNER, "personal");
  assert.notEqual(snapshot.get(legacy)?.uploadSource ?? null, null);
});

test("DCC-007: the admin attachment cleanup keeps manual uploads and files of unknown source", async () => {
  const manual = randomUUID();
  const legacy = randomUUID();
  const inline = randomUUID();
  await pushOk(OWNER, "personal", manual, personalNote, { uploadSource: "file_manager" });
  await pushOk(OWNER, "personal", legacy, personalNote, {});
  await pushOk(OWNER, "personal", inline, personalNote, { uploadSource: null });

  assert.equal((await json("/api/attachments/_orphans/clean", OWNER, { dryRun: false, graceHours: 0 })).status, 403);
  db.prepare("UPDATE attachments SET path=id||'.bin' WHERE path=''").run();
  const scope = { graceHours: 0, kinds: ["contentOrphans"] };
  const preview = await json("/api/attachments/_orphans/clean", ADMIN, scope);
  const cleaned = await json("/api/attachments/_orphans/clean", ADMIN, { ...scope, dryRun: false, revision: preview.body.revision });
  assert.equal(cleaned.status, 200);
  assert.deepEqual([exists(manual), exists(legacy), exists(inline)], [true, true, false]);
});

test("DCC-007: metadata updates from older or newer clients never remove the protection of a manual upload", async () => {
  const id = randomUUID();
  await pushOk(OWNER, "personal", id, personalNote, { uploadSource: "file_manager" });
  await pushOk(OWNER, "personal", id, personalNote, { filename: "renamed.bin" });
  assert.equal(source(id), "file_manager", "旧客户端改名不带来源，保留原来的来源");
  await pushOk(OWNER, "personal", id, personalNote, { uploadSource: null });
  assert.equal(source(id), "file_manager", "另一台设备上来源丢失的副本不能抹掉保护");

  const unknown = randomUUID();
  await pushOk(OWNER, "personal", unknown, personalNote, {});
  await pushOk(OWNER, "personal", unknown, personalNote, { uploadSource: "file_manager" });
  assert.equal(source(unknown), "file_manager", "升级后的上传设备可以补上真实来源");
});

test("DCC-006: only the uploader's push can change the upload source of a team attachment", async () => {
  const inline = randomUUID();
  const manual = randomUUID();
  await pushOk(OWNER, SCOPE, inline, teamNote, { uploadSource: null });
  await pushOk(OWNER, SCOPE, manual, teamNote, { uploadSource: "file_manager" });

  // file_manager 会让文件对整个工作区可见，其他成员不能替上传者改。
  await pushOk(EDITOR, SCOPE, inline, teamNote, { uploadSource: "file_manager", filename: "by-editor.bin" });
  await pushOk(EDITOR, SCOPE, manual, teamNote, { uploadSource: "note-split" });
  assert.deepEqual([source(inline), source(manual)], [null, "file_manager"]);
  assert.equal((db.prepare("SELECT filename FROM attachments WHERE id=?").get(inline) as { filename: string }).filename, "by-editor.bin");

  const denied = await push(VIEWER, SCOPE, inline, teamNote, { uploadSource: "file_manager" });
  assert.equal(denied.status, 403);
  assert.equal(source(inline), null);

  const own = randomUUID();
  await pushOk(EDITOR, SCOPE, own, teamNote, { uploadSource: "file_manager" });
  assert.equal(source(own), "file_manager", "成员可以标记自己上传的文件");
});

test("DCC-007: a malformed upload source is kept as unknown instead of being treated as cleanable", async () => {
  for (const uploadSource of [42, { kind: "file_manager" }, "", "x".repeat(65), ["file_manager"]]) {
    const id = randomUUID();
    await pushOk(OWNER, "personal", id, personalNote, { uploadSource });
    db.prepare("UPDATE attachments SET path=id||'.bin' WHERE id=?").run(id);
    const preview = await json("/api/data-file/cleanup-orphans?dryRun=1&graceHours=0", OWNER, {});
    assert.equal((await json("/api/data-file/cleanup-orphans?graceHours=0", OWNER, { revision: preview.body.revision })).status, 200);
    assert.equal(exists(id), true, JSON.stringify(uploadSource));
    assert.notEqual(source(id), "file_manager");
  }
});
