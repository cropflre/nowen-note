/**
 * 附件来源（attachments.uploadSource）在电脑一侧的同步回归（1.6.5）。
 *
 * getDb() 是第二台电脑的本机库：真实的同步引擎把服务端的附件落库，再用真实的
 * 「清理未引用文件」路由清理。修复前手动上传的文件同步过来就丢了来源，会被当成孤儿删掉，
 * 删除还会进入 Outbox 推回服务端和原来的电脑。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const USER = "source-device-user";
const DEVICE = "source-device";
const OLD = "2020-01-01 00:00:00";

let db: Database.Database;
let app: Hono;
let sync: typeof import("../src/sync/index.js");
let bootstrap: typeof import("../src/sync/bootstrap");
let migrations: typeof import("../src/db/migrations").MIGRATIONS;
let profileId = "";
let notebookId = "";
let noteId = "";

type Entry = { entityType: string; entityId: string; payload: Record<string, unknown> };

/** 按真实协议应答的服务端：Feed 只给身份，内容从 snapshot 按游标取。 */
class FakeServer {
  entries: Entry[] = [];
  feed: Array<{ sequence: number; entityType: string; entityId: string; operation: string }> = [];
  resetRequired = false;
  sequence = 0;
  pushed: Array<Record<string, any>> = [];

  attachment(id: string, extra: Record<string, unknown>) {
    this.entries = this.entries.filter((entry) => entry.entityId !== id);
    this.entries.push({ entityType: "attachment", entityId: id, payload: {
      id, noteId, userId: "remote-user", filename: "file.bin", mimeType: "application/octet-stream",
      size: 3, hash: "a".repeat(64), workspaceId: null, createdAt: OLD, ...extra,
    } });
    this.sequence += 1;
    this.feed.push({ sequence: this.sequence, entityType: "attachment", entityId: id, operation: "upsert" });
  }

  async listScopes() {
    return [{ scopeKey: "personal", workspaceId: null, workspaceName: null, role: "owner", canWrite: true, accessFingerprint: "personal:owner" }];
  }

  async plan(_after: number, _scopeKey?: string, subscription?: unknown) {
    if (subscription) throw new sync.SyncError("INVALID_PAYLOAD", "当前同步协议不支持请求的实体集合");
    return { serverSequence: this.sequence, minAvailableSequence: 0, resetRequired: false, notebookCount: 0, noteCount: 0, tagCount: 0 };
  }

  async changes(after: number) {
    const base = { scopeKey: "personal", accessFingerprint: "personal:owner", serverSequence: this.sequence, hasMore: false };
    if (this.resetRequired) {
      this.resetRequired = false;
      return { ...base, nextSequence: after, resetRequired: true, items: [] };
    }
    return { ...base, nextSequence: this.sequence, resetRequired: false, items: this.feed.filter((item) => item.sequence > after) };
  }

  async snapshot(cursor: string | null, _sequence: number, limit = 200, _scopeKey?: string, subscription?: unknown) {
    if (subscription) throw new sync.SyncError("INVALID_PAYLOAD", "当前同步协议不支持请求的实体集合");
    const after = cursor?.startsWith("attachment:") ? cursor.slice("attachment:".length) : "";
    const matching = cursor && !cursor.startsWith("attachment:") ? []
      : this.entries.filter((entry) => Buffer.compare(Buffer.from(entry.entityId), Buffer.from(after)) > 0)
        .sort((a, b) => Buffer.compare(Buffer.from(a.entityId), Buffer.from(b.entityId)));
    const items = matching.slice(0, limit);
    const nextCursor = matching.length > items.length ? `attachment:${items.at(-1)!.entityId}` : null;
    return { scopeKey: "personal", accessFingerprint: "personal:owner", snapshotSequence: this.sequence, hasMore: nextCursor !== null, nextCursor, items };
  }

  async push(_deviceId: string, mutations: Array<Record<string, any>>) {
    this.pushed.push(...mutations);
    return { serverSequence: this.sequence, results: mutations.map((mutation) => ({ mutationId: mutation.mutationId, status: "applied" })) };
  }

  async ack(_deviceId: string, sequence: number) { return { lastSequence: sequence }; }
}

