/**
 * 团队空间附件内容在电脑一侧的上传回归（1.6.5）。
 *
 * getDb() 是一台电脑的本机库：真实的同步引擎和真实的二进制通道客户端对着按协议应答的服务端。
 * 修复前只有个人空间的附件会登记上传；团队空间的附件在元数据回流时被直接记成 synced，
 * 内容从未上传，其他成员永远得到 409 ATTACHMENT_BLOB_NOT_READY。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { personalUploadSummary } from "../src/sync/attachments";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const USER = "workspace-blob-user";
const DEVICE = "workspace-blob-device";
const WORKSPACE = "workspace-blob-team";
const SCOPE = `workspace:${WORKSPACE}`;
const OLD = "2020-01-01 00:00:00";
const TYPE_ORDER = ["notebook", "note", "attachment"];

let db: Database.Database;
let sync: typeof import("../src/sync/index.js");
let storage: typeof import("../src/services/attachment-storage");
let migrations: typeof import("../src/db/migrations").MIGRATIONS;
let profileId = "";

type Entry = { entityType: string; entityId: string; payload: Record<string, unknown> };
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const rank = (entry: Entry) => `${TYPE_ORDER.indexOf(entry.entityType)}:${entry.entityId}`;

/**
 * 按真实协议应答的服务端：元数据走 push / changes / snapshot，二进制走 /blob/:id。
 * 二进制的应答与 routes/sync-v2-blob.ts 一致：没有元数据或没有权限 404，没有内容时 HEAD 404、GET 409。
 */
class FakeServer {
  role = "editor";
  canWrite = true;
  member = true;
  /** 空间功能开关；undefined 表示还不会下发开关的旧服务端。 */
  features: Record<string, boolean> | undefined = {};
  entries: Entry[] = [];
  feed: Array<{ sequence: number; entityType: string; entityId: string; operation: string }> = [];
  sequence = 0;
  blobs = new Map<string, Buffer>();
  /** 角色可写、但某篇笔记没有编辑权限的附件。 */
  refused = new Set<string>();
  offline = false;
  /** 只断上传：探测能通，大文件传到一半断开。 */
  uploadOffline = false;
  requests: string[] = [];
  noteId = randomUUID();
  notebookId = randomUUID();

  constructor() {
    this.entries.push(
      { entityType: "notebook", entityId: this.notebookId, payload: { id: this.notebookId, name: "团队", parentId: null, workspaceId: WORKSPACE, sortOrder: 0, isDeleted: 0 } },
      { entityType: "note", entityId: this.noteId, payload: {
        id: this.noteId, notebookId: this.notebookId, workspaceId: WORKSPACE, title: "团队笔记", content: "{}", contentText: "",
        contentFormat: "tiptap-json", version: 1, createdAt: OLD, updatedAt: OLD,
      } },
    );
  }

  private get fingerprint() { return `fp:${this.role}:${this.canWrite}:${JSON.stringify(this.features ?? null)}`; }

  attachment(id: string, bytes: Buffer, extra: Record<string, unknown> = {}) {
    this.entries = this.entries.filter((entry) => entry.entityId !== id);
    this.entries.push({ entityType: "attachment", entityId: id, payload: {
      id, noteId: this.noteId, userId: "remote-user", workspaceId: WORKSPACE, filename: "file.bin",
      mimeType: "application/octet-stream", size: bytes.length, hash: sha256(bytes), createdAt: OLD, uploadSource: null, ...extra,
    } });
    this.sequence += 1;
    this.feed.push({ sequence: this.sequence, entityType: "attachment", entityId: id, operation: "upsert" });
  }

  async listScopes() {
    if (this.offline) throw new sync.SyncError("NETWORK_UNAVAILABLE", "offline");
    return [
      { scopeKey: "personal", workspaceId: null, workspaceName: null, role: null, canWrite: true, accessFingerprint: "personal:owner" },
      ...(this.member ? [{
        scopeKey: SCOPE, workspaceId: WORKSPACE, workspaceName: "团队", role: this.role, canWrite: this.canWrite,
        accessFingerprint: this.fingerprint, ...(this.features ? { features: this.features } : {}),
      }] : []),
    ];
  }

