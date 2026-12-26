import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import sharp from "sharp";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-issue981-ondemand-"));
process.env.DB_PATH = path.join(tempDir, "ondemand.db");
process.env.ELECTRON_USER_DATA = tempDir;
process.env.ATTACHMENT_LEGACY_PUBLIC_URL = "false";
process.env.ATTACHMENT_SIGNING_SECRET = "issue981-ondemand-secret-key";
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const sha256 = (bytes: Buffer) => crypto.createHash("sha256").update(bytes).digest("hex");

test.after(async () => {
  const { closeDb } = await import("../src/db/schema.js");
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("DCC-001 / DCC-003: pending-sync attachment pulls on demand when read and returns ATTACHMENT_BLOB_NOT_READY instead of 404 when unavailable", async () => {
  const schema = await import("../src/db/schema.js");
  const storage = await import("../src/services/attachment-storage.js");
  const signed = await import("../src/lib/attachment-signed-url.js");
  const { handleDownloadAttachment } = await import("../src/routes/attachments-core.js");
  const { registerRemoteAttachment } = await import("../src/sync/attachments.js");
  const { SyncBlobClient, downloadAttachmentBlobById, pullAttachmentBlobs } = await import("../src/sync/blob.js");

  storage.ensureAttachmentsDir();
  const db = schema.getDb();
  const userId = "desktop-owner";
  const notebookId = "nb-1";
  const noteId = "note-1";
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, 'desktop', 'hash')").run(userId);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '默认')").run(notebookId, userId);
  db.prepare("INSERT INTO notes (id, userId, notebookId, title, content) VALUES (?, ?, ?, '图片测试', '{}')").run(noteId, userId, notebookId);

  const jpeg = await sharp({ create: { width: 40, height: 24, channels: 3, background: "#2563eb" } }).jpeg().toBuffer();
  const hash = sha256(jpeg);

  const signedPath = (id: string) => {
    const raw = signed.createUserAttachmentAccessUrls(userId, [{ id, noteId }])[id];
    const url = new URL(raw, "http://127.0.0.1:57892");
    return url.pathname + url.search;
  };

  // Case 1: pending-sync 占位且远端未就绪（409 BLOB_NOT_READY）→ 返回 409 ATTACHMENT_BLOB_NOT_READY，绝不报 404 attachment file missing
  const unavailableId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, hash)
    VALUES (?, ?, ?, 'pending.jpg', 'image/jpeg', ?, ?, ?)
  `).run(unavailableId, noteId, userId, jpeg.length, `pending-sync:${unavailableId}`, hash);
  registerRemoteAttachment(db, unavailableId, null);

  const unavailableClient = new SyncBlobClient({
    serverUrl: "https://note.example.com",
    credential: { serverUrl: "https://note.example.com", token: "tok" },
    fetchImpl: (async () => new Response(JSON.stringify({ code: "BLOB_NOT_READY" }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch,
  });

  const appUnavailable = new Hono();
  appUnavailable.get("/api/attachments/:id", (c) => handleDownloadAttachment(c, {
    pullPendingAttachment: async (id) => {
      const outcome = await downloadAttachmentBlobById(db, unavailableClient, id, { scopeKey: "personal" });
      return outcome.ok ? outcome.path : null;
    },
  }));

  const notReadyRes = await appUnavailable.request(signedPath(unavailableId));
  assert.equal(notReadyRes.status, 409);
  const notReadyBody = (await notReadyRes.json()) as { code?: string };
  assert.equal(notReadyBody.code, "ATTACHMENT_BLOB_NOT_READY");

  // Case 2: pending-sync 占位且远端已有二进制 → 并发读取触发单飞按需拉取，直接返回 200 图片且回填本地路径
  const readyId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, hash)
    VALUES (?, ?, ?, 'ready.jpg', 'image/jpeg', ?, ?, ?)
  `).run(readyId, noteId, userId, jpeg.length, `pending-sync:${readyId}`, hash);
  registerRemoteAttachment(db, readyId, null);

  let remoteFetchCount = 0;
  const readyClient = new SyncBlobClient({
    serverUrl: "https://note.example.com",
    credential: { serverUrl: "https://note.example.com", token: "tok" },
    fetchImpl: (async () => {
      remoteFetchCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(new Uint8Array(jpeg), {
        status: 200,
        headers: {
          "Content-Type": "image/jpeg",
          "X-Blob-Hash": hash,
          "X-Blob-Size": String(jpeg.length),
        },
      });
    }) as typeof fetch,
  });

  const appReady = new Hono();
  appReady.get("/api/attachments/:id", (c) => handleDownloadAttachment(c, {
    pullPendingAttachment: async (id) => {
      const outcome = await downloadAttachmentBlobById(db, readyClient, id, { scopeKey: "personal" });
      return outcome.ok ? outcome.path : null;
    },
  }));

  const [res1, res2] = await Promise.all([
    appReady.request(signedPath(readyId)),
    appReady.request(signedPath(readyId)),
  ]);
  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  assert.equal(remoteFetchCount, 1, "同一附件并发按需拉取应单飞去重，只请求一次远端");
  assert.deepEqual(Buffer.from(await res1.arrayBuffer()), jpeg);
  assert.deepEqual(Buffer.from(await res2.arrayBuffer()), jpeg);

  const syncedRow = db.prepare("SELECT path, size FROM attachments WHERE id = ?")
    .get(readyId) as { path: string; size: number };
  assert.ok(!syncedRow.path.startsWith("pending-sync:"), "落盘后应回填真实本地路径");
  assert.equal(syncedRow.size, jpeg.length);
  const syncState = db.prepare("SELECT remoteOnly, status FROM attachment_sync_state WHERE attachmentId = ?")
    .get(readyId) as { remoteOnly: number; status: string };
  assert.equal(syncState.remoteOnly, 0);
  assert.equal(syncState.status, "synced");

  // Case 3: 远端/历史元数据 size=0 或偏差，但 SHA-256 校验通过 → pullAttachmentBlobs 应成功下载并修正 size
  const staleSizeId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, hash)
    VALUES (?, ?, ?, 'legacy.jpg', 'image/jpeg', 0, ?, ?)
  `).run(staleSizeId, noteId, userId, `pending-sync:${staleSizeId}`, hash);
  registerRemoteAttachment(db, staleSizeId, null);

  const staleSizeClient = new SyncBlobClient({
    serverUrl: "https://note.example.com",
    credential: { serverUrl: "https://note.example.com", token: "tok" },
    fetchImpl: (async (input: string | URL | Request) => {
      if (!String(input).includes(staleSizeId)) {
        return new Response(JSON.stringify({ code: "BLOB_NOT_READY" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(new Uint8Array(jpeg), {
        status: 200,
        headers: { "Content-Type": "image/jpeg", "X-Blob-Hash": hash },
      });
    }) as typeof fetch,
  });
  const pullRes = await pullAttachmentBlobs(db, staleSizeClient, { scopeKey: "personal" });
  assert.equal(pullRes.downloaded, 1);
  assert.equal(pullRes.failed, 0);
  const fixedRow = db.prepare("SELECT path, size FROM attachments WHERE id = ?")
    .get(staleSizeId) as { path: string; size: number };
  assert.ok(!fixedRow.path.startsWith("pending-sync:"));
  assert.equal(fixedRow.size, jpeg.length);

  // Case 4: SHA-256 不匹配仍必须拒绝写入并保留重试
  const corruptId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, hash)
    VALUES (?, ?, ?, 'corrupt.jpg', 'image/jpeg', 0, ?, ?)
  `).run(corruptId, noteId, userId, `pending-sync:${corruptId}`, hash);
  registerRemoteAttachment(db, corruptId, null);

  const corruptClient = new SyncBlobClient({
    serverUrl: "https://note.example.com",
    credential: { serverUrl: "https://note.example.com", token: "tok" },
    fetchImpl: (async (input: string | URL | Request) => {
      if (!String(input).includes(corruptId)) {
        return new Response(JSON.stringify({ code: "BLOB_NOT_READY" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(Buffer.from("corrupted-bytes"), {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      });
    }) as typeof fetch,
  });
  const corruptRes = await pullAttachmentBlobs(db, corruptClient, { scopeKey: "personal" });
  assert.equal(corruptRes.failed, 1);
  const corruptState = db.prepare("SELECT remoteOnly, status, lastError FROM attachment_sync_state WHERE attachmentId = ?")
    .get(corruptId) as { remoteOnly: number; status: string; lastError: string };
  assert.equal(corruptState.remoteOnly, 1);
  assert.equal(corruptState.status, "failed");
  assert.equal(corruptState.lastError, "CHECKSUM_MISMATCH");
});

test("DCC-006: 只有桌面内嵌后端才按需访问云端，且只取绑定账号自己的附件", async () => {
  const { getDb } = await import("../src/db/schema.js");
  const { createProfile, switchActiveProfile } = await import("../src/sync/profile.js");
  const { saveRemoteCredential } = await import("../src/sync/credentials.js");
  const { tryPullAttachmentBlobOnDemand } = await import("../src/sync/runtime.js");
  const db = getDb();
  const bytes = Buffer.from("附件内容");
  const attachments: Record<string, string> = {};
  for (const owner of ["pull-owner", "pull-other"]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(owner, owner);
    db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '目录')").run(`nb-${owner}`, owner);
    db.prepare("INSERT INTO notes (id, userId, notebookId, title, content) VALUES (?, ?, ?, '附件', '{}')").run(`note-${owner}`, owner, `nb-${owner}`);
    const id = attachments[owner] = crypto.randomUUID();
    db.prepare(`
      INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, hash)
      VALUES (?, ?, ?, 'a.txt', 'text/plain', ?, ?, ?)
    `).run(id, `note-${owner}`, owner, bytes.length, `pending-sync:${id}`, sha256(bytes));
  }
  const profile = createProfile(db, { name: "NAS", serverUrl: "http://nas.test", remoteUserId: "nas-user", localUserId: "pull-owner" });
  switchActiveProfile(db, profile.id);
  saveRemoteCredential({ profileId: profile.id, serverUrl: profile.serverUrl, token: "token", remoteUserId: "nas-user" });

  const requested: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    requested.push(new URL(String(input)).pathname.split("/").pop()!);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "text/plain", "X-Blob-Hash": sha256(bytes) } });
  };
  try {
    assert.equal(await tryPullAttachmentBlobOnDemand(db, attachments["pull-owner"]), null);
    assert.deepEqual(requested, [], "服务器部署不主动访问别的服务器");

    process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = "desktop-runtime-fixture-secret";
    assert.equal(await tryPullAttachmentBlobOnDemand(db, attachments["pull-other"]), null);
    assert.deepEqual(requested, [], "不能用这个账号的登录去取另一个本机账号的附件");
    assert.ok(await tryPullAttachmentBlobOnDemand(db, attachments["pull-owner"]));
    assert.deepEqual(requested, [attachments["pull-owner"]]);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.ELECTRON_LOCAL_ACCOUNT_SECRET;
  }
});
