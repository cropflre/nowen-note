import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";

import Database from "better-sqlite3";
import { Hono } from "hono";

import { getDb, getDbPath } from "../src/db/schema";
import { ensureNormalizedSearchFts } from "../src/lib/searchIndex";
import { installNotebookTreeIntegrityGuards } from "../src/runtime/notebook-tree-hardening";
import notesRoutes from "../src/routes/notes";
import syncV2Routes from "../src/routes/sync-v2";
import { restrictKnowledgeNodeAccess } from "../src/services/knowledgeAccessPolicy";
import { setKnowledgeNodeRole } from "../src/services/knowledgeCapabilities";
import { createKnowledgeChild, deleteKnowledgeNode } from "../src/services/knowledgeTree";
import { ROOT_DOCUMENT_NOTEBOOK_PREFIX } from "../src/services/knowledgeTreeRootDocuments";
import { ensureDevice } from "../src/sync/device";
import { SyncEngine } from "../src/sync/engine";
import { createProfile, getSyncState, switchActiveProfile } from "../src/sync/profile";
import { SyncRemoteClient, type FetchLike } from "../src/sync/remote";

const NAS_OWNER = "nas-fk-owner-0001";
const NAS_EDITOR = "nas-fk-editor-0002";
const NAS_VIEWER = "nas-fk-viewer-0003";
const NAS_OUTSIDER = "nas-fk-outsider-0004";
const WIN_USER = "win-fk-local-9999";
const SERVER_URL = "http://nas-fk-integrity.test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-fk-"));
let templatePath = "";
let nas: Database.Database;
let nasApp: Hono;
const opened: Database.Database[] = [];

let activeRemoteUser = NAS_OWNER;
let forcedChangesLimit: number | null = null;
let snapshotItemFilter: ((items: Array<{ entityType: string; entityId: string; payload: Record<string, unknown> }>) => Array<{ entityType: string; entityId: string; payload: Record<string, unknown> }>) | null = null;

before(() => {
  process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";
  nas = getDb();
  installNotebookTreeIntegrityGuards(nas);
  nas.pragma("wal_checkpoint(TRUNCATE)");
  templatePath = path.join(tmpDir, "template.db");
  fs.copyFileSync(getDbPath(), templatePath);

  for (const userId of [NAS_OWNER, NAS_EDITOR, NAS_VIEWER, NAS_OUTSIDER]) {
    nas.prepare(`
      INSERT OR IGNORE INTO users (id, username, passwordHash, createdAt, updatedAt)
      VALUES (?, ?, 'x', datetime('now'), datetime('now'))
    `).run(userId, userId);
  }

  nasApp = new Hono();
  nasApp.use("*", async (c, next) => {
    if (!c.req.header("X-User-Id")) {
      c.req.raw.headers.set("X-User-Id", activeRemoteUser);
    }
    await next();
  });
  nasApp.route("/api/sync/v2", syncV2Routes);
  nasApp.route("/api/notes", notesRoutes);
});