  async plan(_after: number, _scopeKey?: string, subscription?: unknown) {
    if (subscription) throw new sync.SyncError("INVALID_PAYLOAD", "当前同步协议不支持请求的实体集合");
    return { serverSequence: this.sequence, minAvailableSequence: 0, resetRequired: false, notebookCount: 0, noteCount: 0, tagCount: 0 };
  }

  async changes(after: number, _limit?: number, scopeKey = "personal") {
    return {
      scopeKey, accessFingerprint: scopeKey === SCOPE ? this.fingerprint : "personal:owner",
      serverSequence: this.sequence, nextSequence: this.sequence, hasMore: false, resetRequired: false,
      items: scopeKey === SCOPE ? this.feed.filter((item) => item.sequence > after) : [],
    };
  }

  async snapshot(cursor: string | null, _sequence: number, limit = 200, scopeKey = "personal", subscription?: unknown) {
    if (subscription) throw new sync.SyncError("INVALID_PAYLOAD", "当前同步协议不支持请求的实体集合");
    const [type, after] = cursor ? [cursor.slice(0, cursor.indexOf(":")), cursor.slice(cursor.indexOf(":") + 1)] : ["", ""];
    const start = cursor ? `${TYPE_ORDER.indexOf(type)}:${after}` : "";
    const matching = (scopeKey === SCOPE ? this.entries : [])
      .filter((entry) => Buffer.compare(Buffer.from(rank(entry)), Buffer.from(start)) > 0)
      .sort((a, b) => Buffer.compare(Buffer.from(rank(a)), Buffer.from(rank(b))));
    const items = matching.slice(0, limit);
    const last = items.at(-1);
    const nextCursor = matching.length > items.length ? `${last!.entityType}:${last!.entityId}` : null;
    return {
      scopeKey, accessFingerprint: scopeKey === SCOPE ? this.fingerprint : "personal:owner",
      snapshotSequence: this.sequence, hasMore: nextCursor !== null, nextCursor, items,
    };
  }

  async push(_deviceId: string, mutations: Array<Record<string, any>>, scopeKey = "personal") {
    for (const mutation of mutations) {
      if (mutation.entityType !== "attachment" || mutation.operation !== "upsert" || scopeKey !== SCOPE) continue;
      this.entries = this.entries.filter((entry) => entry.entityId !== mutation.entityId);
      this.entries.push({ entityType: "attachment", entityId: mutation.entityId, payload: { ...mutation.payload } });
      this.sequence += 1;
      this.feed.push({ sequence: this.sequence, entityType: "attachment", entityId: mutation.entityId, operation: "upsert" });
    }
    return { serverSequence: this.sequence, results: mutations.map((mutation) => ({ mutationId: mutation.mutationId, status: "applied" })) };
  }