function resetSync(): void {
  db.exec(`
    DELETE FROM sync_conflicts; DELETE FROM sync_outbox; DELETE FROM sync_state; DELETE FROM sync_workspace_scopes;
    DELETE FROM sync_profile_devices; DELETE FROM sync_device_identity; DELETE FROM sync_devices; DELETE FROM sync_profiles;
    DELETE FROM attachments; DELETE FROM sync_changes_v2; DELETE FROM sync_v2_applied_mutations;
  `);
}

/** 已连上服务器、首次同步已完成的电脑：之后的本机改动都会进入 Outbox。 */
function connectDevice(): void {
  resetSync();
  profileId = sync.createProfile(db, { name: "NAS", serverUrl: "http://nas.test" }).id;
  sync.switchActiveProfile(db, profileId);
  db.prepare(`INSERT INTO sync_workspace_scopes (profileId, scopeKey, workspaceId, workspaceName, role, canWrite, accessFingerprint, accessStatus, updatedAt)
    VALUES (?, 'personal', NULL, NULL, 'owner', 1, 'personal:owner', 'active', datetime('now'))`).run(profileId);
  db.prepare(`INSERT INTO sync_state (profileId, scopeKey, lastSequence, accessFingerprint, accessStatus, accessChangedAt)
    VALUES (?, 'personal', 0, 'personal:owner', 'active', datetime('now'))`).run(profileId);
  sync.ensureDevice(db, { profileId, platform: "darwin" });
  sync.markBootstrapReady(db, profileId, 0);
}

function engineFor(server: FakeServer) {
  return new sync.SyncEngine({
    db, profileId, deviceId: DEVICE, userId: USER, intervalMs: 0,
    client: server as unknown as import("../src/sync/index.js").SyncRemoteClient,
  });
}

async function syncWith(server: FakeServer): Promise<void> {
  const engine = engineFor(server);
  const status = await engine.syncOnce();
  engine.stop();
  assert.equal(status.lastError, null);
}

async function cleanup(dryRun = false): Promise<{ contentOrphansRemoved: number; revision: string }> {
  const revision = dryRun ? undefined : (await cleanup(true)).revision;
  const response = await app.request(`http://localhost/api/data-file/cleanup-orphans?graceHours=0${dryRun ? "&dryRun=1" : ""}`, {
    method: "POST", headers: { "X-User-Id": USER }, body: JSON.stringify({ revision }),
  });
  assert.equal(response.status, 200);
  return await response.json() as { contentOrphansRemoved: number; revision: string };
}

const source = (id: string) => (db.prepare("SELECT uploadSource FROM attachments WHERE id=?").get(id) as
  { uploadSource: string | null } | undefined)?.uploadSource;
const exists = (id: string) => Boolean(db.prepare("SELECT 1 FROM attachments WHERE id=?").get(id));
const outbox = () => db.prepare("SELECT entityId, operation, payload FROM sync_outbox WHERE entityType='attachment' ORDER BY rowid").all() as
  Array<{ entityId: string; operation: string; payload: string | null }>;

function insertAttachment(id: string, uploadSource: string | null, extra: { workspaceId?: string | null; path?: string } = {}): void {
  db.prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, workspaceId, hash, createdAt, uploadSource)
    VALUES (?, ?, ?, 'file.bin', 'application/octet-stream', 3, ?, ?, ?, ?, ?)`)
    .run(id, noteId, USER, extra.path ?? `2020/01/${id}.bin`, extra.workspaceId ?? null, "a".repeat(64), OLD, uploadSource);
}

/** 1.6.5 新增的补救迁移；按名称取，避免与其他分支抢版本号时用例失效。 */
function repairMigration() {
  const migration = migrations.find((item) => item.name === "attachment-sync-source-and-workspace-uploads");
  assert.ok(migration, "缺少附件来源与工作区补传迁移");
  return migration;
}

test.before(async () => {
  const schema = await import("../src/db/schema");
  db = schema.getDb();
  sync = await import("../src/sync/index.js");
  bootstrap = await import("../src/sync/bootstrap");
  migrations = (await import("../src/db/migrations")).MIGRATIONS;
  app = new Hono();
  app.route("/api/data-file", (await import("../src/routes/data-file")).default);
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
  notebookId = randomUUID();
  noteId = randomUUID();
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '附件来源')").run(notebookId, USER);
  db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText)
    VALUES (?, ?, ?, '附件来源', '{}', '')`).run(noteId, USER, notebookId);
});

