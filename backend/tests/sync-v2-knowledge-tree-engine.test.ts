import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-tree-engine-"));
process.env.DB_PATH = path.join(tempDir, "tree-engine.db");
process.env.ELECTRON_USER_DATA = tempDir;

test.after(async () => {
  const { closeDb } = await import("../src/db/schema.js");
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("engine upgrades one scope to negotiated tree push and pull only after baseline", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { getDb } = await import("../src/db/schema.js");
  const { createProfile, switchActiveProfile } = await import("../src/sync/profile.js");
  const { ensureDevice } = await import("../src/sync/device.js");
  const { prepareKnowledgeTreeSnapshot } = await import("../src/sync/knowledgeTreeSnapshot.js");
  const { isKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness.js");
  const { SyncEngine } = await import("../src/sync/engine.js");
  const { SYNC_V2_NEGOTIATED_ENTITY_TYPES } = await import("../src/sync/types.js");

  const db = getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES ('owner', 'owner', 'hash')").run();
  const profile = createProfile(db, { name: "引擎树同步", serverUrl: "http://tree-engine.test" });
  switchActiveProfile(db, profile.id);
  const device = ensureDevice(db, { profileId: profile.id, platform: "test" });

  // Business resources are established before Bootstrap becomes ready, so no historical Outbox replay.
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('folder', 'owner', '目录')").run();
  db.prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES ('map', 'owner', '脑图', '{}')").run();
  db.prepare("UPDATE knowledge_tree_nodes SET parentId = 'notebook:folder', sortOrder = 2 WHERE id = 'mindmap:map'").run();
  db.prepare("DELETE FROM sync_outbox").run();
  db.prepare("UPDATE sync_profiles SET bootstrapStatus = 'ready' WHERE id = ?").run(profile.id);

  let serverSequence = 10;
  let remoteTree = prepareKnowledgeTreeSnapshot(db, "owner", null)
    .map((item) => ({ entityType: "knowledge_tree_node" as const, ...item }));
  const pushCalls: Array<{ entityTypes?: readonly string[]; mutations: any[] }> = [];
  const changesQueue: any[] = [];
  const ackCalls: Array<{ sequence: number; entityTypes?: readonly string[] }> = [];

  const fakeRemote = {
    async listScopes() {
      return [{
        scopeKey: "personal",
        workspaceId: null,
        workspaceName: null,
        role: "owner",
        canWrite: true,
        accessFingerprint: "personal:owner",
      }];
    },
    async snapshot(_cursor: string | null, _sequence: number, _limit: number | undefined,
      scopeKey: string, subscription?: any) {
      if (!subscription) {
        // Initial workspace-scope replan remains legacy; tree is introduced only by Baseline.
        return {
          scopeKey,
          accessFingerprint: "personal:owner",
          snapshotSequence: serverSequence,
          hasMore: false,
          nextCursor: null,
          items: [],
        };
      }
      assert.deepEqual(subscription.entityTypes, SYNC_V2_NEGOTIATED_ENTITY_TYPES);
      assert.equal(subscription.deviceId, device.id);
      return {
        scopeKey,
        accessFingerprint: "personal:owner",
        snapshotSequence: serverSequence,
        hasMore: false,
        nextCursor: null,
        items: remoteTree.map((item) => ({ ...item, payload: { ...item.payload } })),
      };
    },
    async changes(_after: number, _limit: number | undefined, scopeKey: string, subscription?: any) {
      assert.ok(subscription, "Baseline ready 后 Pull 必须显式协商 11 类实体");
      assert.deepEqual(subscription.entityTypes, SYNC_V2_NEGOTIATED_ENTITY_TYPES);
      return changesQueue.shift() || {
        scopeKey,
        accessFingerprint: "personal:owner",
        serverSequence,
        nextSequence: serverSequence,
        hasMore: false,
        resetRequired: false,
        items: [],
      };
    },
    async push(_deviceId: string, mutations: any[], scopeKey: string, subscription?: any) {
      assert.ok(subscription, "Tree Outbox 只能通过 negotiated Push 发送");
      assert.deepEqual(subscription.entityTypes, SYNC_V2_NEGOTIATED_ENTITY_TYPES);
      pushCalls.push({ entityTypes: subscription.entityTypes, mutations });
      for (const mutation of mutations) {
        if (mutation.entityType !== "knowledge_tree_node" || mutation.operation !== "upsert") continue;
        remoteTree = remoteTree.map((item) => item.entityId === mutation.entityId
          ? { ...item, payload: { ...item.payload, ...mutation.payload } }
          : item);
      }
      serverSequence += mutations.length > 0 ? 1 : 0;
      return {
        scopeKey,
        accessFingerprint: "personal:owner",
        serverSequence,
        results: mutations.map((mutation) => ({
          mutationId: mutation.mutationId,
          status: "applied",
        })),
      };
    },
    async ack(_deviceId: string, sequence: number, _scopeKey: string, subscription?: any) {
      ackCalls.push({ sequence, entityTypes: subscription?.entityTypes });
      return { lastSequence: sequence, accessFingerprint: "personal:owner" };
    },
  };

  const engine = new SyncEngine({
    db,
    profileId: profile.id,
    deviceId: device.id,
    userId: "owner",
    client: fakeRemote as any,
    intervalMs: 0,
  });

  await engine.syncOnce();
  assert.equal(isKnowledgeTreeSyncReady(db, profile.id, "personal"), true);
  assert.ok(ackCalls.some((call) =>
    call.entityTypes?.includes("knowledge_tree_node")), "Baseline 必须用 11 类 ACK 绑定");
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE entityType = 'knowledge_tree_node'")
      .get() as { count: number }).count,
    0,
  );

  db.prepare("UPDATE knowledge_tree_nodes SET sortOrder = 7 WHERE id = 'mindmap:map'").run();
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE entityType = 'knowledge_tree_node'")
      .get() as { count: number }).count,
    1,
    "Scope ready 后结构修改必须原子进入 Outbox",
  );

  await engine.syncOnce();
  assert.equal(pushCalls.length, 1);
  assert.equal(pushCalls[0].mutations.length, 1);
  assert.equal(pushCalls[0].mutations[0].entityType, "knowledge_tree_node");
  assert.equal(pushCalls[0].mutations[0].payload.sortOrder, 7);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE entityType = 'knowledge_tree_node'")
      .get() as { count: number }).count,
    0,
  );

  remoteTree = remoteTree.map((item) => item.entityId === "mindmap:map"
    ? { ...item, payload: { ...item.payload, sortOrder: 11 } }
    : item);
  serverSequence += 1;
  changesQueue.push({
    scopeKey: "personal",
    accessFingerprint: "personal:owner",
    serverSequence,
    nextSequence: serverSequence,
    hasMore: false,
    resetRequired: false,
    items: [{
      sequence: serverSequence,
      entityType: "knowledge_tree_node",
      entityId: "mindmap:map",
      operation: "upsert",
    }],
  });

  await engine.syncOnce();
  const local = db.prepare("SELECT sortOrder FROM knowledge_tree_nodes WHERE id = 'mindmap:map'")
    .get() as { sortOrder: number };
  assert.equal(local.sortOrder, 11, "远端结构变更必须通过专用 Tree Apply 回到本机");
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE entityType = 'knowledge_tree_node'")
      .get() as { count: number }).count,
    0,
    "Pull/Apply 不得回声写入 Outbox",
  );

  // 回归：新建富文本笔记时 SQLite 触发器会先写 knowledge_tree_node 再写 note 到 Outbox；
  // 推送必须先推 note 再推 knowledge_tree_node，避免远端因 MISSING_DEPENDENCY 拒收后被拉回误判冲突。
  pushCalls.length = 0;
  const newNoteId = "11111111-1111-4111-8111-111111111111";
  db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentFormat, note_type, sortOrder)
    VALUES (?, 'owner', 'folder', '新建富文本', '{}', 'tiptap-json', 'normal', 10002)
  `).run(newNoteId);
  const newTreeId = `note:${newNoteId}`;
  const localTreeRow = db.prepare(`
    SELECT id, userId, workspaceId, parentId, nodeType, resourceType, resourceId,
           sortOrder, isDeleted, deletedAt, createdAt, updatedAt
    FROM knowledge_tree_nodes WHERE id = ?
  `).get(newTreeId) as Record<string, unknown>;
  remoteTree.push({
    entityType: "knowledge_tree_node",
    entityId: newTreeId,
    payload: { ...localTreeRow, userId: "remote-owner-id", updatedAt: "2026-12-03 00:50:38" },
  });

  await engine.syncOnce();
  assert.equal(pushCalls.length, 1);
  const pushedTypes = pushCalls[0].mutations.map((m) => m.entityType);
  assert.ok(
    pushedTypes.indexOf("note") >= 0 && pushedTypes.indexOf("note") < pushedTypes.indexOf("knowledge_tree_node"),
    `业务实体 note 必须排在 knowledge_tree_node 之前推送，实际顺序：${pushedTypes.join(",")}`,
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM sync_conflicts WHERE status = 'unresolved'").get() as { count: number }).count,
    0,
    "新建富文本笔记同步后不应产生目录冲突",
  );

  // 回归：即使本机 Outbox 仍有同一节点的待推送条目，只要远端回声与本机树结构完全一致（仅 userId/updatedAt 不同），
  // 也不应误记冲突；但若远端结构确实不同，仍必须如实记录冲突。
  db.prepare(`
    INSERT INTO sync_outbox (id, mutationId, profileId, scopeKey, deviceId, entityType, entityId, operation, payload, status, retryCount, createdAt)
    VALUES ('m-same-1', 'mut-same-1', ?, 'personal', ?, 'knowledge_tree_node', ?, 'upsert', ?, 'failed', 1, datetime('now'))
  `).run(profile.id, device.id, newTreeId, JSON.stringify(localTreeRow));

  // 在本次 syncOnce 中让 push 暂时返回 SERVER_ERROR（使 pending 留在 Outbox），模拟拉取回声撞上未出队条目
  const origPush = fakeRemote.push;
  fakeRemote.push = async (_deviceId: string, mutations: any[], scopeKey: string) => ({
    scopeKey,
    accessFingerprint: "personal:owner",
    serverSequence,
    results: mutations.map((mutation) => ({
      mutationId: mutation.mutationId,
      status: "rejected",
      code: "MISSING_DEPENDENCY",
    })),
  });
  serverSequence += 1;
  changesQueue.push({
    scopeKey: "personal",
    accessFingerprint: "personal:owner",
    serverSequence,
    nextSequence: serverSequence,
    hasMore: false,
    resetRequired: false,
    items: [{
      sequence: serverSequence,
      entityType: "knowledge_tree_node",
      entityId: newTreeId,
      operation: "upsert",
    }],
  });
  await engine.syncOnce();
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM sync_conflicts WHERE status = 'unresolved' AND entityId = ?").get(newTreeId) as { count: number }).count,
    0,
    "结构完全一致的远端回声不应误报知识树冲突",
  );

  // 若远端结构确实发生差异（如 sortOrder 变为 99），仍应如实记录冲突
  remoteTree = remoteTree.map((item) => item.entityId === newTreeId
    ? { ...item, payload: { ...item.payload, sortOrder: 99 } }
    : item);
  serverSequence += 1;
  changesQueue.push({
    scopeKey: "personal",
    accessFingerprint: "personal:owner",
    serverSequence,
    nextSequence: serverSequence,
    hasMore: false,
    resetRequired: false,
    items: [{
      sequence: serverSequence,
      entityType: "knowledge_tree_node",
      entityId: newTreeId,
      operation: "upsert",
    }],
  });
  await engine.syncOnce();
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM sync_conflicts WHERE status = 'unresolved' AND entityId = ?").get(newTreeId) as { count: number }).count,
    1,
    "远端与本机存在真实结构差异时必须记录冲突",
  );
  fakeRemote.push = origPush;

  // 回归：PC 桌面端同步周期会自动拉取远端待办项目（task_projects）并写入本机，同时不删除本机自建项目
  db.prepare(`
    INSERT INTO task_projects (id, userId, workspaceId, name, icon, color, sortOrder)
    VALUES ('local-only-proj', 'owner', NULL, '本机自建项目', 'folder', '#22c55e', 0)
  `).run();
  (fakeRemote as any).listTaskProjects = async (workspaceId: string | null) => {
    assert.equal(workspaceId, null);
    return [{
      id: "nas-proj-1",
      name: "NAS 工作项目",
      icon: "briefcase",
      color: "#3b82f6",
      sortOrder: 2,
      workspaceId: null,
      createdAt: "2026-12-01 08:00:00",
      updatedAt: "2026-12-02 09:00:00",
    }];
  };
  await engine.syncOnce();
  const syncedProj = db.prepare("SELECT id, userId, workspaceId, name, icon, color, sortOrder FROM task_projects WHERE id = 'nas-proj-1'").get() as any;
  assert.deepEqual(syncedProj, {
    id: "nas-proj-1",
    userId: "owner",
    workspaceId: null,
    name: "NAS 工作项目",
    icon: "briefcase",
    color: "#3b82f6",
    sortOrder: 2,
  });
  const keptLocalProj = db.prepare("SELECT name FROM task_projects WHERE id = 'local-only-proj'").get() as any;
  assert.equal(keptLocalProj?.name, "本机自建项目", "拉取远端项目不得删除本机自建项目");
});