  async ack(_deviceId: string, sequence: number) { return { lastSequence: sequence }; }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${id}`);
    if (this.offline || (this.uploadOffline && method === "PUT")) throw new TypeError("fetch failed");
    const json = (status: number, body: unknown) => new Response(method === "HEAD" ? null : JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json" },
    });
    const personal = url.searchParams.get("scopeKey") === "personal";
    const known = personal || this.entries.some((entry) => entry.entityId === id);
    if (!personal && !this.member) return json(403, { code: "SCOPE_FORBIDDEN" });
    if (!personal && method === "PUT" && !this.canWrite) return json(403, { code: "SCOPE_FORBIDDEN" });
    if (!known || (method === "PUT" && this.refused.has(id))) return json(404, { code: "NOT_FOUND" });
    if (method === "PUT") {
      this.blobs.set(id, Buffer.from(init!.body as Uint8Array));
      return json(200, { stored: true });
    }
    const bytes = this.blobs.get(id);
    if (method === "HEAD") return json(bytes ? 200 : 404, {});
    if (!bytes) return json(409, { code: "BLOB_NOT_READY" });
    return new Response(new Uint8Array(bytes), { status: 200, headers: { "X-Blob-Hash": sha256(bytes) } });
  };

  /** 取出并清空记录的二进制请求。 */
  take(): string[] { return this.requests.splice(0); }
}

/** 只记录引擎安排了多久之后的下一轮，不真正执行，避免 0ms 定时器和手动调用交错。 */
function engineFor(server: FakeServer, scheduled: number[] = []) {
  return new sync.SyncEngine({
    db, profileId, deviceId: DEVICE, userId: USER, intervalMs: 0,
    scheduler: { setTimeout: (_fn, ms) => { scheduled.push(ms); return {}; }, clearTimeout: () => undefined },
    client: server as unknown as import("../src/sync/index.js").SyncRemoteClient,
    blobClient: new BlobClient({ serverUrl: "http://nas.test", credential: { token: "fixture" } as never, fetchImpl: server.fetch }),
  });
}
let BlobClient: typeof import("../src/sync/blob").SyncBlobClient;

async function cycle(server: FakeServer, times = 1) {
  const engine = engineFor(server);
  for (let index = 0; index < times; index += 1) await engine.syncOnce();
  const status = engine.getStatus();
  engine.stop();
  return status;
}

/** 已连上服务器、登记过团队空间的电脑。 */
async function connectDevice(server: FakeServer): Promise<void> {
  db.exec(`
    DELETE FROM sync_conflicts; DELETE FROM sync_outbox; DELETE FROM sync_state; DELETE FROM sync_workspace_scopes;
    DELETE FROM sync_profile_devices; DELETE FROM sync_device_identity; DELETE FROM sync_devices; DELETE FROM sync_profiles;
    DELETE FROM attachments; DELETE FROM notes; DELETE FROM notebooks; DELETE FROM sync_changes_v2; DELETE FROM sync_v2_applied_mutations;
  `);
  profileId = sync.createProfile(db, { name: "NAS", serverUrl: "http://nas.test" }).id;
  sync.switchActiveProfile(db, profileId);
  sync.ensureDevice(db, { profileId, platform: "darwin" });
  sync.markBootstrapReady(db, profileId, 0);
  assert.equal((await cycle(server)).lastError, null);
  assert.ok(db.prepare("SELECT 1 FROM notes WHERE id=?").get(server.noteId), "团队笔记已同步到本机");
  server.take();
}

/** 用户在本机的团队笔记里加了一个附件：文件已落盘，业务写入正常触发登记与 Outbox。 */
async function addLocal(noteId: string, options: { uploadSource?: string | null; workspaceId?: string | null; withoutFile?: boolean } = {}) {
  const id = randomUUID();
  const bytes = randomBytes(64);
  const relPath = `2026/12/${id}.bin`;
  if (!options.withoutFile) await storage.writeAttachmentObject(relPath, bytes);
  db.prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, workspaceId, hash, createdAt, uploadSource)
    VALUES (?, ?, ?, 'file.bin', 'application/octet-stream', ?, ?, ?, ?, ?, ?)`)
    .run(id, noteId, USER, bytes.length, relPath, options.workspaceId === undefined ? WORKSPACE : options.workspaceId, sha256(bytes), OLD, options.uploadSource ?? null);
  return { id, bytes };
}

/** 旧版本留下的行：元数据早已推送，回流时没有上传就被记成 synced。 */
async function addWronglySynced(server: FakeServer, options: { uploadSource?: string | null } = {}) {
  const file = await addLocal(server.noteId, options);
  db.prepare("DELETE FROM sync_outbox WHERE entityId=?").run(file.id);
  db.prepare("DELETE FROM attachment_sync_state WHERE attachmentId=?").run(file.id);
  db.prepare("INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly) VALUES (?, ?, 'synced', 0)").run(file.id, profileId);
  server.attachment(file.id, file.bytes, { uploadSource: options.uploadSource ?? null });
  return file;
}

const state = (id: string) => db.prepare("SELECT profileId, status, remoteOnly, retryCount, lastError FROM attachment_sync_state WHERE attachmentId=?").get(id) as
  { profileId: string | null; status: string; remoteOnly: number; retryCount: number; lastError: string | null } | undefined;
const uploads = (requests: string[]) => requests.filter((item) => item.startsWith("PUT ")).map((item) => item.slice(4));
const probes = (requests: string[]) => requests.filter((item) => item.startsWith("HEAD ")).map((item) => item.slice(5));