after(() => {
  for (const db of opened) {
    try { db.close(); } catch { /* ignore */ }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  activeRemoteUser = NAS_OWNER;
  forcedChangesLimit = null;
  snapshotItemFilter = null;
  nas.exec(`
    DELETE FROM sync_v2_snapshot_sessions;
    DELETE FROM sync_v2_clients;
    DELETE FROM sync_v2_applied_mutations;
    DELETE FROM sync_changes_v2;
    DELETE FROM asset_sync_metadata;
    DELETE FROM attachment_folders;
    DELETE FROM knowledge_tree_acl;
    DELETE FROM notebook_members;
    DELETE FROM workspace_members;
    DELETE FROM workspaces;
    DELETE FROM note_tags;
    DELETE FROM favorites;
    DELETE FROM attachments;
    DELETE FROM notes;
    DELETE FROM tags;
    DELETE FROM notebooks;
    DELETE FROM knowledge_tree_nodes;
  `);
});

const nasFetch: FetchLike = async (url, init) => {
  const target = new URL(url);
  if (forcedChangesLimit !== null && target.pathname.endsWith("/changes")) {
    target.searchParams.set("limit", String(forcedChangesLimit));
  }
  const headers = new Headers(init?.headers as Record<string, string> | undefined);
  headers.set("X-User-Id", activeRemoteUser);
  const response = await nasApp.request(`${target.pathname}${target.search}`, {
    method: init?.method,
    headers,
    body: init?.body,
  });
  if (snapshotItemFilter && target.pathname.endsWith("/snapshot") && response.ok) {
    const body = await response.json() as {
      items: Array<{ entityType: string; entityId: string; payload: Record<string, unknown> }>;
    };
    body.items = snapshotItemFilter(body.items);
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }
  return response as never;
};

function createClient(userId = NAS_OWNER): SyncRemoteClient {
  activeRemoteUser = userId;
  return new SyncRemoteClient({ serverUrl: SERVER_URL, token: "test-token" }, { fetchImpl: nasFetch });
}

function openWinDb(label: string): Database.Database {
  const file = path.join(tmpDir, `${label}-${randomUUID().slice(0, 8)}.db`);
  fs.copyFileSync(templatePath, file);
  const db = new Database(file);
  db.pragma("foreign_keys = ON");
  ensureNormalizedSearchFts(db);
  installNotebookTreeIntegrityGuards(db);
  db.prepare(`
    INSERT OR IGNORE INTO users (id, username, passwordHash, createdAt, updatedAt)
    VALUES (?, 'desktop', 'x', datetime('now'), datetime('now'))
  `).run(WIN_USER);
  opened.push(db);
  return db;
}

function createWorkspace(id: string, name: string, members: Array<{ userId: string; role: string }>): void {
  nas.prepare(`
    INSERT INTO workspaces (id, name, ownerId, createdAt, updatedAt)
    VALUES (?, ?, ?, datetime('now'), datetime('now'))
  `).run(id, name, NAS_OWNER);
  for (const member of members) {
    nas.prepare(`
      INSERT INTO workspace_members (workspaceId, userId, role, joinedAt)
      VALUES (?, ?, ?, datetime('now'))
    `).run(id, member.userId, member.role);
  }
}

function prepareReadyEngine(win: Database.Database, remoteUserId: string): SyncEngine {
  const profile = createProfile(win, { name: "NAS", serverUrl: SERVER_URL, remoteUserId });
  switchActiveProfile(win, profile.id);
  const device = ensureDevice(win, { profileId: profile.id, platform: "win32" });
  win.prepare("UPDATE sync_profiles SET bootstrapStatus = 'ready' WHERE id = ?").run(profile.id);
  return new SyncEngine({
    db: win,
    profileId: profile.id,
    deviceId: device.id,
    userId: WIN_USER,
    client: createClient(remoteUserId),
    intervalMs: 0,
  });
}

test("DCC-005 / DCC-006: workspace root documents and soft-deleted folders sync without FOREIGN KEY DATA_STRUCTURE and enforce workspace ACLs", async () => {
  const wsId = "ws-root-docs";
  createWorkspace(wsId, "团队空间", [
    { userId: NAS_OWNER, role: "owner" },
    { userId: NAS_EDITOR, role: "editor" },
    { userId: NAS_VIEWER, role: "viewer" },
  ]);

  // 1. 工作区根文档：触发 activateRootContainer + hideRootContainer（notebooks.isDeleted=1 且无树节点）
  const rootDoc = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: null,
    nodeType: "markdown",
    title: "工作区根文档",
    db: nas,
  });
  // 2. 工作区普通目录与已软删目录子树
  const liveFolder = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: null,
    nodeType: "folder",
    title: "常规目录",
    db: nas,
  });
  const liveDoc = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: liveFolder.id,
    nodeType: "markdown",
    title: "常规文档",
    db: nas,
  });
  const deletedFolder = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: null,
    nodeType: "folder",
    title: "已删目录",
    db: nas,
  });
  const deletedDoc = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: deletedFolder.id,
    nodeType: "markdown",
    title: "已删目录里的文档",
    db: nas,
  });
  deleteKnowledgeNode({ actorUserId: NAS_OWNER, nodeId: deletedFolder.id, mode: "subtree", db: nas });

  // 3. 工作区成员同步（全新本地库）：不应再撞上 SQLITE_CONSTRAINT_FOREIGNKEY / DATA_STRUCTURE
  const win = openWinDb("ws-member-sync");
  const engine = prepareReadyEngine(win, NAS_EDITOR);
  try {
    const status = await engine.syncOnce();
    assert.equal(status.lastError, null, `工作区根文档与软删目录同步不应失败: ${JSON.stringify(status.lastErrorDiagnostic)}`);
    const syncedRoot = win.prepare("SELECT id, notebookId, title FROM notes WHERE id = ? AND workspaceId = ?")
      .get(rootDoc.resourceId, wsId) as { id: string; notebookId: string; title: string } | undefined;
    assert.equal(syncedRoot?.title, "工作区根文档");
    assert.equal(syncedRoot?.notebookId, `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}workspace:${wsId}`);
    assert.ok(win.prepare("SELECT 1 FROM notes WHERE id = ? AND workspaceId = ?").get(liveDoc.resourceId, wsId));
    assert.ok(win.prepare("SELECT 1 FROM notebooks WHERE id = ? AND workspaceId = ? AND isDeleted = 1").get(deletedFolder.resourceId, wsId));
    assert.ok(win.prepare("SELECT 1 FROM notes WHERE id = ? AND workspaceId = ?").get(deletedDoc.resourceId, wsId));
  } finally {
    engine.stop();
  }

  // 4. 权限拒绝验证：非工作区成员请求快照返回 403 ACCESS_REVOKED
  const outsiderRes = await nasApp.request(`/api/sync/v2/snapshot?scopeKey=workspace:${wsId}`, {
    headers: { "X-User-Id": NAS_OUTSIDER },
  });
  assert.equal(outsiderRes.status, 403);

  // 5. 推送权限校验：editor 可推送工作区根文档，viewer 禁止推送，禁止删除根文档容器，禁止推送其他工作区根容器
  const rootContainerId = `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}workspace:${wsId}`;
  const editorPush = await nasApp.request(`/api/sync/v2/push?scopeKey=workspace:${wsId}`, {
    method: "POST",
    headers: { "X-User-Id": NAS_EDITOR, "Content-Type": "application/json" },
    body: JSON.stringify({
      deviceId: "dev-editor",
      mutations: [
        {
          mutationId: randomUUID(),
          entityType: "note",
          entityId: randomUUID(),
          operation: "upsert",
          payload: { notebookId: rootContainerId, title: "协同新建根文档", content: "# hi", contentFormat: "markdown", version: 1 },
        },
        {
          mutationId: randomUUID(),
          entityType: "notebook",
          entityId: rootContainerId,
          operation: "delete",
        },
        {
          mutationId: randomUUID(),
          entityType: "notebook",
          entityId: `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}workspace:other-ws`,
          operation: "upsert",
          payload: { name: "__NOWEN_ROOT_DOCUMENTS__", isDeleted: 1 },
        },
      ],
    }),
  });
  assert.equal(editorPush.status, 200);
  const editorPushBody = await editorPush.json() as { results: Array<{ status: string; code?: string }> };
  assert.equal(editorPushBody.results[0].status, "applied");
  assert.equal(editorPushBody.results[1].code, "SCOPE_FORBIDDEN");
  assert.equal(editorPushBody.results[2].code, "SCOPE_FORBIDDEN");

  const viewerPush = await nasApp.request(`/api/sync/v2/push?scopeKey=workspace:${wsId}`, {
    method: "POST",
    headers: { "X-User-Id": NAS_VIEWER, "Content-Type": "application/json" },
    body: JSON.stringify({
      deviceId: "dev-viewer",
      mutations: [{
        mutationId: randomUUID(),
        entityType: "note",
        entityId: randomUUID(),
        operation: "upsert",
        payload: { notebookId: rootContainerId, title: "只读越权", content: "# no", contentFormat: "markdown", version: 1 },
      }],
    }),
  });
  assert.equal(viewerPush.status, 403);
});

