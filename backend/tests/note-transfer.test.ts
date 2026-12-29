import assert from "node:assert/strict";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-note-transfer-"));
process.env.DB_PATH = path.join(tempDir, "test.db");
process.env.ELECTRON_USER_DATA = tempDir;
process.env.JWT_SECRET = "note-transfer-test-secret";

const { closeDb, getDb } = await import("../src/db/schema.js");
const { initAuditTables } = await import("../src/services/audit.js");
const {
  executeNoteTransfer,
  NoteTransferError,
  previewNoteTransfer,
} = await import("../src/services/noteTransfer.js");
const { getAttachmentsDir } = await import("../src/services/attachment-storage.js");

const { tagsRepository } = await import("../src/repositories/tagsRepository.js");
const { noteTagsRepository } = await import("../src/repositories/noteTagsRepository.js");
const { applyMutation } = await import("../src/sync/apply.js");
const { applyRemoteChanges } = await import("../src/sync/applyLocal.js");
const { assertSyncMutationAccess, resolveAuthorizedScope } = await import("../src/sync/scope.js");
const { coalesceMutations } = await import("../src/sync/push.js");
const { listPendingMutationBatch } = await import("../src/sync/outbox.js");
const { createProfile, switchActiveProfile } = await import("../src/sync/profile.js");
const { ensureDevice } = await import("../src/sync/device.js");
const { ensureNormalizedSearchFts } = await import("../src/lib/searchIndex.js");

const db = getDb();
initAuditTables();

const NOTE_ONE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOTE_TWO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ATTACHMENT = "11111111-1111-4111-8111-111111111111";

function resetDb() {
  db.pragma("foreign_keys = OFF");
  for (const table of [
    "sync_outbox",
    "sync_profiles",
    "audit_logs",
    "note_links",
    "attachment_references",
    "note_tags",
    "tags",
    "attachments",
    "notes",
    "notebooks",
    "workspace_members",
    "workspaces",
    "users",
  ]) {
    try { db.prepare(`DELETE FROM ${table}`).run(); } catch { /* optional table */ }
  }
  db.pragma("foreign_keys = ON");
  fs.rmSync(getAttachmentsDir(), { recursive: true, force: true });
  fs.mkdirSync(getAttachmentsDir(), { recursive: true });
}

function seedUser(id: string, username = id) {
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(id, username);
}

function seedWorkspace(id: string, ownerId: string, role: "owner" | "admin" | "editor" = "owner") {
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, ?, ?)").run(id, id, ownerId);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(id, ownerId, role);
}

function seedNotebook(id: string, userId: string, workspaceId: string | null, name = id) {
  db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES (?, ?, ?, ?)")
    .run(id, userId, workspaceId, name);
}

function seedNote(input: {
  id: string;
  userId: string;
  workspaceId: string | null;
  notebookId: string;
  title?: string;
  content?: string;
  version?: number;
  locked?: boolean;
}) {
  db.prepare(`
    INSERT INTO notes (
      id, userId, workspaceId, notebookId, title, content, contentText,
      contentFormat, version, isLocked
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'tiptap', ?, ?)
  `).run(
    input.id,
    input.userId,
    input.workspaceId,
    input.notebookId,
    input.title || input.id,
    input.content || JSON.stringify({ type: "doc", content: [] }),
    input.title || input.id,
    input.version || 1,
    input.locked ? 1 : 0,
  );
}

