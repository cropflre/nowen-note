import "./helpers/desktopRuntime";
import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { Hono } from "hono";

import { closeDb, getDb } from "../src/db/schema";
import { signSudoToken } from "../src/lib/auth-security";
import users from "../src/routes/users";
import { applyRemoteChanges, type RemoteEntityPayload } from "../src/sync/applyLocal";
import { registerRemoteAttachment } from "../src/sync/attachments";
import { SyncBlobClient } from "../src/sync/blob";
import { saveRemoteCredential } from "../src/sync/credentials";
import { ensureDevice } from "../src/sync/device";
import { markKnowledgeTreeSyncReady } from "../src/sync/knowledgeTreeReadiness";
import { getLiteMigrationProgress, runLiteMigration } from "../src/sync/liteMigration";
import { createProfile, switchActiveProfile } from "../src/sync/profile";
import { connectProfile, getActiveEngine, reconcileSyncEngine, stopSyncEngine } from "../src/sync/runtime";
import type { SyncScopeDescriptor } from "../src/sync/scope";
import { listWorkspaceScopeStates, markWorkspaceScopeRevoked, refreshWorkspaceScopeStates } from "../src/sync/workspaceScopes";

// 一台电脑可以有多个本机账号，而同步队列、配置和引擎按安装共用一份。
// 这里直接写业务表，检查触发器和本机写入层是否按账号区分。
const ALICE = "alice"; // 已开启同步的账号
const BOB = "bob";
const ADMIN = "local-admin";
const SERVER = "http://nas.test";
const PERSONAL_TYPES = [
  "attachment", "diary", "favorite", "knowledge_tree_node", "mindmap", "note", "note_tag", "notebook", "tag", "task", "task_reminder",
];

const db = () => getDb();
const originalFetch = globalThis.fetch;
let profileId = "";

beforeEach(() => {
  stopSyncEngine();
  globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  db().pragma("foreign_keys = OFF");
  db().exec("DELETE FROM users");
  for (const table of [
    "notebooks", "notes", "tags", "note_tags", "favorites", "attachments", "tasks", "task_reminders", "task_deletion_tombstones", "diaries",
    "mindmaps", "knowledge_tree_nodes", "workspaces", "workspace_members", "sync_outbox", "sync_outbox_legacy_unbound", "sync_conflicts",
    "sync_state", "sync_workspace_scopes", "sync_devices", "sync_device_identity", "sync_profiles",
    "attachment_sync_state",
  ]) db().exec(`DELETE FROM ${table}`);
  db().exec("DROP TABLE IF EXISTS lite_migration_state");
  db().pragma("foreign_keys = ON");
  for (const [id, role] of [[ADMIN, "admin"], [ALICE, "user"], [BOB, "user"]]) {
    db().prepare("INSERT INTO users (id, username, passwordHash, role) VALUES (?, ?, 'x', ?)").run(id, id, role);
  }
  profileId = createProfile(db(), { name: "NAS", serverUrl: SERVER, remoteUserId: "nas-alice", localUserId: ALICE }).id;
  switchActiveProfile(db(), profileId);
  db().prepare("UPDATE sync_profiles SET bootstrapStatus = 'ready' WHERE id = ?").run(profileId);
  ensureDevice(db(), { profileId, platform: "darwin" });
  markKnowledgeTreeSyncReady(db(), profileId, "personal");
});

after(() => {
  stopSyncEngine();
  globalThis.fetch = originalFetch;
  closeDb();
});