test("DCC-005 / DCC-006: workspace restricted folder never leaks to unauthorized member and child-allow note does not crash SyncEngine with FOREIGN KEY", async () => {
  const wsId = "ws-restricted";
  createWorkspace(wsId, "受限空间", [
    { userId: NAS_OWNER, role: "owner" },
    { userId: NAS_EDITOR, role: "editor" },
  ]);

  const publicFolder = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: null,
    nodeType: "folder",
    title: "公开目录",
    db: nas,
  });
  const publicDoc = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: publicFolder.id,
    nodeType: "markdown",
    title: "公开笔记",
    db: nas,
  });
  const secretFolder = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: null,
    nodeType: "folder",
    title: "机密目录-不可泄露",
    db: nas,
  });
  const secretDoc = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: secretFolder.id,
    nodeType: "markdown",
    title: "受限目录内单篇授权文档",
    db: nas,
  });

  // 将 secretFolder 设为 restricted（editor 无权访问），仅对子文档授 readonly
  restrictKnowledgeNodeAccess({
    nodeId: secretFolder.id,
    actorUserId: NAS_OWNER,
    db: nas,
  });
  setKnowledgeNodeRole({
    nodeId: secretDoc.id,
    targetUserId: NAS_EDITOR,
    rolePreset: "readonly",
    actorUserId: NAS_OWNER,
    db: nas,
  });

  const win = openWinDb("ws-restricted-member");
  const engine = prepareReadyEngine(win, NAS_EDITOR);
  try {
    const status = await engine.syncOnce();
    assert.equal(status.lastError, null, `受限目录场景不应触发外键崩溃: ${JSON.stringify(status.lastErrorDiagnostic)}`);
    assert.ok(win.prepare("SELECT 1 FROM notes WHERE id = ?").get(publicDoc.resourceId), "公开笔记应同步成功");
    assert.equal(
      win.prepare("SELECT 1 FROM notebooks WHERE id = ?").get(secretFolder.resourceId),
      undefined,
      "受限目录绝不能泄露给无权成员",
    );
  } finally {
    engine.stop();
  }
});

