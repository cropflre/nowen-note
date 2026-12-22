/** 正文里是旧的手机本机路径时，所有清理和删除入口都必须认为文件仍在使用。 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";
import { extractAttachmentIdsFromContent } from "../src/lib/attachmentRefs";

const USER = "native-path-user";
const used = randomUUID();
const unused = randomUUID();
const nativeUrl = (id: string, root = "https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files") =>
  `${root}/attachments/0123456789abcdef/${id}`;
let db: Database.Database;
let app: Hono;
const headers = { "X-User-Id": USER };

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  db = (await import("../src/db/schema")).getDb();
  db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,'x','admin')").run(USER, USER);
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('native-book',?,'本')").run(USER);
  db.prepare("INSERT INTO notes(id,userId,notebookId,title,content,contentFormat) VALUES ('native-note',?,'native-book','旧笔记',?,'markdown')")
    .run(USER, `@[video](${nativeUrl(used)} "a.mp4")`);
  for (const id of [used, unused]) {
    db.prepare(`INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,createdAt,uploadSource)
      VALUES (?,'native-note',?,'a.mp4','video/mp4',5,?,'2020-01-01 00:00:00','editor')`).run(id, USER, `2020/01/${id}.mp4`);
  }
  app = new Hono();
  app.route("/api/data-file", (await import("../src/routes/data-file")).default);
  app.route("/api/attachments", (await import("../src/routes/attachments")).default);
  const { enforceKnowledgeFilesVisibility } = await import("../src/middleware/knowledgeFilesCapabilityGuard");
  app.use("/api/files/*", enforceKnowledgeFilesVisibility);
  app.use("/api/files", enforceKnowledgeFilesVisibility);
  app.route("/api/files", (await import("../src/routes/files")).default);
});

test("旧本机路径只取账号哈希后面的附件编号，相似文字和外站链接不受影响", () => {
  const id = randomUUID(), appId = randomUUID().toUpperCase();
  const ids = (content: string) => [...extractAttachmentIdsFromContent(content)];
  assert.deepEqual(ids(JSON.stringify({ src: nativeUrl(id) })), [id]);
  assert.deepEqual(ids(`<a href="${nativeUrl(id, `capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/${appId}/Documents`)}">x</a>`), [id]);
  assert.deepEqual(ids(nativeUrl(id, "http://localhost:8100/_app_file_/x")), [id]);
  assert.deepEqual(ids(nativeUrl(id, "https://evil.example/_capacitor_file_/x")), []);
  assert.deepEqual(ids(`https://localhost/_capacitor_file_/a) (/attachments/0123456789abcdef/${id}`), []);
  assert.deepEqual(ids(`https://localhost/_capacitor_file_/x/attachments/${id}`), []);
});

test("清理预演和孤儿扫描不列出旧路径仍在引用的附件", async () => {
  const cleanup = await app.request("/api/data-file/cleanup-orphans?dryRun=1&graceHours=0", { method: "POST", headers });
  const body = await cleanup.json() as Record<string, unknown>;
  assert.equal(cleanup.status, 200, JSON.stringify(body));
  assert.equal(body.contentOrphansRemoved, 1, JSON.stringify(body));
  const scan = await (await app.request("/api/attachments/_orphans/scan?graceHours=0", { headers })).json() as Record<string, unknown>;
  const text = JSON.stringify(scan);
  assert.equal(text.includes(unused), true, text);
  assert.equal(text.includes(used), false, text);
});

test("文件列表的未引用筛选和彻底删除保护都识别旧路径", async () => {
  const list = await app.request("/api/files?filter=unreferenced", { headers });
  const text = await list.text();
  assert.equal(list.status, 200, text);
  assert.equal(text.includes(used), false, text);
  assert.equal(text.includes(unused), true, text);
  const { attachmentDeletionRisk } = await import("../src/services/attachment-deletion-safety");
  const { syncedDeletionRisk } = await import("../src/services/attachment-trash");
  assert.equal(attachmentDeletionRisk(used)?.code, "FILE_IN_USE");
  assert.equal(syncedDeletionRisk(db, used)?.code, "FILE_IN_USE");
  assert.equal(attachmentDeletionRisk(unused), null);
});
