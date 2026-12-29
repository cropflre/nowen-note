/**
 * 回收站里确认删除锁定笔记后，电脑端的删除必须真正到达服务端和其他设备。
 *
 * getDb() 是桌面端内嵌后端的本机库（真实笔记路由、回收站服务和 SyncEngine），
 * 服务端是另一份 SQLite，推送用真实的 applyMutation 落库。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { Hono } from "hono";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-locked-delete-"));
process.env.DB_PATH = path.join(tmpDir, "desktop.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const USER = "locked-delete-user";
const DEVICE = "locked-delete-desktop";
const vector = JSON.parse(fs.readFileSync(new URL("../../frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json", import.meta.url), "utf8"));

let schema: typeof import("../src/db/schema");
let sync: typeof import("../src/sync/index.js");
let applyMutation: typeof import("../src/sync/apply").applyMutation;
let applyRemoteChanges: typeof import("../src/sync/applyLocal").applyRemoteChanges;
let mutateTrash: typeof import("../src/services/trash/trashService").mutateTrash;
let encryptedFormat = "";
let notesApp: Hono;
let serverDb: Database.Database;
let phoneDb: Database.Database;
let profileId = "";
let notebookId = "";

const pushed: Array<{ entityId: string; operation: string; isLocked?: unknown; isTrashed?: unknown }> = [];
const sequence = () => Number((serverDb.prepare("SELECT MAX(sequence) AS s FROM sync_changes_v2").get() as { s: number | null }).s || 0);
const server = {
  listScopes: async () => [{ scopeKey: "personal", workspaceId: null, workspaceName: null, role: "owner", canWrite: true,
    accessFingerprint: "personal:owner", noteDeletionLifecycle: "trash-before-delete-v1" }],
  plan: async (_after: number, _scopeKey?: string, subscription?: unknown) => {
    if (subscription) throw new sync.SyncError("INVALID_PAYLOAD", "当前同步协议不支持请求的实体集合");
    return { serverSequence: sequence(), minAvailableSequence: 0, resetRequired: false, notebookCount: 0, noteCount: 0, tagCount: 0 };
  },
  push: async (deviceId: string, mutations: Array<Record<string, any>>) => ({
    scopeKey: "personal", accessFingerprint: "personal:owner",
    results: mutations.map((mutation) => {
      if (mutation.entityType === "note") pushed.push({ entityId: mutation.entityId, operation: mutation.operation, isLocked: mutation.payload?.isLocked, isTrashed: mutation.payload?.isTrashed });
      try { return serverDb.transaction(() => applyMutation(serverDb, { ...mutation, userId: USER, deviceId } as never))(); }
      catch (error) {
        const current = serverDb.prepare("SELECT * FROM notes WHERE id=?").get(mutation.entityId) as Record<string, unknown> | undefined;
        return { mutationId: mutation.mutationId, status: "conflict", code: (error as { code?: string }).code || "SERVER_ERROR", serverVersion: current?.version, serverPayload: current };
      }
    }),
    serverSequence: sequence(),
  }),
  changes: async () => ({ scopeKey: "personal", accessFingerprint: "personal:owner", serverSequence: sequence(), nextSequence: sequence(), hasMore: false, resetRequired: false, items: [] }),
  snapshot: async (_cursor?: unknown, _sequence?: number, _limit?: number, _scopeKey?: string, subscription?: unknown) => {
    // 与上面的 plan 一致：此夹具模拟不支持知识树订阅的旧服务器。
    // 实际旧协议的 /snapshot 也会拒绝不支持的 entityTypes，而非成功返回缺失树节点的假快照。
    if (subscription) throw new sync.SyncError("INVALID_PAYLOAD", "当前同步协议不支持请求的实体集合");
    return { scopeKey: "personal", accessFingerprint: "personal:owner", snapshotSequence: sequence(), hasMore: false, nextCursor: null,
      items: (serverDb.prepare("SELECT * FROM notes WHERE userId=?").all(USER) as Array<{ id: string }>).map((payload) => ({ entityType: "note", entityId: payload.id, payload })) };
  },
  ack: async (_deviceId: string, lastSequence: number) => ({ lastSequence }),
};

async function rest(method: string, pathname: string, body: unknown) {
  const response = await notesApp.request(pathname, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json() as Record<string, any>;
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}
const serverNote = (id: string) => serverDb.prepare("SELECT isLocked, isTrashed, version FROM notes WHERE id=?").get(id) as { isLocked: number; isTrashed: number; version: number } | undefined;
const queuedNotes = () => schema.getDb().prepare("SELECT entityId, operation, status, lastError FROM sync_outbox WHERE entityType='note'").all();

/** 引擎每轮只推一批；删除排在解锁之后的下一批，推到笔记队列清空为止。 */
async function syncUntilDrained() {
  const engine = new sync.SyncEngine({ db: schema.getDb(), profileId, deviceId: DEVICE, userId: USER, intervalMs: 0,
    client: server as unknown as import("../src/sync/index.js").SyncRemoteClient });
  try { for (let round = 0; round < 4 && queuedNotes().length; round += 1) await engine.syncOnce(); }
  finally { engine.stop(); }
  assert.deepEqual(queuedNotes(), []);
}
const conflicts = () => sync.listUnresolvedConflicts(schema.getDb(), profileId).map((row) => `${row.entityType}:${row.entityId}`);

