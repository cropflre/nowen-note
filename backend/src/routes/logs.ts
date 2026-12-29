/**
 * 统一用户与系统日志中心 API
 *
 * 权限模型：
 *  - 所有登录用户均可访问，但普通用户严格只能查看自己的操作日志与个人报错日志（不含服务端 console / 系统级错误）。
 *  - 管理员（role === 'admin'）可通过 scope=all / scope=system 查看全站用户与系统级运行日志，并执行日志清理。
 *  - 所有返回与导出内容均已脱敏，不包含正文、密码、Token、Cookie 等敏感信息。
 *
 * 路由列表：
 *  - GET  /api/logs/operations    查询操作日志（审计记录）
 *  - GET  /api/logs/errors        查询报错日志
 *  - GET  /api/logs/stats         获取报错与操作日志汇总统计
 *  - POST /api/logs/client-error  上报当前用户的客户端报错（带限流与脱敏）
 *  - POST /api/logs/cleanup       仅管理员：清理过期或全部日志
 *  - GET  /api/logs/export        导出脱敏诊断日志包（JSON）
 */

import { Hono } from "hono";
import { isSystemAdmin, requireAdmin } from "../middleware/acl.js";
import { auditLogger, initAuditTables, logAudit, type AuditCategory, type AuditLevel } from "../services/audit.js";
import {
  cleanupErrorLogs,
  getErrorLogStats,
  initErrorLogTables,
  queryErrorLogs,
  recordErrorLog,
  type ErrorLogLevel,
  type ErrorLogSource,
} from "../services/error-logs.js";
import { getRuntimeObservabilitySnapshot } from "../services/runtime-observability.js";
import { resolveAppVersion } from "./version.js";

const logsRouter = new Hono();

const VALID_AUDIT_CATEGORIES = new Set<AuditCategory>([
  "auth",
  "note",
  "note_transfer",
  "notebook",
  "notebook_publication",
  "tag",
  "task",
  "share",
  "ai",
  "plugin",
  "system",
]);
const VALID_AUDIT_LEVELS = new Set<AuditLevel>(["info", "warn", "error"]);
const VALID_ERROR_LEVELS = new Set<ErrorLogLevel>(["warn", "error", "fatal"]);
const VALID_ERROR_SOURCES = new Set<ErrorLogSource>(["http", "server_console", "client", "system"]);

const clientErrorRateMap = new Map<string, { count: number; resetAt: number }>();
const CLIENT_ERROR_WINDOW_MS = 60_000;
const CLIENT_ERROR_MAX_PER_MIN = 30;

function ensureTables(): void {
  initAuditTables();
  initErrorLogTables();
}

