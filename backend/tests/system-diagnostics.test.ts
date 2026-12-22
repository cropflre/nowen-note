import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { getDb, getDbPath } from "../src/db/schema";
import diagnosticsRouter from "../src/routes/system-diagnostics";
import { checkDatabase } from "../src/services/database-check";

const SECRET = "MARKER-7f3a-secret";

function app() {
  const db = getDb();
  for (const [id, role] of [["diag-admin", "admin"], ["diag-user", "user"]]) {
    db.prepare(`INSERT OR REPLACE INTO users (id, username, passwordHash, role, isDisabled, tokenVersion, createdAt, updatedAt)
      VALUES (?, ?, 'hash', ?, 0, 0, datetime('now'), datetime('now'))`).run(id, `${id}-${SECRET}`, role);
  }
  const root = new Hono();
  root.route("/api/diagnostics", diagnosticsRouter);
  return root;
}

const as = (userId?: string, method = "GET") => ({ method, headers: userId ? { "X-User-Id": userId } : {} as Record<string, string> });

test("non-admin and anonymous callers are rejected with 403", async () => {
  const root = app();
  for (const user of ["diag-user", undefined]) {
    for (const [route, method] of [["server", "GET"], ["database-check", "POST"]]) {
      const response = await root.request(`/api/diagnostics/${route}`, as(user, method));
      assert.equal(response.status, 403, `${user} ${route}`);
      assert.equal((await response.json() as { code: string }).code, "FORBIDDEN");
    }
  }
});

test("admin gets numbers, times and enums only", async () => {
  const response = await app().request("/api/diagnostics/server", as("diag-admin"));
  assert.equal(response.status, 200);
  const text = await response.text();
  const body = JSON.parse(text);
  assert.ok(body.dataDir.freeBytes > 0);
  assert.equal(body.attachmentStorage.ok, true);
  assert.ok(["never", "ok", "failed"].includes(body.backup.lastResult));
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes(JSON.stringify(path.dirname(getDbPath())).slice(1, -1)));
});

test("database check runs on demand and is rate limited", async () => {
  const root = app();
  const [first, concurrent] = await Promise.all([
    root.request("/api/diagnostics/database-check", as("diag-admin", "POST")),
    root.request("/api/diagnostics/database-check", as("diag-admin", "POST")),
  ]);
  assert.equal(first.status, 200);
  assert.equal((await first.json() as { result: string }).result, "ok");
  assert.equal(concurrent.status, 429);
  const again = await root.request("/api/diagnostics/database-check", as("diag-admin", "POST"));
  assert.equal(again.status, 429);
  assert.ok(Number(again.headers.get("Retry-After")) > 0);
});

test("a damaged file is reported as corrupt without touching it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-dbcheck-"));
  const file = path.join(dir, "broken.db");
  const content = Buffer.alloc(8192, 0x41);
  fs.writeFileSync(file, content);
  assert.equal(await checkDatabase(file), "corrupt");
  assert.deepEqual(fs.readFileSync(file), content);
  assert.equal(await checkDatabase(path.join(dir, "missing.db")), "failed");
  fs.rmSync(dir, { recursive: true, force: true });
});
