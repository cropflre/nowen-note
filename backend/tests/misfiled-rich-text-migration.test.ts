/**
 * 1.4.2–1.6.6 在超长富文本里点一下“同步”，会把整篇按 Markdown 存下，再打开就是一屏代码；
 * 分享页和分屏的访客编辑也会这样写进 Markdown、网页笔记。升级时按正文把格式改回来。
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { before, after } from "node:test";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-misfiled-rich-text-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;

const USER = "misfiled-user";
const NOTEBOOK = "misfiled-notebook";
const MARKER = " ^blk_12345678-1234-4123-8123-123456789abc";
const rich = (...paragraphs: string[]) => JSON.stringify({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", attrs: { blockId: "blk_87654321-1234-4123-8123-123456789abc" }, content: [{ type: "text", marks: [{ type: "bold" }], text }] })),
});

let db: Database.Database;
let schema: typeof import("../src/db/schema.js");

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  schema = await import("../src/db/schema.js");
  db = schema.getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '资料')").run(NOTEBOOK, USER);
});

after(() => {
  schema?.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

type Row = { content: string; contentText: string; contentFormat: string; version: number; updatedAt: string };
const note = (id: string) => db.prepare("SELECT content, contentText, contentFormat, version, updatedAt FROM notes WHERE id = ?").get(id) as Row;
const add = (content: string, contentFormat: string, contentText = content) => {
  const id = randomUUID();
  db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version, updatedAt)
    VALUES (?, ?, ?, 'x', ?, ?, ?, 7, '2026-01-01 00:00:00')`).run(id, USER, NOTEBOOK, content, contentText, contentFormat);
  return id;
};
/** 和用户升级一样：旧版本留下的库由新程序重新打开，迁移在启动时执行。 */
const upgrade = () => {
  db.prepare("DELETE FROM schema_migrations WHERE version = 172").run();
  schema.closeDb();
  db = schema.getDb();
};

test("DCC-002: 升级时把存成 Markdown 或网页的富文本改回富文本，去掉后来补上的编号，不涨版本也不当成修改发出去", () => {
  const body = rich("第一段", "第二段");
  const [clicked, reopened, guest] = [add(body, "markdown"), add(`${body}${MARKER}`, "markdown"), add(`${body}\n`, "html")];
  const counts = () => ["sync_changes_v2", "sync_outbox", "note_versions"].map((table) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  const before = counts();
  for (let time = 0; time < 2; time += 1) {
    upgrade();
    for (const id of [clicked, reopened, guest]) {
      assert.deepEqual(note(id), { content: body, contentText: "第一段\n\n第二段", contentFormat: "tiptap-json", version: 7, updatedAt: "2026-01-01 00:00:00" });
    }
  }
  assert.deepEqual(counts(), before);
  db.prepare("UPDATE notes SET title = '之后的修改' WHERE id = ?").run(clicked);
  assert.ok(counts()[0] > before[0], "修正结束后，正常修改照常进入变更日志");
});

test("DCC-002: 真正的 Markdown、网页和已经改动过的代码都不碰", () => {
  const body = rich("第一段");
  const kept = [
    add("# 标题\n\n{\"type\":\"doc\"}", "markdown"),
    add("{\"type\":\"doc\"} 是 Tiptap 的文档开头", "markdown"),
    add("{\"type\":\"doc\",\"content\":\"不是数组\"}", "markdown"),
    add(`${body}\n\n后来写在下面的一段`, "markdown"),
    add(body.slice(0, -10), "markdown"),
    add("<p>网页</p>", "html"),
    add(body, "plaintext"),
  ];
  const before = kept.map(note);
  upgrade();
  assert.deepEqual(kept.map(note), before);
});
