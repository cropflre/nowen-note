import type Database from "better-sqlite3";
import type { Migration } from "./migrations.impl.js";

/**
 * v157: 财务中心 · 账单导入与交易溯源字段（Issue #950）。
 *
 * - 为 finance_transactions 幂等补充 externalId / payee / source / importBatchId /
 *   importHash / timeAmountHash / amountGrossCents / refundCents 列。
 * - externalId 仅使用部分唯一索引（WHERE externalId IS NOT NULL AND deletedAt IS NULL），
 *   确保软删/撤销批次后可干净重导；
 * - timeAmountHash 与 importHash 严格使用普通非唯一索引，避免同秒同额同商户合法消费被误拦。
 * - 新增 finance_import_batches（保存 gzip 压缩原始文件、统计计数与可撤销状态）与
 *   finance_import_account_bindings（记住多账号 source+accountRef → accountId 绑定）。
 */
export const FINANCE_BILL_IMPORTS_SCHEMA_VERSION = 157;

function ensureTransactionColumns(db: Database.Database): void {
  const existing = new Set(
    (db.prepare("PRAGMA table_info(finance_transactions)").all() as Array<{ name: string }>)
      .map((col) => col.name),
  );
  const columns: Array<[string, string]> = [
    ["externalId", "TEXT"],
    ["payee", "TEXT NOT NULL DEFAULT ''"],
    ["source", "TEXT NOT NULL DEFAULT ''"],
    ["importBatchId", "TEXT"],
    ["importHash", "TEXT"],
    ["timeAmountHash", "TEXT"],
    ["amountGrossCents", "INTEGER"],
    ["refundCents", "INTEGER NOT NULL DEFAULT 0"],
  ];
  for (const [name, ddl] of columns) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE finance_transactions ADD COLUMN ${name} ${ddl}`);
    }
  }
}

export const financeBillImportsMigration: Migration = {
  version: FINANCE_BILL_IMPORTS_SCHEMA_VERSION,
  name: "finance-bill-imports",
  up: (db) => {
    ensureTransactionColumns(db);

    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_tx_user_external_id
        ON finance_transactions(userId, externalId)
        WHERE externalId IS NOT NULL AND deletedAt IS NULL;

      CREATE INDEX IF NOT EXISTS idx_finance_tx_user_time_amount_hash
        ON finance_transactions(userId, timeAmountHash, deletedAt)
        WHERE timeAmountHash IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_finance_tx_user_import_hash
        ON finance_transactions(userId, importHash, deletedAt)
        WHERE importHash IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_finance_tx_user_import_batch
        ON finance_transactions(userId, importBatchId, deletedAt)
        WHERE importBatchId IS NOT NULL;

      CREATE TABLE IF NOT EXISTS finance_import_batches (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'generic',
        filename TEXT NOT NULL,
        encoding TEXT NOT NULL DEFAULT 'utf-8',
        fileSha256 TEXT NOT NULL,
        rawFileGzip BLOB,
        rawFileSize INTEGER NOT NULL DEFAULT 0,
        accountId TEXT,
        accountRef TEXT NOT NULL DEFAULT '',
        totalRows INTEGER NOT NULL DEFAULT 0,
        importedCount INTEGER NOT NULL DEFAULT 0,
        skippedDuplicateCount INTEGER NOT NULL DEFAULT 0,
        skippedNeutralCount INTEGER NOT NULL DEFAULT 0,
        skippedInvalidCount INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'committed'
          CHECK (status IN ('committed', 'reverted')),
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        revertedAt TEXT,
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (accountId) REFERENCES finance_accounts(id)
      );

      CREATE INDEX IF NOT EXISTS idx_finance_import_batches_user
        ON finance_import_batches(userId, createdAt DESC);

      CREATE INDEX IF NOT EXISTS idx_finance_import_batches_sha
        ON finance_import_batches(userId, fileSha256, status);

      CREATE TABLE IF NOT EXISTS finance_import_account_bindings (
        userId TEXT NOT NULL,
        source TEXT NOT NULL,
        accountRef TEXT NOT NULL,
        accountId TEXT NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (userId, source, accountRef),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (accountId) REFERENCES finance_accounts(id) ON DELETE CASCADE
      );
    `);
  },
};
