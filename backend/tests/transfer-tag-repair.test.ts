import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { getDb } from "../src/db/schema";
import { runMigrations } from "../src/db/migrations";
import { ensureNormalizedSearchFts } from "../src/lib/searchIndex";
import { createProfile, switchActiveProfile } from "../src/sync/profile";
import { ensureDevice } from "../src/sync/device";
import { recordConflict } from "../src/sync/conflict";
import { listPendingMutationBatch, markMutationFailed, recoverInflightMutations } from "../src/sync/outbox";
import { coalesceMutations } from "../src/sync/push";
import { SyncEngine } from "../src/sync/engine";
import { SyncError } from "../src/sync/errors";
import type { PushMutationPayload, SyncRemoteClient } from "../src/sync/remote";
import { applyRemoteChanges } from "../src/sync/applyLocal";
import { applyMutation } from "../src/sync/apply";
import { assertSyncMutationAccess, resolveAuthorizedScope } from "../src/sync/scope";

let db: Database.Database;
const scopeKey = "workspace:w";
const oldId = "moved:source";
const oldPayload = { noteId: "moved", tagId: "source", workspaceId: "w" };
const localTag = () =>
  db
    .prepare("SELECT t.id FROM note_tags nt JOIN tags t ON t.id=nt.tagId WHERE nt.noteId='moved' AND t.workspaceId='w'")
    .pluck()
    .get() as string;
const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

async function clone(source: Database.Database) {
  const file = path.join(path.dirname(process.env.DB_PATH!), randomUUID() + ".db");
  await source.backup(file);
  return new Database(file);
}

beforeEach(async () => {
  db = await clone(getDb());
  ensureNormalizedSearchFts(db);
  db.exec(`
    DELETE FROM schema_migrations WHERE version=175;
    DROP TABLE IF EXISTS transfer_tag_repairs;
    INSERT INTO users (id,username,passwordHash) VALUES ('a','a','x'),('b','b','x');
    INSERT INTO workspaces (id,name,ownerId) VALUES ('w','团队','a');
    INSERT INTO workspace_members (workspaceId,userId,role) VALUES ('w','a','owner'),('w','b','editor');
    INSERT INTO notebooks (id,userId,workspaceId,name) VALUES ('p','a',NULL,'个人'),('team','a','w','团队');
    INSERT INTO notes (id,userId,workspaceId,notebookId,title,content,version,isTrashed) VALUES
      ('original','a',NULL,'p','原件','原始正文',3,1),
      ('other','a',NULL,'p','其他笔记','其他正文',1,0),
      ('moved','a','w','team','副本','移动正文',7,0);
    INSERT INTO attachments (id,noteId,userId,workspaceId,filename,mimeType,size,path)
      VALUES ('att','moved','a','w','a.txt','text/plain',5,'fixture/a.txt');
    INSERT INTO tags (id,userId,name,color) VALUES ('source','a','Test','#123456');
    INSERT INTO note_tags (noteId,tagId) VALUES ('original','source'),('other','source');
    DELETE FROM sync_changes_v2;
  `);
});
afterEach(() => db.close());

function enable() {
  const profile = createProfile(db, {
    name: "同步",
    serverUrl: "https://example.test",
    localUserId: "a",
    remoteUserId: "remote",
  });
  switchActiveProfile(db, profile.id);
  db.prepare("UPDATE sync_profiles SET bootstrapStatus='ready' WHERE id=?").run(profile.id);
  const device = ensureDevice(db, { profileId: profile.id, platform: "win32" });
  db.prepare(
    "INSERT INTO sync_workspace_scopes (profileId,scopeKey,workspaceId,role,canWrite) VALUES (?,?,'w','owner',1)",
  ).run(profile.id, scopeKey);
  return { profileId: profile.id, deviceId: device.id };
}

function misbind() {
  db.exec("INSERT INTO note_tags (noteId,tagId) VALUES ('moved','source')");
}

