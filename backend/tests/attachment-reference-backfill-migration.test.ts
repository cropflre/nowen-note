import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { attachmentReferenceBackfillMigration as migration } from "../src/db/attachmentReferenceBackfillMigration";

test("迁移为新旧两种写法补登记引用，重复执行不变且不改正文", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE notes(id TEXT PRIMARY KEY, content TEXT);
    CREATE TABLE attachments(id TEXT PRIMARY KEY);
    CREATE TABLE attachment_references(attachmentId TEXT REFERENCES attachments(id), noteId TEXT REFERENCES notes(id),
      createdAt TEXT DEFAULT 'x', PRIMARY KEY(attachmentId, noteId));`);
  const [stable, legacy, kept, missing] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  for (const id of [stable, legacy, kept]) db.prepare("INSERT INTO attachments VALUES (?)").run(id);
  const insert = db.prepare("INSERT INTO notes VALUES (?, ?)");
  // 超过一批，验证按编号翻页没有遗漏最后一篇。
  for (let index = 0; index < 450; index += 1) insert.run(`note-${String(index).padStart(4, "0")}`, index % 7 ? "正文" : null);
  insert.run("z-stable", `![x](/api/attachments/${stable}) /api/attachments/${missing}`);
  insert.run("z-legacy", JSON.stringify({ src: `capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/${missing.toUpperCase()}/Documents/attachments/0123456789abcdef/${legacy}` }));
  db.prepare("INSERT INTO attachment_references VALUES (?, 'note-0001', 'old')").run(kept);
  const contents = db.prepare("SELECT * FROM notes ORDER BY id").all();
  const read = () => db.prepare("SELECT attachmentId, noteId FROM attachment_references ORDER BY noteId").all();
  migration.up(db as never);
  const once = read();
  assert.deepEqual(once, [{ attachmentId: kept, noteId: "note-0001" }, { attachmentId: legacy, noteId: "z-legacy" }, { attachmentId: stable, noteId: "z-stable" }]);
  migration.up(db as never);
  assert.deepEqual(read(), once);
  assert.deepEqual(db.prepare("SELECT * FROM notes ORDER BY id").all(), contents);
  db.close();
});
