/**
 * 统一报错日志服务（Error Logs）
 *
 * 用于持久化服务端 HTTP 4xx/5xx 请求失败、未捕获异常、服务端运行警告/错误
 * 以及客户端上报的脱敏报错记录，方便用户在设置界面中直接排查问题而无需翻看 Docker/本地日志文件。
 *
 * 安全原则：
 *  - 所有入库字段经过统一脱敏（redactLogText / redactLogDetails），禁止写入正文、密码、Token、Cookie。
 *  - 带 userId 的错误归属该用户；无 userId（如 server_console / 系统启动错误）仅管理员可见。
 *  - 写入失败静默降级，绝不递归打印 console.error，避免死循环或影响业务主流程。
 */

import crypto from "node:crypto";
import { getDb } from "../db/schema.js";
import { redactLogDetails, redactLogText } from "../lib/log-redaction.js";

export type ErrorLogLevel = "warn" | "error" | "fatal";
export type ErrorLogSource = "http" | "server_console" | "client" | "system";

export interface ErrorLogEntry {
  id: string;
  userId: string;
  username?: string | null;
  displayName?: string | null;
  level: ErrorLogLevel;
  source: ErrorLogSource;
  module: string;
  requestId: string;
  method: string;
  route: string;
  httpStatus: number;
  errorCode: string;
  message: string;
  details: string;
  fingerprint: string;
  occurrenceCount: number;
  lastSeenAt: string;
  createdAt: string;
}

export interface RecordErrorLogInput {
  userId?: string;
  level?: ErrorLogLevel;
  source?: ErrorLogSource;
  module?: string;
  requestId?: string;
  method?: string;
  route?: string;
  httpStatus?: number;
  errorCode?: string;
  message: unknown;
  details?: unknown;
}

export interface QueryErrorLogsParams {
  userId?: string;
  /** 仅查无归属用户的系统级错误（仅管理员可用） */
  systemOnly?: boolean;
  /** 是否排除 server_console 日志（普通用户必须排除） */
  excludeServerConsole?: boolean;
  level?: ErrorLogLevel;
  source?: ErrorLogSource;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}

const MAX_RETAINED_ROWS = 10_000;
const PRUNE_EVERY_N_WRITES = 200;
const CONSOLE_DEDUP_WINDOW_MS = 60_000;
const CONSOLE_DEDUP_MAX_PER_WINDOW = 5;
const FINGERPRINT_MERGE_WINDOW_MS = 5 * 60_000;

let tablesReady = false;
let writesSincePrune = 0;
let consoleCaptureInstalled = false;
let isCapturingConsole = false;

const consoleRateMap = new Map<string, { count: number; resetAt: number }>();

const UUID_NORMALIZE_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LONG_HEX_OR_NUM_PATTERN = /\b(?:0x[0-9a-f]{6,}|[0-9]{5,})\b/gi;

export function computeErrorLogFingerprint(input: {
  userId: string;
  level: ErrorLogLevel;
  source: ErrorLogSource;
  errorCode: string;
  method: string;
  route: string;
  httpStatus: number;
  message: string;
}): string {
  const normalizedMsg = input.message
    .replace(UUID_NORMALIZE_PATTERN, "<id>")
    .replace(LONG_HEX_OR_NUM_PATTERN, "<num>")
    .trim()
    .slice(0, 180)
    .toLowerCase();
  const rawKey = [
    input.userId,
    input.level,
    input.source,
    input.errorCode,
    input.method,
    input.route,
    String(input.httpStatus || 0),
    normalizedMsg,
  ].join("|");
  return crypto.createHash("sha256").update(rawKey).digest("hex").slice(0, 16);
}