test("DCC-005: incremental runPull resolves missing notebook and parent chain when a note in changes page 1 moves to a notebook created in page 2", async () => {
  const initialNb = randomUUID();
  nas.prepare(`
    INSERT INTO notebooks (id, userId, parentId, name, createdAt, updatedAt)
    VALUES (?, ?, NULL, '初始目录', datetime('now'), datetime('now'))
  `).run(initialNb, NAS_OWNER);
  const noteId = randomUUID();
  nas.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version, createdAt, updatedAt)
    VALUES (?, ?, ?, '待移动笔记', '# v1', 'v1', 'markdown', 1, datetime('now'), datetime('now'))
  `).run(noteId, NAS_OWNER, initialNb);

  const win = openWinDb("inc-cross-page");
  const engine = prepareReadyEngine(win, NAS_OWNER);
  try {
    // 1. 先收敛基线
    const first = await engine.syncOnce();
    assert.equal(first.lastError, null);
    assert.ok(win.prepare("SELECT 1 FROM notes WHERE id = ?").get(noteId));

    // 2. 服务端先改笔记（进入第 1 页），随后新建两级目录并把该笔记移入子目录（进入后续页）
    nas.prepare("UPDATE notes SET title = '已改名', version = version + 1, updatedAt = datetime('now') WHERE id = ?").run(noteId);
    const newParentNb = randomUUID();
    const newChildNb = randomUUID();
    nas.prepare(`
      INSERT INTO notebooks (id, userId, parentId, name, createdAt, updatedAt)
      VALUES (?, ?, NULL, '后续页父目录', datetime('now'), datetime('now'))
    `).run(newParentNb, NAS_OWNER);
    nas.prepare(`
      INSERT INTO notebooks (id, userId, parentId, name, createdAt, updatedAt)
      VALUES (?, ?, ?, '后续页子目录', datetime('now'), datetime('now'))
    `).run(newChildNb, NAS_OWNER, newParentNb);
    nas.prepare("UPDATE notes SET notebookId = ?, version = version + 1, updatedAt = datetime('now') WHERE id = ?")
      .run(newChildNb, noteId);

    // 强制 /changes 每页只返回 1 条：第 1 页只有 noteId，不含 newParentNb / newChildNb，
    // 但 /snapshot 返回的 noteId 已指向 newChildNb！
    forcedChangesLimit = 1;
    for (let i = 0; i < 6; i += 1) {
      const s = await engine.syncOnce();
      assert.equal(s.lastError, null, `第 ${i + 1} 轮增量拉取不应报 DATA_STRUCTURE: ${JSON.stringify(s.lastErrorDiagnostic)}`);
    }

    const syncedNote = win.prepare("SELECT notebookId, title FROM notes WHERE id = ?")
      .get(noteId) as { notebookId: string; title: string } | undefined;
    assert.equal(syncedNote?.notebookId, newChildNb);
    assert.equal(syncedNote?.title, "已改名");
    const syncedChild = win.prepare("SELECT parentId FROM notebooks WHERE id = ?")
      .get(newChildNb) as { parentId: string | null } | undefined;
    assert.equal(syncedChild?.parentId, newParentNb, "补齐缺失目录时应保留完整父子链");
  } finally {
    engine.stop();
  }
});

test("DCC-005: client tolerates legacy <=1.6.4 server omitting workspace root container while still failing closed on genuinely missing notebooks with sanitized parentId diagnostic", async () => {
  const wsId = "ws-legacy-164";
  createWorkspace(wsId, "旧服务端兼容", [{ userId: NAS_OWNER, role: "owner" }]);
  const rootDoc = createKnowledgeChild({
    actorUserId: NAS_OWNER,
    workspaceId: wsId,
    parentId: null,
    nodeType: "markdown",
    title: "旧服务端根文档",
    db: nas,
  });

  // 模拟 <=1.6.4 服务端：/snapshot 过滤掉了 __nowen_root_documents__:workspace:<wsId>
  const expectedRootId = `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}workspace:${wsId}`;
  snapshotItemFilter = (items) => items.filter((item) => !(item.entityType === "notebook" && item.entityId === expectedRootId));

  const win = openWinDb("legacy-164-compat");
  const engine = prepareReadyEngine(win, NAS_OWNER);
  try {
    const status = await engine.syncOnce();
    assert.equal(status.lastError, null, `兼容旧服务端漏发工作区根容器时应成功: ${JSON.stringify(status.lastErrorDiagnostic)}`);
    assert.ok(win.prepare("SELECT 1 FROM notes WHERE id = ? AND workspaceId = ?").get(rootDoc.resourceId, wsId));
    assert.ok(win.prepare("SELECT 1 FROM notebooks WHERE id = ? AND isDeleted = 1").get(expectedRootId));
    assert.equal(
      win.prepare("SELECT id, isDeleted, parentId FROM knowledge_tree_nodes WHERE id = ? AND isDeleted = 0").get(`notebook:${expectedRootId}`),
      undefined,
      "兼容补齐的根文档系统容器不应暴露可见树节点",
    );
  } finally {
    engine.stop();
  }

  // 反例：普通目录真正缺失（损坏的外键）绝不伪造，必须继续 fail closed 并输出脱敏 parentId / parentState
  const personalNb = randomUUID();
  const brokenNoteId = randomUUID();
  const missingNbId = randomUUID();
  nas.prepare("INSERT INTO notebooks (id, userId, name, createdAt, updatedAt) VALUES (?, ?, '正常', datetime('now'), datetime('now'))")
    .run(personalNb, NAS_OWNER);
  nas.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version, createdAt, updatedAt)
    VALUES (?, ?, ?, '绝密正文标题', '{}', '', 'tiptap-json', 1, datetime('now'), datetime('now'))
  `).run(brokenNoteId, NAS_OWNER, personalNb);

  snapshotItemFilter = (items) => items.map((item) => (
    item.entityType === "note" && item.entityId === brokenNoteId
      ? { ...item, payload: { ...item.payload, notebookId: missingNbId } }
      : item
  ));

  const winBroken = openWinDb("genuinely-missing-nb");
  const brokenEngine = prepareReadyEngine(winBroken, NAS_OWNER);
  try {
    const status = await brokenEngine.syncOnce();
    assert.equal(status.lastError, "DATA_STRUCTURE");
    const state = getSyncState(winBroken, status.profileId!, "personal");
    const diag = JSON.parse(state!.lastErrorDiagnostic!);
    assert.equal(diag.sqliteCode, "SQLITE_CONSTRAINT_FOREIGNKEY");
    assert.equal(diag.entityType, "note");
    assert.equal(diag.parentState, "missing");
    assert.equal(diag.parentId, `${missingNbId.slice(0, 8)}…`);
    assert.ok(typeof diag.stage === "string" && diag.stage.startsWith("engine:"));
    assert.ok(!state!.lastErrorDiagnostic!.includes(missingNbId), "诊断不得泄露完整 notebookId");
    assert.ok(!state!.lastErrorDiagnostic!.includes("绝密正文标题"), "诊断不得泄露标题");
  } finally {
    brokenEngine.stop();
  }
});

