/**
 * 审计日志 API（兼容路由，已加固权限隔离）
 *
 * - GET  /api/audit             — 查询审计日志（普通用户仅能查自己，管理员可查全站）
 * - GET  /api/audit/stats       — 审计统计（普通用户仅统计自己，管理员可统计全站）
 * - POST /api/audit/cleanup     — 清理过期日志（仅管理员）
 */

import { Hono } from "hono";
import { initAuditTables, auditLogger } from "../services/audit.js";
import type { AuditCategory, AuditLevel } from "../services/audit.js";
import { isSystemAdmin, requireAdmin } from "../middleware/acl.js";

const auditRouter = new Hono();

let tablesReady = false;
function ensureTables() {
  if (!tablesReady) {
    initAuditTables();
    tablesReady = true;
  }
}

// ===== GET /api/audit =====
auditRouter.get("/", (c) => {
  ensureTables();
  const currentUserId = c.req.header("X-User-Id") || "";
  if (!currentUserId) return c.json({ error: "未授权", code: "UNAUTHENTICATED" }, 401);

  const query = c.req.query();
  const admin = isSystemAdmin(currentUserId);
  if (!admin && query.userId && query.userId !== currentUserId) {
    return c.json({ error: "无权查看其他用户的操作日志", code: "FORBIDDEN" }, 403);
  }

  const effectiveUserId = admin ? query.userId : currentUserId;
  const result = auditLogger.query({
    userId: effectiveUserId,
    category: query.category as AuditCategory | undefined,
    level: query.level as AuditLevel | undefined,
    targetType: query.targetType,
    targetId: query.targetId,
    search: query.search,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    limit: query.limit ? parseInt(query.limit, 10) : 50,
    offset: query.offset ? parseInt(query.offset, 10) : 0,
  });

  return c.json(result);
});

// ===== GET /api/audit/stats =====
auditRouter.get("/stats", (c) => {
  ensureTables();
  const currentUserId = c.req.header("X-User-Id") || "";
  if (!currentUserId) return c.json({ error: "未授权", code: "UNAUTHENTICATED" }, 401);

  const admin = isSystemAdmin(currentUserId);
  const scope = c.req.query("scope");
  if (!admin && scope === "all") {
    return c.json({ error: "仅管理员可查看全站日志统计", code: "FORBIDDEN" }, 403);
  }
  const userIdFilter = admin && scope === "all" ? undefined : currentUserId;
  return c.json(auditLogger.stats(userIdFilter));
});

// ===== POST /api/audit/cleanup =====
auditRouter.post("/cleanup", requireAdmin, async (c) => {
  ensureTables();
  const body = await c.req.json().catch(() => ({})) as { retentionDays?: number };
  const days = typeof body.retentionDays === "number" && Number.isFinite(body.retentionDays)
    ? body.retentionDays
    : 90;
  const deleted = auditLogger.cleanup(days);
  return c.json({ success: true, deleted, retentionDays: days });
});

export default auditRouter;