function repairMigration() {
  const migration = migrations.find((item) => item.name === "attachment-sync-source-and-workspace-uploads");
  assert.ok(migration, "缺少附件来源与工作区补传迁移");
  return migration;
}

test.before(async () => {
  const schema = await import("../src/db/schema");
  db = schema.getDb();
  sync = await import("../src/sync/index.js");
  storage = await import("../src/services/attachment-storage");
  migrations = (await import("../src/db/migrations")).MIGRATIONS;
  BlobClient = (await import("../src/sync/blob")).SyncBlobClient;
  storage.ensureAttachmentsDir();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
});

test("DCC-001: a team attachment is uploaded before it counts as synced", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const file = await addLocal(server.noteId);
  assert.equal(state(file.id)?.status, "pending", "新增的团队附件立即进入待上传");
  await cycle(server);
  assert.deepEqual(server.blobs.get(file.id), file.bytes, "服务端拿到的内容与原文件逐字节一致");
  assert.equal(state(file.id)?.status, "synced");
  // 元数据回流后不再重复探测或上传。
  server.take();
  await cycle(server, 2);
  assert.deepEqual(server.take(), []);
});

test("DCC-001: team attachments an older version marked as synced are checked, and uploaded when the server lacks the content", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const missing = await addWronglySynced(server);
  const present = await addWronglySynced(server);
  server.blobs.set(present.id, present.bytes);
  repairMigration().up(db as never);

  await cycle(server, 2);
  const requests = server.take();
  assert.deepEqual(uploads(requests), [missing.id], "只补传服务端没有的内容");
  assert.deepEqual(server.blobs.get(missing.id), missing.bytes);
  assert.equal(probes(requests).filter((id) => id === present.id).length, 1, "已有内容的只确认一次");
  assert.deepEqual([state(missing.id)?.status, state(present.id)?.status], ["synced", "synced"]);
  await cycle(server, 2);
  assert.deepEqual(server.take(), [], "确认过的附件不再请求服务端");
});

test("DCC-001: a large backlog of team attachments is checked and uploaded without waiting for the next interval", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const files = [];
  for (let index = 0; index < 6; index += 1) files.push(await addWronglySynced(server));
  const scheduled: number[] = [];
  const engine = engineFor(server, scheduled);
  for (let index = 0; index < 4; index += 1) {
    scheduled.length = 0;
    await engine.syncOnce();
    if (files.every((file) => server.blobs.has(file.id))) break;
    assert.deepEqual(scheduled, [0], "还有待补传的附件时立即安排下一轮");
  }
  engine.stop();
  assert.equal(files.every((file) => server.blobs.get(file.id)?.equals(file.bytes)), true);
});

test("DCC-006: read-only members neither check nor upload team attachments, and uploads resume once write access returns", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const marked = await addWronglySynced(server);
  const queued = await addLocal(server.noteId);
  db.prepare("DELETE FROM sync_outbox").run();
  server.attachment(queued.id, queued.bytes);
  const remote = randomBytes(32);
  const remoteId = randomUUID();
  server.attachment(remoteId, remote);
  server.blobs.set(remoteId, remote);

  Object.assign(server, { role: "viewer", canWrite: false });
  await cycle(server, 3);
  const requests = server.take();
  assert.deepEqual([...uploads(requests), ...probes(requests)], [], "只读成员不产生任何上传或探测请求");
  assert.deepEqual(requests, [`GET ${remoteId}`], "下载不受影响");
  assert.equal(state(queued.id)?.status, "pending", "待上传的意图保留");
  assert.equal(state(queued.id)?.retryCount, 0);

  Object.assign(server, { role: "editor", canWrite: true });
  await cycle(server, 2);
  assert.deepEqual(server.blobs.get(marked.id), marked.bytes);
  assert.deepEqual(server.blobs.get(queued.id), queued.bytes);
});

