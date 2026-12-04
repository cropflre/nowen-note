import type { Migration } from "./migrations.impl.js";

/**
 * v156: 财务中心 · 订阅服务与周期账单（Issue #949）。
 *
 * - 沿用既有 finance_* 规范：仅个人空间（userId 强隔离）、金额整数「分」、
 *   日期 YYYY-MM-DD、deletedAt 软删、datetime('now') 时间戳。
 * - 不修改 finance_transactions 表结构：通过 matchKeywords（自动强弱匹配）
 *   与 finance_subscription_payments.transactionId（手工确认/续费记账）两条路径关联。
 */
export const FINANCE_SUBSCRIPTIONS_SCHEMA_VERSION = 156;

export const financeSubscriptionsMigration: Migration = {
  version: FINANCE_SUBSCRIPTIONS_SCHEMA_VERSION,
  name: "finance-subscriptions",
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS finance_subscriptions (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'membership'
          CHECK (kind IN ('membership', 'utility')),
        amountCents INTEGER NOT NULL DEFAULT 0 CHECK (amountCents >= 0),
        cycle TEXT NOT NULL DEFAULT 'monthly'
          CHECK (cycle IN ('weekly', 'monthly', 'quarterly', 'yearly', 'custom')),
        cycleDays INTEGER CHECK (cycleDays IS NULL OR cycleDays > 0),
        startedOn TEXT,
        nextDueOn TEXT,
        autoRenew INTEGER NOT NULL DEFAULT 0,
        accountId TEXT,
        categoryId TEXT,
        matchKeywords TEXT NOT NULL DEFAULT '',
        remindDaysBefore INTEGER CHECK (remindDaysBefore IS NULL OR (remindDaysBefore >= 0 AND remindDaysBefore <= 365)),
        status TEXT NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'paused', 'cancelled', 'ended')),
        note TEXT NOT NULL DEFAULT '',
        tagsJson TEXT NOT NULL DEFAULT '[]',
        sortOrder INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        deletedAt TEXT,
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (accountId) REFERENCES finance_accounts(id),
        FOREIGN KEY (categoryId) REFERENCES finance_categories(id)
      );
      CREATE INDEX IF NOT EXISTS idx_finance_subscriptions_user
        ON finance_subscriptions(userId, deletedAt, sortOrder);
      CREATE INDEX IF NOT EXISTS idx_finance_subscriptions_status
        ON finance_subscriptions(userId, deletedAt, status, nextDueOn);

      CREATE TABLE IF NOT EXISTS finance_subscription_payments (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        subscriptionId TEXT NOT NULL,
        transactionId TEXT,
        paidOn TEXT NOT NULL,
        amountCents INTEGER NOT NULL DEFAULT 0 CHECK (amountCents >= 0),
        note TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        deletedAt TEXT,
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (subscriptionId) REFERENCES finance_subscriptions(id) ON DELETE CASCADE,
        FOREIGN KEY (transactionId) REFERENCES finance_transactions(id)
      );
      CREATE INDEX IF NOT EXISTS idx_finance_sub_payments_sub
        ON finance_subscription_payments(userId, subscriptionId, deletedAt, paidOn);
      CREATE INDEX IF NOT EXISTS idx_finance_sub_payments_tx
        ON finance_subscription_payments(userId, transactionId, deletedAt);
    `);
  },
};