/** 第二台设备先有一份锁定的笔记，再按服务端变更流落库。 */
function pullOnPhone(id: string) {
  const changes = serverDb.prepare("SELECT entityType, entityId, operation FROM sync_changes_v2 WHERE entityType='note' AND entityId=? ORDER BY sequence").all(id) as Array<{ entityType: "note"; entityId: string; operation: "upsert" | "delete" }>;
  assert.equal(changes.at(-1)?.operation, "delete");
  applyRemoteChanges(phoneDb, [changes.at(-1)!], { userId: USER });
}

async function createLocked(title: string, extra: { content: string; contentFormat: string }) {
  const created = await rest("POST", "/", { notebookId, title, ...extra });
  await rest("PUT", `/${created.id}`, { isLocked: 1 });
  await syncUntilDrained();
  assert.equal(serverNote(created.id)?.isLocked, 1);
  const row = serverDb.prepare("SELECT * FROM notes WHERE id=?").get(created.id) as Record<string, unknown>;
  const book = serverDb.prepare("SELECT * FROM notebooks WHERE id=?").get(row.notebookId) as Record<string, unknown>;
  applyRemoteChanges(phoneDb, [
    { entityType: "notebook", entityId: String(book.id), operation: "upsert", payload: book },
    { entityType: "note", entityId: created.id, operation: "upsert", payload: row },
  ], { userId: USER });
  assert.equal((phoneDb.prepare("SELECT isLocked FROM notes WHERE id=?").get(created.id) as { isLocked: number }).isLocked, 1);
  return created.id as string;
}
const deleteConfirmed = (id: string) => mutateTrash({ userId: USER, workspaceId: null }, "permanent", [`note:${id}`], { includeLocked: true });

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  schema = await import("../src/db/schema");
  sync = await import("../src/sync/index.js");
  applyMutation = (await import("../src/sync/apply")).applyMutation;
  applyRemoteChanges = (await import("../src/sync/applyLocal")).applyRemoteChanges;
  mutateTrash = (await import("../src/services/trash/trashService")).mutateTrash;
  encryptedFormat = (await import("../src/lib/encryptedNotes")).ENCRYPTED_NOTE_FORMAT;
  const db = schema.getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
  notebookId = randomUUID();
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '锁定删除')").run(notebookId, USER);
  const { ensureNormalizedSearchFts } = await import("../src/lib/searchIndex");
  const copy = async (name: string) => {
    await db.backup(path.join(tmpDir, name));
    const copied = new Database(path.join(tmpDir, name));
    copied.pragma("foreign_keys = ON");
    ensureNormalizedSearchFts(copied);
    copied.exec("DELETE FROM sync_changes_v2");
    return copied;
  };
  // 开启同步前复制，服务端与第二台设备不带本机的同步 Profile。
  serverDb = await copy("server.db");
  phoneDb = await copy("phone.db");

  profileId = sync.createProfile(db, { name: "NAS", serverUrl: "http://nas.test" }).id;
  sync.switchActiveProfile(db, profileId);
  db.prepare(`INSERT INTO sync_workspace_scopes (profileId, scopeKey, workspaceId, workspaceName, role, canWrite, accessFingerprint, accessStatus, updatedAt)
    VALUES (?, 'personal', NULL, NULL, 'owner', 1, 'personal:owner', 'active', datetime('now'))`).run(profileId);
  db.prepare(`INSERT INTO sync_state (profileId, scopeKey, lastSequence, accessFingerprint, accessStatus, accessChangedAt)
    VALUES (?, 'personal', 0, 'personal:owner', 'active', datetime('now'))`).run(profileId);
  sync.ensureDevice(db, { profileId, platform: "darwin" });
  sync.markBootstrapReady(db, profileId, 0);

  notesApp = new Hono();
  notesApp.use("*", async (c, next) => { c.req.raw.headers.set("X-User-Id", USER); await next(); });
  notesApp.route("/", (await import("../src/routes/notes")).default);
});

