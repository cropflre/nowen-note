import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-issue980-profile-iso-"));
process.env.DB_PATH = path.join(tempDir, "profile-iso.db");
process.env.ELECTRON_USER_DATA = tempDir;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

test.after(async () => {
  const { closeDb } = await import("../src/db/schema.js");
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("DCC-006: disabled profile outbox mutations do not block active profile tree apply, note pull, tag merge, or engine sync", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { getDb } = await import("../src/db/schema.js");
  const { createKnowledgeChild } = await import("../src/services/knowledgeTree.js");
  const { prepareKnowledgeTreeSnapshot } = await import("../src/sync/knowledgeTreeSnapshot.js");
  const { applyKnowledgeTreeSnapshotLocal, applyKnowledgeTreeChangesLocal } =
    await import("../src/sync/knowledgeTreeApplyLocal.js");
  const { applyRemoteChanges } = await import("../src/sync/applyLocal.js");
  const { advanceSyncState, createProfile, switchActiveProfile } = await import("../src/sync/profile.js");
  const { ensureDevice } = await import("../src/sync/device.js");
  const { markKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness.js");
  const { SyncEngine } = await import("../src/sync/engine.js");
  const { runChangeFeedSuppressed } = await import("../src/sync/suppression.js");
  const { runWithOutboxSuppressed } = await import("../src/sync/context.js");

  const db = getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES ('owner', 'owner', 'hash')").run();

  const parentFolder = createKnowledgeChild({
    actorUserId: "owner", workspaceId: null, parentId: null, nodeType: "folder", title: "父目录", db,
  });
  const childFolder = createKnowledgeChild({
    actorUserId: "owner", workspaceId: null, parentId: parentFolder.id, nodeType: "folder", title: "新手教程", db,
  });
  const noteNode = createKnowledgeChild({
    actorUserId: "owner", workspaceId: null, parentId: childFolder.id, nodeType: "markdown", title: "欢迎笔记", db,
  });
  const childNotebookId = (db.prepare("SELECT resourceId FROM knowledge_tree_nodes WHERE id = ?")
    .get(childFolder.id) as { resourceId: string }).resourceId;
  const parentNotebookId = (db.prepare("SELECT resourceId FROM knowledge_tree_nodes WHERE id = ?")
    .get(parentFolder.id) as { resourceId: string }).resourceId;
  const noteId = (db.prepare("SELECT resourceId FROM knowledge_tree_nodes WHERE id = ?")
    .get(noteNode.id) as { resourceId: string }).resourceId;

  db.prepare("INSERT INTO tags (id, userId, name, color) VALUES ('local-tag', 'owner', '工作', '#58a6ff')").run();

  const oldProfile = createProfile(db, {
    name: "HTTP 旧地址",
    serverUrl: "http://nas.local:5900",
    localUserId: "owner",
  });
  const activeProfile = createProfile(db, {
    name: "HTTPS 新地址",
    serverUrl: "https://note.example.com",
    localUserId: "owner",
  });
  switchActiveProfile(db, activeProfile.id);
  db.prepare("UPDATE sync_profiles SET bootstrapStatus = 'ready' WHERE id IN (?, ?)").run(oldProfile.id, activeProfile.id);
  const oldDevice = ensureDevice(db, { profileId: oldProfile.id, platform: "win32" });
  const activeDevice = ensureDevice(db, { profileId: activeProfile.id, platform: "win32" });
  markKnowledgeTreeSyncReady(db, activeProfile.id, "personal");

  // 模拟旧 HTTP profile 停用后残留的失败/待发送队列（复现 Issue #980）
  const insertOutbox = db.prepare(`
    INSERT INTO sync_outbox
      (id, mutationId, profileId, scopeKey, deviceId, entityType, entityId, operation, status, lastError)
    VALUES (?, ?, ?, 'personal', ?, ?, ?, ?, ?, ?)
  `);
  insertOutbox.run(crypto.randomUUID(), crypto.randomUUID(), oldProfile.id, oldDevice.id, "knowledge_tree_node", childFolder.id, "delete", "failed", "MISSING_DEPENDENCY");
  insertOutbox.run(crypto.randomUUID(), crypto.randomUUID(), oldProfile.id, oldDevice.id, "knowledge_tree_node", noteNode.id, "delete", "failed", "MISSING_DEPENDENCY");
  insertOutbox.run(crypto.randomUUID(), crypto.randomUUID(), oldProfile.id, oldDevice.id, "note", noteId, "upsert", "failed", "MISSING_DEPENDENCY");
  insertOutbox.run(crypto.randomUUID(), crypto.randomUUID(), oldProfile.id, oldDevice.id, "notebook", childNotebookId, "upsert", "failed", "MISSING_DEPENDENCY");
  insertOutbox.run(crypto.randomUUID(), crypto.randomUUID(), oldProfile.id, oldDevice.id, "tag", "local-tag", "upsert", "failed", "MISSING_DEPENDENCY");

  // 1) 知识树快照与增量应用：当前 profile 必须不受停用 oldProfile 残留队列阻断
  const snapshot = prepareKnowledgeTreeSnapshot(db, "owner", null);
  const movedChild = snapshot.find((item) => item.entityId === childFolder.id)!;
  const updatedSnapshot = snapshot.map((item) =>
    item.entityId === childFolder.id ? { ...item, payload: { ...item.payload, sortOrder: 42 } } : item,
  );

  applyKnowledgeTreeSnapshotLocal(db, updatedSnapshot, {
    userId: "owner", workspaceId: null, profileId: activeProfile.id,
  });
  const childOrder = (db.prepare("SELECT sortOrder FROM knowledge_tree_nodes WHERE id = ?")
    .get(childFolder.id) as { sortOrder: number }).sortOrder;
  assert.equal(childOrder, 42, "新 profile 应用知识树快照不应被旧 profile 的失败队列阻断");

  applyKnowledgeTreeChangesLocal(
    db,
    [{ ...movedChild, operation: "upsert", payload: { ...movedChild.payload, sortOrder: 77 } }],
    { userId: "owner", workspaceId: null, profileId: activeProfile.id },
  );
  assert.equal(
    (db.prepare("SELECT sortOrder FROM knowledge_tree_nodes WHERE id = ?").get(childFolder.id) as { sortOrder: number }).sortOrder,
    77,
    "新 profile 应用知识树增量不应被旧 profile 的失败队列阻断",
  );

  // 2) 当前 profile 自身的未发送知识树队列仍必须严格阻断并带脱敏诊断
  const activeTreeOutboxId = crypto.randomUUID();
  insertOutbox.run(activeTreeOutboxId, crypto.randomUUID(), activeProfile.id, activeDevice.id, "knowledge_tree_node", childFolder.id, "upsert", "pending", null);
  assert.throws(
    () => applyKnowledgeTreeSnapshotLocal(db, updatedSnapshot, {
      userId: "owner", workspaceId: null, profileId: activeProfile.id,
    }),
    (error: { code?: string; diagnostic?: { entityType?: string; reason?: string; entityId?: string } }) =>
      error.code === "VERSION_CONFLICT"
      && error.diagnostic?.entityType === "knowledge_tree_node"
      && error.diagnostic?.reason === "PENDING_LOCAL_TREE_OUTBOX"
      && typeof error.diagnostic?.entityId === "string"
      && error.diagnostic.entityId.length > 0,
  );
  db.prepare("DELETE FROM sync_outbox WHERE id = ?").run(activeTreeOutboxId);

  // 3) 业务实体拉取与同名标签合并：新 profile 不应被旧 profile 队列误判冲突或 TAG_NAME_COLLISION
  const applyResult = applyRemoteChanges(
    db,
    [
      {
        entityType: "note",
        entityId: noteId,
        operation: "upsert",
        payload: {
          id: noteId, notebookId: childNotebookId, title: "远端新标题",
          content: "远端新内容", contentText: "远端新内容", version: 2,
        },
      },
      {
        entityType: "tag",
        entityId: "remote-tag",
        operation: "upsert",
        payload: { id: "remote-tag", name: "工作", color: "#22c55e" },
      },
    ],
    { userId: "owner", workspaceId: null, scopeKey: "personal", profileId: activeProfile.id },
  );
  assert.equal(applyResult.pendingConflicts.length, 0, "旧 profile 队列不应触发新 profile 的伪冲突");
  assert.equal(applyResult.applied, 2);
  assert.equal(
    (db.prepare("SELECT title FROM notes WHERE id = ?").get(noteId) as { title: string }).title,
    "远端新标题",
  );

  // 4) SyncEngine 完整增量拉取（含知识树变更与目录父子链恢复）在旧 profile 残留失败队列时仍能收敛
  advanceSyncState(db, activeProfile.id, 8, "personal");
  runWithOutboxSuppressed(() => runChangeFeedSuppressed(db, () => {
    db.prepare("UPDATE notebooks SET parentId = NULL WHERE id = ?").run(childNotebookId);
  }));
  const remoteTreePayload = {
    ...movedChild.payload,
    sortOrder: 88,
  };
  const fakeRemote = {
    async listScopes() {
      return [{
        scopeKey: "personal",
        workspaceId: null,
        workspaceName: null,
        role: "owner",
        canWrite: true,
        accessFingerprint: "fp-1",
      }];
    },
    async plan() {
      return {
        scopeKey: "personal",
        accessFingerprint: "fp-1",
        serverSequence: 10,
        minAvailableSequence: 0,
        resetRequired: false,
        notebookCount: 2,
        noteCount: 1,
        tagCount: 1,
      };
    },
    async changes(after: number) {
      return {
        scopeKey: "personal",
        accessFingerprint: "fp-1",
        serverSequence: 10,
        nextSequence: 10,
        hasMore: false,
        resetRequired: false,
        items: after < 10 ? [
          { sequence: 9, entityType: "notebook" as const, entityId: childNotebookId, operation: "upsert" as const },
          { sequence: 10, entityType: "knowledge_tree_node" as const, entityId: childFolder.id, operation: "upsert" as const },
        ] : [],
      };
    },
    async snapshot() {
      return {
        scopeKey: "personal",
        accessFingerprint: "fp-1",
        snapshotSequence: 10,
        hasMore: false,
        nextCursor: null,
        items: [
          {
            entityType: "notebook" as const,
            entityId: childNotebookId,
            payload: { id: childNotebookId, name: "新手教程", parentId: parentNotebookId, isDeleted: 0 },
          },
          {
            entityType: "knowledge_tree_node" as const,
            entityId: childFolder.id,
            payload: remoteTreePayload,
          },
        ],
      };
    },
    async ack(_deviceId: string, sequence: number) {
      return { lastSequence: sequence, accessFingerprint: "fp-1" };
    },
    async listTaskProjects() {
      return [];
    },
  };

  const engine = new SyncEngine({
    db,
    profileId: activeProfile.id,
    deviceId: activeDevice.id,
    userId: "owner",
    client: fakeRemote as never,
    intervalMs: 0,
  });

  let status;
  try {
    status = await engine.syncOnce();
  } finally {
    engine.stop();
  }
  assert.equal(status.state, "idle", `预期同步成功收敛，实际错误: ${status.lastError}`);
  assert.equal(status.lastError, null);
  assert.equal(
    (db.prepare("SELECT sortOrder FROM knowledge_tree_nodes WHERE id = ?").get(childFolder.id) as { sortOrder: number }).sortOrder,
    88,
  );
  assert.equal(
    (db.prepare("SELECT parentId FROM notebooks WHERE id = ?").get(childNotebookId) as { parentId: string | null }).parentId,
    parentNotebookId,
    "旧 profile 的 notebook outbox 不应阻断新 profile 恢复父目录链接",
  );
  // 旧 profile 的残留队列保持原样，不越权清理（DCC-006）
  const oldRemaining = (db.prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE profileId = ?")
    .get(oldProfile.id) as { count: number }).count;
  assert.equal(oldRemaining, 5);
});
