/**
 * Nowen Note 审计日志系统
 *
 * 记录所有重要操作，用于安全审计和问题追踪。
 *
 * 日志类别：
 *  - auth    — 登录/登出/密码修改
 *  - note    — 笔记 CRUD
 *  - note_transfer — 个人空间与团队空间之间的复制/移动
 *  - share   — 单篇分享创建/访问
 *  - notebook_publication — 笔记本知识站发布/撤销
 *  - ai      — AI 调用
 *  - plugin  — 插件执行
 *  - system  — 设置修改/备份恢复
 */

import { getDb } from "../db/schema.js";
import crypto from "crypto";
import { redactLogDetails, redactLogText } from "../lib/log-redaction.js";

// ===== 类型 =====

export type AuditCategory = "auth" | "note" | "note_transfer" | "notebook" | "notebook_publication" | "tag" | "task" | "share" | "ai" | "plugin" | "system";
export type AuditLevel = "info" | "warn" | "error";

export interface AuditEntry {
  id: string;
  userId: string;
  username?: string | null;
  displayName?: string | null;
  category: AuditCategory;
  action: string;
  level: AuditLevel;
  targetType: string;
  targetId: string;
  details: string;
  ip: string;
  userAgent: string;
  createdAt: string;
}

// ===== 数据库迁移 =====

export function initAuditTables(): void {
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      targetType TEXT DEFAULT '',
      targetId TEXT DEFAULT '',
      details TEXT DEFAULT '',
      ip TEXT DEFAULT '',
      userAgent TEXT DEFAULT '',
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(userId);
    CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_logs(category);
    CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_logs(targetType, targetId);
  `);
}

// ===== 审计日志记录器 =====

function normalizeAuditTimestampBound(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().replace("T", " ").slice(0, 19);
    }
  }
  return trimmed;
}

class AuditLogger {
  private static instance: AuditLogger;

  static getInstance(): AuditLogger {
    if (!this.instance) {
      this.instance = new AuditLogger();
    }
    return this.instance;
  }

  /** 记录审计日志 */
  log(params: {
    userId: string;
    category: AuditCategory;
    action: string;
    level?: AuditLevel;
    targetType?: string;
    targetId?: string;
    details?: string | Record<string, any>;
    ip?: string;
    userAgent?: string;
  }): void {
    try {
      const db = getDb();
      const id = crypto.randomUUID();
      const details = redactLogDetails(params.details, 5000);

      db.prepare(`
        INSERT INTO audit_logs (id, userId, category, action, level, targetType, targetId, details, ip, userAgent)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        params.userId || "",
        params.category,
        redactLogText(params.action, 120),
        params.level || "info",
        redactLogText(params.targetType || "", 64),
        redactLogText(params.targetId || "", 128),
        details,
        redactLogText(params.ip || "", 128),
        redactLogText(params.userAgent || "", 300),
      );
    } catch (err: any) {
      console.error("[Audit] 日志记录失败:", err.message);
    }
  }

  /** 查询审计日志 */
  query(params: {
    userId?: string;
    category?: AuditCategory;
    level?: AuditLevel;
    targetType?: string;
    targetId?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
    offset?: number;
  }): { logs: AuditEntry[]; total: number } {
    const db = getDb();
    const conditions: string[] = [];
    const values: any[] = [];

    if (params.userId) { conditions.push("a.userId = ?"); values.push(params.userId); }
    if (params.category) { conditions.push("a.category = ?"); values.push(params.category); }
    if (params.level) { conditions.push("a.level = ?"); values.push(params.level); }
    if (params.targetType) { conditions.push("a.targetType = ?"); values.push(params.targetType); }
    if (params.targetId) { conditions.push("a.targetId = ?"); values.push(params.targetId); }
    if (params.dateFrom) {
      conditions.push("a.createdAt >= ?");
      values.push(normalizeAuditTimestampBound(params.dateFrom));
    }
    if (params.dateTo) {
      conditions.push("a.createdAt <= ?");
      values.push(normalizeAuditTimestampBound(params.dateTo));
    }
    if (params.search && params.search.trim()) {
      const like = `%${params.search.trim()}%`;
      conditions.push(
        "(a.action LIKE ? OR a.category LIKE ? OR a.targetType LIKE ? OR a.targetId LIKE ? OR a.details LIKE ? OR a.ip LIKE ?)",
      );
      values.push(like, like, like, like, like, like);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.min(Math.max(params.limit || 50, 1), 200);
    const offset = Math.max(params.offset || 0, 0);

    const total = (db.prepare(`SELECT COUNT(*) as count FROM audit_logs a ${where}`).get(...values) as any).count;
    const logs = db.prepare(`
      SELECT
        a.*,
        u.username as username,
        u.displayName as displayName
      FROM audit_logs a
      LEFT JOIN users u ON a.userId != '' AND u.id = a.userId
      ${where}
      ORDER BY a.createdAt DESC
      LIMIT ? OFFSET ?
    `).all(...values, limit, offset) as AuditEntry[];

    return { logs, total };
  }

  /** 审计统计（支持按 userId 隔离与自定义今日起点） */
  stats(userId?: string, todaySince?: string): {
    total: number;
    todayCount: number;
    byCategory: Array<{ category: string; count: number }>;
    byLevel: Array<{ level: string; count: number }>;
    recent: AuditEntry[];
  } {
    const db = getDb();
    const where = userId ? "WHERE userId = ?" : "";
    const values = userId ? [userId] : [];

    const total = (db.prepare(`SELECT COUNT(*) as c FROM audit_logs ${where}`).get(...values) as any).c;

    const byCategory = db.prepare(`
      SELECT category, COUNT(*) as count FROM audit_logs ${where}
      GROUP BY category ORDER BY count DESC
    `).all(...values) as Array<{ category: string; count: number }>;

    const byLevel = db.prepare(`
      SELECT level, COUNT(*) as count FROM audit_logs ${where}
      GROUP BY level
    `).all(...values) as Array<{ level: string; count: number }>;

    const recent = db.prepare(`
      SELECT * FROM audit_logs ${where} ORDER BY createdAt DESC LIMIT 10
    `).all(...values) as AuditEntry[];

    const todayCutoff = todaySince
      ? todaySince.replace("T", " ").slice(0, 19)
      : new Date().toISOString().slice(0, 10);
    const todayWhere = where ? `${where} AND createdAt >= ?` : "WHERE createdAt >= ?";
    const todayCount = (db.prepare(
      `SELECT COUNT(*) as c FROM audit_logs ${todayWhere}`
    ).get(...values, todayCutoff) as any).c;

    return { total, todayCount, byCategory, byLevel, recent };
  }

  /** 清理过期日志（retentionDays <= 0 时清空全部） */
  cleanup(retentionDays: number = 90): number {
    const db = getDb();
    if (retentionDays <= 0) {
      return db.prepare("DELETE FROM audit_logs").run().changes;
    }
    const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString().replace("T", " ").slice(0, 19);
    const result = db.prepare("DELETE FROM audit_logs WHERE createdAt < ?").run(cutoff);
    return result.changes;
  }
}

// ===== 导出 =====

export const auditLogger = AuditLogger.getInstance();

/** 便捷方法：记录审计日志 */
export function logAudit(
  userId: string,
  category: AuditCategory,
  action: string,
  details?: string | Record<string, any>,
  extra?: { targetType?: string; targetId?: string; ip?: string; userAgent?: string; level?: AuditLevel }
): void {
  auditLogger.log({
    userId,
    category,
    action,
    details,
    ...(extra || {}),
  });
}
