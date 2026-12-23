import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import JSZip from "jszip";
import { readNativeNoteSyncReceipt } from "../../frontend/src/lib/mobileNoteSyncReceipt";
import { diskAttachmentStore, openSyncClient, type Client } from "./sync-v2-native-client";

test("DCC-012: interrupted attachment upload survives restart and full restore on a fresh device", async (t) => {
  // Isolate the restore from both the other sync fixtures and the clients' on-disk files.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-recovery-"));
  const data = path.join(root, "server");
  fs.mkdirSync(data);
  process.env.DB_PATH = path.join(data, "nowen-note.db");
  process.env.ELECTRON_USER_DATA = data;
  process.env.BACKUP_DIR = path.join(data, "backups");
  process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";
  Object.assign(globalThis, { window: new EventTarget() });
  const { getDb, closeDb, getDbPath } = await import("../src/db/schema");
  const clients = new Set<Client>();
  let server: ReturnType<typeof serve> | undefined;
  t.after(async () => {
    for (const peer of clients) await peer.db.close();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(getDbPath(), process.env.DB_PATH);
  const user = "sync-owner", id = randomUUID(), file = randomUUID();
  const body = `离线笔记\n[附件](/api/attachments/${file})`;
  const bytes = randomBytes(65537);
  const hash = createHash("sha256").update(bytes).digest("hex");
  for (const account of [user, "other-user"]) {
    getDb().prepare("INSERT INTO users(id,username,passwordHash) VALUES (?,?, 'fixture')").run(account, account);
  }

  // Test identities only. Allow metadata through, interrupt just the binary PUT.
  let interruptUpload = true, rejected = 0;
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.req.raw.headers.set("X-User-Id", c.req.header("Authorization")?.replace("Bearer ", "") || "");
    if (interruptUpload && c.req.method === "PUT" && c.req.path === "/api/sync/v2/blob/" + file) {
      rejected++;
      return c.body(null, 503);
    }
    await next();
  });
  app.route("/api/sync/v2/blob", (await import("../src/routes/sync-v2-blob")).default);
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);
  server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const open = async (name: string) => {
    const files = diskAttachmentStore(root, name);
    const peer = await openSyncClient(root, url, user, name, files);
    const device = { ...peer, files };
    clients.add(device);
    return device;
  };
  const verifyDevice = async (peer: Awaited<ReturnType<typeof open>>) => {
    assert.ok((await peer.repository.notes.get(id))?.content === body, "device body must match the original");
    const attachments = await peer.repository.attachments.listByNote(id);
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].id, file);
    assert.equal(attachments[0].available, true);
    assert.equal(attachments[0].size, bytes.length);
    assert.equal((await peer.files.stat(file))?.sha256, hash);
  };
  const receipt = (peer: Client) => readNativeNoteSyncReceipt(peer.db, peer.profileId, id);
  const serverNote = () => getDb().prepare("SELECT content,version FROM notes WHERE id=?")
    .get(id) as { content: string; version: number };

  const writer = await open("writer");
  await writer.repository.createPersonalTreeNote({ id, title: "Offline", content: body, contentFormat: "markdown" }, null);
  await writer.repository.attachments.save({
    id: file, noteId: id, filename: "sample.bin", mimeType: "application/octet-stream", blob: new Blob([bytes]),
  });
  await verifyDevice(writer);
  assert.equal((await receipt(writer)).phase, "pending");
  await writer.sync();
  assert.ok(rejected > 0);
  const snapshot = serverNote();
  assert.ok(snapshot.content === body, "server body must match the original");
  // 503 会自动重试，仍是“待上传”，不能显示成已完成；原因留在附件上。
  assert.equal((await receipt(writer)).phase, "pending");
  assert.deepEqual((await writer.db.query<Record<string, unknown>>("SELECT transferStatus,transferError FROM attachments WHERE id=?", [file])).map((row) => ({ ...row })),
    [{ transferStatus: "pending_upload", transferError: "HTTP_503" }]);
  const reader = await open("reader");
  await reader.sync();
  assert.ok((await reader.repository.notes.get(id))?.content === body);
  const waiting = await reader.repository.attachments.listByNote(id);
  assert.equal(waiting[0]?.id, file);
  assert.equal(waiting[0].available, false);
  assert.equal(await reader.files.exists(file), false);

  await writer.db.close();
  clients.delete(writer);
  const reopened = await open("writer");
  await verifyDevice(reopened);
  assert.equal((await receipt(reopened)).phase, "pending");
  interruptUpload = false;
  await reopened.sync();
  const ack = await receipt(reopened);
  assert.equal(ack.phase, "confirmed");
  assert.equal(ack.acknowledgedRevision, snapshot.version);
  assert.ok(serverNote().content === snapshot.content);
  assert.equal(serverNote().version, snapshot.version);
  await reader.sync();
  await verifyDevice(reader);

  const { BackupManager } = await import("../src/services/backup");
  await import("../src/runtime/backup-restore-large-archive");
  const manager = new BackupManager();
  assert.equal(manager.getBackupDir(), process.env.BACKUP_DIR);
  const { filename } = await manager.createBackup({ type: "full" });
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(manager.getBackupDir(), filename)));
  const { path: relative } = getDb().prepare("SELECT path FROM attachments WHERE id=?").get(file) as { path: string };
  const managed = path.join(data, "attachments", relative);
  assert.ok(managed.startsWith(path.join(data, "attachments") + path.sep));
  assert.ok(zip.file("attachments/" + relative));
  zip.remove("attachments/" + relative);
  fs.writeFileSync(path.join(manager.getBackupDir(), "missing.zip"), await zip.generateAsync({ type: "nodebuffer" }));

  // Change both the database and file so a no-op restore cannot pass.
  const later = body + "\n第二端的新版本";
  await reader.repository.notes.update(id, { content: later });
  await reader.sync();
  assert.ok(serverNote().content === later);
  const replacement = randomBytes(37);
  fs.writeFileSync(managed, replacement);
  const invalid = await manager.restoreFromBackup("missing.zip", { dryRun: false });
  assert.equal(invalid.success, false);
  assert.match(invalid.error || "", /附件.*校验失败/);
  assert.ok(serverNote().content === later);
  assert.ok(fs.readFileSync(managed).equals(replacement));

  const result = await manager.restoreFromBackup(filename, { dryRun: false });
  assert.equal(result.success, true, result.error);
  closeDb();
  assert.ok(serverNote().content === snapshot.content);
  assert.equal(serverNote().version, snapshot.version);
  assert.ok(fs.readFileSync(managed).equals(bytes));
  const denied = await fetch(url + "/api/sync/v2/blob/" + file + "?scopeKey=personal", {
    headers: { Authorization: "Bearer other-user" },
  });
  assert.equal(denied.status, 404);
  const fresh = await open("fresh");
  await fresh.sync();
  await verifyDevice(fresh);
});
