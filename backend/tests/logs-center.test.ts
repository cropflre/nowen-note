import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { getDb } from "../src/db/schema";
import { redactLogDetails, redactLogText } from "../src/lib/log-redaction";
import { initAuditTables, logAudit } from "../src/services/audit";
import {
  _resetErrorLogsTableCacheForTests,
  initErrorLogTables,
  recordErrorLog,
} from "../src/services/error-logs";
import logsRouter from "../src/routes/logs";
import auditRouter from "../src/routes/audit";
import { handleUnhandledRequestError, requestErrorTracing } from "../src/middleware/request-error";
import { requestLogMiddleware } from "../src/middleware/request-logging";
import { AppError } from "../src/lib/app-error";

function seedUsers() {
  const db = getDb();
  initAuditTables();
  initErrorLogTables();

  db.prepare(`
    INSERT OR REPLACE INTO users (id, username, passwordHash, role, isDisabled, tokenVersion, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, 0, 0, datetime('now'), datetime('now'))
  `).run("admin-1", "admin_tester", "hash", "admin");

  db.prepare(`
    INSERT OR REPLACE INTO users (id, username, passwordHash, role, isDisabled, tokenVersion, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, 0, 0, datetime('now'), datetime('now'))
  `).run("user-a", "alice_tester", "hash", "user");

  db.prepare(`
    INSERT OR REPLACE INTO users (id, username, passwordHash, role, isDisabled, tokenVersion, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, 0, 0, datetime('now'), datetime('now'))
  `).run("user-b", "bob_tester", "hash", "user");
}

function createTestApp() {
  const app = new Hono();
  app.onError(handleUnhandledRequestError);
  app.use("*", requestErrorTracing);
  app.use("*", requestLogMiddleware);
  app.route("/api/logs", logsRouter);
  app.route("/api/audit", auditRouter);
  app.get("/api/test/bad", (c) => c.json({ error: "参数无效 token=secret_xyz", code: "BAD_INPUT" }, 400));
  app.get("/api/test/crash", () => {
    throw new Error("DB error password=super_secret_123 /Users/alice/private.db");
  });
  app.get("/api/test/known", () => {
    throw new AppError("STORAGE_FULL", "磁盘空间不足", { status: 507 });
  });
  app.get("/api/sync/local/probe", (c) =>
    c.json({ error: "本机同步设置只在桌面客户端提供", code: "SYNC_LOCAL_DESKTOP_ONLY" }, 404),
  );
  return app;
}

