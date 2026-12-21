import type { Migration } from "./migrations.impl.js";

/**
 * v166: 财务订阅服务支持结束日期（endedOn）与计划扣费总次数（totalCount）。
 */
export const FINANCE_SUBSCRIPTION_END_SCHEMA_VERSION = 166;

export const financeSubscriptionEndMigration: Migration = {
  version: FINANCE_SUBSCRIPTION_END_SCHEMA_VERSION,
  name: "finance-subscription-end-date",
  up: (db) => {
    const columns = db.prepare("PRAGMA table_info(finance_subscriptions)").all() as { name: string }[];
    if (!columns.some((col) => col.name === "endedOn")) {
      db.prepare("ALTER TABLE finance_subscriptions ADD COLUMN endedOn TEXT").run();
    }
    if (!columns.some((col) => col.name === "totalCount")) {
      db.prepare("ALTER TABLE finance_subscriptions ADD COLUMN totalCount INTEGER CHECK (totalCount IS NULL OR (totalCount >= 1 AND totalCount <= 999))").run();
    }
  },
};