/** 每种会同步的个人数据各写一条。 */
function createAll(owner: string): void {
  const id = (kind: string) => `${kind}-${owner}`;
  const run = (sql: string, ...params: unknown[]) => db().prepare(sql).run(...params);
  run("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '目录')", id("notebook"), owner);
  run("INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version) VALUES (?, ?, ?, '标题', ?, ?, 'markdown', 3)",
    id("note"), owner, id("notebook"), `${owner} 的正文`, `${owner} 的正文`);
  run("INSERT INTO tags (id, userId, name) VALUES (?, ?, '标签')", id("tag"), owner);
  run("INSERT INTO note_tags (noteId, tagId) VALUES (?, ?)", id("note"), id("tag"));
  run("INSERT INTO favorites (userId, noteId) VALUES (?, ?)", owner, id("note"));
  run("INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path) VALUES (?, ?, ?, 'a.png', 'image/png', 1, 'a.png')",
    id("attachment"), id("note"), owner);
  run("INSERT INTO tasks (id, userId, title) VALUES (?, ?, '任务')", id("task"), owner);
  run("INSERT INTO task_reminders (id, taskId, userId) VALUES (?, ?, ?)", id("reminder"), id("task"), owner);
  run("INSERT INTO diaries (id, userId, contentText) VALUES (?, ?, '说说')", id("diary"), owner);
  run("INSERT INTO mindmaps (id, userId, title, data) VALUES (?, ?, '脑图', '{}')", id("mindmap"), owner);
}

function editAll(owner: string): void {
  for (const [table, kind, column] of [
    ["notebooks", "notebook", "name"], ["notes", "note", "title"], ["tags", "tag", "name"], ["attachments", "attachment", "filename"],
    ["tasks", "task", "title"], ["diaries", "diary", "contentText"], ["mindmaps", "mindmap", "title"],
  ]) db().prepare(`UPDATE ${table} SET ${column} = '改过' WHERE id = ?`).run(`${kind}-${owner}`);
  db().prepare("UPDATE task_reminders SET offsetMinutes = 5 WHERE id = ?").run(`reminder-${owner}`);
}

function deleteAll(owner: string): void {
  db().prepare("DELETE FROM favorites WHERE userId = ?").run(owner);
  db().prepare("DELETE FROM note_tags WHERE noteId = ?").run(`note-${owner}`);
  for (const [table, kind] of [
    ["attachments", "attachment"], ["task_reminders", "reminder"], ["tasks", "task"], ["diaries", "diary"], ["mindmaps", "mindmap"],
    ["tags", "tag"], ["notes", "note"], ["notebooks", "notebook"],
  ]) db().prepare(`DELETE FROM ${table} WHERE id = ?`).run(`${kind}-${owner}`);
}

type Queued = { entityType: string; entityId: string; operation: string; scopeKey: string; baseVersion: number | null };
const queued = () => db().prepare(`
  SELECT entityType, entityId, operation, scopeKey, baseVersion FROM sync_outbox ORDER BY rowid
`).all() as Queued[];
const typesOf = (operation: string) => [...new Set(queued().filter((row) => row.operation === operation).map((row) => row.entityType))].sort();
const clearQueue = () => db().prepare("DELETE FROM sync_outbox").run();
const row = (table: string, id: string) => db().prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);

const descriptor = (workspaceId: string, extra: Partial<SyncScopeDescriptor> = {}): SyncScopeDescriptor => ({
  scopeKey: `workspace:${workspaceId}`, workspaceId, workspaceName: "远端名称", role: "owner", canWrite: true, accessFingerprint: "fp-1", ...extra,
});
const members = (workspaceId: string) => db().prepare("SELECT userId, role FROM workspace_members WHERE workspaceId = ? ORDER BY userId").all(workspaceId);

async function deleteUser(id: string, transferTo?: string): Promise<void> {
  const app = new Hono();
  app.use("*", async (c, next) => { c.req.raw.headers.set("X-User-Id", ADMIN); await next(); });
  app.route("/api/users", users);
  const response = await app.request(`/api/users/${id}${transferTo ? `?transferTo=${transferTo}` : ""}`, {
    method: "DELETE", headers: { "X-Sudo-Token": signSudoToken(ADMIN, 0) },
  });
  assert.equal(response.status, 200, await response.text());
}

/** 本机真实存在的工作区：有自己的所有者和成员权限。 */
function createLocalWorkspace(id: string): void {
  db().prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '本机名称', ?)").run(id, BOB);
  db().prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'owner'), (?, ?, 'viewer')").run(id, BOB, id, ALICE);
}