for (const mode of ["snapshot", "incremental"] as const) {
  test(`DCC-007: orphan cleanup on a second computer keeps manual uploads received through ${mode} sync`, async () => {
    connectDevice();
    const server = new FakeServer();
    const [manual, unknown, inline] = [randomUUID(), randomUUID(), randomUUID()];
    server.attachment(manual, { uploadSource: "file_manager" });
    server.attachment(unknown, {}); // 旧服务端不带这个字段
    server.attachment(inline, { uploadSource: null });
    server.resetRequired = mode === "snapshot";
    await syncWith(server);
    assert.deepEqual([exists(manual), exists(unknown), exists(inline)], [true, true, true], "附件元数据已落库");
    assert.equal(source(manual), "file_manager");
    assert.equal(source(inline), null);

    assert.equal((await cleanup(true)).contentOrphansRemoved, 0, "只收到元数据时不清理");
    sync.runWithOutboxSuppressed(() => sync.runChangeFeedSuppressed(db, () => {
      db.prepare("UPDATE attachments SET path=id||'.bin'").run();
      db.prepare("UPDATE attachment_sync_state SET remoteOnly=0,status='synced',remoteConfirmed=1").run();
    }));
    const preview = await cleanup(true);
    const removed = await cleanup();
    assert.deepEqual([exists(manual), exists(unknown), exists(inline)], [true, true, false]);
    assert.deepEqual([preview.contentOrphansRemoved, removed.contentOrphansRemoved], [1, 1], "预览与实际清理一致");
    // 只有真正的孤儿会把删除推回服务端。
    assert.deepEqual(outbox().map((row) => [row.entityId, row.operation]), [[inline, "delete"]]);
  });
}

test("DCC-007: replayed metadata without an upload source never erases what this computer already knows", async () => {
  connectDevice();
  const server = new FakeServer();
  const [manual, inline] = [randomUUID(), randomUUID()];
  server.attachment(manual, { uploadSource: "file_manager" });
  server.attachment(inline, { uploadSource: null });
  await syncWith(server);
  // 换成旧服务端后重放同一批附件，再由新服务端报告「来源未知」。
  server.attachment(manual, { filename: "renamed.bin" });
  server.attachment(inline, { filename: "renamed.bin" });
  await syncWith(server);
  assert.deepEqual([source(manual), source(inline)], ["file_manager", null]);
  server.attachment(manual, { uploadSource: null });
  await syncWith(server);
  assert.equal(source(manual), "file_manager", "来源丢失的副本不能抹掉保护");
});

test("DCC-002: local attachment changes carry the upload source to the server", () => {
  connectDevice();
  const [manual, inline] = [randomUUID(), randomUUID()];
  insertAttachment(manual, "file_manager");
  insertAttachment(inline, null);
  const payloads = outbox().map((row) => JSON.parse(row.payload!) as Record<string, unknown>);
  assert.deepEqual(payloads.map((payload) => payload.uploadSource), ["file_manager", null]);
  assert.equal(Object.hasOwn(payloads[1], "uploadSource"), true, "没有来源也要明确写出来");

  db.prepare("UPDATE attachments SET uploadSource='file_manager' WHERE id=?").run(inline);
  assert.equal(JSON.parse(outbox().at(-1)!.payload!).uploadSource, "file_manager", "只改来源也会推送");
  const before = outbox().length;
  db.prepare("UPDATE attachments SET uploadSource=uploadSource WHERE id=?").run(inline);
  assert.equal(outbox().length, before, "来源没变不产生新的推送");
});

