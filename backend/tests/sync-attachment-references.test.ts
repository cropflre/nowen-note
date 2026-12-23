/**
 * 手机和桌面端同步来的笔记必须登记附件引用，否则清理时会把还在用的文件当成无人引用。
 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const ALICE = "refs-alice";
const BOB = "refs-bob";
const BOOK = "refs-book";
const nativeUrl = (id: string) => `https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/0123456789abcdef/${id}`;

let db: Database.Database;
let app: Hono;

async function push(userId: string, entityType: string, entityId: string, payload: Record<string, unknown>, baseVersion?: number) {
  const response = await app.request("http://localhost/api/sync/v2/push?scopeKey=personal", {
    method: "POST",
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: JSON.stringify({ scopeKey: "personal", deviceId: `device-${userId}`,
      mutations: [{ mutationId: randomUUID(), operation: "upsert", entityType, entityId, baseVersion, payload }] }),
  });
  assert.equal(response.status, 200);
  const result = (await response.json() as { results: Array<{ status: string; code?: string }> }).results[0];
  assert.equal(result.status, "applied", JSON.stringify(result));
}
const note = (id: string, content: string, extra: Record<string, unknown> = {}) =>
  ({ id, notebookId: BOOK, title: "引用", content, contentText: "", contentFormat: "markdown", version: 1, ...extra });
const attachment = (noteId: string) => ({ noteId, filename: "a.mp4", mimeType: "video/mp4", size: 3, uploadSource: null });
const refs = (noteId: string) => (db.prepare("SELECT attachmentId FROM attachment_references WHERE noteId=? ORDER BY attachmentId")
  .all(noteId) as { attachmentId: string }[]).map((row) => row.attachmentId);

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  db = (await import("../src/db/schema")).getDb();
  for (const id of [ALICE, BOB]) db.prepare("INSERT INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(id, id);
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES (?,?,'本')").run(BOOK, ALICE);
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('refs-bob-book',?,'本')").run(BOB);
  app = new Hono();
  app.route("/api/attachments", (await import("../src/routes/attachments")).default);
  app.route("/api/sync/v2/blob", (await import("../src/routes/sync-v2-blob")).default);
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);
});

test("推送新建和更新笔记都会登记稳定地址与旧本机路径的引用", async () => {
  const id = randomUUID(), stable = randomUUID(), legacy = randomUUID();
  await push(ALICE, "note", id, note(id, "空"));
  for (const item of [stable, legacy]) await push(ALICE, "attachment", item, attachment(id));
  assert.deepEqual(refs(id), []);
  await push(ALICE, "note", id, note(id, `![图](/api/attachments/${stable})\n@[video](${nativeUrl(legacy)} "v")`, { version: 2 }), 1);
  assert.deepEqual(refs(id), [stable, legacy].sort());
  assert.match((db.prepare("SELECT content FROM notes WHERE id=?").get(id) as { content: string }).content, /_capacitor_file_/,
    "服务端只登记引用，不能改写推送上来的正文");
  await push(ALICE, "note", id, note(id, `![图](/api/attachments/${stable})`, { version: 3 }), 2);
  assert.deepEqual(refs(id), [stable]);
});

test("附件记录比正文晚到时会补登记引用", async () => {
  const id = randomUUID(), late = randomUUID(), unused = randomUUID();
  await push(ALICE, "note", id, note(id, `[文件](${nativeUrl(late)})`));
  assert.deepEqual(refs(id), []);
  await push(ALICE, "attachment", late, attachment(id));
  await push(ALICE, "attachment", unused, attachment(id));
  assert.deepEqual(refs(id), [late]);
});

test("桌面端拉取笔记和附件时同样登记引用并补齐晚到的附件", async () => {
  const { applyRemoteChanges } = await import("../src/sync/applyLocal");
  const id = randomUUID(), late = randomUUID();
  applyRemoteChanges(db, [
    { entityType: "note", entityId: id, operation: "upsert", payload: note(id, `![x](/api/attachments/${late})`) },
  ] as never, { userId: ALICE } as never);
  assert.deepEqual(refs(id), []);
  applyRemoteChanges(db, [
    { entityType: "attachment", entityId: late, operation: "upsert", payload: attachment(id) },
  ] as never, { userId: ALICE } as never);
  assert.deepEqual(refs(id), [late]);
  applyRemoteChanges(db, [
    { entityType: "note", entityId: id, operation: "upsert", payload: note(id, "移除", { version: 2 }) },
  ] as never, { userId: ALICE } as never);
  assert.deepEqual(refs(id), []);
});

test("冲突另存的副本会登记附件引用", async () => {
  const { forkConflictVersion } = await import("../src/sync/resolve");
  const id = randomUUID(), file = randomUUID(), conflictId = randomUUID();
  await push(ALICE, "note", id, note(id, "原文"));
  await push(ALICE, "attachment", file, attachment(id));
  db.prepare("INSERT OR IGNORE INTO sync_profiles(id,name,serverUrl,remoteUserId,enabled) VALUES ('refs-profile','p','http://x',?,0)").run(ALICE);
  db.prepare(`INSERT INTO sync_conflicts(id,profileId,scopeKey,entityType,entityId,localPayload,remotePayload,status)
    VALUES (?,'refs-profile','personal','note',?,?,'{}','unresolved')`)
    .run(conflictId, id, JSON.stringify(note(id, `![x](/api/attachments/${file})`)));
  const forked = forkConflictVersion(db, { conflictId, side: "local", userId: ALICE, deviceId: "d" });
  assert.deepEqual(refs(forked.noteId), [file]);
});

test("加密笔记的正文解析不出编号时保留原有引用", async () => {
  const { syncReferencesFromSync } = await import("../src/lib/attachmentRefs");
  const id = randomUUID(), file = randomUUID();
  await push(ALICE, "note", id, note(id, "空"));
  await push(ALICE, "attachment", file, attachment(id));
  await push(ALICE, "note", id, note(id, `![x](/api/attachments/${file})`, { version: 2 }), 1);
  syncReferencesFromSync(db, id, "密文", "encrypted-note-v1");
  assert.deepEqual(refs(id), [file]);
});

test("引用登记不能变成授权：写上别人的附件编号仍读不到别人的文件", async () => {
  const id = randomUUID(), file = randomUUID(), bytes = Buffer.from("secret");
  await push(ALICE, "note", id, note(id, "原文"));
  await push(ALICE, "attachment", file, { ...attachment(id), size: bytes.length, hash: createHash("sha256").update(bytes).digest("hex") });
  const url = `http://localhost/api/sync/v2/blob/${file}?scopeKey=personal`;
  assert.equal((await app.request(url, { method: "PUT", headers: { "X-User-Id": ALICE }, body: new Uint8Array(bytes) })).status, 200);
  const stolen = randomUUID();
  await push(BOB, "note", stolen, { ...note(stolen, `![x](/api/attachments/${file})`), notebookId: "refs-bob-book" });
  assert.equal((await app.request(url, { headers: { "X-User-Id": BOB } })).status, 404);
  const access = await app.request(`http://localhost/api/attachments/access/urls?noteId=${stolen}`, { headers: { "X-User-Id": BOB } });
  assert.deepEqual((await access.json() as { urls: unknown }).urls, {});
});