test("DCC-006: nothing is uploaded after workspace access is revoked, and the files are kept until access returns", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const marked = await addWronglySynced(server);
  const queued = await addLocal(server.noteId);
  db.prepare("DELETE FROM sync_outbox").run();
  server.attachment(queued.id, queued.bytes);
  server.member = false;
  await cycle(server, 3);
  assert.deepEqual(server.take(), []);
  assert.equal(state(queued.id)?.status, "pending");
  assert.deepEqual(await storage.readAttachmentObject(`2026/12/${queued.id}.bin`), queued.bytes, "本机文件保留");

  server.member = true;
  await cycle(server, 2);
  assert.deepEqual(server.blobs.get(marked.id), marked.bytes);
  assert.deepEqual(server.blobs.get(queued.id), queued.bytes);
});

test("DCC-006: uploads pause while the team turns the matching feature off and resume when it is turned on again", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const manual = await addWronglySynced(server, { uploadSource: "file_manager" });
  const inline = await addWronglySynced(server);
  server.features = { files: false };
  await cycle(server, 3);
  let requests = server.take();
  assert.equal(requests.some((item) => item.endsWith(manual.id)), false, "文件管理关闭后不碰手动上传的文件");
  assert.deepEqual(server.blobs.get(inline.id), inline.bytes, "笔记里的图片不受文件管理开关影响");

  const second = await addWronglySynced(server);
  server.features = { notes: false, files: true };
  await cycle(server, 3);
  requests = server.take();
  assert.equal(requests.some((item) => item.endsWith(second.id)), false, "笔记功能关闭后不上传笔记附件");
  assert.deepEqual(server.blobs.get(manual.id), manual.bytes);

  server.features = undefined; // 换成还不会下发开关的旧服务端：按开启处理。
  await cycle(server, 2);
  assert.deepEqual(server.blobs.get(second.id), second.bytes);
});

test("DCC-003: a refused team upload backs off instead of resending the file in every cycle", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const refused = await addLocal(server.noteId);
  server.refused.add(refused.id);
  await cycle(server, 4);
  assert.deepEqual(uploads(server.take()), [refused.id], "被拒绝后不会每轮重发整个文件");
  assert.equal(state(refused.id)?.status, "failed", "失败不当作已同步");
  assert.equal(state(refused.id)?.lastError, "SCOPE_FORBIDDEN");

  const other = await addLocal(server.noteId);
  await cycle(server, 2);
  assert.deepEqual(uploads(server.take()), [other.id], "其他附件照常上传");

  // 权限恢复后，等待期一过就补传。
  server.refused.clear();
  db.prepare("UPDATE attachment_sync_state SET lastAttemptAt=datetime('now','-2 hours') WHERE attachmentId=?").run(refused.id);
  await cycle(server);
  assert.deepEqual(server.blobs.get(refused.id), refused.bytes);
  assert.equal(state(refused.id)?.lastError, null);
});

test("DCC-003: team uploads interrupted by the network are retried until the server has the content", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const file = await addLocal(server.noteId);
  const marked = await addWronglySynced(server);
  server.uploadOffline = true;
  assert.equal((await cycle(server, 2)).lastError, null, "附件传不上去不影响正文同步");
  assert.deepEqual([state(file.id)?.status, state(file.id)?.lastError], ["failed", "NETWORK_UNAVAILABLE"]);
  assert.notEqual(state(marked.id)?.status, "synced", "没有确认服务端有内容之前不算已同步");

  server.offline = true;
  assert.equal((await cycle(server)).lastError, "NETWORK_UNAVAILABLE");
  Object.assign(server, { offline: false, uploadOffline: false });
  await cycle(server, 2);
  assert.deepEqual(server.blobs.get(file.id), file.bytes);
  assert.deepEqual(server.blobs.get(marked.id), marked.bytes);
  assert.deepEqual([state(file.id)?.status, state(marked.id)?.status], ["synced", "synced"]);
});

test("DCC-003: a team attachment whose local file is gone is reported as failed without endless retries", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const lost = await addLocal(server.noteId, { withoutFile: true });
  await cycle(server, 4);
  assert.deepEqual([state(lost.id)?.status, state(lost.id)?.lastError, state(lost.id)?.retryCount], ["failed", "LOCAL_BLOB_MISSING", 1]);
  assert.deepEqual(uploads(server.take()), []);
});

