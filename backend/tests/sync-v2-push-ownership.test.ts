/**
 * Sync V2 推送的归属校验（1.6.5）：真实的 /push 路由。
 *
 * 实体 ID 由客户端给出。只知道 ID 不能让人改到别的账号、别的空间的数据：
 * 附件（接管后能读到内容）、说说、思维导图、任务提醒。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const ALICE = "own-alice";
const BOB = "own-bob";
const WORKSPACE = "own-workspace";
const OTHER_WORKSPACE = "own-other-workspace";
const SCOPE = `workspace:${WORKSPACE}`;
const OTHER_SCOPE = `workspace:${OTHER_WORKSPACE}`;

let db: Database.Database;
let app: Hono;
const notes = {
  alice: "", aliceSecond: "", bob: "", team: "", teamSecond: "", teamRestricted: "", otherTeam: "",
};

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

type Mutation = {
  entityType: string;
  entityId: string;
  operation?: "upsert" | "delete";
  payload?: Record<string, unknown>;
};

async function push(userId: string, mutation: Mutation, scopeKey = "personal") {
  const response = await app.request(`http://localhost/api/sync/v2/push?scopeKey=${encodeURIComponent(scopeKey)}`, {
    method: "POST",
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: JSON.stringify({
      scopeKey, deviceId: `device-${userId}`,
      mutations: [{ mutationId: randomUUID(), operation: "upsert", baseVersion: null, payload: {}, ...mutation }],
    }),
  });
  assert.equal(response.status, 200);
  return (await response.json() as { results: Array<{ status: string; code?: string }> }).results[0];
}

const row = (table: string, id: string) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as
  | Record<string, unknown>
  | undefined;

async function refused(table: string, id: string, userId: string, mutation: Mutation, scopeKey = "personal") {
  const before = row(table, id);
  const result = await push(userId, mutation, scopeKey);
  assert.deepEqual([result.status, result.code], ["conflict", "SCOPE_FORBIDDEN"], JSON.stringify(mutation));
  assert.deepEqual(row(table, id), before, "被拒绝的推送不能改任何字段");
}

async function applied(userId: string, mutation: Mutation, scopeKey = "personal") {
  const result = await push(userId, mutation, scopeKey);
  assert.equal(result.status, "applied", JSON.stringify(result));
}

const blobUrl = (id: string, scopeKey = "personal") =>
  `http://localhost/api/sync/v2/blob/${id}?scopeKey=${encodeURIComponent(scopeKey)}`;

/** 经真实路径建一个附件：元数据走推送，内容走二进制通道。 */
async function uploadAttachment(userId: string, noteId: string, scopeKey = "personal") {
  const id = randomUUID();
  const bytes = randomBytes(1024);
  await applied(userId, attachment(id, noteId, { size: bytes.length, hash: sha256(bytes) }), scopeKey);
  const response = await app.request(blobUrl(id, scopeKey), {
    method: "PUT", headers: { "X-User-Id": userId, "Content-Type": "application/octet-stream" }, body: new Uint8Array(bytes),
  });
  assert.equal(response.status, 200);
  return { id, bytes, hash: sha256(bytes) };
}

function attachment(id: string, noteId: string, extra: Record<string, unknown> = {}): Mutation {
  return {
    entityType: "attachment", entityId: id,
    payload: { id, noteId, filename: "secret.bin", mimeType: "application/octet-stream", size: 1024, ...extra },
  };
}

async function download(userId: string, id: string, scopeKey = "personal") {
  const response = await app.request(blobUrl(id, scopeKey), { headers: { "X-User-Id": userId } });
  return response.status === 200 ? sha256(Buffer.from(await response.arrayBuffer())) : response.status;
}

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  const schema = await import("../src/db/schema");
  db = schema.getDb();
  app = new Hono();
  app.route("/api/sync/v2/blob", (await import("../src/routes/sync-v2-blob")).default);
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);

  for (const id of [ALICE, BOB]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(id, id);
  }
  for (const workspaceId of [WORKSPACE, OTHER_WORKSPACE]) {
    db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '团队', ?)").run(workspaceId, ALICE);
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'owner')").run(workspaceId, ALICE);
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'editor')").run(workspaceId, BOB);
  }
  const notebook = (userId: string, workspaceId: string | null) => {
    const id = randomUUID();
    db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES (?, ?, ?, '本子')").run(id, userId, workspaceId);
    return id;
  };
  const note = (userId: string, workspaceId: string | null, notebookId: string) => {
    const id = randomUUID();
    db.prepare(`INSERT INTO notes (id, userId, workspaceId, notebookId, title, content, contentText)
      VALUES (?, ?, ?, ?, '笔记', '{}', '')`).run(id, userId, workspaceId, notebookId);
    return id;
  };
  const alicePersonal = notebook(ALICE, null);
  const teamNotebook = notebook(ALICE, WORKSPACE);
  notes.alice = note(ALICE, null, alicePersonal);
  notes.aliceSecond = note(ALICE, null, alicePersonal);
  notes.bob = note(BOB, null, notebook(BOB, null));
  notes.team = note(ALICE, WORKSPACE, teamNotebook);
  notes.teamSecond = note(ALICE, WORKSPACE, teamNotebook);
  notes.teamRestricted = note(ALICE, WORKSPACE, teamNotebook);
  notes.otherTeam = note(ALICE, OTHER_WORKSPACE, notebook(ALICE, OTHER_WORKSPACE));
  // Bob 是编辑者，但这篇团队笔记只给了只读。
  db.prepare("INSERT INTO note_acl (noteId, userId, permission) VALUES (?, ?, 'read')").run(notes.teamRestricted, BOB);
});

