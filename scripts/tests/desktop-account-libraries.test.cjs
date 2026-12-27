const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openLibraries, overlapsLibraryRoot } = require("../../electron/accountLibraries");
const { getUserDataPathFromRoot, writeCustomDataDir } = require("../../electron/dataDir");

const alice = { id: "a".repeat(64), serverUrl: "https://nas.test", username: "alice" };
const bob = { ...alice, id: "b".repeat(64), username: "bob" };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-libraries-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("DCC-006: restart isolates browser, credentials, database and attachments and leaves custom legacy data in place", t => {
  const root = fixture(t);
  const legacy = path.join(root, "custom");
  fs.mkdirSync(legacy);
  writeCustomDataDir(root, legacy);
  fs.writeFileSync(path.join(legacy, "nowen-note.db"), "legacy");
  const original = openLibraries(root);
  assert.equal(original.active, null);
  original.select({ ...alice, token: "do-not-store", password: "do-not-store" });
  assert.equal(original.active, null);
  const first = openLibraries(root);
  const files = ["nowen-note.db", ".jwt_secret", ".sync_credentials.json", "attachments/photo"];
  fs.mkdirSync(path.join(first.active.data, "attachments"));
  for (const name of files) fs.writeFileSync(path.join(first.active.data, name), "private");
  fs.writeFileSync(path.join(first.active.browser, "IndexedDB"), "private");
  first.select(bob);
  const second = openLibraries(root);
  assert.deepEqual(fs.readdirSync(second.active.data), []);
  assert.deepEqual(fs.readdirSync(second.active.browser), []);
  assert.ok(overlapsLibraryRoot(root, second.active.data));
  assert.ok(!overlapsLibraryRoot(root, legacy));
  assert.deepEqual(second.list().libraries, [alice, bob]);
  assert.deepEqual(second.dataDirectories(), [first.active.data, second.active.data]);
  const { createPreUpdateBackup } = require("../../electron/db-backup");
  fs.writeFileSync(path.join(second.active.data, "nowen-note.db"), "second");
  const snapshots = second.dataDirectories().map(dataDir => createPreUpdateBackup({ dataDir }));
  assert.deepEqual(snapshots.map(dir => fs.readFileSync(path.join(dir, "nowen-note.db"), "utf8")), ["private", "second"]);
  second.select(alice.id);
  const again = openLibraries(root);
  assert.deepEqual(first.active, again.active);
  for (const name of files) assert.equal(fs.readFileSync(path.join(again.active.data, name), "utf8"), "private");
  assert.equal(fs.readFileSync(path.join(again.active.browser, "IndexedDB"), "utf8"), "private");
  again.select("default");
  assert.equal(openLibraries(root).active, null);
  assert.equal(fs.readFileSync(path.join(getUserDataPathFromRoot(root), "nowen-note.db"), "utf8"), "legacy");
});

test("DCC-006: invalid destinations, missing paths and symlinks cannot silently open a different library", t => {
  const root = fixture(t);
  const initial = openLibraries(root);
  assert.throws(() => initial.select("unknown"));
  assert.throws(() => initial.select({ ...alice, id: "../escape" }));
  assert.throws(() => initial.select({ ...alice, serverUrl: "https://abc:pass@nas.test" }));
  initial.select(alice);
  const data = openLibraries(root).active.data;
  fs.rmdirSync(data);
  assert.throws(() => openLibraries(root));
  fs.symlinkSync(root, data, "junction");
  assert.throws(() => openLibraries(root));
});