test("DCC-006: 另一个本机账号的新建、修改和删除都不进入当前账号的待上传队列", () => {
  createAll(BOB);
  editAll(BOB);
  deleteAll(BOB);
  assert.deepEqual(queued(), []);

  createAll(ALICE);
  editAll(ALICE);
  assert.deepEqual(typesOf("upsert"), PERSONAL_TYPES);
  clearQueue();
  deleteAll(ALICE);
  assert.deepEqual(typesOf("delete"), PERSONAL_TYPES, "同步账号自己的删除仍要全部上传");
  assert.ok(queued().every((item) => item.scopeKey === "personal"));
});

test("DCC-006: 工作区内容按工作区入队，工作区里的收藏只算收藏人自己的", () => {
  refreshWorkspaceScopeStates(db(), profileId, [descriptor("shared", { role: "editor" })], ALICE);
  db().prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('shared', ?, 'editor')").run(BOB);
  clearQueue();
  db().prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES ('team-book', ?, 'shared', '团队目录')").run(BOB);
  db().prepare("INSERT INTO notes (id, userId, notebookId, workspaceId, title) VALUES ('team-note', ?, 'team-book', 'shared', '团队笔记')").run(BOB);
  for (const userId of [BOB, ALICE]) db().prepare("INSERT INTO favorites (userId, noteId, workspaceId) VALUES (?, 'team-note', 'shared')").run(userId);
  assert.deepEqual(
    queued().filter((item) => item.entityType !== "knowledge_tree_node").map(({ entityType, entityId, scopeKey }) => ({ entityType, entityId, scopeKey })),
    [
      { entityType: "notebook", entityId: "team-book", scopeKey: "workspace:shared" },
      { entityType: "note", entityId: "team-note", scopeKey: "workspace:shared" },
      { entityType: "favorite", entityId: `${ALICE}:team-note`, scopeKey: "workspace:shared" },
    ],
  );
});

test("DCC-007: 删除本机账号不会让服务器也删除数据", () => {
  createAll(ALICE);
  createAll(BOB);
  refreshWorkspaceScopeStates(db(), profileId, [descriptor("shared", { role: "editor" })], ALICE);
  db().prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES ('team-book', ?, 'shared', '团队目录')").run(ALICE);
  clearQueue();
  db().prepare("DELETE FROM users WHERE id = ?").run(BOB);
  db().prepare("DELETE FROM users WHERE id = ?").run(ALICE);
  assert.equal(row("notes", "note-alice"), undefined, "本机数据已随账号删除");
  assert.deepEqual(queued(), []);
});

test("DCC-007: 删除账号并转移数据时，转给同步账号的会上传，从同步账号转走的不会删掉服务器上的", async () => {
  createAll(BOB);
  clearQueue();
  await deleteUser(BOB, ALICE);
  const uploaded = queued().filter((item) => item.operation === "upsert");
  for (const kind of ["notebook", "note", "tag", "attachment", "task", "diary", "mindmap"]) {
    assert.ok(uploaded.some((item) => item.entityId === `${kind}-${BOB}`), `${kind} 应进入接收账号的队列`);
  }
  assert.ok(uploaded.filter((item) => item.entityType === "note").every((item) => item.baseVersion === null),
    "服务器上还没有这篇笔记，必须按新建上传，否则会被当成已删除的笔记");

  db().prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(BOB, BOB);
  clearQueue();
  await deleteUser(ALICE, BOB);
  assert.equal((row("notes", `note-${BOB}`) as { userId: string }).userId, BOB);
  assert.deepEqual(queued(), []);
});