export function initErrorLogTables(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS error_logs (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT 'error',
      source TEXT NOT NULL DEFAULT 'http',
      module TEXT NOT NULL DEFAULT '',
      requestId TEXT NOT NULL DEFAULT '',
      method TEXT NOT NULL DEFAULT '',
      route TEXT NOT NULL DEFAULT '',
      httpStatus INTEGER NOT NULL DEFAULT 0,
      errorCode TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      fingerprint TEXT NOT NULL DEFAULT '',
      occurrenceCount INTEGER NOT NULL DEFAULT 1,
      lastSeenAt TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_error_logs_user ON error_logs(userId);
    CREATE INDEX IF NOT EXISTS idx_error_logs_level ON error_logs(level);
    CREATE INDEX IF NOT EXISTS idx_error_logs_source ON error_logs(source);
    CREATE INDEX IF NOT EXISTS idx_error_logs_time ON error_logs(createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_error_logs_request ON error_logs(requestId);
  `);

  // Idempotent migration for pre-existing databases created before fingerprint aggregation
  const columns = new Set(
    (db.prepare("PRAGMA table_info(error_logs)").all() as Array<{ name: string }>).map((col) => col.name),
  );
  if (!columns.has("fingerprint")) {
    db.exec("ALTER TABLE error_logs ADD COLUMN fingerprint TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.has("occurrenceCount")) {
    db.exec("ALTER TABLE error_logs ADD COLUMN occurrenceCount INTEGER NOT NULL DEFAULT 1");
  }
  if (!columns.has("lastSeenAt")) {
    db.exec("ALTER TABLE error_logs ADD COLUMN lastSeenAt TEXT NOT NULL DEFAULT ''");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_error_logs_fingerprint ON error_logs(fingerprint, lastSeenAt DESC)");

  tablesReady = true;
}

function ensureErrorLogTablesSafe(): boolean {
  if (tablesReady) return true;
  try {
    initErrorLogTables();
    return true;
  } catch {
    return false;
  }
}

function pruneExcessRows(): void {
  try {
    const db = getDb();
    const row = db.prepare("SELECT COUNT(*) as count FROM error_logs").get() as { count: number } | undefined;
    const total = row?.count ?? 0;
    if (total <= MAX_RETAINED_ROWS) return;
    db.prepare(`
      DELETE FROM error_logs
      WHERE id IN (
        SELECT id FROM error_logs
        ORDER BY createdAt DESC
        LIMIT -1 OFFSET ?
      )
    `).run(MAX_RETAINED_ROWS);
  } catch {
    /* ignore */
  }
}

export function recordErrorLog(input: RecordErrorLogInput): string | null {
  try {
    if (!ensureErrorLogTablesSafe()) return null;
    const db = getDb();
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const level: ErrorLogLevel =
      input.level === "warn" || input.level === "fatal" ? input.level : "error";
    const source: ErrorLogSource =
      input.source === "server_console" || input.source === "client" || input.source === "system"
        ? input.source
        : "http";
    const message = redactLogText(input.message, 1000);
    if (!message) return null;

    const userId = (input.userId || "").slice(0, 128);
    const moduleName = redactLogText(input.module || "", 64);
    const requestId = redactLogText(input.requestId || "", 64);
    const method = redactLogText(input.method || "", 16).toUpperCase();
    const route = redactLogText(input.route || "", 200);
    const httpStatus = Number.isFinite(input.httpStatus) ? Math.trunc(input.httpStatus!) : 0;
    const errorCode = redactLogText(input.errorCode || "", 80);
    const details = redactLogDetails(input.details, 4000);

    const fingerprint = computeErrorLogFingerprint({
      userId,
      level,
      source,
      errorCode,
      method,
      route,
      httpStatus,
      message,
    });

    // Aggregate bursts of identical errors within a 5-minute window so spam cannot evict root causes
    const mergeSince = new Date(nowMs - FINGERPRINT_MERGE_WINDOW_MS).toISOString();
    const existing = db
      .prepare(`
        SELECT id FROM error_logs
        WHERE fingerprint = ?
          AND COALESCE(NULLIF(lastSeenAt, ''), createdAt) >= ?
        ORDER BY COALESCE(NULLIF(lastSeenAt, ''), createdAt) DESC
        LIMIT 1
      `)
      .get(fingerprint, mergeSince) as { id: string } | undefined;

    if (existing) {
      db.prepare(`
        UPDATE error_logs
        SET occurrenceCount = COALESCE(occurrenceCount, 1) + 1,
            lastSeenAt = ?,
            requestId = CASE WHEN ? != '' THEN ? ELSE requestId END,
            details = CASE WHEN ? != '' THEN ? ELSE details END
        WHERE id = ?
      `).run(createdAt, requestId, requestId, details, details, existing.id);
      return existing.id;
    }

    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO error_logs (
        id, userId, level, source, module, requestId, method, route, httpStatus, errorCode, message, details, fingerprint, occurrenceCount, lastSeenAt, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      id,
      userId,
      level,
      source,
      moduleName,
      requestId,
      method,
      route,
      httpStatus,
      errorCode,
      message,
      details,
      fingerprint,
      createdAt,
      createdAt,
    );

    writesSincePrune += 1;
    if (writesSincePrune >= PRUNE_EVERY_N_WRITES) {
      writesSincePrune = 0;
      pruneExcessRows();
    }
    return id;
  } catch {
    // 绝不递归写日志或中断业务
    return null;
  }
}

export function queryErrorLogs(params: QueryErrorLogsParams): { logs: ErrorLogEntry[]; total: number } {
  initErrorLogTables();
  const db = getDb();
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.systemOnly) {
    conditions.push("e.userId = ''");
  } else if (params.userId) {
    conditions.push("e.userId = ?");
    values.push(params.userId);
  }
  if (params.excludeServerConsole) {
    conditions.push("e.source != 'server_console'");
  }
  if (params.level) {
    conditions.push("e.level = ?");
    values.push(params.level);
  }
  if (params.source) {
    conditions.push("e.source = ?");
    values.push(params.source);
  }
  if (params.dateFrom) {
    conditions.push("COALESCE(NULLIF(e.lastSeenAt, ''), e.createdAt) >= ?");
    values.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push("e.createdAt <= ?");
    values.push(params.dateTo);
  }
  if (params.search && params.search.trim()) {
    const like = `%${params.search.trim()}%`;
    conditions.push(
      "(e.message LIKE ? OR e.route LIKE ? OR e.errorCode LIKE ? OR e.requestId LIKE ? OR e.module LIKE ? OR e.details LIKE ? OR e.fingerprint LIKE ?)",
    );
    values.push(like, like, like, like, like, like, like);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const limit = Math.min(Math.max(params.limit || 50, 1), 200);
  const offset = Math.max(params.offset || 0, 0);

  const totalRow = db
    .prepare(`SELECT COUNT(*) as count FROM error_logs e ${where}`)
    .get(...values) as { count: number };

  const logs = db
    .prepare(`
      SELECT
        e.*,
        u.username as username,
        u.displayName as displayName
      FROM error_logs e
      LEFT JOIN users u ON e.userId != '' AND u.id = e.userId
      ${where}
      ORDER BY COALESCE(NULLIF(e.lastSeenAt, ''), e.createdAt) DESC
      LIMIT ? OFFSET ?
    `)
    .all(...values, limit, offset) as ErrorLogEntry[];

  return { logs, total: totalRow?.count ?? 0 };
}

export function getErrorLogStats(options?: {
  userId?: string;
  excludeServerConsole?: boolean;
  /** Optional UTC ISO cutoff for the caller's local start-of-day. */
  todaySince?: string;
}): {
  total: number;
  todayCount: number;
  todaySevereCount: number;
  byLevel: Array<{ level: string; count: number }>;
  bySource: Array<{ source: string; count: number }>;
} {
  initErrorLogTables();
  const db = getDb();
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (options?.userId) {
    conditions.push("userId = ?");
    values.push(options.userId);
  }
  if (options?.excludeServerConsole) {
    conditions.push("source != 'server_console'");
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const total = (
    db.prepare(`SELECT COUNT(*) as count FROM error_logs ${where}`).get(...values) as { count: number }
  ).count;

  const todayCutoff = options?.todaySince || new Date().toISOString().slice(0, 10);
  const todayExpr = "COALESCE(NULLIF(lastSeenAt, ''), createdAt) >= ?";
  const todayWhere = where ? `${where} AND ${todayExpr}` : `WHERE ${todayExpr}`;
  const todayCount = (
    db.prepare(`SELECT COUNT(*) as count FROM error_logs ${todayWhere}`).get(...values, todayCutoff) as { count: number }
  ).count;

  const todaySevereWhere = `${todayWhere} AND level IN ('error', 'fatal')`;
  const todaySevereCount = (
    db.prepare(`SELECT COUNT(*) as count FROM error_logs ${todaySevereWhere}`).get(...values, todayCutoff) as { count: number }
  ).count;

  const byLevel = db
    .prepare(`SELECT level, COUNT(*) as count FROM error_logs ${where} GROUP BY level ORDER BY count DESC`)
    .all(...values) as Array<{ level: string; count: number }>;

  const bySource = db
    .prepare(`SELECT source, COUNT(*) as count FROM error_logs ${where} GROUP BY source ORDER BY count DESC`)
    .all(...values) as Array<{ source: string; count: number }>;

  return { total, todayCount, todaySevereCount, byLevel, bySource };
}

export function cleanupErrorLogs(retentionDays: number): number {
  initErrorLogTables();
  const db = getDb();
  if (retentionDays <= 0) {
    return db.prepare("DELETE FROM error_logs").run().changes;
  }
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  return db.prepare("DELETE FROM error_logs WHERE createdAt < ?").run(cutoff).changes;
}

function shouldSkipStructuredHttpLog(rawArgs: unknown[]): boolean {
  if (rawArgs.length !== 1 || typeof rawArgs[0] !== "string") return false;
  const text = rawArgs[0].trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return false;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return parsed.event === "http.request.failed" || (parsed.module === "http" && typeof parsed.httpStatus === "number");
  } catch {
    return false;
  }
}

function extractModuleFromConsoleMessage(text: string): string {
  const match = text.match(/^\[([A-Za-z0-9_.:/-]{1,40})\]/);
  if (match) return match[1].toLowerCase();
  return "console";
}

function formatConsoleArgs(args: unknown[]): { message: string; details?: Record<string, unknown> } {
  const parts: string[] = [];
  let stack: string | undefined;
  let errorName: string | undefined;

  for (const arg of args) {
    if (arg instanceof Error) {
      errorName = arg.name;
      parts.push(`${arg.name}: ${arg.message}`);
      if (!stack && arg.stack) {
        stack = arg.stack
          .split(/\r?\n/)
          .slice(0, 8)
          .join("\n");
      }
    } else if (typeof arg === "string") {
      parts.push(arg);
    } else if (arg !== undefined) {
      parts.push(redactLogDetails(arg, 600));
    }
  }

  const message = redactLogText(parts.join(" ").trim(), 1000);
  if (!stack && !errorName) return { message };
  return {
    message,
    details: {
      ...(errorName ? { errorName } : {}),
      ...(stack ? { stack: redactLogText(stack, 1600) } : {}),
    },
  };
}

function allowConsoleRateLimit(key: string): boolean {
  const now = Date.now();
  const current = consoleRateMap.get(key);
  if (!current || current.resetAt <= now) {
    if (consoleRateMap.size > 500) {
      for (const [k, v] of consoleRateMap.entries()) {
        if (v.resetAt <= now) consoleRateMap.delete(k);
      }
    }
    consoleRateMap.set(key, { count: 1, resetAt: now + CONSOLE_DEDUP_WINDOW_MS });
    return true;
  }
  if (current.count >= CONSOLE_DEDUP_MAX_PER_WINDOW) {
    return false;
  }
  current.count += 1;
  return true;
}

/**
 * 捕获服务端运行时的 console.warn / console.error 到 error_logs（source='server_console', userId=''）。
 * 幂等：多次调用只会安装一次。
 */
export function installServerConsoleLogCapture(): void {
  if (consoleCaptureInstalled) return;
  consoleCaptureInstalled = true;

  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  const capture = (level: "warn" | "error", args: unknown[]) => {
    if (isCapturingConsole) return;
    if (shouldSkipStructuredHttpLog(args)) return;
    isCapturingConsole = true;
    try {
      const formatted = formatConsoleArgs(args);
      if (!formatted.message) return;
      const dedupKey = `${level}:${formatted.message.slice(0, 160)}`;
      if (!allowConsoleRateLimit(dedupKey)) return;
      recordErrorLog({
        userId: "",
        level,
        source: "server_console",
        module: extractModuleFromConsoleMessage(formatted.message),
        message: formatted.message,
        details: formatted.details,
      });
    } catch {
      /* ignore */
    } finally {
      isCapturingConsole = false;
    }
  };

  console.warn = (...args: unknown[]) => {
    capture("warn", args);
    origWarn(...args);
  };

  console.error = (...args: unknown[]) => {
    capture("error", args);
    origError(...args);
  };
}

/** 仅用于测试重置内部表缓存状态。 */
export function _resetErrorLogsTableCacheForTests(): void {
  tablesReady = false;
  writesSincePrune = 0;
  consoleRateMap.clear();
}