test("DCC-006: another account cannot take over an attachment by pushing its id onto their own note", async () => {
  const file = await uploadAttachment(ALICE, notes.alice);
  await refused("attachments", file.id, BOB, attachment(file.id, notes.bob));
  await refused("attachments", file.id, BOB, { entityType: "attachment", entityId: file.id, operation: "delete" }, SCOPE);
  assert.equal(await download(ALICE, file.id), file.hash, "原主人照常能读");
});

test("DCC-006: a team member cannot pull someone's personal attachment into the team", async () => {
  const file = await uploadAttachment(ALICE, notes.alice);
  await refused("attachments", file.id, BOB, attachment(file.id, notes.team, { workspaceId: WORKSPACE }), SCOPE);
  assert.equal(await download(BOB, file.id, SCOPE) === file.hash, false);
});

test("DCC-006: without edit rights on the note holding it, a member cannot move or delete a team attachment", async () => {
  const file = await uploadAttachment(ALICE, notes.teamRestricted, SCOPE);
  await refused("attachments", file.id, BOB, attachment(file.id, notes.team), SCOPE);
  // 删除时自称属于一篇自己能改的笔记，也不能放行。
  await refused("attachments", file.id, BOB, {
    entityType: "attachment", entityId: file.id, operation: "delete", payload: { id: file.id, noteId: notes.team },
  }, SCOPE);
});

test("DCC-006: a team attachment cannot be moved into a personal space or another team", async () => {
  const file = await uploadAttachment(ALICE, notes.team, SCOPE);
  await refused("attachments", file.id, BOB, attachment(file.id, notes.bob));
  await refused("attachments", file.id, BOB, attachment(file.id, notes.otherTeam), OTHER_SCOPE);
});

test("DCC-001: the owner and permitted editors can still rename, move and delete attachments", async () => {
  const mine = await uploadAttachment(ALICE, notes.alice);
  await applied(ALICE, attachment(mine.id, notes.aliceSecond, { filename: "renamed.bin" }));
  assert.equal(row("attachments", mine.id)?.noteId, notes.aliceSecond);
  assert.equal(row("attachments", mine.id)?.filename, "renamed.bin");
  await applied(ALICE, { entityType: "attachment", entityId: mine.id, operation: "delete" });
  assert.equal(row("attachments", mine.id), undefined);

  const team = await uploadAttachment(ALICE, notes.team, SCOPE);
  await applied(BOB, attachment(team.id, notes.teamSecond), SCOPE);
  assert.equal(row("attachments", team.id)?.noteId, notes.teamSecond);
  assert.equal(row("attachments", team.id)?.userId, ALICE, "挪动不改上传者");
  await applied(BOB, { entityType: "attachment", entityId: team.id, operation: "delete", payload: { noteId: notes.teamSecond } }, SCOPE);
  assert.equal(row("attachments", team.id), undefined);
});

test("DCC-006: note tags are checked against the note they are actually written to", async () => {
  const tagId = randomUUID();
  db.prepare("INSERT INTO tags (id, userId, name, workspaceId) VALUES (?, ?, '团队标签', ?)").run(tagId, ALICE, WORKSPACE);
  const result = await push(BOB, {
    entityType: "note_tag", entityId: `${notes.teamRestricted}:${tagId}`,
    payload: { noteId: notes.team, tagId },
  }, SCOPE);
  assert.deepEqual([result.status, result.code], ["conflict", "SCOPE_FORBIDDEN"]);
  assert.equal(db.prepare("SELECT 1 FROM note_tags WHERE noteId = ? AND tagId = ?").get(notes.teamRestricted, tagId), undefined);
});