test("DCC-006: 删除同步中的本机账号后引擎随之停止，不改用别的账号继续同步", async () => {
  saveRemoteCredential({ profileId, serverUrl: SERVER, token: "fixture-token", remoteUserId: "nas-alice" });
  assert.ok(reconcileSyncEngine(db(), { intervalMs: 0 }));
  await deleteUser(BOB);
  assert.ok(getActiveEngine(ALICE), "删除别的账号不影响正在同步的账号");
  await deleteUser(ALICE);
  assert.equal(getActiveEngine(), null);
  assert.equal(reconcileSyncEngine(db(), { userId: ADMIN, intervalMs: 0 }), null);
  assert.equal((row("sync_profiles", profileId) as { localUserId: string }).localUserId, ALICE, "配置原样保留");
});

test("DCC-006: 云端账号已被本机另一个账号占用时说明原因，对方还没下载完也一样", () => {
  const connect = () => connectProfile(db(), { serverUrl: SERVER, remoteUserId: "nas-alice", localUserId: BOB });
  const profiles = () => db().prepare("SELECT id, localUserId, remoteUserId, enabled, bootstrapStatus FROM sync_profiles").all();
  for (const status of ["ready", "running", "pending", "failed"]) {
    db().prepare("UPDATE sync_profiles SET bootstrapStatus = ? WHERE id = ?").run(status, profileId);
    const before = profiles();
    assert.throws(connect, (error: { code?: string }) => error.code === "SCOPE_FORBIDDEN", status);
    assert.deepEqual(profiles(), before, "对方的配置和开关不变");
  }
});

