import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-folder-sync-attachment-"));
const electronUserData = path.join(tmpDir, "electron-user-data");
process.env.ELECTRON_USER_DATA = electronUserData;
process.env.DB_PATH = path.join(electronUserData, "test.db");
delete process.env.NOWEN_DATA_DIR;

let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;

const USER_ID = "folder-sync-attachment-user";
const NOTEBOOK_ID = "folder-sync-attachment-notebook";

function sha(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

test.before(async () => {
  const [routeModule, schemaModule] = await Promise.all([
    import("../src/routes/folder-sync"),
    import("../src/db/schema"),
  ]);
  getDb = schemaModule.getDb;
  closeDb = schemaModule.closeDb;
  app = new Hono();
  app.route("/folder-sync", routeModule.default);

  getDb().prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)")
    .run(USER_ID, USER_ID, "hash");
  getDb().prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, ?)")
    .run(NOTEBOOK_ID, USER_ID, "Attachments");
});

test.after(() => {
  closeDb();
  delete process.env.ELECTRON_USER_DATA;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows can release handles later */ }
});

test("PDF imports are written below ELECTRON_USER_DATA instead of the packaged cwd", async () => {
  const bytes = Buffer.from("%PDF-1.4\n% folder sync path fixture\n", "utf8");
  const form = new FormData();
  form.append("file", new File([bytes], "manual.pdf", { type: "application/pdf" }));
  form.append("filename", "manual.pdf");
  form.append("relativePath", "docs/manual.pdf");
  form.append("sha256", sha(bytes));
  form.append("sourcePathHash", "f".repeat(64));
  form.append("targetNotebookId", NOTEBOOK_ID);
  form.append("conflictPolicy", "protect");
  form.append("extractText", "0");

  const response = await app.request("/folder-sync/import-attachment", {
    method: "POST",
    headers: { "X-User-Id": USER_ID },
    body: form,
  });
  assert.equal(response.status, 200, await response.text());

  const row = getDb().prepare("SELECT id, path, noteId FROM attachments WHERE uploadSource = 'folder_sync'").get() as {
    id: string;
    path: string;
    noteId: string;
  };
  assert.ok(row?.path);
  const absolutePath = path.join(electronUserData, "attachments", row.path);
  assert.equal(fs.existsSync(absolutePath), true);
  assert.equal(fs.readFileSync(absolutePath).equals(bytes), true);

  const note = getDb().prepare("SELECT content FROM notes WHERE id = ?").get(row.noteId) as { content: string };
  assert.match(note.content, new RegExp(`\\[📎 manual\\.pdf\\]\\(/api/attachments/${row.id}\\)`));
  const reference = getDb().prepare(`
    SELECT COUNT(*) AS count
      FROM attachment_references
     WHERE attachmentId = ? AND noteId = ?
  `).get(row.id, row.noteId) as { count: number };
  assert.equal(reference.count, 1);
});

test("folder-sync writes, replaces, rolls back, and extracts attachments through unified object storage", async () => {
  const { setRuntimeAttachmentStorage } = await import("../src/services/attachment-runtime-storage");
  const { extractAttachmentText } = await import("../src/services/attachment-indexer");
  const objects = new Map<string, Uint8Array>();
  setRuntimeAttachmentStorage({
    async put(key, bytes) {
      objects.set(key, new Uint8Array(bytes));
    },
    async get(key, range) {
      const value = objects.get(key);
      if (!value) return null;
      const slice = range ? value.slice(range.start, range.end + 1) : value;
      return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
    },
    async size(key) {
      return objects.get(key)?.byteLength ?? null;
    },
    async delete(key) {
      objects.delete(key);
    },
  });

  try {
    const sourceHash = "e".repeat(64);
    const v1 = Buffer.from("%PDF-1.4\n% object storage v1\n", "utf8");
    const upload = (bytes: Buffer, extra: Record<string, string> = {}) => {
      const form = new FormData();
      form.append("file", new File([bytes], "cloud-manual.pdf", { type: "application/pdf" }));
      form.append("filename", "cloud-manual.pdf");
      form.append("relativePath", "cloud/cloud-manual.pdf");
      form.append("sha256", sha(bytes));
      form.append("sourcePathHash", sourceHash);
      form.append("targetNotebookId", NOTEBOOK_ID);
      form.append("conflictPolicy", "overwrite");
      form.append("extractText", "0");
      for (const [key, value] of Object.entries(extra)) form.set(key, value);
      return app.request("/folder-sync/import-attachment", {
        method: "POST",
        headers: { "X-User-Id": USER_ID },
        body: form,
      });
    };

    const first = await upload(v1);
    assert.equal(first.status, 200, await first.clone().text());
    const firstBody = await first.json() as { attachmentId: string; noteId: string };
    const row1 = getDb().prepare("SELECT path FROM attachments WHERE id = ?").get(firstBody.attachmentId) as { path: string };
    assert.ok(objects.has(row1.path), "v1 must be stored in object storage");
    assert.equal(Buffer.from(objects.get(row1.path)!).equals(v1), true);
    assert.equal(fs.existsSync(path.join(electronUserData, "attachments", row1.path)), false, "must not bypass object storage to local disk");

    // Replacing the same synced file must write v2 to object storage and remove v1 from object storage.
    const v2 = Buffer.from("%PDF-1.4\n% object storage v2\n", "utf8");
    const second = await upload(v2);
    assert.equal(second.status, 200, await second.clone().text());
    const secondBody = await second.json() as { attachmentId: string };
    const row2 = getDb().prepare("SELECT path FROM attachments WHERE id = ?").get(secondBody.attachmentId) as { path: string };
    assert.equal(objects.has(row1.path), false, "superseded object must be removed from object storage");
    assert.ok(objects.has(row2.path), "v2 must be stored in object storage");
    assert.equal(Buffer.from(objects.get(row2.path)!).equals(v2), true);

    // If the DB transaction fails (e.g. hierarchy conflict), the newly written object must be rolled back.
    const otherNotebook = "folder-sync-manual-move-nb";
    getDb().prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, ?)").run(otherNotebook, USER_ID, "Moved");
    getDb().prepare("UPDATE notes SET notebookId = ? WHERE id = ?").run(otherNotebook, firstBody.noteId);
    const keysBeforeRollback = new Set(objects.keys());
    const v3 = Buffer.from("%PDF-1.4\n% object storage v3 rollback\n", "utf8");
    const rolledBack = await upload(v3, { preserveHierarchy: "1", sourceFolderId: "source-folder-1" });
    assert.equal(rolledBack.status, 409, await rolledBack.clone().text());
    assert.deepEqual([...objects.keys()], [...keysBeforeRollback], "failed transaction must clean up uploaded object");

    // Async/standalone attachment text extraction must also read from object storage without local disk files.
    const textKey = "2026/12/cloud-extract.txt";
    objects.set(textKey, new TextEncoder().encode("Cloud object storage indexed text"));
    const extracted = await extractAttachmentText({
      id: "cloud-extract",
      path: textKey,
      mimeType: "text/plain",
      filename: "cloud-extract.txt",
      size: 33,
    });
    assert.equal(extracted.skipReason, undefined);
    assert.equal(extracted.text, "Cloud object storage indexed text");
  } finally {
    setRuntimeAttachmentStorage(null);
  }
});
