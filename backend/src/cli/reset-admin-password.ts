#!/usr/bin/env node
/**
 * 官方本地管理员密码重置工具（仅在宿主机 / 容器本地执行，不依赖外部 AI）。
 *
 * 安全设计：
 * - 禁止通过命令行参数传入明文密码（防止暴露在 ps / /proc / shell history）；
 * - 交互模式无回显输入两次新密码，或使用 --generate 生成一次性强随机临时密码；
 * - 写入 bcryptjs(10) 哈希，默认设置 mustChangePassword = 1，递增 tokenVersion，
 *   撤销 user_sessions 活跃会话，清除登录失败计数与锁定状态；
 * - 写入前执行 assertSchemaCompatibility（不向高版本数据库写入），不运行任何迁移或清库；
 * - 审计日志和终端错误输出绝不记录明文密码或哈希。
 *
 * 常见用法：
 *   Docker 容器内交互式设置密码：
 *     docker exec -it nowen-note node backend/dist/cli/reset-admin-password.js
 *   Docker 容器内生成一次性随机临时密码（适合不方便隐藏输入的 Web 终端）：
 *     docker exec -it nowen-note node backend/dist/cli/reset-admin-password.js --generate
 *   源码目录运行：
 *     npm --prefix backend run reset-admin-password
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import bcrypt from "bcryptjs";
import Database from "better-sqlite3";
import { v4 as uuid } from "uuid";
import { CURRENT_SCHEMA_VERSION } from "../db/migrations";
import { assertSchemaCompatibility } from "../db/schema-compatibility";
import { assertSafeTestDatabasePath } from "../db/test-db-guard";
import { isDesktopRuntime } from "../runtime/desktop-runtime";

export const MIN_ADMIN_PASSWORD_LENGTH = 8;

// 去掉易混淆字符 0/O/1/l/I，方便在 NAS 终端抄录一次性临时密码
const UPPER_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER_CHARS = "abcdefghijkmnopqrstuvwxyz";
const DIGIT_CHARS = "23456789";
const ALL_TEMP_PASSWORD_CHARS = `${UPPER_CHARS}${LOWER_CHARS}${DIGIT_CHARS}`;

const FORBIDDEN_PASSWORD_FLAGS = new Set([
  "-p",
  "--password",
  "--pass",
  "--new-password",
]);

export type PasswordInputMethod = "interactive" | "generate" | "stdin";

export interface ParsedResetArgs {
  help: boolean;
  username?: string;
  dbPath?: string;
  generate: boolean;
  passwordStdin: boolean;
  forceChangePassword: boolean;
  reset2fa: boolean;
  enable: boolean;
}

export interface ResetAdminPasswordOptions {
  dbPath: string;
  newPassword: string;
  username?: string;
  forceChangePassword?: boolean;
  reset2fa?: boolean;
  enable?: boolean;
  method?: PasswordInputMethod;
  env?: NodeJS.ProcessEnv;
}

export interface ResetAdminPasswordResult {
  userId: string;
  username: string;
  tokenVersion: number;
  mustChangePassword: boolean;
  revokedSessions: number;
  resetTwoFactor: boolean;
  reenabled: boolean;
}

export interface CliIo {
  stdin: Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => void };
  stdout: Writable;
  stderr: Writable;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export function getResetAdminPasswordUsage(): string {
  return [
    "用法：node backend/dist/cli/reset-admin-password.js [选项]",
    "",
    "选项：",
    "  -u, --username <用户名>  指定要重置的管理员用户名（多管理员时必填）",
    "  --db <路径>              指定 SQLite 数据库路径（默认读取 DB_PATH 或 data/nowen-note.db）",
    "  --generate               生成 16 位随机一次性临时密码并强制下次登录修改（适合 Web 终端）",
    "  --password-stdin         从标准输入读取新密码（首行，不通过命令行参数传递）",
    "  --no-force-change        不设置下次登录强制修改密码（不能与 --generate 同用）",
    "  --reset-2fa              同时清除该管理员的两步验证（2FA）绑定",
    "  --enable                 若目标管理员处于禁用状态，同时解除禁用",
    "  -h, --help               显示此帮助信息",
    "",
    "安全说明：",
    "  禁止通过命令行参数传入明文密码（会暴露在 ps 与 shell 历史中）。",
    "  默认会以无回显方式提示输入两次新密码，或使用 --generate 生成一次性临时密码。",
  ].join("\n");
}

export function parseResetAdminPasswordArgs(argv: string[]): ParsedResetArgs {
  const parsed: ParsedResetArgs = {
    help: false,
    generate: false,
    passwordStdin: false,
    forceChangePassword: true,
    reset2fa: false,
    enable: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    const eqIndex = raw.indexOf("=");
    const flag = eqIndex >= 0 ? raw.slice(0, eqIndex) : raw;
    const inlineValue = eqIndex >= 0 ? raw.slice(eqIndex + 1) : undefined;

    if (FORBIDDEN_PASSWORD_FLAGS.has(flag)) {
      throw new Error(
        `安全拒绝：不支持通过命令行参数 ${flag} 传入明文密码（密码会暴露在进程列表和 shell 历史中）。请改用无回显交互输入、--generate 或 --password-stdin。`,
      );
    }

    switch (flag) {
      case "-h":
      case "--help":
        parsed.help = true;
        break;
      case "-u":
      case "--username": {
        const value = inlineValue !== undefined ? inlineValue : argv[++i];
        if (!value || value.startsWith("-")) {
          throw new Error(`参数 ${flag} 缺少用户名`);
        }
        parsed.username = value.trim();
        break;
      }
      case "--db": {
        const value = inlineValue !== undefined ? inlineValue : argv[++i];
        if (!value || value.startsWith("-")) {
          throw new Error("参数 --db 缺少数据库路径");
        }
        parsed.dbPath = value;
        break;
      }
      case "--generate":
        parsed.generate = true;
        break;
      case "--password-stdin":
        parsed.passwordStdin = true;
        break;
      case "--no-force-change":
        parsed.forceChangePassword = false;
        break;
      case "--reset-2fa":
        parsed.reset2fa = true;
        break;
      case "--enable":
        parsed.enable = true;
        break;
      default:
        throw new Error(`未知参数：${raw}（运行 --help 查看可用选项）`);
    }
  }

  if (parsed.generate && parsed.passwordStdin) {
    throw new Error("--generate 与 --password-stdin 不能同时使用");
  }
  if (parsed.generate && !parsed.forceChangePassword) {
    throw new Error("使用 --generate 生成一次性临时密码时，必须保留下次登录强制改密（不能与 --no-force-change 同用）");
  }

  return parsed;
}

export function resolveDatabasePath(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  if (explicitPath) return path.resolve(cwd, explicitPath);
  if (env.DB_PATH) return env.DB_PATH;
  return path.join(env.ELECTRON_USER_DATA || path.join(cwd, "data"), "nowen-note.db");
}

function pickRandomChar(charset: string): string {
  return charset[crypto.randomInt(0, charset.length)];
}

export function generateTemporaryPassword(length = 16): string {
  if (!Number.isSafeInteger(length) || length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`临时密码长度不能小于 ${MIN_ADMIN_PASSWORD_LENGTH}`);
  }
  const chars: string[] = [
    pickRandomChar(UPPER_CHARS),
    pickRandomChar(LOWER_CHARS),
    pickRandomChar(DIGIT_CHARS),
  ];
  while (chars.length < length) {
    chars.push(pickRandomChar(ALL_TEMP_PASSWORD_CHARS));
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}

export function validateNewAdminPassword(password: string): void {
  if (!password || password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`新密码长度至少为 ${MIN_ADMIN_PASSWORD_LENGTH} 位`);
  }
  if (/[\r\n\0]/.test(password)) {
    throw new Error("新密码不能包含换行符或空字符");
  }
}

interface UserRow {
  id: string;
  username: string;
  role: string;
  isDisabled: number;
  tokenVersion: number;
}

function tableExists(db: Database.Database, tableName: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName),
  );
}

export async function resetAdminPasswordInDatabase(
  options: ResetAdminPasswordOptions,
): Promise<ResetAdminPasswordResult> {
  const {
    dbPath,
    newPassword,
    username,
    forceChangePassword = true,
    reset2fa = false,
    enable = false,
    method = "interactive",
    env = process.env,
  } = options;

  validateNewAdminPassword(newPassword);
  assertSafeTestDatabasePath(dbPath);

  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `数据库文件不存在：${dbPath}（请确认容器挂载目录 / DB_PATH，或使用 --db 指定数据库文件）`,
    );
  }

  const db = new Database(dbPath, { fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    // DCC-013：数据库 schema 高于当前程序版本时必须拒绝写入
    assertSchemaCompatibility(db, CURRENT_SCHEMA_VERSION);

    if (!tableExists(db, "users")) {
      throw new Error(`目标数据库未包含 users 表，可能不是有效的 Nowen Note 数据库：${dbPath}`);
    }

    const columns = new Set(
      (db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!columns.has("id") || !columns.has("username") || !columns.has("passwordHash") || !columns.has("role")) {
      throw new Error("users 表缺少必要字段，无法安全重置密码");
    }

    const selectIsDisabled = columns.has("isDisabled") ? "COALESCE(isDisabled, 0)" : "0";
    const selectTokenVersion = columns.has("tokenVersion") ? "COALESCE(tokenVersion, 0)" : "0";

    let target: UserRow | undefined;
    if (username) {
      target = db
        .prepare(
          `SELECT id, username, role, ${selectIsDisabled} AS isDisabled, ${selectTokenVersion} AS tokenVersion
           FROM users
           WHERE username = ?`,
        )
        .get(username) as UserRow | undefined;
      if (!target) {
        throw new Error(`未找到用户 "${username}"`);
      }
      if (target.role !== "admin") {
        throw new Error(
          `用户 "${username}" 不是管理员（role=${target.role}）；普通用户密码请由管理员登录后在后台重置`,
        );
      }
    } else {
      const admins = db
        .prepare(
          `SELECT id, username, role, ${selectIsDisabled} AS isDisabled, ${selectTokenVersion} AS tokenVersion
           FROM users
           WHERE role = 'admin'
           ORDER BY username ASC`,
        )
        .all() as UserRow[];
      if (admins.length === 0) {
        throw new Error("数据库中未找到任何管理员账号");
      }
      if (admins.length > 1) {
        const list = admins.map((a) => a.username).join(", ");
        throw new Error(`检测到多个管理员账号（${list}），请使用 --username <用户名> 明确指定要重置的账号`);
      }
      target = admins[0];
    }

    if (isDesktopRuntime(env) && target.username === "desktop") {
      throw new Error("桌面本地托管账号（desktop）不能通过此工具重置密码");
    }

    if (target.isDisabled && !enable) {
      throw new Error(
        `管理员账号 "${target.username}" 当前处于禁用状态；如确认要同时启用并重置密码，请追加 --enable`,
      );
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    const hasUserSessions = tableExists(db, "user_sessions");
    const hasAuditLogs = tableExists(db, "audit_logs");
    const reenabled = Boolean(target.isDisabled && enable);

    const runResetTx = db.transaction(() => {
      const sets: string[] = ["passwordHash = ?"];
      const params: unknown[] = [passwordHash];

      if (columns.has("tokenVersion")) {
        sets.push("tokenVersion = COALESCE(tokenVersion, 0) + 1");
      }
      if (columns.has("mustChangePassword")) {
        sets.push("mustChangePassword = ?");
        params.push(forceChangePassword ? 1 : 0);
      }
      if (columns.has("failedLoginAttempts")) {
        sets.push("failedLoginAttempts = 0");
      }
      if (columns.has("lastFailedLoginAt")) {
        sets.push("lastFailedLoginAt = NULL");
      }
      if (columns.has("lockedUntil")) {
        sets.push("lockedUntil = NULL");
      }
      if (reenabled && columns.has("isDisabled")) {
        sets.push("isDisabled = 0");
      }
      if (reset2fa) {
        if (columns.has("twoFactorSecret")) sets.push("twoFactorSecret = NULL");
        if (columns.has("twoFactorEnabledAt")) sets.push("twoFactorEnabledAt = NULL");
        if (columns.has("twoFactorBackupCodes")) sets.push("twoFactorBackupCodes = NULL");
      }
      if (columns.has("updatedAt")) {
        sets.push("updatedAt = datetime('now')");
      }

      params.push(target!.id);
      const updateResult = db
        .prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`)
        .run(...params);
      if (updateResult.changes !== 1) {
        throw new Error(`未能更新管理员账号 "${target!.username}"`);
      }

      let revokedSessions = 0;
      if (hasUserSessions) {
        const sessionRes = db
          .prepare(
            "UPDATE user_sessions SET revokedAt = datetime('now') WHERE userId = ? AND revokedAt IS NULL",
          )
          .run(target!.id);
        revokedSessions = sessionRes.changes;
      }

      if (hasAuditLogs) {
        // 严禁把明文密码或哈希写入审计日志
        const details = JSON.stringify({
          username: target!.username,
          method,
          forceChangePassword,
          resetTwoFactor: reset2fa,
          reenabled,
        });
        db.prepare(
          `INSERT INTO audit_logs (id, userId, category, action, level, targetType, targetId, details, ip, userAgent)
           VALUES (?, ?, 'system', 'cli_admin_password_reset', 'warn', 'user', ?, ?, 'local-cli', 'nowen-cli/reset-admin-password')`,
        ).run(uuid(), target!.id, target!.id, details);
      }

      const nextTokenVersion = columns.has("tokenVersion")
        ? ((db.prepare("SELECT COALESCE(tokenVersion, 0) AS tokenVersion FROM users WHERE id = ?").get(target!.id) as { tokenVersion: number } | undefined)?.tokenVersion ?? target!.tokenVersion + 1)
        : target!.tokenVersion;

      return { revokedSessions, nextTokenVersion };
    });

    const txResult = runResetTx();

    return {
      userId: target.id,
      username: target.username,
      tokenVersion: txResult.nextTokenVersion,
      mustChangePassword: Boolean(forceChangePassword && columns.has("mustChangePassword")),
      revokedSessions: txResult.revokedSessions,
      resetTwoFactor: reset2fa,
      reenabled,
    };
  } finally {
    db.close();
  }
}

export function readHiddenPasswordFromTty(
  promptText: string,
  input: CliIo["stdin"],
  output: Writable,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || typeof input.setRawMode !== "function") {
      reject(new Error("当前终端不支持交互式隐藏输入，请使用 --generate 生成临时密码，或通过 --password-stdin 从标准输入传入。"));
      return;
    }

    output.write(promptText);
    const previousRaw = Boolean((input as unknown as { isRaw?: boolean }).isRaw);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");

    let buffer = "";

    const cleanup = () => {
      input.removeListener("data", onData);
      input.removeListener("error", onError);
      try {
        input.setRawMode?.(previousRaw);
      } catch {
        // ignore terminal teardown errors
      }
      input.pause();
    };

    const onError = (err: Error) => {
      cleanup();
      output.write("\n");
      reject(err);
    };

    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          // Ctrl+C
          cleanup();
          output.write("\n");
          reject(new Error("已取消密码重置"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          output.write("\n");
          resolve(buffer);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          buffer = buffer.slice(0, -1);
          continue;
        }
        if (ch >= " ") {
          buffer += ch;
        }
      }
    };

    input.on("data", onData);
    input.on("error", onError);
  });
}

async function readPasswordFromStdin(input: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  return firstLine;
}

export async function runResetAdminPasswordCli(
  argv: string[],
  io: CliIo = {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    cwd: process.cwd(),
  },
): Promise<number> {
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();

  try {
    const args = parseResetAdminPasswordArgs(argv);
    if (args.help) {
      io.stdout.write(`${getResetAdminPasswordUsage()}\n`);
      return 0;
    }

    const dbPath = resolveDatabasePath(args.dbPath, env, cwd);
    assertSafeTestDatabasePath(dbPath);
    if (!fs.existsSync(dbPath)) {
      throw new Error(
        `数据库文件不存在：${dbPath}（请确认容器挂载目录 / DB_PATH，或使用 --db 指定数据库文件）`,
      );
    }

    let newPassword: string;
    let method: PasswordInputMethod;

    if (args.generate) {
      newPassword = generateTemporaryPassword(16);
      method = "generate";
    } else if (args.passwordStdin) {
      newPassword = await readPasswordFromStdin(io.stdin);
      method = "stdin";
    } else {
      const first = await readHiddenPasswordFromTty(
        `请输入新的管理员密码（至少 ${MIN_ADMIN_PASSWORD_LENGTH} 位，输入时不显示）：`,
        io.stdin,
        io.stdout,
      );
      validateNewAdminPassword(first);
      const second = await readHiddenPasswordFromTty(
        "请再次输入以确认（输入时不显示）：",
        io.stdin,
        io.stdout,
      );
      if (first !== second) {
        throw new Error("两次输入的密码不一致，已取消修改");
      }
      newPassword = first;
      method = "interactive";
    }

    const result = await resetAdminPasswordInDatabase({
      dbPath,
      newPassword,
      username: args.username,
      forceChangePassword: args.forceChangePassword,
      reset2fa: args.reset2fa,
      enable: args.enable,
      method,
      env,
    });

    io.stdout.write(`✅ 已重置管理员 "${result.username}" 的密码。\n`);
    if (method === "generate") {
      io.stdout.write(`一次性临时密码：${newPassword}\n`);
      io.stdout.write("请立即使用该临时密码登录，并按页面提示修改为您自己的正式密码（用后请清理终端输出）。\n");
    } else if (result.mustChangePassword) {
      io.stdout.write("已开启下次登录强制修改密码（mustChangePassword = 1）。\n");
    }
    io.stdout.write(
      `安全状态：已清除登录失败锁定，tokenVersion 已更新为 ${result.tokenVersion}，已撤销 ${result.revokedSessions} 个活跃会话` +
        `${result.resetTwoFactor ? "，已清除 2FA 绑定" : ""}` +
        `${result.reenabled ? "，已重新启用该账号" : ""}。\n`,
    );
    io.stdout.write(
      "提示：新密码可立即用于登录；如服务正在运行，重启容器/服务可立即清除最多 60 秒的旧登录态内存缓存。\n",
    );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr.write(`❌ ${message}\n`);
    return 1;
  }
}

if (require.main === module) {
  runResetAdminPasswordCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
