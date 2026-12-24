import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-mobile-bootstrap-note-type-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

test("mobile-bootstrap returns noteType for excel and sheet notes", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const [{ getDb, closeDb }, { default: mobileBootstrapRoutes }] = await Promise.all([
    import("../src/db/schema.js"),
    import("../src/routes/mobile-bootstrap.js"),
  ]);
  try {
    const db = getDb();
    const userId = "mobile-bootstrap-excel-owner";
    db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)")
      .run(userId, userId, "hash");

    const notebookId = "mobile-bootstrap-excel-nb";
    db.prepare(`
      INSERT OR IGNORE INTO notebooks (id, userId, workspaceId, name, icon, sortOrder)
      VALUES (?, ?, NULL, 'Excel Test', '📒', 0)
    `).run(notebookId, userId);

    const excelNoteId = "mobile-bootstrap-excel-note";
    const sheetNoteId = "mobile-bootstrap-sheet-note";
    db.prepare(`
      INSERT OR REPLACE INTO notes (id, userId, workspaceId, notebookId, title, content, contentText, contentFormat, note_type, isTrashed)
      VALUES (?, ?, NULL, ?, '季度预算表', '{}', 'A1', 'tiptap-json', 'excel', 0)
    `).run(excelNoteId, userId, notebookId);
    db.prepare(`
      INSERT OR REPLACE INTO notes (id, userId, workspaceId, notebookId, title, content, contentText, contentFormat, note_type, isTrashed)
      VALUES (?, ?, NULL, ?, '轻量表格', '{}', 'B1', 'tiptap-json', 'sheet', 0)
    `).run(sheetNoteId, userId, notebookId);

    const app = new Hono();
    app.route("/api/user-preferences/mobile-bootstrap", mobileBootstrapRoutes);

    const res = await app.fetch(
      new Request("http://localhost/api/user-preferences/mobile-bootstrap?workspaceId=personal", {
        headers: { "X-User-Id": userId },
      }),
    );
    assert.equal(res.status, 200);
    const body = await res.json() as { notes: Array<{ id: string; noteType?: string }> };
    assert.equal(body.notes.find((n) => n.id === excelNoteId)?.noteType, "excel");
    assert.equal(body.notes.find((n) => n.id === sheetNoteId)?.noteType, "sheet");

    // 新客户端的笔记列表走增量接口：带 notes=0 时不读笔记，其余内容照旧。
    const compact = await app.fetch(new Request("http://localhost/api/user-preferences/mobile-bootstrap?workspaceId=personal&notes=0", {
      headers: { "X-User-Id": userId },
    }));
    const { generatedAt: _full, notes: _notes, ...rest } = body as Record<string, unknown>;
    const { generatedAt: _compact, notes, ...same } = await compact.json() as Record<string, unknown>;
    assert.deepEqual(notes, []);
    assert.deepEqual(same, rest);
    assert.equal((same.notebooks as unknown[]).length, 1);
  } finally {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