test("DCC-006 / DCC-007: 原来的本机账号删除后，别的本机账号能重新连接同一个云端账号，旧队列原样留存且不上传", async () => {
  createAll(ALICE);
  const pending = () => db().prepare("SELECT mutationId, entityId, operation FROM sync_outbox WHERE profileId = ? ORDER BY mutationId").all(profileId);
  assert.ok(pending().length > 0);
  await deleteUser(ALICE);
  const left = pending();

  const { profile } = connectProfile(db(), { serverUrl: SERVER, remoteUserId: "nas-alice", localUserId: BOB });
  assert.notEqual(profile.id, profileId);
  assert.deepEqual([profile.localUserId, profile.remoteUserId, profile.enabled, profile.bootstrapStatus], [BOB, "nas-alice", 1, "pending"]);
  assert.deepEqual(pending(), left, "已删除账号没传完的修改不丢，也不改到新配置名下");
  assert.deepEqual(db().prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE profileId = ?").get(profile.id), { n: 0 });
  assert.deepEqual(row("sync_profiles", profileId) && (row("sync_profiles", profileId) as { enabled: number }).enabled, 0);
  // 再连一次还是同一份配置。
  assert.equal(connectProfile(db(), { serverUrl: SERVER, remoteUserId: "nas-alice", localUserId: BOB }).profile.id, profile.id);
});

test("DCC-006: 首次下载只向服务器请求当前账号的附件，进度里也不计入别人的", async () => {
  createAll(BOB);
  registerRemoteAttachment(db(), "attachment-bob", "bob-profile");
  const before = db().prepare("SELECT * FROM attachment_sync_state WHERE attachmentId = 'attachment-bob'").get();
  const items = [
    { entityType: "notebook", entityId: "remote-book", payload: { name: "云端目录" } },
    { entityType: "note", entityId: "remote-note", payload: { notebookId: "remote-book", title: "云端笔记", content: "", contentText: "", contentFormat: "markdown", version: 1 } },
    { entityType: "attachment", entityId: "remote-file", payload: { noteId: "remote-note", filename: "a.png", mimeType: "image/png", size: 1 } },
  ];
  const requested: string[] = [];
  const progress = await runLiteMigration({
    db: db(), remoteUrl: SERVER, userId: ALICE, remoteUserId: "nas-alice",
    client: {
      plan: async () => ({ serverSequence: 1, minAvailableSequence: 0, resetRequired: false, notebookCount: 1, noteCount: 1, tagCount: 0 }),
      snapshot: async () => ({ snapshotSequence: 1, hasMore: false, nextCursor: null, items }),
      changes: async () => ({ serverSequence: 1, nextSequence: 1, hasMore: false, resetRequired: false, items: [] }),
      knowledgeTreeSnapshot: async () => ({ snapshotSequence: 1, hasMore: false, nextCursor: null, items: [] }),
    } as never,
    blobClient: new SyncBlobClient({
      serverUrl: SERVER, credential: { token: "fixture-token" },
      fetchImpl: (async (url: string | URL | Request) => {
        requested.push(new URL(String(url)).pathname.split("/").pop()!);
        return Response.json({ code: "BLOB_NOT_READY" }, { status: 409 });
      }) as typeof fetch,
    }),
  });
  assert.equal(progress.stage, "complete", progress.error ?? "");
  assert.deepEqual([...new Set(requested)], ["remote-file"]);
  assert.deepEqual(db().prepare("SELECT * FROM attachment_sync_state WHERE attachmentId = 'attachment-bob'").get(), before);
  assert.equal(getLiteMigrationProgress(db(), ALICE).attachmentsPending, 1);
});

test("DCC-006: 旧版本混进队列的其他账号修改移出队列并完整留存，不再上传", () => {
  // 旧版本的配置没有绑定账号，两个账号的修改都会入队。
  db().prepare("UPDATE sync_profiles SET localUserId = NULL WHERE id = ?").run(profileId);
  createAll(ALICE);
  createAll(BOB);
  const before = queued();
  const foreign = before.filter((item) => item.entityId.includes(BOB));
  assert.ok(foreign.length >= PERSONAL_TYPES.length);

  saveRemoteCredential({ profileId, serverUrl: SERVER, token: "fixture-token", remoteUserId: "nas-alice" });
  assert.ok(reconcileSyncEngine(db(), { userId: ALICE, intervalMs: 0 }));
  stopSyncEngine();
  assert.deepEqual(queued().map((item) => item.entityId), before.filter((item) => !foreign.includes(item)).map((item) => item.entityId));
  const kept = db().prepare("SELECT entityType, entityId, payload FROM sync_outbox_legacy_unbound ORDER BY rowid").all() as
    Array<{ entityType: string; entityId: string; payload: string }>;
  assert.deepEqual(kept.map((item) => item.entityId), foreign.map((item) => item.entityId));
  assert.match(kept.find((item) => item.entityType === "note")!.payload, /bob 的正文/);
  assert.equal((row("notes", "note-bob") as { content: string }).content, "bob 的正文");
});

test("DCC-006: 远端返回的角色只写进同步副本，不改本机真实工作区的名称、所有者和成员", () => {
  createLocalWorkspace("local");
  const before = { workspace: row("workspaces", "local"), members: members("local") };

  // 第一次连接：远端声称也有同一个工作区，不能映射到本机的真实工作区上。
  refreshWorkspaceScopeStates(db(), profileId, [descriptor("local"), descriptor("replica", { role: "admin" })], ALICE);
  assert.deepEqual({ workspace: row("workspaces", "local"), members: members("local") }, before);
  assert.deepEqual(listWorkspaceScopeStates(db(), profileId).map((scope) => scope.scopeKey), ["workspace:replica"]);
  assert.deepEqual(members("replica"), [{ userId: ALICE, role: "admin" }]);

  // 旧版本已经在同步它：内容继续同步，但角色变化和撤权都不再落到真实成员上。
  db().prepare(`INSERT INTO sync_workspace_scopes (profileId, scopeKey, workspaceId, role, canWrite, accessFingerprint, accessStatus)
    VALUES (?, 'workspace:local', 'local', 'viewer', 1, 'fp-1', 'active')`).run(profileId);
  const states = refreshWorkspaceScopeStates(db(), profileId, [descriptor("local"), descriptor("replica", { role: "admin" })], ALICE);
  assert.equal(states.find((scope) => scope.scopeKey === "workspace:local")?.accessStatus, "active");
  assert.deepEqual({ workspace: row("workspaces", "local"), members: members("local") }, before);
  markWorkspaceScopeRevoked(db(), profileId, "workspace:local", ALICE);
  refreshWorkspaceScopeStates(db(), profileId, [], ALICE);
  assert.deepEqual({ workspace: row("workspaces", "local"), members: members("local") }, before);
  assert.deepEqual(members("replica"), [], "同步副本的撤权照常生效");
});

test("DCC-006: 远端返回的无效角色按只读处理，作用域和工作区对不上的条目不采用", () => {
  createLocalWorkspace("local");
  const before = members("local");
  refreshWorkspaceScopeStates(db(), profileId, [
    descriptor("replica", { role: "root" as never }),
    descriptor("local", { scopeKey: "personal" }),
    descriptor("local", { scopeKey: "workspace:replica-2" }),
    { ...descriptor("replica-3"), workspaceId: null },
  ], ALICE);
  assert.deepEqual(members("replica"), [{ userId: ALICE, role: "viewer" }]);
  assert.deepEqual(members("local"), before);
  assert.deepEqual(listWorkspaceScopeStates(db(), profileId).map((scope) => scope.scopeKey), ["workspace:replica"]);
});

test("DCC-006: 远端数据与另一个本机账号的记录编号相同时，既不改写也不删除对方的数据", () => {
  createAll(ALICE);
  createAll(BOB);
  const snapshot = () => ({
    ...Object.fromEntries([
      ["notes", "note"], ["tags", "tag"], ["attachments", "attachment"], ["tasks", "task"], ["task_reminders", "reminder"],
      ["diaries", "diary"], ["mindmaps", "mindmap"],
    ].map(([table, kind]) => [table, row(table, `${kind}-${BOB}`)])),
    noteTags: db().prepare("SELECT * FROM note_tags WHERE noteId = ? ORDER BY tagId").all(`note-${BOB}`),
    favorites: db().prepare("SELECT userId FROM favorites WHERE noteId = ?").all(`note-${BOB}`),
    attachments: db().prepare("SELECT id FROM attachments WHERE noteId = ?").all(`note-${BOB}`),
  });
  const before = snapshot();
  const upsert = (entityType: RemoteEntityPayload["entityType"], entityId: string, payload: Record<string, unknown>): RemoteEntityPayload =>
    ({ entityType, entityId, operation: "upsert", payload });
  const remove = (entityType: RemoteEntityPayload["entityType"], entityId: string): RemoteEntityPayload => ({ entityType, entityId, operation: "delete" });
  const apply = (items: RemoteEntityPayload[]) => applyRemoteChanges(db(), items, { userId: ALICE, profileId });

  clearQueue();
  const upserts = [
    upsert("note", "note-bob", { notebookId: "notebook-alice", title: "远端", content: "远端", contentText: "远端", contentFormat: "markdown", version: 9 }),
    upsert("tag", "tag-bob", { name: "远端标签", color: "#000000" }),
    upsert("note_tag", "note-bob:tag-alice", {}),
    upsert("favorite", "nas-alice:note-bob", {}),
    upsert("attachment", "attachment-bob", { noteId: "note-alice", filename: "远端.png", mimeType: "image/png", size: 9 }),
    upsert("attachment", "attachment-remote", { noteId: "note-bob", filename: "远端.png", mimeType: "image/png", size: 9 }),
    upsert("task", "task-bob", { title: "远端任务" }),
    upsert("task_reminder", "reminder-bob", { taskId: "task-bob", offsetMinutes: 1 }),
    upsert("diary", "diary-bob", { contentText: "远端说说" }),
    upsert("mindmap", "mindmap-bob", { title: "远端脑图", data: "{}" }),
  ];
  const removals = [
    remove("note_tag", "note-bob:tag-bob"), remove("favorite", "nas-alice:note-bob"), remove("attachment", "attachment-bob"),
    remove("task_reminder", "reminder-bob"), remove("task", "task-bob"), remove("diary", "diary-bob"), remove("mindmap", "mindmap-bob"),
    remove("tag", "tag-bob"), remove("note", "note-bob"),
  ];
  for (const items of [upserts, removals]) {
    const result = apply(items);
    assert.deepEqual(snapshot(), before);
    assert.equal(result.applied, 0);
    assert.equal(result.skipped, items.length);
    assert.deepEqual(result.pendingConflicts, [], "不是内容冲突，不能把别人的数据带进当前账号的冲突列表");
  }

  assert.equal(apply([upsert("diary", "diary-alice", { contentText: "手机上改过" })]).applied, 1);
  assert.equal((row("diaries", "diary-alice") as { contentText: string }).contentText, "手机上改过", "自己的数据照常更新");
});

test("DCC-006: 同一本机库停用同步后不能改绑另一云端账号或另一服务器", async () => {
  const serverUrl = SERVER;
  db().prepare("UPDATE sync_profiles SET enabled = 0, serverInstanceId = 'nas-a' WHERE id = ?").run(profileId);
  const snapshot = () => db().prepare("SELECT * FROM sync_profiles").all();
  const before = snapshot();
  let stored = false;
  for (const target of [
    { serverUrl, remoteUserId: "nas-bob" },
    { serverUrl: "https://other.test", remoteUserId: "nas-alice" },
    { serverUrl, remoteUserId: "nas-alice", serverInstanceId: "nas-b" },
  ]) {
    assert.throws(() => connectProfile(db(), {
      ...target, localUserId: ALICE, beforeCommit: () => { stored = true; },
    }), (error: any) => ["SCOPE_FORBIDDEN", "VERSION_CONFLICT"].includes(error.code));
  }
  assert.equal(stored, false);
  assert.deepEqual(snapshot(), before);
  await assert.rejects(runLiteMigration({
    db: db(), remoteUrl: SERVER, userId: ALICE, remoteUserId: "nas-bob", client: {} as never,
  }), { code: "SCOPE_FORBIDDEN" });
  assert.deepEqual(snapshot(), before);
  const b = connectProfile(db(), { serverUrl, remoteUserId: "nas-bob", localUserId: BOB });
  assert.notEqual(b.profile.id, profileId);
  const a = connectProfile(db(), { serverUrl, remoteUserId: "nas-alice", localUserId: ALICE, serverInstanceId: "nas-a" });
  assert.equal(a.profile.id, profileId);
});

test("DCC-006: 独立库首次绑定前即锁定服务器实例和账号，拒绝混合旧库自动同步", async (t) => {
  const { accountLibraryKey } = await import("../src/sync/profile");
  const previous = process.env.NOWEN_DESKTOP_LIBRARY_ID;
  t.after(() => {
    if (previous === undefined) delete process.env.NOWEN_DESKTOP_LIBRARY_ID;
    else process.env.NOWEN_DESKTOP_LIBRARY_ID = previous;
  });
  const input = { serverUrl: SERVER, serverInstanceId: "nas-main", remoteUserId: "bob", localUserId: BOB };
  process.env.NOWEN_DESKTOP_LIBRARY_ID = accountLibraryKey(SERVER, "bob", "nas-main");
  assert.throws(() => connectProfile(db(), { ...input, remoteUserId: "alice" }), /独立库/);
  assert.throws(() => connectProfile(db(), { ...input, serverInstanceId: "other" }), /独立库/);
  assert.equal(accountLibraryKey("https://alias.test", "bob", "nas-main"), process.env.NOWEN_DESKTOP_LIBRARY_ID);
  assert.notEqual(accountLibraryKey(SERVER, "bob"), accountLibraryKey("https://alias.test", "bob"));
  const { profile } = connectProfile(db(), input);
  db().prepare("UPDATE sync_profiles SET bootstrapStatus = 'ready' WHERE id = ?").run(profile.id);
  saveRemoteCredential({ profileId: profile.id, serverUrl: SERVER, token: "fixture", remoteUserId: "bob" });
  createProfile(db(), { name: "old", serverUrl: SERVER, remoteUserId: "other", localUserId: BOB });
  assert.equal(reconcileSyncEngine(db(), { userId: BOB }), null);
  assert.throws(() => connectProfile(db(), input), /独立本地库/);
});
