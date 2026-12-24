import type Database from "better-sqlite3";
import type { Migration } from "./migrations.impl.js";

export function ensureTaskSchedulePlansSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_schedule_plans (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      scopeKey TEXT NOT NULL,
      workspaceId TEXT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#6366f1',
      enabled INTEGER NOT NULL DEFAULT 1,
      scheduleType TEXT NOT NULL,
      ruleJson TEXT NOT NULL DEFAULT '{}',
      applyMode TEXT NOT NULL DEFAULT 'replace',
      priority INTEGER NOT NULL DEFAULT 20,
      slotsJson TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (workspaceId) REFERENCES workspaces(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_task_schedule_plans_user_scope
      ON task_schedule_plans(userId, scopeKey, enabled, priority DESC, updatedAt DESC);

    CREATE TABLE IF NOT EXISTS task_schedule_slot_completions (
      id TEXT PRIMARY KEY,
      planId TEXT NOT NULL,
      slotId TEXT NOT NULL,
      userId TEXT NOT NULL,
      scopeKey TEXT NOT NULL,
      workspaceId TEXT,
      planDate TEXT NOT NULL,
      completedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (planId) REFERENCES task_schedule_plans(id) ON DELETE CASCADE,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (workspaceId) REFERENCES workspaces(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_task_schedule_slot_completions_unique
      ON task_schedule_slot_completions(planId, slotId, planDate, userId);

    CREATE INDEX IF NOT EXISTS idx_task_schedule_slot_completions_user_date
      ON task_schedule_slot_completions(userId, scopeKey, planDate);
  `);
}

export const taskSchedulePlansMigration: Migration = {
  version: 169,
  name: "task-schedule-plans",
  up: ensureTaskSchedulePlansSchema,
};
