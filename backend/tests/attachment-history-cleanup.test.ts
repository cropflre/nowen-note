/** 只剩历史版本或冲突记录在用的附件，批量清理不能删：恢复旧版本、改选另一份冲突内容时还要用到。 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const USER = "history-cleanup-user";
const inVersion = randomUUID();
const inConflict = randomUUID();
const unused = randomUUID();
const photo = randomUUID();
const photoMotion = randomUUID();
const oldPhotoMotion = randomUUID();
const headers = { "X-User-Id": USER };
let db: Database.Database;
let app: Hono;

const exists = (id: string) => Boolean(db.prepare("SELECT 1 FROM attachments WHERE id = ?").get(id));

async function cleanup(query = "") {
  const url = "/api/data-file/cleanup-orphans?graceHours=0";
  const preview = await app.request(url + "&dryRun=1", { method: "POST", headers });
  assert.equal(preview.status, 200);
  const plan = await preview.json() as { revision: string; contentOrphansRemoved: number };
  if (query === "&dryRun=1") return plan.contentOrphansRemoved;
  const response = await app.request(url + query, { method: "POST", headers, body: JSON.stringify({ revision: plan.revision }) });
  const body = await response.json() as { contentOrphansRemoved: number };
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.contentOrphansRemoved;
}

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  db = (await import("../src/db/schema")).getDb();
  db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,'x','admin')").run(USER, USER);
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('history-book',?,'本')").run(USER);
  db.prepare(`INSERT INTO notes(id,userId,notebookId,title,content,contentFormat)
    VALUES ('history-note',?,'history-book','笔记',?,'markdown')`).run(USER, `![实况](/api/attachments/${photo})`);
  for (const id of [inVersion, inConflict, unused, photo, photoMotion, oldPhotoMotion]) {
    db.prepare(`INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,createdAt,uploadSource)
      VALUES (?,'history-note',?,'a.png','image/png',5,?,'2020-01-01 00:00:00','editor')`).run(id, USER, `2020/01/${id}.png`);
  }
  // 实况照片的视频是单独的附件，正文里只有照片的编号。
  for (const [source, motion] of [[photo, photoMotion], [inVersion, oldPhotoMotion]]) {
    db.prepare(`INSERT INTO attachment_media_variants(sourceAttachmentId,kind,variantAttachmentId,mimeType)
      VALUES (?,'original-motion',?,'video/quicktime')`).run(source, motion);
  }
  db.prepare(`INSERT INTO note_versions(id,noteId,userId,title,content,contentText,contentFormat,version)
    VALUES (?,'history-note',?,'笔记',?,'','markdown',1)`).run(randomUUID(), USER, `![图](/api/attachments/${inVersion})`);
  const { createProfile } = await import("../src/sync/profile");
  const profile = createProfile(db, { name: "测试", serverUrl: "https://nas.test", remoteUserId: "remote", localUserId: USER });
  db.prepare(`INSERT INTO sync_conflicts(id,profileId,entityType,entityId,localPayload,remotePayload,status,resolvedAt)
    VALUES (?,?,'note','history-note',?,?,'resolved',datetime('now'))`).run(randomUUID(), profile.id,
    JSON.stringify({ content: `![图](/api/attachments/${inConflict})` }), JSON.stringify({ content: "图片已从正文删掉" }));
  app = new Hono();
  app.route("/api/data-file", (await import("../src/routes/data-file")).default);
  app.route("/api/attachments", (await import("../src/routes/attachments")).default);
});

test("DCC-007: 预演、孤儿扫描和正式清理都保留历史版本与冲突记录里的附件", async () => {
  assert.equal(await cleanup("&dryRun=1"), 1);
  const scan = await (await app.request("/api/attachments/_orphans/scan?graceHours=0", { headers })).text();
  assert.deepEqual([inVersion, inConflict, unused].map((id) => scan.includes(id)), [false, false, true], scan);
  assert.equal(await cleanup(), 1);
  assert.deepEqual([inVersion, inConflict, unused].map(exists), [true, true, false]);
});

test("DCC-007: 照片还在用或还在历史版本里时，实况照片的视频不会被清理", () => {
  assert.deepEqual([photo, photoMotion, oldPhotoMotion].map(exists), [true, true, true]);
});

test("历史版本和冲突记录都没有了，附件照常可以清理", async () => {
  db.prepare("DELETE FROM note_versions WHERE noteId = 'history-note'").run();
  db.prepare("DELETE FROM sync_conflicts WHERE entityId = 'history-note'").run();
  assert.equal(await cleanup(), 3);
  assert.deepEqual([inVersion, inConflict, oldPhotoMotion].map(exists), [false, false, false]);
  assert.deepEqual([photo, photoMotion].map(exists), [true, true]);
});