test("DCC-006: a note cannot be created in or moved into a notebook outside the pushing space", async () => {
  const notebookOf = (noteId: string) => (row("notes", noteId) as { notebookId: string }).notebookId;
  const aliceNotebook = notebookOf(notes.alice);
  const bobNotebook = notebookOf(notes.bob);
  const note = (notebookId: string, extra: Record<string, unknown> = {}) =>
    ({ notebookId, title: "笔记", content: "{}", ...extra });

  const injected = randomUUID();
  await refused("notes", injected, BOB, { entityType: "note", entityId: injected, payload: note(aliceNotebook) });
  // 版本号对得上也不能挪进去；团队成员同样不能把团队笔记挪进别人的个人目录。
  for (const [noteId, scopeKey] of [[notes.bob, "personal"], [notes.team, SCOPE]]) {
    const result = await app.request(`http://localhost/api/sync/v2/push?scopeKey=${encodeURIComponent(scopeKey)}`, {
      method: "POST", headers: { "X-User-Id": BOB, "Content-Type": "application/json" },
      body: JSON.stringify({ scopeKey, deviceId: "device-move", mutations: [{
        mutationId: randomUUID(), entityType: "note", entityId: noteId, operation: "upsert",
        baseVersion: (row("notes", noteId) as { version: number }).version, payload: note(aliceNotebook),
      }] }),
    });
    const [moved] = (await result.json() as { results: Array<{ code?: string }> }).results;
    assert.equal(moved.code, "SCOPE_FORBIDDEN", scopeKey);
    assert.notEqual(notebookOf(noteId), aliceNotebook);
  }

  // 自己的目录里照常新建。
  const own = randomUUID();
  await applied(BOB, { entityType: "note", entityId: own, payload: note(bobNotebook) });
  assert.equal(notebookOf(own), bobNotebook);
});

test("DCC-006: knowing a diary id is not enough to overwrite it", async () => {
  const id = randomUUID();
  const diary = (contentText: string): Mutation => ({ entityType: "diary", entityId: id, payload: { contentText } });
  await applied(ALICE, diary("原文"));
  await refused("diaries", id, BOB, diary("改写"));
  await refused("diaries", id, BOB, diary("改写"), SCOPE);
  await applied(ALICE, diary("本人修改"));
  assert.equal(row("diaries", id)?.contentText, "本人修改");

  const teamId = randomUUID();
  await applied(ALICE, { entityType: "diary", entityId: teamId, payload: { contentText: "团队说说" } }, SCOPE);
  await refused("diaries", teamId, BOB, { entityType: "diary", entityId: teamId, payload: { contentText: "搬走" } });
  await refused("diaries", teamId, BOB, { entityType: "diary", entityId: teamId, payload: { contentText: "搬走" } }, OTHER_SCOPE);
});

test("DCC-006: knowing a mindmap id is not enough to overwrite it", async () => {
  const id = randomUUID();
  const mindmap = (title: string, extra: Record<string, unknown> = {}): Mutation =>
    ({ entityType: "mindmap", entityId: id, payload: { title, data: `{"root":"${title}"}`, ...extra } });
  await applied(ALICE, mindmap("原图"));
  await refused("mindmaps", id, BOB, mindmap("改写"));
  await refused("mindmaps", id, BOB, mindmap("改写"), SCOPE);
  await applied(ALICE, mindmap("本人修改", { baseUpdatedAt: row("mindmaps", id)?.updatedAt }));
  assert.equal(row("mindmaps", id)?.title, "本人修改");

  const teamId = randomUUID();
  await applied(ALICE, { entityType: "mindmap", entityId: teamId, payload: { title: "团队图", data: "{}" } }, SCOPE);
  await refused("mindmaps", teamId, BOB, { entityType: "mindmap", entityId: teamId, payload: { title: "搬走", data: "{}" } });
});

test("DCC-006: knowing a reminder id is not enough to change it", async () => {
  const task = async (userId: string) => {
    const id = randomUUID();
    await applied(userId, { entityType: "task", entityId: id, payload: { title: "事项" } });
    return id;
  };
  const aliceTask = await task(ALICE);
  const bobTask = await task(BOB);
  const id = randomUUID();
  const reminder = (taskId: string, offsetMinutes: number, enabled = true): Mutation =>
    ({ entityType: "task_reminder", entityId: id, payload: { taskId, offsetMinutes, enabled } });
  await applied(ALICE, reminder(aliceTask, 30));
  await refused("task_reminders", id, BOB, reminder(bobTask, 999, false));
  await applied(ALICE, reminder(aliceTask, 60));
  assert.equal(row("task_reminders", id)?.offsetMinutes, 60);
});