function parseIntBounded(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

/**
 * Accept a caller-supplied local start-of-day timestamp (UTC ISO) if it falls
 * within a reasonable ±48h window around now; otherwise fall back to UTC day.
 */
function parseTodaySinceIso(raw: string | undefined): string | undefined {
  if (!raw || raw.length > 40) return undefined;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return undefined;
  const deltaMs = Math.abs(Date.now() - parsed.getTime());
  if (deltaMs > 48 * 3_600_000) return undefined;
  return parsed.toISOString();
}

function checkClientErrorRate(userId: string): boolean {
  const now = Date.now();
  const entry = clientErrorRateMap.get(userId);
  if (!entry || entry.resetAt <= now) {
    if (clientErrorRateMap.size > 1000) {
      for (const [k, v] of clientErrorRateMap.entries()) {
        if (v.resetAt <= now) clientErrorRateMap.delete(k);
      }
    }
    clientErrorRateMap.set(userId, { count: 1, resetAt: now + CLIENT_ERROR_WINDOW_MS });
    return true;
  }
  if (entry.count >= CLIENT_ERROR_MAX_PER_MIN) return false;
  entry.count += 1;
  return true;
}

// ===== GET /api/logs/operations =====
logsRouter.get("/operations", (c) => {
  ensureTables();
  const currentUserId = c.req.header("X-User-Id") || "";
  if (!currentUserId) return c.json({ error: "未授权", code: "UNAUTHENTICATED" }, 401);

  const admin = isSystemAdmin(currentUserId);
  const query = c.req.query();
  const scope = query.scope === "all" ? "all" : "mine";

  if (!admin && (scope === "all" || (query.userId && query.userId !== currentUserId))) {
    return c.json({ error: "无权查看其他用户的操作日志", code: "FORBIDDEN" }, 403);
  }

  const category = query.category && VALID_AUDIT_CATEGORIES.has(query.category as AuditCategory)
    ? (query.category as AuditCategory)
    : undefined;
  const level = query.level && VALID_AUDIT_LEVELS.has(query.level as AuditLevel)
    ? (query.level as AuditLevel)
    : undefined;

  const userIdFilter = admin
    ? (scope === "all" ? (query.userId || undefined) : currentUserId)
    : currentUserId;

  const result = auditLogger.query({
    userId: userIdFilter,
    category,
    level,
    search: query.search,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    limit: parseIntBounded(query.limit, 50, 1, 200),
    offset: parseIntBounded(query.offset, 0, 0, 100_000),
  });

  return c.json({
    ...result,
    scope: admin ? scope : "mine",
    canViewAll: admin,
  });
});

// ===== GET /api/logs/errors =====
logsRouter.get("/errors", (c) => {
  ensureTables();
  const currentUserId = c.req.header("X-User-Id") || "";
  if (!currentUserId) return c.json({ error: "未授权", code: "UNAUTHENTICATED" }, 401);

  const admin = isSystemAdmin(currentUserId);
  const query = c.req.query();
  const scope = query.scope === "all" || query.scope === "system" ? query.scope : "mine";

  if (!admin && (scope !== "mine" || (query.userId && query.userId !== currentUserId) || query.source === "server_console")) {
    return c.json({ error: "无权查看系统级或其他用户的报错日志", code: "FORBIDDEN" }, 403);
  }

  const level = query.level && VALID_ERROR_LEVELS.has(query.level as ErrorLogLevel)
    ? (query.level as ErrorLogLevel)
    : undefined;
  const source = query.source && VALID_ERROR_SOURCES.has(query.source as ErrorLogSource)
    ? (query.source as ErrorLogSource)
    : undefined;

  const result = queryErrorLogs({
    userId: admin
      ? (scope === "mine" ? currentUserId : (scope === "all" ? (query.userId || undefined) : undefined))
      : currentUserId,
    systemOnly: admin && scope === "system",
    excludeServerConsole: !admin,
    level,
    source,
    search: query.search,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    limit: parseIntBounded(query.limit, 50, 1, 200),
    offset: parseIntBounded(query.offset, 0, 0, 100_000),
  });

  return c.json({
    ...result,
    scope: admin ? scope : "mine",
    canViewAll: admin,
  });
});

// ===== GET /api/logs/stats =====
logsRouter.get("/stats", (c) => {
  ensureTables();
  const currentUserId = c.req.header("X-User-Id") || "";
  if (!currentUserId) return c.json({ error: "未授权", code: "UNAUTHENTICATED" }, 401);

  const admin = isSystemAdmin(currentUserId);
  const scope = c.req.query("scope") === "all" ? "all" : "mine";
  if (!admin && scope === "all") {
    return c.json({ error: "仅管理员可查看全站日志统计", code: "FORBIDDEN" }, 403);
  }

  const todaySince = parseTodaySinceIso(c.req.query("todaySince"));
  const userIdFilter = admin && scope === "all" ? undefined : currentUserId;
  const operations = auditLogger.stats(userIdFilter, todaySince);
  const errors = getErrorLogStats({
    userId: userIdFilter,
    excludeServerConsole: !admin,
    todaySince,
  });

  return c.json({
    scope: admin ? scope : "mine",
    canViewAll: admin,
    operations: {
      total: operations.total,
      todayCount: operations.todayCount,
      byCategory: operations.byCategory,
      byLevel: operations.byLevel,
    },
    errors,
  });
});

// ===== POST /api/logs/client-error =====
logsRouter.post("/client-error", async (c) => {
  ensureTables();
  const currentUserId = c.req.header("X-User-Id") || "";
  if (!currentUserId) return c.json({ error: "未授权", code: "UNAUTHENTICATED" }, 401);

  if (!checkClientErrorRate(currentUserId)) {
    return c.json({ error: "客户端报错上报过于频繁，请稍后再试", code: "RATE_LIMITED" }, 429);
  }

  const body = await c.req.json().catch(() => null) as {
    level?: string;
    module?: string;
    message?: string;
    details?: unknown;
    requestId?: string;
    route?: string;
    httpStatus?: number;
    errorCode?: string;
    clientMeta?: Record<string, unknown>;
    breadcrumbs?: unknown[];
  } | null;

  if (!body || typeof body.message !== "string" || !body.message.trim()) {
    return c.json({ error: "错误摘要不能为空", code: "INVALID_LOG_PAYLOAD" }, 400);
  }

  let mergedDetails: unknown = body.details;
  const hasExtraContext =
    (body.clientMeta && typeof body.clientMeta === "object" && !Array.isArray(body.clientMeta))
    || (Array.isArray(body.breadcrumbs) && body.breadcrumbs.length > 0);
  if (hasExtraContext) {
    const baseDetails: Record<string, unknown> =
      body.details && typeof body.details === "object" && !Array.isArray(body.details)
        ? { ...(body.details as Record<string, unknown>) }
        : typeof body.details === "string" && body.details.trim()
          ? (() => {
              try {
                const parsed = JSON.parse(body.details);
                return parsed && typeof parsed === "object" && !Array.isArray(parsed)
                  ? (parsed as Record<string, unknown>)
                  : { raw: body.details };
              } catch {
                return { raw: body.details };
              }
            })()
          : {};
    if (body.clientMeta && typeof body.clientMeta === "object" && !Array.isArray(body.clientMeta)) {
      baseDetails.clientMeta = body.clientMeta;
    }
    if (Array.isArray(body.breadcrumbs) && body.breadcrumbs.length > 0) {
      baseDetails.breadcrumbs = body.breadcrumbs.slice(-12);
    }
    mergedDetails = baseDetails;
  }

  const level: ErrorLogLevel = body.level === "warn" ? "warn" : "error";
  const id = recordErrorLog({
    userId: currentUserId,
    level,
    source: "client",
    module: typeof body.module === "string" ? body.module : "frontend",
    requestId: typeof body.requestId === "string" ? body.requestId : "",
    route: typeof body.route === "string" ? body.route : "",
    httpStatus: typeof body.httpStatus === "number" ? body.httpStatus : 0,
    errorCode: typeof body.errorCode === "string" ? body.errorCode : "",
    message: body.message,
    details: mergedDetails,
  });

  return c.json({ success: true, id }, 201);
});

// ===== POST /api/logs/cleanup =====
logsRouter.post("/cleanup", requireAdmin, async (c) => {
  ensureTables();
  const adminId = c.req.header("X-User-Id") || "";
  const body = await c.req.json().catch(() => ({})) as {
    target?: "errors" | "operations" | "all";
    retentionDays?: number;
  };

  const target = body.target === "errors" || body.target === "operations" ? body.target : "all";
  const retentionDays =
    typeof body.retentionDays === "number" && Number.isFinite(body.retentionDays)
      ? Math.max(0, Math.min(Math.trunc(body.retentionDays), 3650))
      : 30;

  let deletedErrors = 0;
  let deletedOperations = 0;

  if (target === "errors" || target === "all") {
    deletedErrors = cleanupErrorLogs(retentionDays);
  }
  if (target === "operations" || target === "all") {
    deletedOperations = auditLogger.cleanup(retentionDays);
  }

  logAudit(adminId, "system", "logs_cleanup", {
    target,
    retentionDays,
    deletedErrors,
    deletedOperations,
  });

  return c.json({
    success: true,
    target,
    retentionDays,
    deletedErrors,
    deletedOperations,
  });
});

// ===== GET /api/logs/export =====
logsRouter.get("/export", async (c) => {
  ensureTables();
  const currentUserId = c.req.header("X-User-Id") || "";
  if (!currentUserId) return c.json({ error: "未授权", code: "UNAUTHENTICATED" }, 401);

  const admin = isSystemAdmin(currentUserId);
  const query = c.req.query();
  const scope = query.scope === "all" ? "all" : "mine";
  if (!admin && scope === "all") {
    return c.json({ error: "仅管理员可导出全站日志", code: "FORBIDDEN" }, 403);
  }

  const limit = parseIntBounded(query.limit, 200, 1, 500);
  const userIdFilter = admin && scope === "all" ? undefined : currentUserId;

  const errors = queryErrorLogs({
    userId: userIdFilter,
    excludeServerConsole: !admin,
    limit,
    offset: 0,
  });
  const operations = auditLogger.query({
    userId: userIdFilter,
    limit,
    offset: 0,
  });

  // Admins receive bounded process runtime metrics (slow requests, memory, Yjs/queue health)
  let runtimeObservability: Awaited<ReturnType<typeof getRuntimeObservabilitySnapshot>> | null = null;
  if (admin) {
    try {
      runtimeObservability = await Promise.race([
        getRuntimeObservabilitySnapshot(),
        new Promise<null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 2500);
          timer.unref?.();
        }),
      ]);
    } catch {
      runtimeObservability = null;
    }
  }

  const version = resolveAppVersion();
  return c.json({
    exportedAt: new Date().toISOString(),
    appVersion: version,
    serverVersion: version,
    nodeVersion: admin ? process.version : undefined,
    platform: admin ? process.platform : undefined,
    scope: admin ? scope : "mine",
    errorsTotal: errors.total,
    operationsTotal: operations.total,
    errors: errors.logs,
    operations: operations.logs,
    ...(admin && runtimeObservability ? { runtimeObservability } : {}),
  });
});

export default logsRouter;