test("DCC-007: 升级修复双向错绑和重复关联，保留原件、其他笔记、附件及目标标签", () => {
  misbind();
  db.exec(`
    INSERT INTO tags (id,userId,workspaceId,name,color) VALUES
      ('existing','b','w',' test ','#abcdef'),('back','a','w','回到个人','#fedcba');
    INSERT INTO note_tags (noteId,tagId) VALUES ('moved','existing'),('other','back'),('moved','back');
  `);
  const before = [rows("notes"), rows("attachments"), rows("notebooks")];
  runMigrations(db);
  assert.deepEqual(db.prepare("SELECT noteId,tagId FROM note_tags WHERE tagId='source' ORDER BY noteId").all(), [
    { noteId: "original", tagId: "source" },
    { noteId: "other", tagId: "source" },
  ]);
  assert.deepEqual(db.prepare("SELECT name,color FROM tags WHERE id='existing'").get(), {
    name: " test ",
    color: "#abcdef",
  });
  assert.deepEqual(
    db
      .prepare(
        `SELECT t.name,t.color FROM tags t JOIN note_tags nt ON nt.tagId=t.id
    WHERE nt.noteId='other' AND t.workspaceId IS NULL AND t.userId='a' AND t.id<>'source'`,
      )
      .get(),
    { name: "回到个人", color: "#fedcba" },
  );
  assert.equal(rows("note_tags").length, 5);
  assert.equal(rows("transfer_tag_repairs").length, 2);
  assert.deepEqual([rows("notes"), rows("attachments"), rows("notebooks")], before);
  assert.equal(rows("sync_outbox").length, 0);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  const after = [rows("tags"), rows("note_tags"), rows("sync_changes_v2")];
  assert.equal(runMigrations(db), 0);
  assert.deepEqual([rows("tags"), rows("note_tags"), rows("sync_changes_v2")], after);
});

test("DCC-002/003/004: 旧关联失败与冲突经升级恢复，断网重试后服务端可按目标标签读取正文", async (t) => {
  const server = await clone(db);
  t.after(() => server.close());
  const { profileId, deviceId } = enable();
  misbind();
  const failed = listPendingMutationBatch(db, 100, profileId, scopeKey, false)[0];
  markMutationFailed(db, failed.mutationId, "MISSING_DEPENDENCY");
  const conflict = recordConflict(db, {
    profileId,
    scopeKey,
    entityType: "note_tag",
    entityId: oldId,
    localPayload: oldPayload,
  });
  const unrelated = recordConflict(db, {
    profileId,
    scopeKey,
    entityType: "note",
    entityId: "moved",
    localPayload: { title: "离线" },
    remotePayload: { title: "在线" },
  });
  const readConflict = db.prepare("SELECT * FROM sync_conflicts WHERE id=?");
  const original = readConflict.get(unrelated);
  runMigrations(db);
  const tagId = localTag();
  assert.ok(tagId);
  assert.deepEqual(readConflict.get(unrelated), original);
  assert.deepEqual(db.prepare("SELECT status,localPayload FROM sync_conflicts WHERE id=?").get(conflict), {
    status: "resolved",
    localPayload: JSON.stringify(oldPayload),
  });
  assert.deepEqual(db.prepare("SELECT oldTagId,newTagId FROM transfer_tag_repairs WHERE noteId='moved'").get(), {
    oldTagId: "source",
    newTagId: tagId,
  });
  const pending = () => coalesceMutations(listPendingMutationBatch(db, 100, profileId, scopeKey, false));
  const batch = pending();
  assert.ok(
    batch.some(
      (item) =>
        item.entityId === oldId && item.operation === "delete" && item.supersededIds.includes(failed.mutationId),
    ),
  );
  assert.deepEqual(
    batch.filter((item) => item.operation === "upsert").map((item) => item.entityId),
    [tagId, "moved:" + tagId],
  );
  for (const item of batch) markMutationFailed(db, item.mutationId, "NETWORK_UNAVAILABLE");
  assert.equal(runMigrations(db), 0);
  assert.deepEqual(pending(), batch);
  const scope = resolveAuthorizedScope(server, "a", scopeKey, "write");
  for (const item of pending()) {
    assert.ok(item.entityType === "note_tag" || item.entityType === "tag");
    assertSyncMutationAccess(server, "a", scope, { ...item, entityType: item.entityType });
    const ack = server.transaction(() => applyMutation(server, { ...item, userId: "a", deviceId, workspaceId: "w" }))();
    assert.equal(ack.status, "applied");
  }
  assert.deepEqual(
    server
      .prepare(
        `SELECT n.content,t.name,t.color FROM notes n
    JOIN note_tags nt ON nt.noteId=n.id JOIN tags t ON t.id=nt.tagId
    WHERE n.workspaceId=t.workspaceId AND t.id=?`,
      )
      .all(tagId),
    [{ content: "移动正文", name: "Test", color: "#123456" }],
  );
});

