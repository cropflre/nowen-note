import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import type Database from "better-sqlite3";

// Notes may reuse an attachment that lives elsewhere (file-manager insertion, the Obsidian
// importer). Reopening such a note must still yield signed URLs, without letting a reference
// widen anyone's access.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-referenced-attachment-access-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.ATTACHMENT_LEGACY_PUBLIC_URL = "false";
process.env.ATTACHMENT_SIGNING_SECRET = "test-referenced-attachment-signing-secret";

const OWNER = "ref-owner";
const VIEWER = "ref-viewer";
const STRANGER = "ref-stranger";
const WORKSPACE = "ref-team";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;
let pngVariant = 0;

function uniquePng(): Buffer {
  // Bytes after IEND keep the image valid and defeat per-account upload deduplication.
  pngVariant += 1;
  return Buffer.concat([PNG, Buffer.from(`variant-${pngVariant}`)]);
}

function signedRoute(url: string): string {
  const parsed = new URL(url, "http://localhost");
  return `${parsed.pathname.replace(/^\/api/, "")}${parsed.search}`;
}

async function uploadToFileManager(userId: string, filename: string, workspaceId?: string) {
  const bytes = uniquePng();
  const form = new FormData();
  form.set("file", new File([bytes], filename, { type: "image/png" }));
  form.set("originalFilename", filename);
  const query = workspaceId ? `?workspaceId=${workspaceId}` : "";
  const response = await app.request(`/files/upload${query}`, {
    method: "POST",
    headers: { "X-User-Id": userId },
    body: form,
  });
  const payload = await response.json() as { id: string; url: string };
  assert.equal(response.status, 201, JSON.stringify(payload));
  return { ...payload, bytes };
}

async function uploadToNote(userId: string, noteId: string, filename: string) {
  const bytes = uniquePng();
  const form = new FormData();
  form.set("noteId", noteId);
  form.set("file", new File([bytes], filename, { type: "image/png" }));
  const response = await app.request("/attachments", {
    method: "POST",
    headers: { "X-User-Id": userId },
    body: form,
  });
  const payload = await response.json() as { id: string };
  assert.equal(response.status, 201, JSON.stringify(payload));
  return { ...payload, bytes };
}

/** The same request the Obsidian importer sends through api.importNotes. */
async function importMarkdownNote(
  userId: string,
  title: string,
  content: string,
  options: { notebookPath?: string[]; workspaceId?: string } = {},
) {
  const query = options.workspaceId ? `?workspaceId=${options.workspaceId}` : "";
  const notebookPath = options.notebookPath || ["Vault", "文章"];
  const response = await app.request(`/export/import${query}`, {
    method: "POST",
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: JSON.stringify({
      notes: [{ title, content, contentText: title, contentFormat: "markdown", notebookPath }],
    }),
  });
  const payload = await response.json() as { notes: Array<{ id: string }> };
  assert.equal(response.status, 201, JSON.stringify(payload));
  return payload.notes[0].id;
}

function notebookOf(noteId: string): string {
  return (getDb().prepare("SELECT notebookId FROM notes WHERE id = ?").get(noteId) as { notebookId: string }).notebookId;
}

function setNotebookViewer(notebookId: string, userId: string, member: boolean) {
  if (member) {
    getDb().prepare(
      "INSERT INTO notebook_members (id, notebookId, userId, role, status, invitedBy) VALUES (?, ?, ?, 'viewer', 'active', ?)",
    ).run(`${notebookId}:${userId}`, notebookId, userId, OWNER);
  } else {
    getDb().prepare("DELETE FROM notebook_members WHERE notebookId = ? AND userId = ?").run(notebookId, userId);
  }
}

async function accessUrls(userId: string, noteId: string) {
  const response = await app.request(`/attachments/access/urls?noteId=${encodeURIComponent(noteId)}`, {
    headers: { "X-User-Id": userId },
  });
  const payload = await response.json() as { urls?: Record<string, string>; code?: string };
  return { status: response.status, urls: payload.urls || {}, code: payload.code };
}

async function assertServesImage(signedUrl: string | undefined, bytes: Buffer) {
  assert.ok(signedUrl, "expected a signed URL");
  const response = await app.request(signedRoute(signedUrl));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
}

test.before(async () => {
  const [attachmentsModule, filesModule, exportModule, schemaModule] = await Promise.all([
    import("../src/routes/attachments"),
    import("../src/routes/files"),
    import("../src/routes/export"),
    import("../src/db/schema"),
  ]);
  getDb = schemaModule.getDb;
  closeDb = schemaModule.closeDb;

  app = new Hono();
  app.get("/attachments/:id", attachmentsModule.handleDownloadAttachment);
  app.route("/attachments", attachmentsModule.default);
  app.route("/files", filesModule.default);
  app.route("/export", exportModule.default);

  const db = getDb();
  for (const id of [OWNER, VIEWER, STRANGER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, 'Team', ?)").run(WORKSPACE, OWNER);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'owner')").run(WORKSPACE, OWNER);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'viewer')").run(WORKSPACE, VIEWER);
});

