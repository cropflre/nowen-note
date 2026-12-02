import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { getDb } from "../src/db/schema";
import { createProfile, findProfileByServer, switchActiveProfile } from "../src/sync/profile";
import { ensureDevice } from "../src/sync/device";
import { recordConflict, getConflict, countUnresolvedConflicts } from "../src/sync/conflict";
import { forkConflictVersion } from "../src/sync/resolve";
import { listPendingMutations } from "../src/sync/outbox";
import { resetLiteMigration, runLiteMigration } from "../src/sync/liteMigration";
import { SYNC_PERSONAL_SCOPE_KEY } from "../src/sync/constants";
import syncLocalRouter from "../src/routes/sync-local";
import { requestLogMiddleware } from "../src/middleware/request-logging";
import { initErrorLogTables } from "../src/services/error-logs";

function setupDesktopSyncFixture() {
  const db = getDb();
  const userId = "desktop-user-1";
  db.prepare(`
    INSERT OR REPLACE INTO users (id, username, passwordHash, role, isDisabled, tokenVersion, createdAt, updatedAt)
    VALUES (?, 'desktop_u1', 'hash', 'admin', 0, 0, datetime('now'), datetime('now'))
  `).run(userId);
  db.prepare(`
    INSERT OR REPLACE INTO notebooks (id, userId, name, icon, sortOrder, createdAt, updatedAt)
    VALUES ('nb-1', ?, '默认笔记本', '📘', 0, datetime('now'), datetime('now'))
  `).run(userId);
  db.prepare(`
    INSERT OR REPLACE INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version, sortOrder, createdAt, updatedAt)
    VALUES ('note-c1', ?, 'nb-1', '本机版本标题', '{"type":"doc"}', '本机正文', 'richtext', 2, 0, datetime('now'), datetime('now'))
  `).run(userId);

  const serverUrl = "http://127.0.0.1:9999";
  const remoteUserId = "remote-u1";
  const profile = findProfileByServer(db, serverUrl, remoteUserId) ?? createProfile(db, {
    name: "My NAS",
    serverUrl,
    remoteUserId,
    localUserId: userId,
  });
  switchActiveProfile(db, profile.id);
  const device = ensureDevice(db, { profileId: profile.id, platform: "darwin" });

  db.prepare("DELETE FROM sync_conflicts").run();
  db.prepare("DELETE FROM sync_outbox").run();

  return { db, userId, profile, device };
}

test("DCC-004: keep-both fork atomically saves remote copy and resolves original conflict", async () => {
  const { db, userId, profile, device } = setupDesktopSyncFixture();

  const conflictId = recordConflict(db, {
    profileId: profile.id,
    scopeKey: SYNC_PERSONAL_SCOPE_KEY,
    entityType: "note",
    entityId: "note-c1",
    localVersion: 2,
    remoteVersion: 3,
    basePayload: { id: "note-c1", notebookId: "nb-1", title: "原始标题", content: "{}", contentText: "原始" },
    localPayload: { id: "note-c1", notebookId: "nb-1", title: "本机版本标题", content: '{"local":1}', contentText: "本机正文" },
    remotePayload: { id: "note-c1", notebookId: "nb-1", title: "云端版本标题", content: '{"remote":1}', contentText: "云端正文" },
  });

  const app = new Hono();
  app.route("/api/sync/local", syncLocalRouter);

  const res = await app.request(`/api/sync/local/conflicts/${conflictId}/fork`, {
    method: "POST",
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: JSON.stringify({ side: "remote", deviceId: device.id, resolveOriginal: true }),
  });

  assert.equal(res.status, 200);
  const payload = await res.json() as { noteId: string; resolvedOriginal: boolean; remainingConflicts: number };
  assert.ok(payload.noteId);
  assert.equal(payload.resolvedOriginal, true);
  assert.equal(payload.remainingConflicts, 0);

  // New forked note exists with remote content
  const forked = db.prepare("SELECT title, contentText FROM notes WHERE id = ?").get(payload.noteId) as { title: string; contentText: string } | undefined;
  assert.equal(forked?.title, "云端版本标题（服务器版本）");
  assert.equal(forked?.contentText, "云端正文");

  // Original note retains local content and conflict is resolved (three-way payloads preserved)
  const original = db.prepare("SELECT title, contentText FROM notes WHERE id = 'note-c1'").get() as { title: string; contentText: string };
  assert.equal(original.title, "本机版本标题");
  assert.equal(original.contentText, "本机正文");

  const resolvedRow = getConflict(db, conflictId, profile.id);
  assert.equal(resolvedRow?.status, "resolved");
  assert.ok(resolvedRow?.localPayload && resolvedRow?.remotePayload);

  // Both new note and resolved original note are queued for sync push
  const pending = listPendingMutations(db, 20, profile.id);
  const queuedIds = new Set(pending.map((row) => row.entityId));
  assert.ok(queuedIds.has(payload.noteId));
  assert.ok(queuedIds.has("note-c1"));
});