test("DCC-006: 不越权修复其他账号、只读空间、其他服务器或冲突双方不一致的关联", () => {
  const { profileId } = enable();
  misbind();
  db.exec(`
    INSERT INTO tags (id,userId,name) VALUES ('foreign','b','其他账号'),('denied','a','只读'),('unknown','a','其他服务器');
    INSERT INTO workspaces (id,name,ownerId) VALUES ('readonly','只读','b');
    INSERT INTO workspace_members (workspaceId,userId,role) VALUES ('readonly','a','viewer');
    INSERT INTO notebooks (id,userId,workspaceId,name) VALUES ('book','a','readonly','只读');
    INSERT INTO notes (id,userId,workspaceId,notebookId,title) VALUES ('locked','a','readonly','book','只读');
    INSERT INTO note_tags (noteId,tagId) VALUES ('moved','foreign'),('locked','denied'),('moved','unknown');
  `);
  const other = createProfile(db, {
    name: "另一台",
    serverUrl: "https://other.test",
    localUserId: "a",
    remoteUserId: "other",
  });
  db.prepare("UPDATE sync_outbox SET profileId=? WHERE entityId='moved:unknown'").run(other.id);
  recordConflict(db, {
    profileId,
    scopeKey,
    entityType: "note_tag",
    entityId: oldId,
    localPayload: oldPayload,
    remotePayload: { noteId: "moved", tagId: "different" },
  });
  const snapshot = () => [rows("tags"), rows("note_tags"), rows("sync_conflicts"), rows("sync_outbox")];
  const before = snapshot();
  runMigrations(db);
  assert.deepEqual(snapshot(), before);
});

test("DCC-008: 升级中途失败整体回滚，可重新打开并重试", () => {
  enable();
  misbind();
  const snapshot = () => [rows("tags"), rows("note_tags"), rows("sync_outbox"), rows("sync_changes_v2")];
  const before = snapshot();
  db.exec("CREATE TEMP TRIGGER fail_repair BEFORE DELETE ON note_tags BEGIN SELECT RAISE(ABORT,'模拟失败'); END");
  assert.throws(() => runMigrations(db), /模拟失败/);
  assert.deepEqual(snapshot(), before);
  assert.equal(db.prepare("SELECT 1 FROM schema_migrations WHERE version=175").get(), undefined);
  db.exec("DROP TRIGGER fail_repair");
  runMigrations(db);
  assert.ok(localTag());
});

