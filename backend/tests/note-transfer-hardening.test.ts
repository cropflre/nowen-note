import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-note-transfer-hardening-"));
process.env.DB_PATH = path.join(tempDir, "test.db");
process.env.ELECTRON_USER_DATA = tempDir;
process.env.JWT_SECRET = "note-transfer-hardening-test-secret";

const { closeDb, getDb } = await import("../src/db/schema.js");
const { initAuditTables } = await import("../src/services/audit.js");
const { getAttachmentsDir } = await import("../src/services/attachment-storage.js");
const { executeNoteTransferSafe } = await import("../src/services/noteTransferSafety.js");
const { NoteTransferError } = await import("../src/services/noteTransfer.js");
const noteTransfersRouter = (await import("../src/routes/note-transfers.js")).default;

const db = getDb();
initAuditTables();

const NOTE_ONE = "11111111-1111-4111-8111-111111111111";
const NOTE_TWO = "22222222-2222-4222-8222-222222222222";
const ATTACHMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function resetDb() {
  db.pragma("foreign_keys = OFF");
  for (const table of [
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

function seedBase() {
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES ('u1', 'u1', 'x')").run();
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('w1', 'Team', 'u1')").run();
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('w1', 'u1', 'owner')").run();
  db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES ('personal', 'u1', NULL, 'Personal')").run();
  db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES ('team', 'u1', 'w1', 'Team')").run();
}

function seedNote(id: string, workspaceId: string | null, notebookId: string, content: string, version = 1) {
  db.prepare(`
    INSERT INTO notes (
      id, userId, workspaceId, notebookId, title, content, contentText, contentFormat, version
    ) VALUES (?, 'u1', ?, ?, ?, ?, ?, 'markdown', ?)
  `).run(id, workspaceId, notebookId, id, content, content, version);
}

beforeEach(() => {
  resetDb();
  seedBase();
});

after(() => {
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("move execution rejects an empty or partial preview version map", async () => {
  seedNote(NOTE_ONE, "w1", "team", "body", 7);

  await assert.rejects(
    () => executeNoteTransferSafe({
      actorUserId: "u1",
      sourceNoteIds: [NOTE_ONE],
      targetWorkspaceId: null,
      targetNotebookId: "personal",
      mode: "move",
      expectedVersions: {},
    }),
    (error: unknown) => error instanceof NoteTransferError
      && error.code === "TRANSFER_PREVIEW_REQUIRED"
      && error.status === 409,
  );
  const source = db.prepare("SELECT isTrashed, version FROM notes WHERE id = ?").get(NOTE_ONE) as any;
  assert.equal(source.isTrashed, 0);
  assert.equal(source.version, 7);
});

test("copied contentText follows rewritten note and attachment ids", async () => {
  const sourceContent = `[[note:${NOTE_TWO}|Two]] /api/attachments/${ATTACHMENT}`;
  seedNote(NOTE_ONE, null, "personal", sourceContent);
  seedNote(NOTE_TWO, null, "personal", "Two");

  const relativePath = `2026/07/${ATTACHMENT}.txt`;
  const absolutePath = path.join(getAttachmentsDir(), relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, "hello");
  db.prepare(`
    INSERT INTO attachments (
      id, noteId, userId, workspaceId, filename, mimeType, size, path, uploadSource
    ) VALUES (?, ?, 'u1', NULL, 'hello.txt', 'text/plain', 5, ?, 'test')
  `).run(ATTACHMENT, NOTE_ONE, relativePath);

  const result = await executeNoteTransferSafe({
    actorUserId: "u1",
    sourceNoteIds: [NOTE_ONE, NOTE_TWO],
    targetWorkspaceId: "w1",
    targetNotebookId: "team",
    mode: "copy",
  });
  const copiedOne = result.items.find((item) => item.sourceNoteId === NOTE_ONE)!;
  const copiedTwo = result.items.find((item) => item.sourceNoteId === NOTE_TWO)!;
  const target = db.prepare("SELECT content, contentText FROM notes WHERE id = ?").get(copiedOne.targetNoteId) as any;
  const copiedAttachment = db.prepare("SELECT id FROM attachments WHERE noteId = ?").get(copiedOne.targetNoteId) as any;

  assert.match(target.content, new RegExp(copiedTwo.targetNoteId));
  assert.match(target.contentText, new RegExp(copiedTwo.targetNoteId));
  assert.match(target.content, new RegExp(copiedAttachment.id));
  assert.match(target.contentText, new RegExp(copiedAttachment.id));
  assert.doesNotMatch(target.contentText, new RegExp(ATTACHMENT));
});

test("personal API tokens cannot preview or execute cross-space transfers", async () => {
  const response = await noteTransfersRouter.request("http://localhost/preview", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": "u1",
      "X-Auth-Mode": "api-token",
    },
    body: JSON.stringify({
      sourceNoteIds: [NOTE_ONE],
      targetWorkspaceId: "w1",
      targetNotebookId: "team",
      mode: "copy",
    }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json() as any).code, "INTERACTIVE_LOGIN_REQUIRED");
});

const folderRequest = {
  sourceNotebookIds: ["child", "personal"],
  targetWorkspaceId: "w1",
  targetNotebookId: "",
  mode: "move",
};

function seedFolders() {
  db.exec(`
    INSERT INTO notebooks (id, userId, name, parentId) VALUES
      ('child', 'u1', 'Child', 'personal'), ('empty', 'u1', 'Empty', 'child'), ('other', 'u1', 'Other', NULL);
  `);
  seedNote(NOTE_ONE, null, "personal", `note://${NOTE_TWO} /api/attachments/${ATTACHMENT}`, 3);
  seedNote(NOTE_TWO, null, "child", "Nested");
  db.prepare("INSERT INTO tags (id,userId,name) VALUES ('shared','u1','共同标签')").run();
  db.prepare("INSERT INTO note_tags (noteId,tagId) VALUES (?,'shared'),(?,'shared')").run(NOTE_ONE, NOTE_TWO);
  seedNote("trash", null, "child", "Already trashed");
  db.exec("UPDATE notes SET isTrashed=1 WHERE id='trash'");
  fs.writeFileSync(path.join(getAttachmentsDir(), "nested.txt"), "hello");
  db.prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path)
    VALUES (?, ?, 'u1', 'nested.txt', 'text/plain', 5, 'nested.txt')`).run(ATTACHMENT, NOTE_ONE);
}

async function postTransfer(path: string, data: object) {
  const response = await noteTransfersRouter.request("http://localhost/" + path, {
    method: "POST", headers: { "X-User-Id": "u1", "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return { status: response.status, body: await response.json() as any };
}

test("DCC-007: folder move preserves nested and empty folders, links and attachments and restores only moved nodes", async () => {
  seedFolders();
  const preview = await postTransfer("preview", folderRequest);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.notebookCount, 3);
  assert.equal(preview.body.noteCount, 2);
  assert.ok(preview.body.folderRevision);
  const result = await postTransfer("", { ...folderRequest, expectedVersions: preview.body.sourceVersions,
    expectedFolderRevision: preview.body.folderRevision });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.copiedNotebookCount, 3);
  assert.equal(result.body.copiedTagCount, 1);
  const { tagsRepository } = await import("../src/repositories/tagsRepository.js");
  assert.deepEqual(tagsRepository.listByUser("u1"), []);
  assert.deepEqual(tagsRepository.listByUser("u1", "w1").map(tag => [tag.name, tag.noteCount]), [["共同标签", 2]]);
  const target = db.prepare(`SELECT a.id AS root, b.id AS child FROM notebooks a
    JOIN notebooks b ON b.parentId=a.id JOIN notebooks c ON c.parentId=b.id
    WHERE a.workspaceId='w1' AND a.parentId IS NULL AND a.name='Personal' AND b.name='Child' AND c.name='Empty'`).get() as any;
  const copied = db.prepare(`SELECT n.content, att.path, att.id FROM notes n JOIN attachments att ON att.noteId=n.id
    WHERE n.notebookId=? AND n.workspaceId='w1' AND att.workspaceId='w1'`).get(target.root) as any;
  const nested = db.prepare("SELECT id FROM notes WHERE notebookId=? AND content='Nested'").get(target.child) as any;
  assert.equal(copied.content, `note://${nested.id} /api/attachments/${copied.id}`);
  assert.equal(fs.readFileSync(path.join(getAttachmentsDir(), copied.path), "utf8"), "hello");
  assert.equal(db.prepare("SELECT count(*) FROM notebooks WHERE isDeleted=1").pluck().get(), 3);
  assert.equal(db.prepare("SELECT isTrashed FROM notes WHERE id=?").pluck().get(NOTE_ONE), 1);
  const { restoreKnowledgeNode } = await import("../src/services/knowledgeTreeRestore.js");
  const restored = restoreKnowledgeNode({ db, actorUserId: "u1", nodeId: "notebook:personal" });
  assert.equal(restored.restoredNodeIds.length, 5);
  assert.equal(tagsRepository.getByIdWithCount("shared")?.noteCount, 2);
  assert.equal(db.prepare("SELECT isTrashed FROM notes WHERE id='trash'").pluck().get(), 1);
});

test("DCC-004: folder execution rejects missing versions and any subtree change after preview", async () => {
  seedFolders();
  const { body } = await postTransfer("preview", folderRequest);
  const confirmed = { ...folderRequest, expectedVersions: body.sourceVersions, expectedFolderRevision: body.folderRevision };
  assert.equal((await postTransfer("", { ...confirmed, expectedVersions: {} })).status, 409);
  assert.equal((await postTransfer("", { ...confirmed, expectedFolderRevision: undefined })).status, 409);
  db.exec("UPDATE notebooks SET name='Changed' WHERE id='empty'");
  assert.equal((await postTransfer("", confirmed)).status, 409);
  db.exec("UPDATE notebooks SET name='Empty' WHERE id='empty'");
  seedNote("new", null, "child", "New");
  assert.equal((await postTransfer("", confirmed)).status, 409);
  assert.equal(db.prepare("SELECT count(*) FROM notebooks WHERE workspaceId='w1'").pluck().get(), 1);
  assert.equal(db.prepare("SELECT count(*) FROM notes WHERE isTrashed=0").pluck().get(), 3);
});

test("DCC-006: folder transfer denies foreign, protected and read-only scopes before disclosing descendants", async () => {
  seedFolders();
  db.exec(`INSERT INTO users (id,username,passwordHash) VALUES ('other','other','x');
    INSERT INTO notebooks (id,userId,name) VALUES ('private','other','Secret');`);
  const denied = await postTransfer("preview", { ...folderRequest, sourceNotebookIds: ["private"] });
  assert.equal(denied.status, 403);
  assert.ok(!JSON.stringify(denied.body).includes("Secret"));
  db.exec("INSERT INTO notebook_passwords (notebookId,passwordHash) VALUES ('personal','x')");
  assert.equal((await postTransfer("preview", { ...folderRequest, sourceNotebookIds: ["child"] })).status, 403);
  db.exec("DELETE FROM notebook_passwords; UPDATE workspace_members SET role='viewer' WHERE workspaceId='w1'");
  const blocked = await postTransfer("preview", folderRequest);
  assert.equal(blocked.body.canExecute, false);
  assert.equal(blocked.body.blockers[0].code, "TARGET_WORKSPACE_FORBIDDEN");
});

test("folder copy from a team preserves nested documents and never merges same-name directories", async () => {
  seedNote(NOTE_ONE, "w1", "team", "One");
  seedNote(NOTE_TWO, "w1", "team", "Two");
  db.prepare("UPDATE knowledge_tree_nodes SET parentId=? WHERE id=?").run("note:" + NOTE_ONE, "note:" + NOTE_TWO);
  db.exec("INSERT INTO notebooks (id,userId,parentId,name) VALUES ('existing','u1','personal','Team')");
  const request = { mode: "copy", sourceNotebookIds: ["team"], targetNotebookId: "personal", targetWorkspaceId: null };
  const { body } = await postTransfer("preview", request);
  const result = await postTransfer("", { ...request, expectedVersions: body.sourceVersions, expectedFolderRevision: body.folderRevision });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(db.prepare("SELECT count(*) FROM notebooks WHERE parentId='personal' AND name='Team'").pluck().get(), 2);
  assert.equal(db.prepare("SELECT count(*) FROM notes WHERE notebookId='existing'").pluck().get(), 0);
  assert.equal(db.prepare("SELECT count(*) FROM notes WHERE notebookId='team' AND isTrashed=0").pluck().get(), 2);
  assert.equal(db.prepare(`SELECT count(*) FROM knowledge_tree_nodes WHERE scopeKey='personal:u1'
    AND resourceType='note' AND parentId LIKE 'note:%'`).pluck().get(), 1);
});

test("a mid-move failure rolls back both trees and cleans up staged attachments", async () => {
  seedFolders();
  const { body } = await postTransfer("preview", folderRequest);
  db.exec(`CREATE TEMP TRIGGER fail_folder_transfer BEFORE UPDATE OF isDeleted ON notebooks
    WHEN NEW.id='child' BEGIN SELECT RAISE(IGNORE); END`);
  try {
    const result = await postTransfer("", { ...folderRequest, expectedVersions: body.sourceVersions, expectedFolderRevision: body.folderRevision });
    assert.equal(result.status, 409);
    assert.equal(db.prepare("SELECT count(*) FROM notebooks WHERE workspaceId='w1' OR isDeleted=1").pluck().get(), 1);
    assert.equal(db.prepare("SELECT count(*) FROM notes WHERE workspaceId='w1'").pluck().get(), 0);
    assert.equal(db.prepare("SELECT count(*) FROM notes WHERE isTrashed=0").pluck().get(), 2);
    assert.equal(db.prepare("SELECT count(*) FROM tags WHERE workspaceId='w1'").pluck().get(), 0);
    assert.equal(db.prepare("SELECT count(*) FROM note_tags WHERE tagId='shared'").pluck().get(), 2);
    assert.deepEqual(fs.readdirSync(getAttachmentsDir(), { recursive: true }).filter(p => String(p).endsWith(".txt")), ["nested.txt"]);
  } finally {
    db.exec("DROP TRIGGER fail_folder_transfer");
  }
});

test("folder preview blocks locked moves, missing attachments and unsupported document storage", async () => {
  seedFolders();
  db.prepare("UPDATE notes SET isLocked=1 WHERE id=?").run(NOTE_ONE);
  fs.unlinkSync(path.join(getAttachmentsDir(), "nested.txt"));
  db.prepare("UPDATE notes SET note_type='sheet' WHERE id=?").run(NOTE_TWO);
  const { body } = await postTransfer("preview", folderRequest);
  assert.equal(body.canExecute, false);
  assert.deepEqual(body.blockers.map((b: { code: string }) => b.code).sort(),
    ["ATTACHMENT_FILE_MISSING", "SOURCE_NOTE_LOCKED", "UNSUPPORTED_FOLDER_NOTE"]);
});

test("multiple independently selected empty folders can be copied into an empty workspace", async () => {
  db.exec("DELETE FROM notebooks WHERE id='team'; INSERT INTO notebooks (id,userId,name) VALUES ('another','u1','Empty')");
  const request = { ...folderRequest, mode: "copy", sourceNotebookIds: ["personal", "another"] };
  const { body } = await postTransfer("preview", request);
  assert.equal(body.noteCount, 0);
  assert.equal(body.notebookCount, 2);
  const result = await postTransfer("", { ...request, expectedFolderRevision: body.folderRevision, expectedVersions: {} });
  assert.equal(result.status, 201);
  assert.equal(db.prepare("SELECT count(*) FROM notebooks WHERE workspaceId='w1' AND parentId IS NULL").pluck().get(), 2);
});

test("folder transfer rechecks permission after preview and never copies a foreign attachment", async () => {
  seedFolders();
  const { body } = await postTransfer("preview", folderRequest);
  db.exec("UPDATE workspace_members SET role='viewer' WHERE workspaceId='w1'");
  const result = await postTransfer("", { ...folderRequest, expectedVersions: body.sourceVersions, expectedFolderRevision: body.folderRevision });
  assert.equal(result.status, 403);
  db.exec("UPDATE workspace_members SET role='owner'; UPDATE attachments SET workspaceId='w1'");
  const denied = await postTransfer("preview", folderRequest);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "SOURCE_ATTACHMENT_FORBIDDEN");
  assert.equal(db.prepare("SELECT count(*) FROM notebooks WHERE workspaceId='w1'").pluck().get(), 1);
});

test("a folder with more than 100 notes is copied in one batch without truncation", async () => {
  for (let i = 0; i < 101; i++) seedNote("doc-" + i, null, "personal", "body-" + i);
  const request = { ...folderRequest, mode: "copy", sourceNotebookIds: ["personal"] };
  const { body } = await postTransfer("preview", request);
  assert.equal(body.noteCount, 101);
  const result = await postTransfer("", { ...request, expectedFolderRevision: body.folderRevision, expectedVersions: body.sourceVersions });
  assert.equal(result.status, 201);
  assert.equal(db.prepare("SELECT count(*) FROM notes WHERE workspaceId='w1'").pluck().get(), 101);
});