test("DCC-006: only attachments in workspaces this account can write to are registered for upload", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const scope = (changes: string) => db.prepare(`UPDATE sync_workspace_scopes SET ${changes} WHERE scopeKey=?`).run(SCOPE);
  const registered = async (options: Parameters<typeof addLocal>[1] = {}) => Boolean(state((await addLocal(server.noteId, options)).id));

  assert.equal(await registered(), true);
  scope("accessStatus='replan_required'");
  assert.equal(await registered(), true, "成员变动触发的重新规划不影响登记");
  scope("canWrite=0, accessStatus='active'");
  assert.equal(await registered(), false, "只读成员");
  scope("canWrite=1, accessStatus='access_revoked'");
  assert.equal(await registered(), false, "权限已撤销");
  scope("accessStatus='active'");
  db.prepare("INSERT OR IGNORE INTO workspaces (id, name, ownerId) VALUES ('another-team', '另一个团队', ?)").run(USER);
  assert.equal(await registered({ workspaceId: "another-team" }), false, "不在当前账号同步范围内的空间");
  assert.equal(await sync.runWithOutboxSuppressed(() => sync.runChangeFeedSuppressed(db, () => {
    const id = randomUUID();
    db.prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, workspaceId)
      VALUES (?, ?, ?, 'remote.bin', 'application/octet-stream', 3, ?, ?)`).run(id, server.noteId, USER, `pending-sync:${id}`, WORKSPACE);
    return Boolean(state(id));
  })), false, "落库远端附件不登记上传");
  db.prepare("UPDATE sync_profiles SET enabled=0").run();
  assert.equal(await registered(), false, "没有启用同步");
});

test("DCC-006: upgrading registers existing team attachments only where this account can write and the file is on this computer", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const writable = await addLocal(server.noteId);
  const withoutBytes = randomUUID();
  sync.runWithOutboxSuppressed(() => sync.runChangeFeedSuppressed(db, () => {
    db.prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, workspaceId)
      VALUES (?, ?, ?, 'remote.bin', 'application/octet-stream', 3, ?, ?)`).run(withoutBytes, server.noteId, USER, `pending-sync:${withoutBytes}`, WORKSPACE);
  }));
  const foreign = await addLocal(server.noteId, { workspaceId: "another-team" });
  db.prepare("DELETE FROM attachment_sync_state").run();
  db.prepare("UPDATE sync_workspace_scopes SET canWrite=0 WHERE scopeKey=?").run(SCOPE);
  repairMigration().up(db as never);
  assert.equal(state(writable.id), undefined, "只读空间不登记");

  db.prepare("UPDATE sync_workspace_scopes SET canWrite=1 WHERE scopeKey=?").run(SCOPE);
  repairMigration().up(db as never);
  repairMigration().up(db as never);
  assert.deepEqual([state(writable.id)?.status, state(writable.id)?.profileId], ["pending", profileId]);
  assert.deepEqual([state(withoutBytes), state(foreign.id)], [undefined, undefined]);
});

test("DCC-006: another account's queued team upload is never sent, and changing servers checks the content again", async () => {
  const server = new FakeServer();
  await connectDevice(server);
  const foreign = await addLocal(server.noteId);
  const confirmed = await addLocal(server.noteId);
  db.prepare("DELETE FROM sync_outbox").run();
  server.attachment(confirmed.id, confirmed.bytes);
  server.entries.push({ entityType: "attachment", entityId: foreign.id, payload: {} });
  db.prepare("UPDATE attachment_sync_state SET profileId='another-profile' WHERE attachmentId=?").run(foreign.id);
  db.prepare("UPDATE sync_state SET lastSequence=? WHERE scopeKey=?").run(server.sequence, SCOPE);
  await cycle(server, 2);
  assert.deepEqual(uploads(server.take()), [confirmed.id], "别的账号登记的附件不代发");
  assert.equal(state(foreign.id)?.status, "pending");

  // 切到新服务器：同一份附件由新服务器的快照接管，但内容还没传过去。
  server.entries = server.entries.filter((entry) => entry.entityId !== foreign.id);
  server.blobs.clear();
  const next = sync.createProfile(db, { name: "新服务器", serverUrl: "http://new.test" }).id;
  sync.switchActiveProfile(db, next);
  sync.ensureDevice(db, { profileId: next, platform: "darwin" });
  sync.markBootstrapReady(db, next, 0);
  profileId = next;
  await cycle(server, 2);
  assert.equal(state(confirmed.id)?.profileId, next);
  assert.deepEqual(server.blobs.get(confirmed.id), confirmed.bytes, "旧服务器的确认不能当作新服务器也有");
});

