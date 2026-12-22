/** A full backup carries the packages and the data of API V4 plugins; after a restore they stay off until an admin enables them. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { Hono } from "hono";
import JSZip from "jszip";
import { packPlugin, v4Manifest } from "./helpers/unrestrictedPluginFixture";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-plugin-backup-"));
process.env.ELECTRON_USER_DATA = root;
process.env.DB_PATH = path.join(root, "nowen-note.db");
process.env.BACKUP_DIR = path.join(root, "backups");
process.env.NOWEN_PLUGIN_OPEN_MODE = "1";

const ID = "dev.backup";
let manager: import("../src/services/backup").BackupManager;
let host: typeof import("../src/plugins/unrestrictedHost").unrestrictedHost;
let service: ReturnType<typeof import("../src/plugins/pluginService").getPluginService>;
let closeDb: () => void;
const app = new Hono();

async function count(): Promise<number | null> {
  const response = await app.request(`/api/ext/${ID}/count`);
  return response.status === 200 ? (await response.json() as { count: number }).count : null;
}
const add = () => app.request(`/api/ext/${ID}/add`, { method: "POST" });

before(async () => {
  const schema = await import("../src/db/schema");
  closeDb = schema.closeDb;
  schema.getDb().prepare("INSERT INTO users(id,username,passwordHash,role) VALUES ('admin','admin','x','admin')").run();
  const { BackupManager } = await import("../src/services/backup");
  await import("../src/runtime/backup-restore-large-archive");
  host = (await import("../src/plugins/unrestrictedHost")).unrestrictedHost;
  service = (await import("../src/plugins/pluginService")).getPluginService();
  app.all("/api/ext/:pluginId/*", host.handleExtRequest);
  await service.startResidentPlugins((request) => app.fetch(request));
  manager = new BackupManager();
  await service.install(await packPlugin({
    "manifest.json": JSON.stringify(v4Manifest(ID)),
    "server/index.mjs": `
      import fs from "node:fs"; import path from "node:path";
      export function register(ctx) {
        ctx.db.exec("CREATE TABLE IF NOT EXISTS rows (id INTEGER PRIMARY KEY)");
        fs.writeFileSync(path.join(ctx.dataDir, "note.txt"), "kept");
        ctx.router.post("/add", (c) => { ctx.db.prepare("INSERT INTO rows DEFAULT VALUES").run(); return c.json({}); });
        ctx.router.get("/count", (c) => c.json(ctx.db.prepare("SELECT COUNT(*) AS count FROM rows").get()));
      }`,
  }), "admin");
});

after(async () => {
  await host.disposeAll();
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

test("package and data survive backup and restore, and the plugin waits for an admin", async () => {
  await add(); // Still in the WAL of the running plugin when the backup is made.
  const backup = await manager.createBackup({ type: "full" });
  const archivePath = path.join(root, "backups", backup.filename);
  const zip = await JSZip.loadAsync(fs.readFileSync(archivePath));
  assert.ok(zip.file(`plugins/versions/${ID}/1.0.0/server/index.mjs`));
  assert.ok(zip.file(`plugins-data/${ID}/plugin.db`));
  assert.equal(zip.file(`plugins-data/${ID}/plugin.db-wal`), null);
  assert.equal(await zip.file(`plugins-data/${ID}/files/note.txt`)!.async("string"), "kept");
  assert.deepEqual(fs.readdirSync(path.join(root, "backups")).filter((name) => name.endsWith(".plugins-data")), []);

  await add();
  assert.equal(await count(), 2);
  fs.rmSync(path.join(root, "plugins", "versions", ID, "1.0.0", "server"), { recursive: true });

  const restored = await manager.restoreFromBackup(backup.filename, { dryRun: false });
  assert.equal(restored.success, true, restored.error);
  assert.equal(await count(), null, "a restored plugin must not run on its own");
  assert.equal(service.registry.get(ID)!.status, "quarantined");

  service.grantPermissions(ID, service.permissions.list(ID).map((item) => item.permission), "admin");
  const { getDb } = await import("../src/db/schema");
  getDb().prepare("UPDATE plugin_registry SET trustLevel='verified' WHERE id=?").run(ID);
  await assert.rejects(service.enable(ID), { code: "PLUGIN_SIGNATURE_INVALID" }, "a claimed trust level still needs its signature");
  getDb().prepare("UPDATE plugin_registry SET trustLevel='community' WHERE id=?").run(ID);
  await service.enable(ID);
  assert.equal(await count(), 1, "the plugin runs again with the data of the backup");
});

test("a backup from before plugin data was included leaves packages and data on disk", async () => {
  const backup = await manager.createBackup({ type: "full" });
  const archivePath = path.join(root, "backups", backup.filename);
  const zip = await JSZip.loadAsync(fs.readFileSync(archivePath));
  zip.remove("plugins/versions");
  zip.remove("plugins-data");
  fs.writeFileSync(archivePath, await zip.generateAsync({ type: "nodebuffer" }));
  await add();

  const restored = await manager.restoreFromBackup(backup.filename, { dryRun: false });
  assert.equal(restored.success, true, restored.error);
  service.grantPermissions(ID, service.permissions.list(ID).map((item) => item.permission), "admin");
  await service.enable(ID);
  assert.equal(await count(), 2);
});

test("a restore that fails starts the plugins again with their data", async () => {
  const backup = await manager.createBackup({ type: "full" });
  await add();
  const original = fs.writeFileSync;
  fs.writeFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (String(file).includes(".nowen-storage-probe-")) throw Object.assign(new Error("read-only"), { code: "EACCES" });
    return (original as (...args: unknown[]) => void)(file, ...rest);
  }) as typeof fs.writeFileSync;
  try { assert.equal((await manager.restoreFromBackup(backup.filename, { dryRun: false })).success, false); }
  finally { fs.writeFileSync = original; }
  const deadline = Date.now() + 5_000;
  while (await count() === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await count(), 3);
});