test("DCC-007: the first sync uploads the upload source and an older server's reply does not become a conflict", async () => {
  resetSync();
  const [manual, inline, shared] = [randomUUID(), randomUUID(), randomUUID()];
  insertAttachment(manual, "file_manager");
  insertAttachment(inline, null);
  insertAttachment(shared, "file_manager");
  const profile = sync.createProfile(db, { name: "NAS", serverUrl: "http://nas.test" });
  sync.switchActiveProfile(db, profile.id);
  const device = sync.ensureDevice(db, { profileId: profile.id, platform: "darwin" });
  const server = new FakeServer();
  // 服务端已有同一个附件，但旧版本没有记录来源。
  server.attachment(shared, {});
  await bootstrap.runBootstrap({ db, profileId: profile.id, deviceId: device.id, userId: USER, client: server as never });

  const pushed = new Map(server.pushed.filter((item) => item.entityType === "attachment").map((item) => [item.entityId, item.payload]));
  assert.equal(pushed.get(manual)?.uploadSource, "file_manager");
  assert.equal(pushed.get(inline)?.uploadSource, null);
  assert.equal(sync.listUnresolvedConflicts(db, profile.id).filter((row) => row.entityType === "attachment").length, 0);
  assert.equal(source(shared), "file_manager");
});

test("DCC-007: upgrading protects attachments that had already been synced before the upload source was recorded", async () => {
  connectDevice();
  const ids = {
    downloaded: randomUUID(), waitingForBytes: randomUUID(), uploaded: randomUUID(), pushedToServer: randomUUID(),
    manual: randomUUID(), neverSynced: randomUUID(), localOnly: randomUUID(),
  };
  // 旧版本留下的行：来源列为空，只有同步痕迹能说明它来自别的设备或已经传给别的设备。
  sync.runWithOutboxSuppressed(() => sync.runChangeFeedSuppressed(db, () => {
    for (const id of Object.values(ids)) insertAttachment(id, id === ids.manual ? "file_manager" : null);
    const state = db.prepare(`INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly) VALUES (?, ?, ?, ?)
      ON CONFLICT(attachmentId) DO UPDATE SET profileId=excluded.profileId, status=excluded.status, remoteOnly=excluded.remoteOnly`);
    state.run(ids.downloaded, profileId, "synced", 0);
    state.run(ids.waitingForBytes, profileId, "synced", 1);
    state.run(ids.uploaded, profileId, "failed", 0);
    state.run(ids.manual, profileId, "synced", 0);
    state.run(ids.localOnly, null, "local", 0);
    db.prepare(`INSERT INTO sync_v2_applied_mutations (mutationId, userId, deviceId, entityType, entityId, operation, appliedAt)
      VALUES (?, ?, 'other-device', 'attachment', ?, 'upsert', datetime('now'))`).run(randomUUID(), USER, ids.pushedToServer);
  }));
  const feedBefore = (db.prepare("SELECT COUNT(*) AS count FROM sync_changes_v2").get() as { count: number }).count;

  repairMigration().up(db as never);
  repairMigration().up(db as never);

  assert.equal(outbox().length, 0, "升级不产生推送");
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM sync_changes_v2").get() as { count: number }).count, feedBefore, "升级不产生变更通知");
  assert.equal(source(ids.manual), "file_manager");
  await cleanup();
  for (const key of ["downloaded", "waitingForBytes", "uploaded", "pushedToServer", "manual"] as const) {
    assert.equal(exists(ids[key]), true, `${key} 不能被自动清理`);
  }
  for (const key of ["neverSynced", "localOnly"] as const) {
    assert.equal(exists(ids[key]), false, `${key} 从未同步过，仍是可以清理的孤儿`);
  }
});

test("DCC-007: files of unknown source stay out of the orphan count and are marked as protected", async () => {
  connectDevice();
  const visibility = await import("../src/runtime/file-orphan-visibility");
  const server = new FakeServer();
  const [unknown, inline] = [randomUUID(), randomUUID()];
  server.attachment(unknown, {});
  server.attachment(inline, { uploadSource: null });
  await syncWith(server);
  const scope = { kind: "personal" as const, workspaceId: null };
  assert.equal(visibility.getImmediateOrphanSummary(db, scope, USER).count, 1, "「未引用」数量与清理范围一致");
  assert.deepEqual([...visibility.getProtectedManualUploadIds(db, [unknown, inline], scope, USER)], [], "未知来源不是手动上传");
  assert.deepEqual([...visibility.getAutoCleanupProtectedIds(db, [unknown, inline], scope, USER)], [unknown]);
});