test("log redaction strips tokens, passwords, signed URLs, and protected content", () => {
  const raw =
    "Bearer eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiIxMjMifQ.signature123456 nkn_abcdef1234567890 password=mySecret! https://example.com/a?sig=topsecret&x=1 /Users/alice/docs/note.md";
  const cleaned = redactLogText(raw);
  assert.doesNotMatch(cleaned, /eyJhbGci|signature123456|abcdef1234567890|mySecret|topsecret|\/Users\/alice/);
  assert.match(cleaned, /\[REDACTED\]|\[REDACTED_JWT\]/);

  const details = redactLogDetails({
    noteId: "n1",
    content: "这是不能写入日志的私人笔记正文",
    markdown: "# Secret Body",
    encryptedPayload: "ciphertext-abc",
    currentPassword: "old-password",
    nested: { apiKey: "sk-123456789", safeFlag: true },
  });
  assert.doesNotMatch(details, /私人笔记正文|Secret Body|ciphertext-abc|old-password|sk-123456789/);
  assert.match(details, /"noteId":"n1"/);
  assert.match(details, /"safeFlag":true/);

  const tokenIdDetails = redactLogDetails({
    tokenId: "0024f496-65c8-4bce-97bd-2bb32c0a501a",
    apiToken: "nkn_supersecret1234567890",
    nested: { tokenId: "nkn_accidentally_put_secret_here" },
  });
  assert.match(tokenIdDetails, /"tokenId":"0024f496-65c8-4bce-97bd-2bb32c0a501a"/);
  assert.doesNotMatch(tokenIdDetails, /supersecret1234567890|accidentally_put_secret_here/);

  const hugeDetails = redactLogDetails({
    tokenId: "0024f496-65c8-4bce-97bd-2bb32c0a501a",
    accessToken: "tok-secret-123",
    password: "top-secret-password",
    notebookResources: Array.from({ length: 30 }, (_, index) => ({
      notebookId: `nb-${index}-${"x".repeat(60)}`,
      permission: "write",
      includeDescendants: false,
    })),
  }, 400);
  assert.ok(hugeDetails.length <= 400);
  assert.doesNotMatch(hugeDetails, /tok-secret-123|top-secret-password/);
  const parsedHuge = JSON.parse(hugeDetails) as { _truncated?: boolean; preview?: string };
  assert.equal(parsedHuge._truncated, true);
  assert.equal(typeof parsedHuge.preview, "string");

  // Preserves JSON syntax error text while still redacting actual token secrets
  assert.equal(
    redactLogText("SyntaxError: Unexpected token: < in JSON at position 0"),
    "SyntaxError: Unexpected token: < in JSON at position 0",
  );

  // Preserves nested Error.code, cause chain, and redacted stack frames
  const rootCause = Object.assign(new Error("connect ECONNREFUSED password=leakme"), { code: "ECONNREFUSED" });
  const wrappedErr = Object.assign(new Error("upstream failed", { cause: rootCause }), { code: "SQLITE_BUSY" });
  const errDetails = redactLogDetails({ err: wrappedErr });
  assert.match(errDetails, /"code":"SQLITE_BUSY"/);
  assert.match(errDetails, /"code":"ECONNREFUSED"/);
  assert.match(errDetails, /"stack":/);
  assert.doesNotMatch(errDetails, /leakme/);
});