test.after(() => {
  closeDb();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
  }
});

test("DCC-002: images an Obsidian import reuses from the file manager stay readable after the note is reopened", async () => {
  const first = await uploadToFileManager(OWNER, "843c387c2bc633f3107a0061a03f456c_MD5.jpg");
  const second = await uploadToFileManager(OWNER, "a3770d67ff6e969fd1558e672a70f69e_MD5.png");
  const noteId = await importMarkdownNote(
    OWNER,
    "数学的第一性原理，是自学",
    `公众号名称：数学自学上道\n\n![|22](${first.url})\n\n> 引用\n\n![a3770d67ff6e969fd1558e672a70f69e_MD5.png](${second.url})\n\n![|35](${first.url})\n`,
  );
  const own = await uploadToNote(OWNER, noteId, "pasted.png");

  const { status, urls } = await accessUrls(OWNER, noteId);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(urls).sort(), [first.id, second.id, own.id].sort());
  await assertServesImage(urls[first.id], first.bytes);
  await assertServesImage(urls[second.id], second.bytes);
  await assertServesImage(urls[own.id], own.bytes);
});

test("DCC-006: a note reusing another note's image is signed against the note that owns the image", async () => {
  const sourceNoteId = await importMarkdownNote(OWNER, "Source", "source", { notebookPath: ["Sources"] });
  const image = await uploadToNote(OWNER, sourceNoteId, "diagram.png");
  const noteId = await importMarkdownNote(OWNER, "Copy", `![diagram](/api/attachments/${image.id})`, {
    notebookPath: ["Shared copies"],
  });
  await assertServesImage((await accessUrls(OWNER, noteId)).urls[image.id], image.bytes);

  // Reading the copy is not enough; the reader must also be able to read the source note.
  setNotebookViewer(notebookOf(noteId), VIEWER, true);
  assert.deepEqual((await accessUrls(VIEWER, noteId)).urls, {});
  setNotebookViewer(notebookOf(sourceNoteId), VIEWER, true);
  const granted = (await accessUrls(VIEWER, noteId)).urls[image.id];
  await assertServesImage(granted, image.bytes);

  // Losing the source note revokes the issued URL even though the copy stays readable.
  setNotebookViewer(notebookOf(sourceNoteId), VIEWER, false);
  assert.equal((await app.request(signedRoute(granted))).status, 403);
  assert.equal((await accessUrls(VIEWER, noteId)).status, 200);
  setNotebookViewer(notebookOf(noteId), VIEWER, false);
});

test("DCC-006: writing someone else's attachment ID into a note never yields a URL for it", async () => {
  const privateFile = await uploadToFileManager(OWNER, "private.png");
  const privateNoteId = await importMarkdownNote(OWNER, "Private", "private", { notebookPath: ["Private"] });
  const privateImage = await uploadToNote(OWNER, privateNoteId, "private-note.png");
  const strangerNoteId = await importMarkdownNote(
    STRANGER,
    "Borrowed",
    `![a](/api/attachments/${privateFile.id})\n![b](/api/attachments/${privateImage.id})\n![c](/api/attachments/00000000-0000-4000-8000-000000000000)`,
  );

  const { status, urls } = await accessUrls(STRANGER, strangerNoteId);
  assert.equal(status, 200);
  assert.deepEqual(urls, {});
  assert.equal((await app.request(`/attachments/${privateFile.id}`)).status, 404);

  // A reader of the referencing note does not inherit the author's private files either.
  const sharedNoteId = await importMarkdownNote(OWNER, "Shared", `![a](/api/attachments/${privateFile.id})`, {
    notebookPath: ["Shared with viewer"],
  });
  setNotebookViewer(notebookOf(sharedNoteId), VIEWER, true);
  const viewer = await accessUrls(VIEWER, sharedNoteId);
  assert.equal(viewer.status, 200);
  assert.deepEqual(viewer.urls, {});
  assert.equal((await accessUrls(STRANGER, sharedNoteId)).status, 403);
});

test("DCC-006: team members read a team file reused in a team note; other accounts cannot", async () => {
  const teamFile = await uploadToFileManager(OWNER, "team.png", WORKSPACE);
  const noteId = await importMarkdownNote(OWNER, "Team note", `![team](${teamFile.url})`, { workspaceId: WORKSPACE });

  await assertServesImage((await accessUrls(VIEWER, noteId)).urls[teamFile.id], teamFile.bytes);
  assert.equal((await accessUrls(STRANGER, noteId)).status, 403);

  const strangerNoteId = await importMarkdownNote(STRANGER, "Team borrow", `![team](${teamFile.url})`);
  assert.deepEqual((await accessUrls(STRANGER, strangerNoteId)).urls, {});
});
