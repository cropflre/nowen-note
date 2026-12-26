/**
 * 共享 API 错误语义与热路径契约一致性回归（E07）。
 *
 * 验证：
 * - AppError / toPublicApiError 对 400/401/403/404/409/413/429/500 的状态码、retryable 与脱敏语义一致；
 * - 意外异常绝不泄露 SQL、路径、堆栈或凭据；
 * - 笔记保存热路径对缺失 version 返回 400 VERSION_REQUIRED、对版本冲突返回 409 VERSION_CONFLICT、
 *   对无权访问返回 403 FORBIDDEN（绝不静默吞错或映射为 200）。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { AppError, safeErrorLog, toPublicApiError } from "../src/lib/app-error.js";

test("AppError and toPublicApiError enforce consistent HTTP status, retryable flags, and redaction", () => {
  const cases: Array<[number, string, boolean]> = [
    [400, "VERSION_REQUIRED", false],
    [401, "AUTH_REQUIRED", false],
    [403, "FORBIDDEN", false],
    [404, "NOT_FOUND", false],
    [409, "VERSION_CONFLICT", false],
    [413, "PAYLOAD_TOO_LARGE", false],
    [429, "RATE_LIMITED", true],
    [500, "STORAGE_UNAVAILABLE", true],
    [503, "SERVICE_UNAVAILABLE", true],
  ];

  for (const [status, code, expectedRetryable] of cases) {
    const err = new AppError(code, `err:${code}`, { status });
    const out = toPublicApiError(err, "req-test-1");
    assert.equal(out.status, status);
    assert.equal(out.payload.code, code);
    assert.equal(out.payload.retryable, expectedRetryable);
    assert.equal(out.payload.requestId, "req-test-1");
  }

  // Raw internal exceptions must never leak SQL, paths, or secrets
  const leaked = new Error("SQLITE_ERROR: SELECT * FROM users WHERE passwordHash='secret' at /var/data/nowen.db");
  const publicOut = toPublicApiError(leaked, "req-leak-1");
  assert.equal(publicOut.status, 500);
  assert.equal(publicOut.payload.code, "SYSTEM_INTERNAL_ERROR");
  assert.equal(publicOut.payload.retryable, true);
  assert.equal(JSON.stringify(publicOut.payload).includes("SQLITE_ERROR"), false);
  assert.equal(JSON.stringify(publicOut.payload).includes("secret"), false);
  assert.equal(JSON.stringify(publicOut.payload).includes("/var/data"), false);

  const logLine = safeErrorLog(leaked, "req-leak-1", 500, "SYSTEM_INTERNAL_ERROR");
  assert.equal(logLine.includes("secret"), false);
  assert.equal(logLine.includes("SQLITE_ERROR"), false);
});

test("notes PUT hot-path preserves 400 VERSION_REQUIRED, 409 VERSION_CONFLICT, and 403 FORBIDDEN", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const [{ getDb }, { default: notesRoutes }] = await Promise.all([
    import("../src/db/schema.js"),
    import("../src/routes/notes.js"),
  ]);

  const db = getDb();
  const ownerId = "contract-owner-e07";
  const otherId = "contract-other-e07";
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(ownerId, ownerId, "h");
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(otherId, otherId, "h");
  db.prepare("INSERT OR IGNORE INTO notebooks (id, userId, name) VALUES (?, ?, ?)").run("nb-e07", ownerId, "NB");
  db.prepare(`
    INSERT OR REPLACE INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version)
    VALUES (?, ?, ?, ?, ?, ?, 'markdown', 2)
  `).run("note-e07", ownerId, "nb-e07", "Title", "Hello", "Hello");

  const app = new Hono();
  app.route("/api/notes", notesRoutes);

  // 1. Missing version -> 400 VERSION_REQUIRED
  const res400 = await app.request("http://localhost/api/notes/note-e07", {
    method: "PUT",
    headers: { "content-type": "application/json", "X-User-Id": ownerId },
    body: JSON.stringify({ title: "Updated", content: "Updated body" }),
  });
  assert.equal(res400.status, 400);
  const body400 = await res400.json() as { code?: string };
  assert.equal(body400.code, "VERSION_REQUIRED");

  // 2. Stale version -> 409 VERSION_CONFLICT
  const res409 = await app.request("http://localhost/api/notes/note-e07", {
    method: "PUT",
    headers: { "content-type": "application/json", "X-User-Id": ownerId },
    body: JSON.stringify({ title: "Updated", content: "Updated body", version: 1 }),
  });
  assert.equal(res409.status, 409);
  const body409 = await res409.json() as { code?: string; currentVersion?: number };
  assert.equal(body409.code, "VERSION_CONFLICT");
  assert.equal(body409.currentVersion, 2);

  // 3. Unauthorized user -> 403 FORBIDDEN
  const res403 = await app.request("http://localhost/api/notes/note-e07", {
    method: "PUT",
    headers: { "content-type": "application/json", "X-User-Id": otherId },
    body: JSON.stringify({ title: "Hijack", content: "Hijack", version: 2 }),
  });
  assert.equal(res403.status, 403);
  const body403 = await res403.json() as { code?: string };
  assert.equal(body403.code, "FORBIDDEN");
});