function seedAttachment(noteId: string, userId: string, workspaceId: string | null, id: string, body = "file") {
  const rel = `2026/07/${id}.txt`;
  const abs = path.join(getAttachmentsDir(), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
  db.prepare(`
    INSERT INTO attachments (
      id, noteId, userId, workspaceId, filename, mimeType, size, path, uploadSource
    ) VALUES (?, ?, ?, ?, ?, 'text/plain', ?, ?, 'test')
  `).run(id, noteId, userId, workspaceId, `${id}.txt`, Buffer.byteLength(body), rel);
}

beforeEach(resetDb);

after(() => {
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("preview rejects a mixed-source batch", async () => {
  seedUser("u1");
  seedWorkspace("w1", "u1");
  seedNotebook("p", "u1", null);
  seedNotebook("team", "u1", "w1");
  seedNote({ id: "personal-note", userId: "u1", workspaceId: null, notebookId: "p" });
  seedNote({ id: "team-note", userId: "u1", workspaceId: "w1", notebookId: "team" });

  await assert.rejects(
    () => previewNoteTransfer({
      actorUserId: "u1",
      sourceNoteIds: ["personal-note", "team-note"],
      targetWorkspaceId: "w1",
      targetNotebookId: "team",
      mode: "copy",
    }),
    (error: unknown) => error instanceof NoteTransferError && error.code === "MIXED_SOURCE_WORKSPACES",
  );
});

test("copies a personal batch to a team with new ids, attachments, tags and internal links", async () => {
  seedUser("u1");
  seedWorkspace("w1", "u1");
  seedNotebook("personal", "u1", null);
  seedNotebook("target", "u1", "w1");
  seedNote({
    id: NOTE_ONE,
    userId: "u1",
    workspaceId: null,
    notebookId: "personal",
    title: "One",
    content: `note://${NOTE_TWO} /api/attachments/${ATTACHMENT}`,
  });
  seedNote({ id: NOTE_TWO, userId: "u1", workspaceId: null, notebookId: "personal", title: "Two" });
  seedAttachment(NOTE_ONE, "u1", null, ATTACHMENT, "hello");
  db.prepare("INSERT INTO tags (id, userId, workspaceId, name, color) VALUES ('tag-1', 'u1', NULL, '迁移', '#123456')").run();
  db.prepare("INSERT INTO note_tags (noteId, tagId) VALUES (?, 'tag-1')").run(NOTE_ONE);

  const preview = await previewNoteTransfer({
    actorUserId: "u1",
    sourceNoteIds: [NOTE_ONE, NOTE_TWO],
    targetWorkspaceId: "w1",
    targetNotebookId: "target",
    mode: "copy",
  });
  assert.equal(preview.canExecute, true);
  assert.equal(preview.noteCount, 2);
  assert.equal(preview.attachmentCount, 1);
  assert.equal(preview.internalNoteLinkCount, 1);

  const result = await executeNoteTransfer({
    actorUserId: "u1",
    sourceNoteIds: [NOTE_ONE, NOTE_TWO],
    targetWorkspaceId: "w1",
    targetNotebookId: "target",
    mode: "copy",
    expectedVersions: preview.sourceVersions,
  });

  assert.equal(result.copiedNoteCount, 2);
  assert.equal(result.copiedAttachmentCount, 1);
  assert.equal(result.internalNoteLinkCount, 1);
  const one = result.items.find((item) => item.sourceNoteId === NOTE_ONE)!;
  const two = result.items.find((item) => item.sourceNoteId === NOTE_TWO)!;
  assert.notEqual(one.targetNoteId, NOTE_ONE);
  const copiedOne = db.prepare("SELECT * FROM notes WHERE id = ?").get(one.targetNoteId) as any;
  assert.equal(copiedOne.workspaceId, "w1");
  assert.equal(copiedOne.notebookId, "target");
  assert.match(copiedOne.content, new RegExp(`note://${two.targetNoteId}`));
  assert.doesNotMatch(copiedOne.content, new RegExp(ATTACHMENT));

  const copiedAttachment = db.prepare("SELECT * FROM attachments WHERE noteId = ?").get(one.targetNoteId) as any;
  assert.ok(copiedAttachment);
  assert.equal(copiedAttachment.workspaceId, "w1");
  assert.equal(fs.readFileSync(path.join(getAttachmentsDir(), copiedAttachment.path), "utf8"), "hello");
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM note_tags WHERE noteId = ?").get(one.targetNoteId) as any).c, 1);
  assert.equal((db.prepare("SELECT isTrashed FROM notes WHERE id = ?").get(NOTE_ONE) as any).isTrashed, 0);
});

test("moves a team note to personal only after the target copy verifies", async () => {
  seedUser("u1");
  seedWorkspace("w1", "u1");
  seedNotebook("source", "u1", "w1");
  seedNotebook("personal", "u1", null);
  seedNote({ id: "team-note", userId: "u1", workspaceId: "w1", notebookId: "source", version: 7 });

  db.exec(`
    INSERT INTO tags (id,userId,workspaceId,name) VALUES ('team-tag','u1','w1','团队标签');
    INSERT INTO note_tags (noteId, tagId) VALUES ('team-note','team-tag');
  `);
  const preview = await previewNoteTransfer({
    actorUserId: "u1",
    sourceNoteIds: ["team-note"],
    targetWorkspaceId: null,
    targetNotebookId: "personal",
    mode: "move",
  });
  assert.equal(preview.canExecute, true);
  assert.deepEqual(preview.sourceVersions, { "team-note": 7 });

  const result = await executeNoteTransfer({
    actorUserId: "u1",
    sourceNoteIds: ["team-note"],
    targetWorkspaceId: null,
    targetNotebookId: "personal",
    mode: "move",
    expectedVersions: preview.sourceVersions,
  });
  assert.equal(result.movedSourceNoteCount, 1);
  const source = db.prepare("SELECT isTrashed, version FROM notes WHERE id = 'team-note'").get() as any;
  assert.equal(source.isTrashed, 1);
  assert.equal(source.version, 8);
  const target = db.prepare("SELECT workspaceId, notebookId, isTrashed FROM notes WHERE id = ?")
    .get(result.items[0].targetNoteId) as any;
  assert.equal(target.workspaceId, null);
  assert.equal(target.notebookId, "personal");
  assert.equal(target.isTrashed, 0);
  const [personal] = noteTagsRepository.listTagsByNoteId(result.items[0].targetNoteId);
  assert.equal(personal.workspaceId, null);
  assert.equal(personal.name, "团队标签");
  assert.deepEqual(tagsRepository.listByUser("u1", "w1"), []);
});

test("blocks move when an attachment object is missing and leaves the source untouched", async () => {
  seedUser("u1");
  seedWorkspace("w1", "u1");
  seedNotebook("personal", "u1", null);
  seedNotebook("target", "u1", "w1");
  seedNote({ id: "n1", userId: "u1", workspaceId: null, notebookId: "personal", version: 3 });
  db.prepare(`
    INSERT INTO attachments (
      id, noteId, userId, workspaceId, filename, mimeType, size, path, uploadSource
    ) VALUES ('missing-att', 'n1', 'u1', NULL, 'missing.txt', 'text/plain', 1, 'missing/file.txt', 'test')
  `).run();

  const preview = await previewNoteTransfer({
    actorUserId: "u1",
    sourceNoteIds: ["n1"],
    targetWorkspaceId: "w1",
    targetNotebookId: "target",
    mode: "move",
  });
  assert.equal(preview.canExecute, false);
  assert.ok(preview.blockers.some((item) => item.code === "ATTACHMENT_FILE_MISSING"));
  await assert.rejects(
    () => executeNoteTransfer({
      actorUserId: "u1",
      sourceNoteIds: ["n1"],
      targetWorkspaceId: "w1",
      targetNotebookId: "target",
      mode: "move",
      expectedVersions: preview.sourceVersions,
    }),
    NoteTransferError,
  );
  assert.equal((db.prepare("SELECT isTrashed FROM notes WHERE id = 'n1'").get() as any).isTrashed, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM notes WHERE notebookId = 'target'").get() as any).c, 0);
});

function seedTaggedMove() {
  seedUser("u1");
  seedWorkspace("w1", "u1");
  seedNotebook("personal", "u1", null);
  seedNotebook("target", "u1", "w1");
  seedNote({ id: NOTE_ONE, userId: "u1", workspaceId: null, notebookId: "personal", content: "移动正文" });
  db.prepare("INSERT INTO tags (id,userId,name,color) VALUES ('personal-tag','u1','Test','#123456')").run();
  db.prepare("INSERT INTO note_tags (noteId,tagId) VALUES (?,'personal-tag')").run(NOTE_ONE);
  return {
    actorUserId: "u1", sourceNoteIds: [NOTE_ONE], targetWorkspaceId: "w1",
    targetNotebookId: "target", mode: "move" as const, includeTags: true,
  };
}

test("DCC-007: 移动后原标签不计回收站和跨空间误绑，恢复后重新计入", async () => {
  const input = seedTaggedMove();
  const result = await executeNoteTransfer({ ...input, includeTags: false });
  const targetId = result.items[0].targetNoteId;
  assert.deepEqual(noteTagsRepository.listTagsByNoteId(targetId), []);
  assert.deepEqual(tagsRepository.listByUser("u1"), []);
  assert.equal(tagsRepository.listByUser("u1", null, true)[0].noteCount, 0);
  // 模拟旧版本误绑，仍不能为个人空间增加计数。
  db.prepare("INSERT INTO note_tags (noteId,tagId) VALUES (?,'personal-tag')").run(targetId);
  assert.equal(tagsRepository.getByIdWithCount("personal-tag")?.noteCount, 0);
  assert.deepEqual(await tagsRepository.listByUserAsync("u1"), []);
  db.prepare("UPDATE notes SET isTrashed=0, trashedAt=NULL WHERE id=?").run(NOTE_ONE);
  assert.equal(tagsRepository.listByUser("u1")[0].noteCount, 1);
  assert.equal((await tagsRepository.getByIdWithCountAsync("personal-tag"))?.noteCount, 1);
});

test("DCC-006: 移动复用目标空间其他成员的同名标签并保留颜色", async () => {
  const input = seedTaggedMove();
  seedUser("u2");
  db.exec(`
    INSERT INTO workspace_members (workspaceId,userId,role) VALUES ('w1','u2','editor');
    INSERT INTO tags (id,userId,workspaceId,name,color) VALUES ('existing','u2','w1',' test ','#abcdef');
  `);
  const result = await executeNoteTransfer(input);
  assert.equal(result.copiedTagCount, 0);
  assert.deepEqual(noteTagsRepository.listNoteIdsByTagFilter(["existing"]), [result.items[0].targetNoteId]);
  assert.equal(tagsRepository.listByUser("u1", "w1")[0].color, "#abcdef");
  assert.deepEqual(tagsRepository.listByUser("u1"), []);
});

test("DCC-006: 禁止转移不属于源账号的个人标签", async () => {
  const input = seedTaggedMove();
  seedUser("u2");
  db.exec("UPDATE tags SET userId='u2' WHERE id='personal-tag'");
  await assert.rejects(executeNoteTransfer(input), { code: "SOURCE_TAG_FORBIDDEN", status: 403 });
  assert.deepEqual(tagsRepository.listByUser("u1", "w1", true), []);
  assert.equal(db.prepare("SELECT isTrashed FROM notes WHERE id=?").pluck().get(NOTE_ONE), 0);
});

test("DCC-002: 带标签移动先入队目标标签再入队关联，服务端接受并能按标签读取正文", async (t) => {
  const input = seedTaggedMove();
  const serverPath = path.join(tempDir, "server.db");
  await db.backup(serverPath);
  const server = new Database(serverPath);
  t.after(() => server.close());
  ensureNormalizedSearchFts(server);
  const replicaPath = path.join(tempDir, "replica.db");
  await db.backup(replicaPath);
  const replica = new Database(replicaPath);
  t.after(() => replica.close());
  ensureNormalizedSearchFts(replica);
  server.exec("DELETE FROM sync_changes_v2");
  const profile = createProfile(db, { name: "测试", serverUrl: "http://sync.test" });
  switchActiveProfile(db, profile.id);
  db.prepare("UPDATE sync_profiles SET bootstrapStatus='ready',localUserId='u1' WHERE id=?").run(profile.id);
  const device = ensureDevice(db, { profileId: profile.id, platform: "win32" });

  const result = await executeNoteTransfer(input);
  const targetId = result.items[0].targetNoteId;
  const scope = resolveAuthorizedScope(server, "u1", "workspace:w1", "write");
  const rows = coalesceMutations(listPendingMutationBatch(db, 100, profile.id, scope.scopeKey, false));
  for (const row of rows) {
    if (row.entityType === "knowledge_tree_node" || row.entityType === "attachment_organization") continue;
    assertSyncMutationAccess(server, "u1", scope, { ...row, entityType: row.entityType });
    const ack = server.transaction(() => applyMutation(server, {
      ...row, userId: "u1", workspaceId: scope.workspaceId, deviceId: device.id,
    }))();
    assert.equal(ack.status, "applied");
  }
  assert.deepEqual(rows.map(row => row.entityType), ["note", "tag", "note_tag"]);
  const [tag] = tagsRepository.listByUser("u1", "w1");
  assert.equal(tag.noteCount, 1);
  assert.equal(result.copiedTagCount, 1);
  assert.deepEqual(noteTagsRepository.listNoteIdsByTagFilter([tag.id]), [targetId]);
  const feed = server.prepare(`
    SELECT entityType,entityId,operation FROM sync_changes_v2
    WHERE workspaceId='w1' AND entityType IN ('note','tag','note_tag') ORDER BY sequence
  `).all() as Array<{ entityType: "note" | "tag" | "note_tag"; entityId: string; operation: "upsert" }>;
  const changes = feed.map(item => {
    if (item.entityType === "note_tag") return item;
    const table = item.entityType === "note" ? "notes" : "tags";
    return { ...item, payload: server.prepare(`SELECT * FROM ${table} WHERE id=?`).get(item.entityId) as Record<string, unknown> };
  });
  const applied = applyRemoteChanges(replica, changes, { userId: "u1", workspaceId: "w1" });
  assert.deepEqual(applied.pendingConflicts, []);
  for (const target of [server, replica]) {
    assert.deepEqual(target.prepare(`
      SELECT n.id, n.content, t.name, t.color FROM notes n
      JOIN note_tags nt ON nt.noteId=n.id JOIN tags t ON t.id=nt.tagId
      WHERE t.id=? AND n.workspaceId='w1' AND t.workspaceId=n.workspaceId
    `).all(tag.id), [{ id: targetId, content: "移动正文", name: "Test", color: "#123456" }]);
  }
  assert.throws(() => applyMutation(server, {
    userId: "u1", workspaceId: "w1", deviceId: device.id, mutationId: "wrong-scope",
    entityType: "note_tag", entityId: targetId + ":personal-tag", operation: "upsert",
  }), { code: "MISSING_DEPENDENCY" });
});