async function personalNote(server: FakeServer) {
  await connectDevice(server);
  const notebookId = randomUUID();
  const noteId = randomUUID();
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '个人')").run(notebookId, USER);
  db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText) VALUES (?, ?, ?, '个人', '{}', '')").run(noteId, USER, notebookId);
  return noteId;
}

test("DCC-001: a personal attachment backlog continues immediately and stops once confirmed", async () => {
  const server = new FakeServer();
  const noteId = await personalNote(server);
  const synced = await addLocal(noteId, { workspaceId: null });
  db.prepare("UPDATE attachment_sync_state SET status='synced', remoteConfirmed=1 WHERE attachmentId=?").run(synced.id);
  const files = [];
  for (let index = 0; index < 5; index += 1) files.push(await addLocal(noteId, { workspaceId: null }));
  const scheduled: number[] = [];
  const engine = engineFor(server, scheduled);
  await engine.syncOnce();
  assert.equal(uploads(server.requests).length, 4, "每轮仍是 4 个");
  assert.deepEqual(scheduled.splice(0), [0]);
  await engine.syncOnce();
  engine.stop();
  assert.deepEqual(scheduled, []);
  assert.equal(files.every((file) => server.blobs.get(file.id)?.equals(file.bytes)), true);
  assert.equal(server.requests.some((item) => item.endsWith(synced.id)), false, "已同步的个人附件不重新探测");
});

test("DCC-006: personal blob recovery skips other profiles and local accounts", async () => {
  const server = new FakeServer();
  const note = await personalNote(server);
  const foreign = await addLocal(note, { workspaceId: null });
  const other = await addLocal(note, { workspaceId: null });
  db.prepare("UPDATE attachment_sync_state SET profileId='old-profile' WHERE attachmentId=?").run(foreign.id);
  db.prepare("INSERT INTO users (id,username,passwordHash) VALUES ('other-owner','other-owner','x')").run();
  db.prepare("UPDATE attachments SET userId='other-owner' WHERE id=?").run(other.id);
  await cycle(server);
  assert.deepEqual(server.requests, []);
  assert.equal(state(foreign.id)?.status, "pending");
});

test("DCC-003: personal file recovery rejects stale bytes and does not spin on download or upload failures", async () => {
  const server = new FakeServer();
  const note = await personalNote(server);
  const stale = await addLocal(note, { workspaceId: null });
  db.prepare("UPDATE attachments SET hash=? WHERE id=?").run(sha256(randomBytes(64)), stale.id);
  sync.registerRemoteAttachment(db, stale.id, profileId);
  const file = await addLocal(note, { workspaceId: null });
  server.uploadOffline = true;
  const scheduled: number[] = [];
  const engine = engineFor(server, scheduled);
  await engine.syncOnce();
  assert.deepEqual(scheduled, []);
  assert.equal(state(stale.id)?.remoteOnly, 1);
  assert.deepEqual(personalUploadSummary(db, { profileId, userId: USER }), {
    pending: 0, failed: 1, unconfirmed: 0, lastError: "NETWORK_UNAVAILABLE",
  });
  assert.equal(state(file.id)?.status, "failed");
  server.uploadOffline = false;
  const invalid = await addLocal(note, { workspaceId: null });
  db.prepare("UPDATE attachments SET hash=? WHERE id=?").run(sha256(randomBytes(64)), invalid.id);
  db.prepare("UPDATE attachment_sync_state SET status='synced',remoteConfirmed=0 WHERE attachmentId=?").run(invalid.id);
  await engine.syncOnce();
  engine.stop();
  assert.deepEqual(server.blobs.get(file.id), file.bytes);
  assert.equal(server.blobs.has(stale.id), false);
  assert.equal(server.blobs.has(invalid.id), false);
  assert.equal(state(invalid.id)?.lastError, "VALIDATION_FAILED");
});
