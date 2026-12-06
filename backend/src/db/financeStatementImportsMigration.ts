import type Database from "better-sqlite3";
import type { Migration } from "./migrations.impl.js";

/**
 * v158: 财务中心 · 银行对账单（PDF / ZIP）导入汇总与退款配对冲减回滚（Issue #956）。
 *
 * - 新增 finance_import_statement_summaries：按期留存账单汇总（上期应还 / 还款 / 本期消费 / 调整 / 利息 / 本期应还），
 *   支撑导入前逐月递推对账闸门与事后账单核查；
 * - 新增 finance_import_refund_matches：记录退款自动冲减原消费的快照，保证一键撤销批次时
 *   可无损恢复跨期或同期的被冲减原消费流水；
 * - 所有表严格按 userId 隔离并支持软删除。
 */
export const FINANCE_STATEMENT_IMPORTS_SCHEMA_VERSION = 158;

export const financeStatementImportsMigration: Migration = {
  version: FINANCE_STATEMENT_IMPORTS_SCHEMA_VERSION,
  name: "finance-statement-imports",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS finance_import_statement_summaries (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        batchId TEXT NOT NULL,
        accountId TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'cmb',
        card TEXT NOT NULL DEFAULT '',
        cardAccountType TEXT NOT NULL DEFAULT '',
        stmtMonth TEXT NOT NULL,
        stmtDate TEXT,
        dueDate TEXT,
        creditLimitCents INTEGER,
        minPaymentCents INTEGER,
        newBalanceCents INTEGER NOT NULL,
        balanceBfCents INTEGER NOT NULL,
        paymentCents INTEGER NOT NULL DEFAULT 0,
        newChargesCents INTEGER NOT NULL DEFAULT 0,
        adjustmentCents INTEGER NOT NULL DEFAULT 0,
        interestCents INTEGER NOT NULL DEFAULT 0,
        reconciledDiffCents INTEGER NOT NULL DEFAULT 0,
        reconcileStatus TEXT NOT NULL DEFAULT 'passed'
          CHECK (reconcileStatus IN ('passed', 'warn', 'failed')),
        fileSha256 TEXT NOT NULL,
        deletedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (batchId) REFERENCES finance_import_batches(id) ON DELETE CASCADE,
        FOREIGN KEY (accountId) REFERENCES finance_accounts(id)
      );

      CREATE INDEX IF NOT EXISTS idx_finance_stmt_summaries_user_account_month
        ON finance_import_statement_summaries(userId, accountId, stmtMonth, deletedAt);

      CREATE INDEX IF NOT EXISTS idx_finance_stmt_summaries_batch
        ON finance_import_statement_summaries(userId, batchId, deletedAt);

      CREATE TABLE IF NOT EXISTS finance_import_refund_matches (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        batchId TEXT NOT NULL,
        targetTransactionId TEXT NOT NULL,
        refundExternalId TEXT,
        refundAmountCents INTEGER NOT NULL,
        refundOccurredOn TEXT NOT NULL,
        refundPayee TEXT NOT NULL DEFAULT '',
        refundNote TEXT NOT NULL DEFAULT '',
        prevAmountCents INTEGER NOT NULL,
        prevAmountGrossCents INTEGER,
        prevRefundCents INTEGER NOT NULL DEFAULT 0,
        prevNote TEXT NOT NULL DEFAULT '',
        prevDeletedAt TEXT,
        revertedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (batchId) REFERENCES finance_import_batches(id) ON DELETE CASCADE,
        FOREIGN KEY (targetTransactionId) REFERENCES finance_transactions(id)
      );

      CREATE INDEX IF NOT EXISTS idx_finance_refund_matches_batch
        ON finance_import_refund_matches(userId, batchId, revertedAt);
    `);
  },
};