test("DCC-001/003: 停用期间保留错绑，原账号恢复后自动修复，ACK 丢失时仍保留队列", async (t) => {
  const server = await clone(db);
  t.after(() => server.close());
  const { profileId, deviceId } = enable();
  misbind();
  db.exec("UPDATE sync_profiles SET enabled=0");
  // 系统时钟调回后，旧设备的时间可能在本机当前时间之后。
  db.exec("UPDATE sync_outbox SET createdAt='2099-01-01 10:00:00',status='inflight'");
  const old = rows("sync_outbox");
  runMigrations(db);
  assert.equal(localTag(), undefined);
  assert.deepEqual(rows("sync_outbox"), old);
  switchActiveProfile(db, profileId);
  recoverInflightMutations(db);
  const calls: PushMutationPayload[][] = [];
  const client = {
    listScopes: async () => [
      { scopeKey, workspaceId: "w", workspaceName: "团队", canWrite: true, role: "owner", accessFingerprint: "" },
    ],
    snapshot: async (cursor: string) => {
      if (cursor === "tag:") return { scopeKey, items: [], nextCursor: null };
      throw new SyncError("INVALID_PAYLOAD", "未订阅知识树");
    },
    changes: async () => ({
      scopeKey,
      serverSequence: 0,
      nextSequence: 0,
      items: [],
      hasMore: false,
      resetRequired: false,
    }),
    push: async (device: string, items: PushMutationPayload[], scope: string) => {
      assert.equal(scope, scopeKey);
      calls.push(items);
      const results = items.map((item) =>
        server.transaction(() =>
          applyMutation(server, {
            ...item,
            userId: "a",
            deviceId: device,
            workspaceId: "w",
          }),
        )(),
      );
      if (calls.length === 1) throw new SyncError("NETWORK_UNAVAILABLE", "模拟确认丢失");
      assert.ok(results.every((ack) => ack.status === "duplicate"));
      return { serverSequence: 0, results };
    },
    ack: async () => ({ lastSequence: 0 }),
  };
  const engine = new SyncEngine({
    db,
    userId: "a",
    deviceId,
    profileId,
    intervalMs: 0,
    client: client as unknown as SyncRemoteClient,
  });
  t.after(() => engine.stop());
  await engine.syncOnce();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].find((item) => item.entityId === oldId)?.operation, "delete");
  assert.ok(localTag());
  assert.equal(rows("sync_outbox").length, 4);
  await engine.syncOnce();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(rows("sync_outbox").length, 0);
  assert.equal(rows("transfer_tag_repairs").length, 1);
  assert.deepEqual(server.prepare("SELECT tagId FROM note_tags WHERE noteId='moved'").all(), [{ tagId: localTag() }]);
});

test("DCC-003: 新关联未成功入队不能解除旧关联或解决冲突", () => {
  const { profileId } = enable();
  misbind();
  recordConflict(db, { profileId, scopeKey, entityType: "note_tag", entityId: oldId, localPayload: oldPayload });
  db.exec("DROP TRIGGER sync_outbox_note_tags_insert");
  const before = [rows("note_tags"), rows("sync_outbox"), rows("sync_conflicts")];
  assert.throws(() => runMigrations(db), /入队/);
  assert.deepEqual([rows("note_tags"), rows("sync_outbox"), rows("sync_conflicts")], before);
});

test("DCC-003/004: NAS 和桌面各自修复同名标签，确认丢失后沿用 NAS 标签且不新增冲突", async (t) => {
  misbind();
  const server = await clone(db);
  t.after(() => server.close());
  ensureNormalizedSearchFts(server);
  runMigrations(server);
  server.exec("UPDATE tags SET color='#abcdef' WHERE workspaceId='w'");
  const remote = server.prepare("SELECT * FROM tags WHERE workspaceId='w'").get() as { id: string };
  const { profileId, deviceId } = enable();
  runMigrations(db);
  const initial = localTag();
  assert.notEqual(initial, remote.id);
  const ids = () => db.prepare("SELECT mutationId FROM sync_outbox ORDER BY rowid").pluck().all();
  const before = ids();
  const content = [rows("notes"), rows("attachments")];
  const calls: PushMutationPayload[][] = [];
  const client = {
    listScopes: async () => [
      { scopeKey, workspaceId: "w", workspaceName: "团队", canWrite: true, role: "owner", accessFingerprint: "" },
    ],
    snapshot: async (cursor: string) => {
      if (cursor !== "tag:") throw new SyncError("INVALID_PAYLOAD", "未订阅知识树");
      return { scopeKey, nextCursor: null, items: [{ entityType: "tag", entityId: remote.id, payload: remote }] };
    },
    changes: async () => ({
      scopeKey, serverSequence: 0, nextSequence: 0, items: [], hasMore: false, resetRequired: false,
    }),
    push: async (device: string, items: PushMutationPayload[]) => {
      calls.push(items);
      const results = items.map((item) =>
        server.transaction(() => applyMutation(server, { ...item, userId: "a", deviceId: device, workspaceId: "w" }))(),
      );
      if (calls.length === 1) throw new SyncError("NETWORK_UNAVAILABLE", "确认丢失");
      return { serverSequence: 0, results };
    },
    ack: async () => ({ lastSequence: 0 }),
  };
  const engine = new SyncEngine({
    db, userId: "a", deviceId, profileId, intervalMs: 0, client: client as unknown as SyncRemoteClient,
  });
  t.after(() => engine.stop());
  await engine.syncOnce();
  assert.equal(localTag(), remote.id);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].map((row) => row.entityId).sort(), [oldId, "moved:" + remote.id].sort());
  assert.ok(before.every((id) => ids().includes(id)));
  assert.equal(db.prepare("SELECT color FROM tags WHERE id=?").pluck().get(remote.id), "#abcdef");
  await engine.syncOnce();
  assert.deepEqual(calls[1], calls[0]);
  assert.deepEqual(ids(), []);
  assert.deepEqual(rows("sync_conflicts"), []);
  assert.deepEqual([rows("notes"), rows("attachments")], content);
  assert.deepEqual(server.prepare("SELECT tagId FROM note_tags WHERE noteId='moved'").all(), [{ tagId: remote.id }]);
  assert.equal(server.prepare("SELECT color FROM tags WHERE id=?").pluck().get(remote.id), "#abcdef");
});

