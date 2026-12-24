import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-notebook-counts-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

test("目录的笔记数含全部下级目录，不算回收站、别的空间和已删除的目录", async () => {
  const [{ default: notebooks }, { getDb, closeDb }] = await Promise.all([
    import("../src/routes/notebooks"), import("../src/db/schema"),
  ]);
  try {
    const db = getDb();
    for (const id of ["counter", "stranger"]) db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
    db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('team', '团队', 'counter')").run();
    db.prepare("INSERT OR IGNORE INTO workspace_members (workspaceId, userId, role) VALUES ('team', 'counter', 'owner')").run();
    const notebook = db.prepare("INSERT INTO notebooks (id, userId, workspaceId, parentId, name, sortOrder) VALUES (?, ?, ?, ?, ?, ?)");
    let order = 0;
    const add = (id: string, parentId: string | null, workspaceId: string | null = null, userId = "counter") =>
      notebook.run(id, userId, workspaceId, parentId, id, order += 1);
    add("a", null); add("a1", "a"); add("a11", "a1"); add("a2", "a");
    add("gone", "a"); add("under-gone", "gone");
    add("empty", null);
    add("theirs", null, null, "stranger");
    add("t", null, "team"); add("t1", "t", "team");
    let serial = 0;
    const note = (notebookId: string, count: number, fields: { userId?: string; workspaceId?: string | null; isTrashed?: number } = {}) => {
      for (let index = 0; index < count; index += 1) {
        db.prepare("INSERT INTO notes (id, userId, notebookId, workspaceId, title, content, contentText, isTrashed) VALUES (?, ?, ?, ?, 'n', '{}', '', ?)")
          .run(`note-${serial += 1}`, fields.userId ?? "counter", notebookId, fields.workspaceId ?? null, fields.isTrashed ?? 0);
      }
    };
    note("a", 1); note("a1", 2); note("a11", 4); note("a2", 8);
    note("a1", 16, { isTrashed: 1 });
    note("gone", 32); note("under-gone", 64);
    note("a2", 3, { userId: "stranger" });
    note("theirs", 5, { userId: "stranger" });
    note("t", 1, { workspaceId: "team" }); note("t1", 2, { workspaceId: "team", userId: "stranger" }); note("t1", 4, { workspaceId: "team", isTrashed: 1 });

    db.prepare("UPDATE notebooks SET isDeleted = 1 WHERE id = 'gone'").run();

    const app = new Hono();
    app.route("/notebooks", notebooks);
    const counts = async (query: string, userId = "counter") => {
      const response = await app.request(`/notebooks${query}`, { headers: { "X-User-Id": userId } });
      assert.equal(response.status, 200);
      const rows = await response.json() as Array<{ id: string; noteCount: number; name: string }>;
      return rows.filter((row) => row.id === row.name).map((row) => [row.id, row.noteCount]);
    };
    // 上级目录已删除时，下级目录自己仍在列表里，但不计入更上层。
    const personal = [["a", 15], ["a1", 6], ["a11", 4], ["a2", 8], ["under-gone", 64], ["empty", 0]];
    assert.deepEqual(await counts("?workspaceId=personal"), personal);
    assert.deepEqual(await counts(""), personal);
    assert.deepEqual(await counts("?workspaceId=team"), [["t", 3], ["t1", 2]]);
    assert.deepEqual(await counts("?workspaceId=personal", "stranger"), [["theirs", 5]]);
    assert.equal((await app.request("/notebooks?workspaceId=team", { headers: { "X-User-Id": "stranger" } })).status, 403);
  } finally {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.DB_PATH;
  }
});
