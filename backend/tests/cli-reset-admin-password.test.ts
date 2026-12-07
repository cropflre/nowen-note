import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import bcrypt from "bcryptjs";
import Database from "better-sqlite3";
import { v4 as uuid } from "uuid";
import {
  generateTemporaryPassword,
  parseResetAdminPasswordArgs,
  resetAdminPasswordInDatabase,
  runResetAdminPasswordCli,
} from "../src/cli/reset-admin-password";
import { CURRENT_SCHEMA_VERSION } from "../src/db/migrations";
import { getDb, getDbPath } from "../src/db/schema";
import { DatabaseUpgradeRequiredError } from "../src/db/schema-compatibility";
import auth from "../src/routes/auth";
import { initAuditTables } from "../src/services/audit";

function createTestUser(opts: {
  username: string;
  password: string;
  role: "admin" | "user";
  isDisabled?: number;
  twoFactorSecret?: string | null;
}) {
  const id = uuid();
  getDb()
    .prepare(
      `INSERT INTO users (
         id, username, passwordHash, role, isDisabled, tokenVersion, mustChangePassword,
         twoFactorSecret, twoFactorEnabledAt, twoFactorBackupCodes, createdAt, updatedAt
       )
       VALUES (?, ?, ?, ?, ?, 2, 0, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(
      id,
      opts.username,
      bcrypt.hashSync(opts.password, 10),
      opts.role,
      opts.isDisabled ?? 0,
      opts.twoFactorSecret ?? null,
      opts.twoFactorSecret ? "2026-01-01T00:00:00.000Z" : null,
      opts.twoFactorSecret ? JSON.stringify(["CODE-1"]) : null,
    );
  return id;
}

function createTempCopyOfInitializedDb(): { dir: string; dbPath: string } {
  // 确保主测试库已完成初始化与迁移
  const baseDb = getDb();
  baseDb.pragma("wal_checkpoint(TRUNCATE)");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-reset-admin-cli-"));
  const dbPath = path.join(dir, "nowen-note.db");
  fs.copyFileSync(getDbPath(), dbPath);
  return { dir, dbPath };
}

function makeIo(stdinText = "", env: NodeJS.ProcessEnv = process.env) {
  const stdin = new PassThrough();
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (chunk) => stdoutChunks.push(chunk.toString("utf8")));
  stderr.on("data", (chunk) => stderrChunks.push(chunk.toString("utf8")));
  if (stdinText) {
    stdin.end(stdinText);
  } else {
    stdin.end();
  }
  return {
    io: { stdin, stdout, stderr, env },
    getStdout: () => stdoutChunks.join(""),
    getStderr: () => stderrChunks.join(""),
  };
}

test("rejects plaintext password flags in CLI arguments to prevent history/process leaks", () => {
  for (const args of [
    ["--password", "secret123"],
    ["--password=secret123"],
    ["-p", "secret123"],
    ["--new-password", "secret123"],
    ["--pass=secret123"],
  ]) {
    assert.throws(
      () => parseResetAdminPasswordArgs(args),
      /安全拒绝：不支持通过命令行参数/,
    );
  }
  assert.throws(
    () => parseResetAdminPasswordArgs(["--generate", "--no-force-change"]),
    /必须保留下次登录强制改密/,
  );
  assert.throws(
    () => parseResetAdminPasswordArgs(["--generate", "--password-stdin"]),
    /不能同时使用/,
  );
});

test("generateTemporaryPassword produces 16-char mixed unambiguous random passwords", () => {
  const first = generateTemporaryPassword(16);
  const second = generateTemporaryPassword(16);
  assert.equal(first.length, 16);
  assert.equal(second.length, 16);
  assert.notEqual(first, second);
  assert.match(first, /[A-Z]/);
  assert.match(first, /[a-z]/);
  assert.match(first, /[2-9]/);
  assert.doesNotMatch(first, /[0O1lI]/);
});

test("CLI --generate resets admin password, unlocks account, revokes sessions, logs sanitized audit, and works with /login", async () => {
  const db = getDb();
  initAuditTables();
  // 清掉其他管理员以便验证单管理员自动识别，或只留一个测试管理员
  db.prepare("DELETE FROM users WHERE role = 'admin'").run();
  const adminId = createTestUser({
    username: "cli_only_admin",
    password: "OldPassword#123",
    role: "admin",
    twoFactorSecret: "JBSWY3DPEHPK3PXP",
  });
  const memberId = createTestUser({
    username: "cli_member_untouched",
    password: "MemberPass#123",
    role: "user",
  });
  const memberBefore = db
    .prepare("SELECT passwordHash, tokenVersion FROM users WHERE id = ?")
    .get(memberId) as { passwordHash: string; tokenVersion: number };

  db.prepare(
    "UPDATE users SET failedLoginAttempts = 6, lastFailedLoginAt = datetime('now'), lockedUntil = ? WHERE id = ?",
  ).run(new Date(Date.now() + 600_000).toISOString(), adminId);

  const sessionId = uuid();
  db.prepare(
    `INSERT INTO user_sessions (id, userId, ip, userAgent, deviceLabel, expiresAt)
     VALUES (?, ?, '127.0.0.1', 'test', 'device', datetime('now', '+7 days'))`,
  ).run(sessionId, adminId);

  const { io, getStdout, getStderr } = makeIo();
  const exitCode = await runResetAdminPasswordCli(["--db", getDbPath(), "--generate"], io);
  assert.equal(exitCode, 0, getStderr());

  const stdout = getStdout();
  const match = stdout.match(/一次性临时密码：([A-Za-z0-9]+)/);
  assert.ok(match, `expected generated password in stdout, got: ${stdout}`);
  const tempPassword = match[1];
  assert.equal(tempPassword.length, 16);

  const adminAfter = db
    .prepare(
      `SELECT passwordHash, tokenVersion, mustChangePassword, failedLoginAttempts,
              lastFailedLoginAt, lockedUntil, twoFactorSecret
       FROM users WHERE id = ?`,
    )
    .get(adminId) as {
      passwordHash: string;
      tokenVersion: number;
      mustChangePassword: number;
      failedLoginAttempts: number;
      lastFailedLoginAt: string | null;
      lockedUntil: string | null;
      twoFactorSecret: string | null;
    };

  assert.equal(bcrypt.compareSync(tempPassword, adminAfter.passwordHash), true);
  assert.equal(bcrypt.compareSync("OldPassword#123", adminAfter.passwordHash), false);
  assert.equal(adminAfter.tokenVersion, 3);
  assert.equal(adminAfter.mustChangePassword, 1);
  assert.equal(adminAfter.failedLoginAttempts, 0);
  assert.equal(adminAfter.lastFailedLoginAt, null);
  assert.equal(adminAfter.lockedUntil, null);
  // 未传 --reset-2fa 时不得清除 2FA
  assert.equal(adminAfter.twoFactorSecret, "JBSWY3DPEHPK3PXP");

  // 会话已撤销
  const sessionAfter = db
    .prepare("SELECT revokedAt FROM user_sessions WHERE id = ?")
    .get(sessionId) as { revokedAt: string | null };
  assert.ok(sessionAfter.revokedAt, "active session should be revoked");

  // 其他普通用户未受影响
  const memberAfter = db
    .prepare("SELECT passwordHash, tokenVersion FROM users WHERE id = ?")
    .get(memberId) as { passwordHash: string; tokenVersion: number };
  assert.deepEqual(memberAfter, memberBefore);

  // 审计日志已记录且严禁包含明文密码或哈希
  const auditRow = db
    .prepare("SELECT action, level, details FROM audit_logs WHERE targetId = ? AND action = 'cli_admin_password_reset' ORDER BY createdAt DESC LIMIT 1")
    .get(adminId) as { action: string; level: string; details: string } | undefined;
  assert.ok(auditRow);
  assert.equal(auditRow.level, "warn");
  assert.equal(auditRow.details.includes(tempPassword), false);
  assert.equal(auditRow.details.includes(adminAfter.passwordHash), false);

  // 新密码能立即通过 /api/auth/login 校验（因开启 2FA，应返回 requires2FA: true 而非 401/423）
  const loginRes = await auth.request("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "cli_only_admin", password: tempPassword }),
  });
  assert.equal(loginRes.status, 200, await loginRes.clone().text());
  const loginJson = (await loginRes.json()) as { requires2FA?: boolean };
  assert.equal(loginJson.requires2FA, true);
});

test("DCC-006: refuses non-admin targets, ambiguous multiple admins, disabled admins without --enable, and managed desktop account without writing", async () => {
  const db = getDb();
  const adminA = createTestUser({ username: "multi_admin_a", password: "AdminPassA#1", role: "admin" });
  const adminB = createTestUser({ username: "multi_admin_b", password: "AdminPassB#1", role: "admin", isDisabled: 1 });
  const regularUser = createTestUser({ username: "regular_only_user", password: "RegularPass#1", role: "user" });
  const desktopAdmin = createTestUser({ username: "desktop", password: "DesktopPass#1", role: "admin" });

  // 1. 普通用户必须被拒绝且数据不变
  const regularBefore = db.prepare("SELECT passwordHash, tokenVersion FROM users WHERE id = ?").get(regularUser);
  await assert.rejects(
    () =>
      resetAdminPasswordInDatabase({
        dbPath: getDbPath(),
        username: "regular_only_user",
        newPassword: "NewAdminPass#999",
      }),
    /不是管理员/,
  );
  assert.deepEqual(
    db.prepare("SELECT passwordHash, tokenVersion FROM users WHERE id = ?").get(regularUser),
    regularBefore,
  );

  // 2. 多管理员未指定 --username 时必须拒绝并列出用户名
  await assert.rejects(
    () =>
      resetAdminPasswordInDatabase({
        dbPath: getDbPath(),
        newPassword: "NewAdminPass#999",
      }),
    /检测到多个管理员账号.*multi_admin_a.*multi_admin_b/,
  );

  // 3. 禁用管理员未传 --enable 时拒绝，传 --enable 时允许启用并改密
  const disabledBefore = db.prepare("SELECT passwordHash, isDisabled FROM users WHERE id = ?").get(adminB);
  await assert.rejects(
    () =>
      resetAdminPasswordInDatabase({
        dbPath: getDbPath(),
        username: "multi_admin_b",
        newPassword: "NewAdminPass#999",
      }),
    /处于禁用状态/,
  );
  assert.deepEqual(
    db.prepare("SELECT passwordHash, isDisabled FROM users WHERE id = ?").get(adminB),
    disabledBefore,
  );

  const reenabledResult = await resetAdminPasswordInDatabase({
    dbPath: getDbPath(),
    username: "multi_admin_b",
    newPassword: "ReenabledPass#999",
    enable: true,
    forceChangePassword: false,
  });
  assert.equal(reenabledResult.reenabled, true);
  assert.equal(reenabledResult.mustChangePassword, false);
  const adminBAfter = db
    .prepare("SELECT passwordHash, isDisabled, mustChangePassword FROM users WHERE id = ?")
    .get(adminB) as { passwordHash: string; isDisabled: number; mustChangePassword: number };
  assert.equal(adminBAfter.isDisabled, 0);
  assert.equal(adminBAfter.mustChangePassword, 0);
  assert.equal(bcrypt.compareSync("ReenabledPass#999", adminBAfter.passwordHash), true);

  // 4. 桌面托管账号存在 ELECTRON_LOCAL_ACCOUNT_SECRET 时拒绝
  const desktopBefore = db.prepare("SELECT passwordHash FROM users WHERE id = ?").get(desktopAdmin);
  await assert.rejects(
    () =>
      resetAdminPasswordInDatabase({
        dbPath: getDbPath(),
        username: "desktop",
        newPassword: "NewDesktopPass#1",
        env: { ...process.env, ELECTRON_LOCAL_ACCOUNT_SECRET: "managed-secret-value" },
      }),
    /桌面本地托管账号/,
  );
  assert.deepEqual(db.prepare("SELECT passwordHash FROM users WHERE id = ?").get(desktopAdmin), desktopBefore);

  // 5. 指定 --username + --password-stdin + --reset-2fa 仅改目标管理员并清除其 2FA
  db.prepare("UPDATE users SET twoFactorSecret = 'SECRET2FA', twoFactorBackupCodes = '[\"A\"]' WHERE id = ?").run(adminA);
  const { io, getStderr } = makeIo("StdinNewPass#2026\n");
  const code = await runResetAdminPasswordCli(
    ["--db", getDbPath(), "--username", "multi_admin_a", "--password-stdin", "--reset-2fa"],
    io,
  );
  assert.equal(code, 0, getStderr());
  const adminAAfter = db
    .prepare("SELECT passwordHash, twoFactorSecret, twoFactorBackupCodes FROM users WHERE id = ?")
    .get(adminA) as { passwordHash: string; twoFactorSecret: string | null; twoFactorBackupCodes: string | null };
  assert.equal(bcrypt.compareSync("StdinNewPass#2026", adminAAfter.passwordHash), true);
  assert.equal(adminAAfter.twoFactorSecret, null);
  assert.equal(adminAAfter.twoFactorBackupCodes, null);
});

test("refuses missing database file without creating an empty database", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-reset-missing-"));
  const missingDb = path.join(dir, "does-not-exist.db");
  try {
    await assert.rejects(
      () =>
        resetAdminPasswordInDatabase({
          dbPath: missingDb,
          newPassword: "ValidPassword#123",
        }),
      /数据库文件不存在/,
    );
    assert.equal(fs.existsSync(missingDb), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DCC-013: reset-admin-password refuses a database with a newer schema version without writes", async () => {
  const { dir, dbPath } = createTempCopyOfInitializedDb();
  try {
    const tempDb = new Database(dbPath);
    tempDb.prepare("INSERT OR IGNORE INTO schema_migrations (version, name) VALUES (?, ?)").run(
      CURRENT_SCHEMA_VERSION + 10,
      "future_schema_version",
    );
    const beforeUsers = tempDb.prepare("SELECT id, passwordHash, tokenVersion FROM users ORDER BY id").all();
    tempDb.close();

    await assert.rejects(
      () =>
        resetAdminPasswordInDatabase({
          dbPath,
          newPassword: "ShouldNotWrite#123",
        }),
      (err) => err instanceof DatabaseUpgradeRequiredError,
    );

    const verifyDb = new Database(dbPath, { readonly: true });
    const afterUsers = verifyDb.prepare("SELECT id, passwordHash, tokenVersion FROM users ORDER BY id").all();
    verifyDb.close();
    assert.deepEqual(afterUsers, beforeUsers);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