test("DCC-003/006: 同向标签关联回传保留待确认队列，反向修改仍报告冲突", () => {
  const { profileId } = enable();
  misbind();
  runMigrations(db);
  const tagId = localTag();
  const before = rows("sync_outbox");
  const options = { userId: "a", workspaceId: "w", scopeKey, profileId };
  const relation = {
    entityType: "note_tag" as const, entityId: "moved:" + tagId, operation: "upsert" as const,
    payload: { noteId: "moved", tagId, workspaceId: "w" },
  };
  const result = applyRemoteChanges(db, [
    relation, { entityType: "note_tag", entityId: oldId, operation: "delete" },
  ], options);
  assert.deepEqual(result.pendingConflicts, []);
  const opposite = applyRemoteChanges(db, [{ ...relation, operation: "delete", payload: undefined }], options);
  assert.equal(opposite.pendingConflicts.length, 1);
  const mismatch = applyRemoteChanges(db, [{ ...relation, payload: { ...relation.payload, workspaceId: "other" } }], options);
  assert.equal(mismatch.pendingConflicts.length, 1);
  assert.equal(localTag(), tagId);
  assert.deepEqual(rows("sync_outbox"), before);
});

test("DCC-004/007: 原件回收和副本上传完成前不报目录冲突，升级后核实两端回收状态再销账", async (t) => {
  const { prepareKnowledgeTreeSnapshot } = await import("../src/sync/knowledgeTreeSnapshot");
  const { profileId, deviceId } = enable();
  runMigrations(db);
  const tree = () => prepareKnowledgeTreeSnapshot(db, "a", null);
  const original = tree().find((item) => item.entityId === "note:original")!;
  assert.equal(original.payload.isDeleted, 1);
  const live = { ...original.payload, isDeleted: 0, deletedAt: null };
  let remote = live;
  const client = {
    snapshot: async () => ({
      scopeKey: "personal", snapshotSequence: 1, nextCursor: null,
      items: tree().map((item) => ({ ...item, entityType: "knowledge_tree_node",
        payload: item.entityId === original.entityId ? remote : item.payload })),
    }),
    ack: async () => ({ lastSequence: 1 }),
  };
  const engine = new SyncEngine({
    db, userId: "a", deviceId, profileId, intervalMs: 0, client: client as unknown as SyncRemoteClient,
  });
  t.after(() => engine.stop());
  const check = (target = engine) => target["ensureKnowledgeTreeBaseline"]({
    scopeKey: "personal", workspaceId: null, workspaceName: null, canWrite: true, role: null, accessFingerprint: "",
  });
  db.exec("UPDATE notes SET version=version+1 WHERE id='original'");
  const queued = rows("sync_outbox");
  assert.ok(queued.length);
  await check();
  assert.deepEqual(rows("sync_conflicts"), []);
  assert.deepEqual(rows("sync_outbox"), queued);
  // 模拟 1.6.7 已经记录的回收差异和另一个真实的目录变动。
  const conflict = (remotePayload: Record<string, unknown>) => recordConflict(db, {
    profileId, scopeKey: "personal", entityType: "knowledge_tree_node", entityId: original.entityId,
    localPayload: original.payload, remotePayload,
  });
  const id = conflict(live);
  const other = tree().find((item) => item.entityId === "note:other")!;
  const different = recordConflict(db, {
    profileId, scopeKey: "personal", entityType: "knowledge_tree_node", entityId: other.entityId,
    localPayload: other.payload, remotePayload: { ...other.payload, parentId: "notebook:different" },
  });
  const status = (key: string) => db.prepare("SELECT status FROM sync_conflicts WHERE id=?").pluck().get(key);
  db.exec("DELETE FROM sync_outbox WHERE entityType='note' AND entityId='original'");
  await check();
  assert.equal(status(id), "unresolved");
  remote = original.payload as typeof live;
  const next = new SyncEngine({
    db, userId: "a", deviceId, profileId, intervalMs: 0, client: client as unknown as SyncRemoteClient,
  });
  t.after(() => next.stop());
  await check(next);
  assert.equal(status(id), "resolved");
  assert.equal(status(different), "unresolved");
  const { isKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness");
  assert.equal(isKnowledgeTreeSyncReady(db, profileId, "personal"), false);
  assert.equal(db.prepare("SELECT content FROM notes WHERE id='original'").pluck().get(), "原始正文");
});

test("DCC-003/006/008: 同名标签换绑核对分页和权限，写入失败回滚，保留手工改色", async () => {
  const { reconcileTransferTags } = await import("../src/sync/transferTags");
  const { profileId, deviceId } = enable();
  misbind();
  runMigrations(db);
  const tag = localTag();
  const snapshot = () => ["tags", "note_tags", "sync_outbox", "transfer_tag_queue", "transfer_tag_repairs"].map(rows);
  const before = snapshot();
  const scope = { scopeKey, workspaceId: "w", workspaceName: "团队", canWrite: true, role: "owner" as const, accessFingerprint: "ok" };
  let workspaceId = "wrong";
  let calls = 0;
  const client = {
    snapshot: async (cursor: string) => {
      calls++;
      const first = cursor === "tag:";
      const payload = { id: "nas", name: " test ", color: "#abcdef", workspaceId };
      return {
        scopeKey, accessFingerprint: "ok", snapshotSequence: 12, hasMore: true,
        nextCursor: first ? "tag:a" : "note:last",
        items: first ? [] : [{ entityType: "tag", entityId: "nas", payload }],
      };
    },
  } as unknown as SyncRemoteClient;
  const ctx = { db, profileId, deviceId, scope, client, userId: "a", stopped: () => false };
  await reconcileTransferTags({ ...ctx, scope: { ...scope, canWrite: false } });
  await reconcileTransferTags({ ...ctx, userId: "b" });
  await reconcileTransferTags({ ...ctx, deviceId: "other" });
  assert.equal(calls, 0);
  await assert.rejects(reconcileTransferTags(ctx), /标签快照/);
  assert.deepEqual(snapshot(), before);
  workspaceId = "w";
  db.exec("CREATE TEMP TRIGGER fail_redirect BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT,'模拟换绑失败'); END");
  await assert.rejects(reconcileTransferTags(ctx), /模拟换绑失败/);
  assert.deepEqual(snapshot(), before);
  db.exec("DROP TRIGGER fail_redirect");
  db.prepare("UPDATE tags SET color='#ddccbb' WHERE id=?").run(tag);
  const edited = snapshot();
  await reconcileTransferTags(ctx);
  assert.deepEqual(snapshot(), edited);
});