test.after(() => {
  serverDb.close();
  phoneDb.close();
  schema.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("DCC-007: a confirmed deletion of a locked note reaches the server and a second device", async () => {
  for (const extra of [
    { content: "锁定的正文", contentFormat: "markdown" },
    { content: JSON.stringify(vector.envelope), contentFormat: encryptedFormat },
  ]) {
    const id = await createLocked(`锁定 ${extra.contentFormat}`, extra);
    await rest("PUT", `/${id}`, { isTrashed: 1 });
    await syncUntilDrained();
    const before = serverNote(id)!;
    assert.deepEqual([before.isLocked, before.isTrashed], [1, 1]);
    // 服务端对锁定笔记的保护没有放宽：直接推送删除仍被拒绝。
    assert.throws(() => applyMutation(serverDb, { userId: USER, deviceId: "other", mutationId: randomUUID(), entityType: "note", entityId: id, operation: "delete", baseVersion: before.version }), { code: "NOTE_LOCKED" });

    const conflictsBefore = conflicts();
    assert.deepEqual(conflictsBefore, [], "旧协议回退不应产生目录或笔记幽灵冲突");
    pushed.length = 0;
    assert.deepEqual(deleteConfirmed(id), { succeededIds: [`note:${id}`], noteIds: [id], failures: [] });
    await syncUntilDrained();
    assert.deepEqual(pushed.filter((item) => item.entityId === id).map((item) => [item.operation, item.isLocked]), [["upsert", 0], ["delete", undefined]]);
    assert.equal(serverNote(id), undefined);
    assert.deepEqual(conflicts(), conflictsBefore);
    pullOnPhone(id);
    assert.equal(phoneDb.prepare("SELECT 1 FROM notes WHERE id=?").get(id), undefined);
  }
});

test("DCC-007: trashing and deleting a locked note while offline still removes it from the server after reconnecting", async () => {
  const id = await createLocked("离线删除", { content: "离线正文", contentFormat: "markdown" });
  const conflictsBefore = conflicts();
  assert.deepEqual(conflictsBefore, [], "离线删除前不应存在目录或笔记幽灵冲突");
  pushed.length = 0;
  await rest("PUT", `/${id}`, { isTrashed: 1 });
  assert.deepEqual(deleteConfirmed(id).noteIds, [id]);
  assert.deepEqual(serverNote(id), { isLocked: 1, isTrashed: 0, version: serverNote(id)!.version });
  await syncUntilDrained();
  assert.deepEqual(pushed.filter((item) => item.entityId === id).map((item) => [item.operation, item.isLocked, item.isTrashed]), [["upsert", 0, 1], ["delete", undefined, undefined]]);
  assert.equal(serverNote(id), undefined);
  assert.deepEqual(conflicts(), conflictsBefore);
  pullOnPhone(id);
  assert.equal(phoneDb.prepare("SELECT 1 FROM notes WHERE id=?").get(id), undefined);
});
