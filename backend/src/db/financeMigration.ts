import type { Migration } from "./migrations.impl.js";

/**
 * v153: 财务与资产中心（记账 + 实物资产）。
 *
 * - 仅个人空间（userId 强隔离），所有金额为整数「分」。
 * - 账户余额不落库：由 initialBalanceCents + 未删除流水实时汇总，删除/编辑流水天然回滚，
 *   不存在余额与流水漂移。
 * - 全部软删除（deletedAt），用户被删除时随 users 级联清理。
 * - 物品与流水互相引用（purchaseTransactionId / saleTransactionId / linkedItemId），
 *   循环引用不建外键，由服务层在同一事务内维护。
 */
export const FINANCE_SCHEMA_VERSION = 153;

export const financeMigration: Migration = {
  version: FINANCE_SCHEMA_VERSION,
  name: "finance-center",
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS finance_accounts (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('cash', 'bank', 'ewallet', 'credit', 'investment', 'other')),
        initialBalanceCents INTEGER NOT NULL DEFAULT 0,
        icon TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '',
        includeInNetWorth INTEGER NOT NULL DEFAULT 1,
        sortOrder INTEGER NOT NULL DEFAULT 0,
        archivedAt TEXT,
        deletedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_finance_accounts_user
        ON finance_accounts(userId, deletedAt, sortOrder);

      CREATE TABLE IF NOT EXISTS finance_categories (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'asset')),
        name TEXT NOT NULL,
        systemKey TEXT,
        icon TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '',
        sortOrder INTEGER NOT NULL DEFAULT 0,
        deletedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_finance_categories_user
        ON finance_categories(userId, kind, deletedAt, sortOrder);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_categories_system_key
        ON finance_categories(userId, kind, systemKey)
        WHERE systemKey IS NOT NULL AND deletedAt IS NULL;

      CREATE TABLE IF NOT EXISTS finance_transactions (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('expense', 'income', 'transfer', 'adjustment')),
        amountCents INTEGER NOT NULL,
        categoryId TEXT,
        accountId TEXT NOT NULL,
        targetAccountId TEXT,
        occurredOn TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        tagsJson TEXT NOT NULL DEFAULT '[]',
        linkedItemId TEXT,
        linkedNoteId TEXT,
        deletedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (
          (type = 'adjustment' AND amountCents <> 0)
          OR (type <> 'adjustment' AND amountCents > 0)
        ),
        CHECK (
          (type = 'transfer' AND targetAccountId IS NOT NULL AND targetAccountId <> accountId)
          OR (type <> 'transfer' AND targetAccountId IS NULL)
        ),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (accountId) REFERENCES finance_accounts(id),
        FOREIGN KEY (targetAccountId) REFERENCES finance_accounts(id),
        FOREIGN KEY (categoryId) REFERENCES finance_categories(id)
      );
      CREATE INDEX IF NOT EXISTS idx_finance_transactions_user_date
        ON finance_transactions(userId, deletedAt, occurredOn);
      CREATE INDEX IF NOT EXISTS idx_finance_transactions_account
        ON finance_transactions(accountId, deletedAt);
      CREATE INDEX IF NOT EXISTS idx_finance_transactions_target_account
        ON finance_transactions(targetAccountId, deletedAt);
      CREATE INDEX IF NOT EXISTS idx_finance_transactions_item
        ON finance_transactions(linkedItemId);

      CREATE TABLE IF NOT EXISTS finance_asset_items (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        name TEXT NOT NULL,
        categoryId TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'idle', 'sold', 'retired')),
        purchasePriceCents INTEGER NOT NULL DEFAULT 0 CHECK (purchasePriceCents >= 0),
        extraCostCents INTEGER NOT NULL DEFAULT 0 CHECK (extraCostCents >= 0),
        valuationMode TEXT NOT NULL DEFAULT 'manual' CHECK (valuationMode IN ('manual', 'depreciation')),
        manualValueCents INTEGER CHECK (manualValueCents IS NULL OR manualValueCents >= 0),
        annualDepreciationBp INTEGER CHECK (annualDepreciationBp IS NULL OR (annualDepreciationBp >= 0 AND annualDepreciationBp <= 10000)),
        salvageValueCents INTEGER NOT NULL DEFAULT 0 CHECK (salvageValueCents >= 0),
        purchasedOn TEXT NOT NULL,
        startedOn TEXT,
        endedOn TEXT,
        soldPriceCents INTEGER CHECK (soldPriceCents IS NULL OR soldPriceCents >= 0),
        warrantyUntil TEXT,
        targetDays INTEGER CHECK (targetDays IS NULL OR targetDays > 0),
        note TEXT NOT NULL DEFAULT '',
        linkedNoteId TEXT,
        purchaseTransactionId TEXT,
        saleTransactionId TEXT,
        deletedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (categoryId) REFERENCES finance_categories(id)
      );
      CREATE INDEX IF NOT EXISTS idx_finance_asset_items_user
        ON finance_asset_items(userId, deletedAt, status);
    `);
  },
};