test("DCC-004: keep-both fork fails cleanly without resolving conflict when remote payload is missing", () => {
  const { db, userId, profile, device } = setupDesktopSyncFixture();
  const conflictId = recordConflict(db, {
    profileId: profile.id,
    scopeKey: SYNC_PERSONAL_SCOPE_KEY,
    entityType: "note",
    entityId: "note-missing-remote",
    localVersion: 1,
    remoteVersion: 2,
    localPayload: { id: "note-missing-remote", notebookId: "nb-1", title: "仅本机", content: "{}", contentText: "local" },
    remotePayload: null,
  });

  assert.throws(() => {
    forkConflictVersion(db, {
      conflictId,
      side: "remote",
      userId,
      deviceId: device.id,
      resolveOriginal: true,
    });
  }, /该版本内容不存在/);

  assert.equal(getConflict(db, conflictId, profile.id)?.status, "unresolved");
  assert.equal(countUnresolvedConflicts(db, profile.id), 1);
});

test("DCC-006: completed lite migration allows switching to a new server URL while rejecting same-server account switch", async () => {
  const { db, userId } = setupDesktopSyncFixture();
  resetLiteMigration(db);

  const makeRemote = (nbId: string, noteId: string, title: string) => ({
    plan: async () => ({
      serverSequence: 10,
      minAvailableSequence: 0,
      resetRequired: false,
      notebookCount: 1,
      noteCount: 1,
      tagCount: 0,
    }),
    snapshot: async () => ({
      snapshotSequence: 10,
      hasMore: false,
      nextCursor: null,
      items: [
        { entityType: "notebook" as const, entityId: nbId, payload: { id: nbId, name: "远端笔记本", userId } },
        { entityType: "note" as const, entityId: noteId, payload: { id: noteId, notebookId: nbId, title, content: "{}", contentText: title, userId, version: 1 } },
      ],
    }),
    changes: async (after: number) => ({
      serverSequence: 10,
      nextSequence: Math.max(after, 10),
      hasMore: false,
      resetRequired: false,
      items: [],
    }),
    ack: async (_deviceId: string, sequence: number) => ({ lastSequence: sequence }),
  });

  const first = await runLiteMigration({
    db,
    remoteUrl: "http://192.168.1.192:3001",
    userId,
    remoteUserId: "lan-user-1",
    client: makeRemote("nb-lan", "note-lan", "内网笔记") as never,
  });
  assert.equal(first.stage, "complete", `first migration failed: ${first.error}`);

  // 同服务器换远端账号必须拦截（DCC-006）
  await assert.rejects(
    runLiteMigration({
      db,
      remoteUrl: "http://192.168.1.192:3001",
      userId,
      remoteUserId: "lan-user-2",
      client: makeRemote("nb-lan-2", "note-lan-2", "另一账号") as never,
    }),
    /账号已改变/,
  );

  // 上一次迁移已完成，显式切换到新服务器 URL 应当重置进度并完成迁移，同时保留原本地笔记
  const second = await runLiteMigration({
    db,
    remoteUrl: "http://note.nowen.cn",
    userId,
    remoteUserId: "cloud-user-1",
    client: makeRemote("nb-cloud", "note-cloud", "云端笔记") as never,
  });
  assert.equal(second.stage, "complete");
  assert.equal(second.remoteUrl, "http://note.nowen.cn");
  assert.ok(db.prepare("SELECT 1 FROM notes WHERE id = 'note-lan'").get());
  assert.ok(db.prepare("SELECT 1 FROM notes WHERE id = 'note-cloud'").get());
});

test("requestLogMiddleware mounted after compress records JSON error message instead of HTTP 500", async () => {
  const db = getDb();
  initErrorLogTables();
  db.prepare("DELETE FROM error_logs").run();

  const app = new Hono();
  app.use("*", compress());
  app.use("*", requestLogMiddleware);
  app.post("/api/test/large-error", (c) => c.json({
    error: "迁移来源已改变，请继续使用原服务器完成迁移",
    code: "INVALID_PAYLOAD",
    padding: "x".repeat(2048),
  }, 500));

  const res = await app.request("/api/test/large-error", {
    method: "POST",
    headers: { "Accept-Encoding": "gzip" },
  });
  assert.equal(res.status, 500);

  const row = db.prepare("SELECT message, errorCode, httpStatus FROM error_logs ORDER BY createdAt DESC LIMIT 1").get() as {
    message: string;
    errorCode: string;
    httpStatus: number;
  } | undefined;
  assert.ok(row);
  assert.equal(row.httpStatus, 500);
  assert.equal(row.errorCode, "INVALID_PAYLOAD");
  assert.match(row.message, /迁移来源已改变/);
});