test("DCC-005 / DCC-006: legacy POST/PUT /api/notes keeps personal shared notebook ownership aligned and blocks cross-owner personal moves", async () => {
  const sharedNbId = randomUUID();
  const editorOwnNbId = randomUUID();
  nas.prepare("INSERT INTO notebooks (id, userId, name, createdAt, updatedAt) VALUES (?, ?, '共享个人目录', datetime('now'), datetime('now'))")
    .run(sharedNbId, NAS_OWNER);
  nas.prepare("INSERT INTO notebooks (id, userId, name, createdAt, updatedAt) VALUES (?, ?, '协作者个人目录', datetime('now'), datetime('now'))")
    .run(editorOwnNbId, NAS_EDITOR);
  nas.prepare(`
    INSERT INTO notebook_members (id, notebookId, userId, role, status, invitedBy, createdAt, updatedAt)
    VALUES (?, ?, ?, 'editor', 'active', ?, datetime('now'), datetime('now'))
  `).run(randomUUID(), sharedNbId, NAS_EDITOR, NAS_OWNER);

  // 1. 协作者通过 POST /api/notes 在共享个人目录建笔记：归属目录所有者 NAS_OWNER，避免协作者个人同步出现孤儿外键
  const createRes = await nasApp.request("/api/notes", {
    method: "POST",
    headers: { "X-User-Id": NAS_EDITOR, "Content-Type": "application/json" },
    body: JSON.stringify({ notebookId: sharedNbId, title: "协作新建笔记", content: "# ok", contentFormat: "markdown" }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json() as { id: string; userId: string };
  assert.equal(created.userId, NAS_OWNER, "个人共享目录中新建的笔记应归属目录所有者");

  // 2. 协作者不能通过 PUT /api/notes/:id 把自己的个人笔记移进他人的共享个人目录
  const ownNoteRes = await nasApp.request("/api/notes", {
    method: "POST",
    headers: { "X-User-Id": NAS_EDITOR, "Content-Type": "application/json" },
    body: JSON.stringify({ notebookId: editorOwnNbId, title: "自己的个人笔记", content: "# me", contentFormat: "markdown" }),
  });
  assert.equal(ownNoteRes.status, 201);
  const ownNote = await ownNoteRes.json() as { id: string };

  const moveRes = await nasApp.request(`/api/notes/${ownNote.id}`, {
    method: "PUT",
    headers: { "X-User-Id": NAS_EDITOR, "Content-Type": "application/json" },
    body: JSON.stringify({ notebookId: sharedNbId }),
  });
  assert.equal(moveRes.status, 400);
  const moveErr = await moveRes.json() as { code: string };
  assert.equal(moveErr.code, "CROSS_OWNER_MOVE_FORBIDDEN");
});
