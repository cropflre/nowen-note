import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Hono } from "hono";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-folder-sync-replace-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;

const USER = "folder-sync-user", app = new Hono();
let db: import("better-sqlite3").Database, closeDb: () => void;
const objects = () => import("../src/services/attachment-storage");
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

before(async () => {
  const schema = await import("../src/db/schema");
  db = schema.getDb(); closeDb = schema.closeDb;
  app.route("/folder-sync", (await import("../src/routes/folder-sync")).default);
  db.prepare("INSERT INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(USER, USER);
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('folder',?,'同步目录')").run(USER);
});
after(() => { closeDb(); fs.rmSync(directory, { recursive: true, force: true }); });

/** 同步工具上传同一个源文件的某个版本。 */
async function upload(source: string, content: string) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ filename: `${source}.pdf`, relativePath: `资料/${source}.pdf`, sha256: sha(content), sourcePathHash: sha(source), targetNotebookId: "folder", extractText: "0", conflictPolicy: "overwrite" })) form.set(key, value);
  form.set("file", new File([content], `${source}.pdf`, { type: "application/pdf" }));
  const response = await app.request("/folder-sync/import-attachment", { method: "POST", headers: { "X-User-Id": USER }, body: form }), body = await response.json() as { noteId: string };
  assert.equal(response.status, 200, JSON.stringify(body));
  return db.prepare("SELECT id, path FROM attachments WHERE noteId = ? ORDER BY rowid DESC LIMIT 1").get(body.noteId) as { id: string; path: string };
}
const exists = (id: string) => Boolean(db.prepare("SELECT 1 FROM attachments WHERE id = ?").get(id));
const read = async (file: string) => (await (await objects()).readAttachmentObject(file))?.toString();

test("没有别处使用时，旧附件随源文件更新一起删掉", async () => {
  const old = await upload("普通", "第一版"), current = await upload("普通", "第二版");
  assert.deepEqual([exists(old.id), await read(old.path)], [false, undefined]);
  assert.deepEqual([exists(current.id), await read(current.path)], [true, "第二版"]);
});

test("DCC-007: 别的笔记正在引用旧附件时保留，不会变成打不开的文件", async () => {
  const old = await upload("被引用", "第一版");
  db.prepare("INSERT INTO notes(id,userId,notebookId,title,content,contentFormat) VALUES ('other',?,'folder','引用它的笔记',?,'markdown')").run(USER, `[合同](/api/attachments/${old.id})`);
  await upload("被引用", "第二版");
  assert.deepEqual([exists(old.id), await read(old.path)], [true, "第一版"]);
});

test("DCC-007: 重复上传的附件共用一个文件，删掉旧记录时不能删文件", async () => {
  const old = await upload("共用", "第一版");
  db.prepare("INSERT INTO notes(id,userId,notebookId,title,content,contentFormat) VALUES ('copy',?,'folder','另一篇',?,'markdown')").run(USER, "[合同](/api/attachments/shared-row)");
  db.prepare("INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,hash) VALUES ('shared-row','copy',?,'合同.pdf','application/pdf',?,?,?)").run(USER, Buffer.byteLength("第一版"), old.path, sha("第一版"));
  await upload("共用", "第二版");
  assert.deepEqual([exists(old.id), exists("shared-row"), await read(old.path)], [false, true, "第一版"]);
});

test("DCC-007: 这篇笔记的历史版本还引用旧附件时保留，恢复旧版本后仍能打开", async () => {
  const old = await upload("有历史", "第一版");
  const note = db.prepare("SELECT n.* FROM notes n JOIN attachments a ON a.noteId = n.id WHERE a.id = ?").get(old.id) as { id: string; title: string; content: string; contentText: string; version: number };
  db.prepare("INSERT INTO note_versions(id,noteId,userId,title,content,contentText,version) VALUES ('history',?,?,?,?,?,?)").run(note.id, USER, note.title, note.content, note.contentText, note.version);
  await upload("有历史", "第二版");
  assert.deepEqual([exists(old.id), await read(old.path)], [true, "第一版"]);
});
