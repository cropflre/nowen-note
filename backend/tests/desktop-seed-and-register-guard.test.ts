import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import test from "node:test";
import { closeDb, getDb } from "../src/db/schema";
import { seedDatabase } from "../src/db/seed";
import auth from "../src/routes/auth";

const DESKTOP_SECRET = "desktop-enhanced-plan-a-secret-2026";
const originalSecret = process.env.ELECTRON_LOCAL_ACCOUNT_SECRET;
const originalIcp = process.env.NOWEN_ICP_BEIAN;

function removeIsolatedDbFiles() {
  const dbPath = process.env.DB_PATH;
  if (!dbPath || !dbPath.startsWith(os.tmpdir())) return;
  for (const suffix of ["", "-wal", "-shm"]) {
    try { fs.rmSync(`${dbPath}${suffix}`, { force: true }); } catch { /* ignore */ }
  }
}

function withFreshDb(_label: string, fn: () => Promise<void> | void) {
  return async () => {
    closeDb();
    removeIsolatedDbFiles();
    try {
      await fn();
    } finally {
      closeDb();
      removeIsolatedDbFiles();
      if (originalSecret === undefined) delete process.env.ELECTRON_LOCAL_ACCOUNT_SECRET;
      else process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = originalSecret;
      if (originalIcp === undefined) delete process.env.NOWEN_ICP_BEIAN;
      else process.env.NOWEN_ICP_BEIAN = originalIcp;
    }
  };
}

test("desktop runtime seedDatabase skips default admin and sample notes while keeping ICP sync", withFreshDb("seed-desktop", () => {
  process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = DESKTOP_SECRET;
  process.env.NOWEN_ICP_BEIAN = "京ICP备测试号";

  const db = getDb();
  seedDatabase();

  const users = db.prepare("SELECT username FROM users").all();
  const notes = db.prepare("SELECT id FROM notes").all();
  const notebooks = db.prepare("SELECT id FROM notebooks").all();
  const tags = db.prepare("SELECT id FROM tags").all();
  const icp = db.prepare("SELECT value FROM system_settings WHERE key = 'site_icp_beian'").get() as { value: string } | undefined;

  assert.equal(users.length, 0);
  assert.equal(notes.length, 0);
  assert.equal(notebooks.length, 0);
  assert.equal(tags.length, 0);
  assert.equal(icp?.value, "京ICP备测试号");
}));

test("server runtime seedDatabase keeps default admin and sample notes", withFreshDb("seed-server", () => {
  delete process.env.ELECTRON_LOCAL_ACCOUNT_SECRET;

  const db = getDb();
  seedDatabase();

  const users = db.prepare("SELECT username, role FROM users").all() as Array<{ username: string; role: string }>;
  const noteCount = (db.prepare("SELECT COUNT(*) AS c FROM notes").get() as { c: number }).c;
  const tagCount = (db.prepare("SELECT COUNT(*) AS c FROM tags").get() as { c: number }).c;

  assert.deepEqual(users, [{ username: "admin", role: "admin" }]);
  assert.equal(noteCount, 5);
  assert.equal(tagCount, 3);
}));

test("P0-1: desktop runtime blocks empty-database registration privilege escalation", withFreshDb("register-guard", async () => {
  process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = DESKTOP_SECRET;
  const db = getDb();
  seedDatabase();

  // Even when registration toggle is open or closed, an empty desktop DB refuses /register.
  const configRes = await auth.request("/register/config");
  assert.equal(configRes.status, 200);
  const config = await configRes.json() as { allowRegistration: boolean; userCount: number; hasUsers: boolean };
  assert.equal(config.allowRegistration, false);
  assert.equal(config.userCount, 0);
  assert.equal(config.hasUsers, true);

  const attempt = await auth.request("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "attacker", password: "password123" }),
  });
  assert.equal(attempt.status, 403);
  assert.equal((await attempt.json() as any).code, "DESKTOP_BOOTSTRAP_REQUIRED");
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c, 0);

  // Only the trusted Electron host can initialize the managed desktop admin.
  const boot = await auth.request("/desktop/bootstrap-local", {
    method: "POST",
    headers: {
      "X-Nowen-Desktop-Secret": DESKTOP_SECRET,
      "X-Nowen-Desktop-Allow-Create": "1",
    },
  });
  assert.equal(boot.status, 200);
  const bootJson = await boot.json() as any;
  assert.equal(bootJson.user.username, "desktop");
  assert.equal(bootJson.user.role, "admin");

  // Once desktop exists, disabling registration blocks /register; enabling it never grants admin.
  const closeRes = await auth.request("/register/config", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bootJson.token}`,
    },
    body: JSON.stringify({ allowRegistration: false }),
  });
  assert.equal(closeRes.status, 200);
  const closed = await auth.request("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "seconduser", password: "password123" }),
  });
  assert.equal(closed.status, 403);

  const openRes = await auth.request("/register/config", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bootJson.token}`,
    },
    body: JSON.stringify({ allowRegistration: true }),
  });
  assert.equal(openRes.status, 200);
  const normal = await auth.request("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "seconduser", password: "password123" }),
  });
  assert.equal(normal.status, 201);
  assert.equal((await normal.json() as any).user.role, "user");
}));

test("server runtime still permits first-user admin registration on an empty database", withFreshDb("register-server", async () => {
  delete process.env.ELECTRON_LOCAL_ACCOUNT_SECRET;
  const db = getDb();
  db.prepare(`
    INSERT INTO system_settings (key, value, updatedAt)
    VALUES ('auth_allow_registration', 'false', datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = 'false'
  `).run();

  const res = await auth.request("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "firstadmin", password: "password123" }),
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json() as any).user.role, "admin");
}));

test("P0-2: interrupted first boot recovers empty DB idempotently while protecting legacy/orphaned DBs", withFreshDb("interrupted-boot", async () => {
  process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = DESKTOP_SECRET;
  const db = getDb();
  seedDatabase();

  // Simulate DB file already existing on disk after an interrupted first startup (Allow-Create: 0).
  const [r1, r2, r3, r4] = await Promise.all([1, 2, 3, 4].map(() => auth.request("/desktop/bootstrap-local", {
    method: "POST",
    headers: {
      "X-Nowen-Desktop-Secret": DESKTOP_SECRET,
      "X-Nowen-Desktop-Allow-Create": "0",
    },
  })));
  for (const res of [r1, r2, r3, r4]) {
    assert.equal(res.status, 200);
  }
  const payloads = await Promise.all([r1, r2, r3, r4].map((res) => res.json() as Promise<any>));
  const uniqueIds = new Set(payloads.map((p) => p.user.id));
  assert.equal(uniqueIds.size, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c, 1);
  assert.equal(payloads[0].user.username, "desktop");
  assert.equal(payloads[0].user.role, "admin");
}));

test("P0-2 guard: database with orphaned sync profile or existing user is not treated as untouched empty DB", withFreshDb("orphaned-db", async () => {
  process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = DESKTOP_SECRET;
  const db = getDb();
  db.prepare(`
    INSERT INTO sync_profiles (id, name, serverUrl, enabled, createdAt, updatedAt)
    VALUES ('orphan-prof', '@old', 'https://nas.example.com', 0, datetime('now'), datetime('now'))
  `).run();

  const res = await auth.request("/desktop/bootstrap-local", {
    method: "POST",
    headers: {
      "X-Nowen-Desktop-Secret": DESKTOP_SECRET,
      "X-Nowen-Desktop-Allow-Create": "0",
    },
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json() as any).code, "LOCAL_ACCOUNT_NOT_FOUND");
  assert.equal((db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }).c, 0);
}));