test("logs API enforces strict permission isolation and rejection cases", async () => {
  _resetErrorLogsTableCacheForTests();
  seedUsers();
  const db = getDb();
  db.prepare("DELETE FROM error_logs").run();
  db.prepare("DELETE FROM audit_logs").run();

  logAudit("user-a", "auth", "login_success", { method: "password", password: "leaked" });
  logAudit("user-b", "note", "create", { noteId: "b-note", content: "bob secret body" });
  recordErrorLog({ userId: "user-a", level: "error", source: "http", route: "/api/notes", httpStatus: 500, message: "Alice failure" });
  recordErrorLog({ userId: "user-b", level: "error", source: "http", route: "/api/notes", httpStatus: 500, message: "Bob failure" });
  recordErrorLog({ userId: "", level: "warn", source: "server_console", module: "sync", message: "[sync] background retry" });

  const app = createTestApp();

  // Regular user A sees only own operation logs, with redacted details
  const userAOpsRes = await app.request("/api/logs/operations", { headers: { "X-User-Id": "user-a" } });
  assert.equal(userAOpsRes.status, 200);
  const userAOps = await userAOpsRes.json() as { logs: Array<{ userId: string; details: string }>; total: number; canViewAll: boolean };
  assert.equal(userAOps.total, 1);
  assert.equal(userAOps.canViewAll, false);
  assert.equal(userAOps.logs[0].userId, "user-a");
  assert.doesNotMatch(userAOps.logs[0].details, /leaked/);

  // Regular user A sees only own error logs (no user-b, no server_console)
  const userAErrRes = await app.request("/api/logs/errors", { headers: { "X-User-Id": "user-a" } });
  assert.equal(userAErrRes.status, 200);
  const userAErr = await userAErrRes.json() as { logs: Array<{ userId: string; message: string; source: string }>; total: number };
  assert.equal(userAErr.total, 1);
  assert.equal(userAErr.logs[0].message, "Alice failure");
  assert.ok(userAErr.logs.every((row) => row.userId === "user-a" && row.source !== "server_console"));

  // Admin can view all errors and system-only errors (including server_console)
  const adminAllErrRes = await app.request("/api/logs/errors?scope=all", { headers: { "X-User-Id": "admin-1" } });
  assert.equal(adminAllErrRes.status, 200);
  const adminAllErr = await adminAllErrRes.json() as { total: number; canViewAll: boolean };
  assert.equal(adminAllErr.canViewAll, true);
  assert.equal(adminAllErr.total, 3);

  const adminSysErrRes = await app.request("/api/logs/errors?scope=system", { headers: { "X-User-Id": "admin-1" } });
  assert.equal(adminSysErrRes.status, 200);
  const adminSysErr = await adminSysErrRes.json() as { logs: Array<{ source: string }>; total: number };
  assert.equal(adminSysErr.total, 1);
  assert.equal(adminSysErr.logs[0].source, "server_console");

  // Unauthenticated requests -> 401
  assert.equal((await app.request("/api/logs/errors")).status, 401);
  assert.equal((await app.request("/api/logs/operations")).status, 401);

  // Regular user A rejected on elevated operation/error/stats/export/cleanup requests
  assert.equal((await app.request("/api/logs/operations?scope=all", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal((await app.request("/api/logs/operations?userId=user-b", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal((await app.request("/api/logs/errors?scope=all", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal((await app.request("/api/logs/errors?scope=system", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal((await app.request("/api/logs/errors?source=server_console", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal((await app.request("/api/logs/stats?scope=all", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal((await app.request("/api/logs/export?scope=all", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal(
    (await app.request("/api/logs/cleanup", {
      method: "POST",
      headers: { "X-User-Id": "user-a", "Content-Type": "application/json" },
      body: JSON.stringify({ target: "all", retentionDays: 0 }),
    })).status,
    403,
  );

  // Legacy /api/audit routes also enforce permission isolation
  assert.equal((await app.request("/api/audit?userId=user-b", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal((await app.request("/api/audit/stats?scope=all", { headers: { "X-User-Id": "user-a" } })).status, 403);
  assert.equal(
    (await app.request("/api/audit/cleanup", {
      method: "POST",
      headers: { "X-User-Id": "user-a", "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: 0 }),
    })).status,
    403,
  );

  // Admin can clean up all error logs and the cleanup itself is audited
  const cleanupRes = await app.request("/api/logs/cleanup", {
    method: "POST",
    headers: { "X-User-Id": "admin-1", "Content-Type": "application/json" },
    body: JSON.stringify({ target: "errors", retentionDays: 0 }),
  });
  assert.equal(cleanupRes.status, 200);
  const cleanupBody = await cleanupRes.json() as { deletedErrors: number };
  assert.ok(cleanupBody.deletedErrors >= 3);

  // Cleanup action itself is recorded in audit_logs
  const adminOpsRes = await app.request("/api/logs/operations?scope=all&search=logs_cleanup", {
    headers: { "X-User-Id": "admin-1" },
  });
  assert.equal(adminOpsRes.status, 200);
  const adminOps = await adminOpsRes.json() as { total: number };
  assert.equal(adminOps.total, 1);
});

test("HTTP errors, unhandled exceptions, and client error reports are persisted once with redaction", async () => {
  _resetErrorLogsTableCacheForTests();
  seedUsers();
  const db = getDb();
  db.prepare("DELETE FROM error_logs").run();

  const app = createTestApp();

  const badRes = await app.request("/api/test/bad", {
    headers: { "X-User-Id": "user-a", "X-Request-Id": "req_bad_12345678" },
  });
  assert.equal(badRes.status, 400);

  const crashRes = await app.request("/api/test/crash", {
    headers: { "X-User-Id": "user-a", "X-Request-Id": "req_crash_123456" },
  });
  assert.equal(crashRes.status, 500);

  const knownRes = await app.request("/api/test/known", {
    headers: { "X-User-Id": "user-a", "X-Request-Id": "req_known_123456" },
  });
  assert.equal(knownRes.status, 507);

  const reportRes = await app.request("/api/logs/client-error", {
    method: "POST",
    headers: { "X-User-Id": "user-a", "Content-Type": "application/json" },
    body: JSON.stringify({
      level: "error",
      module: "editor",
      message: "TypeError: Cannot read token=secret_client_tok",
      details: { apiKey: "sk-secret", view: "editor" },
    }),
  });
  assert.equal(reportRes.status, 201);

  const listRes = await app.request("/api/logs/errors", { headers: { "X-User-Id": "user-a" } });
  assert.equal(listRes.status, 200);
  const body = await listRes.json() as {
    total: number;
    logs: Array<{ requestId: string; httpStatus: number; message: string; details: string; source: string }>;
  };
  assert.equal(body.total, 4);

  const byReq = new Map(body.logs.map((row) => [row.requestId, row]));
  assert.equal(byReq.get("req_bad_12345678")?.httpStatus, 400);
  assert.doesNotMatch(byReq.get("req_bad_12345678")?.message || "", /secret_xyz/);

  assert.equal(byReq.get("req_crash_123456")?.httpStatus, 500);
  assert.doesNotMatch(byReq.get("req_crash_123456")?.message || "", /super_secret_123|\/Users\/alice/);

  assert.equal(byReq.get("req_known_123456")?.httpStatus, 507);

  const clientEntry = body.logs.find((row) => row.source === "client");
  assert.ok(clientEntry);
  assert.doesNotMatch(clientEntry.message, /secret_client_tok/);
  assert.doesNotMatch(clientEntry.details, /sk-secret/);

  // Expected desktop-only local sync probe should not pollute error_logs
  const probeRes = await app.request("/api/sync/local/probe", {
    headers: { "X-User-Id": "user-a", "X-Request-Id": "req_probe_123456" },
  });
  assert.equal(probeRes.status, 404);

  const afterProbeRes = await app.request("/api/logs/errors", { headers: { "X-User-Id": "user-a" } });
  const afterProbeBody = await afterProbeRes.json() as { total: number };
  assert.equal(afterProbeBody.total, 4);
});

test("logs stats honors caller local todaySince boundary and reports todaySevereCount", async () => {
  _resetErrorLogsTableCacheForTests();
  seedUsers();
  const db = getDb();
  db.prepare("DELETE FROM error_logs").run();
  db.prepare("DELETE FROM audit_logs").run();

  const now = Date.now();
  const threeHoursAgo = new Date(now - 3 * 3_600_000).toISOString();
  const tenHoursAgo = new Date(now - 10 * 3_600_000).toISOString();
  const sixHoursAgo = new Date(now - 6 * 3_600_000).toISOString();

  // Insert one warn 3h ago, one error 3h ago, and one error 10h ago
  db.prepare(`
    INSERT INTO error_logs (id, userId, level, source, module, requestId, method, route, httpStatus, errorCode, message, details, createdAt)
    VALUES (?, 'user-a', ?, 'http', 'http', '', 'GET', '/api/test', ?, '', ?, '', ?)
  `).run("e-warn-recent", "warn", 404, "Recent warn", threeHoursAgo);
  db.prepare(`
    INSERT INTO error_logs (id, userId, level, source, module, requestId, method, route, httpStatus, errorCode, message, details, createdAt)
    VALUES (?, 'user-a', ?, 'http', 'http', '', 'POST', '/api/test', ?, '', ?, '', ?)
  `).run("e-err-recent", "error", 500, "Recent error", threeHoursAgo);
  db.prepare(`
    INSERT INTO error_logs (id, userId, level, source, module, requestId, method, route, httpStatus, errorCode, message, details, createdAt)
    VALUES (?, 'user-a', ?, 'http', 'http', '', 'POST', '/api/test', ?, '', ?, '', ?)
  `).run("e-err-older", "error", 500, "Older error", tenHoursAgo);

  db.prepare(`
    INSERT INTO audit_logs (id, userId, category, action, level, targetType, targetId, details, ip, userAgent, createdAt)
    VALUES (?, 'user-a', 'note', 'update', 'info', 'note', 'n1', '', '', '', ?)
  `).run("a-recent", threeHoursAgo.replace("T", " ").slice(0, 19));
  db.prepare(`
    INSERT INTO audit_logs (id, userId, category, action, level, targetType, targetId, details, ip, userAgent, createdAt)
    VALUES (?, 'user-a', 'note', 'update', 'info', 'note', 'n1', '', '', '', ?)
  `).run("a-older", tenHoursAgo.replace("T", " ").slice(0, 19));

  const app = createTestApp();
  const res = await app.request(`/api/logs/stats?todaySince=${encodeURIComponent(sixHoursAgo)}`, {
    headers: { "X-User-Id": "user-a" },
  });
  assert.equal(res.status, 200);
  const stats = await res.json() as {
    errors: { total: number; todayCount: number; todaySevereCount: number };
    operations: { total: number; todayCount: number };
  };

  assert.equal(stats.errors.total, 3);
  assert.equal(stats.errors.todayCount, 2);
  assert.equal(stats.errors.todaySevereCount, 1);
  assert.equal(stats.operations.total, 2);
  assert.equal(stats.operations.todayCount, 1);
});

test("repeated identical errors merge by fingerprint, capture client tag, and export observability only to admins", async () => {
  _resetErrorLogsTableCacheForTests();
  seedUsers();
  const db = getDb();
  db.prepare("DELETE FROM error_logs").run();
  db.prepare("DELETE FROM audit_logs").run();

  const app = createTestApp();

  // Hit the same failing endpoint 3 times with X-Nowen-Client
  for (let i = 1; i <= 3; i += 1) {
    const res = await app.request("/api/test/bad", {
      headers: {
        "X-User-Id": "user-a",
        "X-Request-Id": `req_burst_0000${i}`,
        "X-Nowen-Client": "desktop/1.7.0",
      },
    });
    assert.equal(res.status, 400);
  }

  const listRes = await app.request("/api/logs/errors", { headers: { "X-User-Id": "user-a" } });
  assert.equal(listRes.status, 200);
  const body = await listRes.json() as {
    total: number;
    logs: Array<{ occurrenceCount: number; requestId: string; fingerprint: string; details: string }>;
  };
  assert.equal(body.total, 1);
  assert.equal(body.logs[0].occurrenceCount, 3);
  assert.equal(body.logs[0].requestId, "req_burst_00003");
  assert.ok(body.logs[0].fingerprint.length === 16);
  assert.match(body.logs[0].details, /"client":"desktop\/1\.7\.0"/);

  // Regular user export omits process runtime observability
  const userExportRes = await app.request("/api/logs/export", { headers: { "X-User-Id": "user-a" } });
  assert.equal(userExportRes.status, 200);
  const userExport = await userExportRes.json() as Record<string, unknown>;
  assert.equal(userExport.runtimeObservability, undefined);
  assert.equal(userExport.nodeVersion, undefined);

  // Admin export includes bounded process runtime observability
  const adminExportRes = await app.request("/api/logs/export?scope=all", { headers: { "X-User-Id": "admin-1" } });
  assert.equal(adminExportRes.status, 200);
  const adminExport = await adminExportRes.json() as {
    serverVersion: string;
    runtimeObservability?: { memory?: { rssMB?: number }; slowRequests?: { recent?: unknown[] } };
  };
  assert.equal(typeof adminExport.serverVersion, "string");
  assert.ok(typeof adminExport.runtimeObservability?.memory?.rssMB === "number");
  assert.ok(Array.isArray(adminExport.runtimeObservability?.slowRequests?.recent));
});
