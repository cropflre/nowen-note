import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mountDesktopSync } from "./helpers/desktopRuntime";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-tree-queue-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.ELECTRON_USER_DATA = dir;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

test("DCC-004/008: 无冲突记录时先备份再修复指定目录队列，拒绝越权、过期预览和备份失败", async (t) => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { getDb, closeDb } = await import("../src/db/schema.js");
  const { default: routes } = await import("../src/routes/sync-local.js");
  const { createProfile, switchActiveProfile, advanceSyncState, getSyncState } = await import("../src/sync/profile.js");
  const { ensureDevice } = await import("../src/sync/device.js");
  const { prepareKnowledgeTreeSnapshot } = await import("../src/sync/knowledgeTreeSnapshot.js");
  const { saveRemoteCredential } = await import("../src/sync/credentials.js");
  const { getBackupManager } = await import("../src/services/backup.js");
  const { recordSyncError } = await import("../src/sync/profile.js");
  const { redactEntityId } = await import("../src/sync/diagnostics.js");
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });
  const db = getDb();
  db.exec("INSERT INTO users (id, username, passwordHash) VALUES ('owner', 'owner', 'hash')");
  db.exec("INSERT INTO notebooks (id, userId, name) VALUES ('a', 'owner', '新手教程')");
  const tree = prepareKnowledgeTreeSnapshot(db, "owner", null);
  const serverUrl = "https://queue.test";
  const profile = createProfile(db, { name: "NAS", serverUrl, localUserId: "owner", remoteUserId: "nas-owner" });
  switchActiveProfile(db, profile.id);
  const device = ensureDevice(db, { profileId: profile.id });
  saveRemoteCredential({ profileId: profile.id, serverUrl, token: "test", remoteUserId: "nas-owner" });
  advanceSyncState(db, profile.id, 41);
  const add = db.prepare(`INSERT INTO sync_outbox
    (id, mutationId, profileId, scopeKey, deviceId, entityType, entityId, operation, status, lastError)
    VALUES (?, ?, ?, 'personal', ?, ?, ?, 'delete', 'failed', 'MISSING_DEPENDENCY')`);
  add.run("bad", "m1", profile.id, device.id, "knowledge_tree_node", "notebook:a");
  add.run("other", "m2", profile.id, device.id, "note", "unrelated");
  const queue = () => db.prepare("SELECT id FROM sync_outbox ORDER BY id").pluck().all();
  const accessFingerprint = createHash("sha256").update("personal:nas-owner").digest("hex");
  let sequence = 42;
  let missing = false;
  let deleted = false;
  globalThis.fetch = async (input) => {
    const route = new URL(String(input)).pathname;
    const scope = { scopeKey: "personal", accessFingerprint };
    if (route.endsWith("/plan")) return Response.json({ ...scope, serverSequence: sequence, minAvailableSequence: 0 });
    if (route.endsWith("/snapshot")) return Response.json({
      ...scope, snapshotSequence: sequence, hasMore: false, nextCursor: null,
      items: missing ? [] : tree.map(item => ({ ...item, entityType: "knowledge_tree_node", payload: {
        ...item.payload, userId: "nas-owner", sortOrder: 17,
      } })),
    });
    if (route.endsWith("/changes")) return Response.json({
      ...scope, serverSequence: sequence, nextSequence: sequence, hasMore: false, resetRequired: false,
      items: deleted ? [{ sequence, entityType: "knowledge_tree_node", entityId: "notebook:gone", operation: "delete" }] : [],
    });
    throw new Error("不应发送其他请求");
  };
  const app = mountDesktopSync(routes);
  const request = (token?: string, user = "owner", queueEntityId = "notebook:a") =>
    app.request("/api/sync/local/knowledge-tree/repair/" + (token ? "apply" : "preview"), {
      method: "POST", headers: { "Content-Type": "application/json", "X-User-Id": user },
      body: JSON.stringify({ strategy: "keep-remote", conflictIds: [], queueEntityId, token }),
    });
  const preview = async () => {
    const res = await request();
    const body = await res.json() as { token: string; changes: { title: string }[] };
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.changes[0].title, "新手教程");
    return body.token;
  };
  assert.equal((await request(undefined, "other")).status, 403);
  assert.equal((await request(undefined, "owner", "unrelated")).status, 409);
  const diagnostics = await (await app.request("/api/sync/local/diagnostics", { headers: { "X-User-Id": "owner" } })).json() as any;
  assert.equal(diagnostics.treeQueueIssues[0].title, "新手教程");
  db.exec("INSERT INTO notebook_passwords (notebookId, passwordHash) VALUES ('a', 'hash')");
  const locked = await (await app.request("/api/sync/local/diagnostics", { headers: { "X-User-Id": "owner" } })).text();
  assert.ok(!locked.includes("新手教程"));
  assert.equal((await request()).status, 409);
  db.exec("DELETE FROM notebook_passwords WHERE notebookId = 'a'");
  missing = true;
  assert.equal((await request()).status, 409);
  missing = false;
  const stale = await preview();
  sequence++;
  assert.equal((await request(stale)).status, 409);
  const changed = await preview();
  db.exec("UPDATE sync_outbox SET retryCount = 1 WHERE id = 'bad'");
  assert.equal((await request(changed)).status, 409);
  const token = await preview();
  const backups = getBackupManager();
  const fail = t.mock.method(backups, "createBackup", async () => { throw new Error("模拟备份失败"); });
  assert.equal((await request(token)).status, 500);
  fail.mock.restore();
  assert.deepEqual(queue(), ["bad", "other"]);
  const applied = await request(token);
  const result = await applied.json() as { backupId: string };
  assert.equal(applied.status, 200, JSON.stringify(result));
  assert.ok(backups.listBackups().some(b => b.id === result.backupId && b.type === "full"));
  assert.deepEqual(queue(), ["other"]);
  assert.equal(getSyncState(db, profile.id)?.lastSequence, 41);
  assert.equal(db.prepare("SELECT sortOrder FROM knowledge_tree_nodes WHERE id = 'notebook:a'").pluck().get(), 17);
  assert.equal((await request(token)).status, 409);

  // 节点已不在两端的快照时，只有变更流中的明确删除才足以确认，不能凭缺行丢弃本机写入。
  add.run("gone", "m3", profile.id, device.id, "knowledge_tree_node", "notebook:gone");
  db.exec("UPDATE sync_outbox SET status = 'pending', lastError = NULL WHERE id = 'gone'");
  recordSyncError(db, profile.id, "VERSION_CONFLICT", "personal", {
    reason: "TREE_DELETE_RACE", entityType: "knowledge_tree_node", entityId: redactEntityId("notebook:gone"),
  });
  const gone = (token?: string) => request(token, "owner", "notebook:gone");
  assert.equal((await gone()).status, 409);
  assert.deepEqual(queue(), ["gone", "other"]);
  deleted = true;
  const proof = await (await gone()).json() as { token: string; changes: { remote: unknown }[] };
  assert.equal(proof.changes[0].remote, null);
  assert.equal((await gone(proof.token)).status, 200);
  assert.deepEqual(queue(), ["other"]);
  assert.equal(getSyncState(db, profile.id, "personal")?.lastSequence, 41);
});
