import type { Migration } from "./migrations.impl.js";

/** Additive SQLite migration; legacy issues retain their existing status, content and history. */
export const workspaceIssueWorkflowMigration: Migration = {
  version: 179,
  name: "workspace-issue-workflow",
  up(db) {
    const columns = new Set((db.prepare("PRAGMA table_info(workspace_issues)").all() as { name: string }[]).map(c => c.name));
    if (!columns.has("assigneeId")) db.exec("ALTER TABLE workspace_issues ADD COLUMN assigneeId TEXT REFERENCES users(id) ON DELETE SET NULL");
    if (!columns.has("priority")) db.exec("ALTER TABLE workspace_issues ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent'))");
    if (!columns.has("dueDate")) db.exec("ALTER TABLE workspace_issues ADD COLUMN dueDate TEXT");
    if (!columns.has("relatedTaskId")) db.exec("ALTER TABLE workspace_issues ADD COLUMN relatedTaskId TEXT REFERENCES tasks(id) ON DELETE SET NULL");
    if (!columns.has("inProgress")) db.exec("ALTER TABLE workspace_issues ADD COLUMN inProgress INTEGER NOT NULL DEFAULT 0 CHECK(inProgress IN (0,1))");
    db.exec(`
      CREATE TABLE IF NOT EXISTS workspace_issue_workflow_events (
        id TEXT PRIMARY KEY,
        issueId TEXT NOT NULL REFERENCES workspace_issues(id) ON DELETE CASCADE,
        userId TEXT REFERENCES users(id) ON DELETE SET NULL,
        type TEXT NOT NULL CHECK(type IN ('started','returned')),
        createdAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_issue_workflow_events_issue ON workspace_issue_workflow_events(issueId,createdAt,id);
      CREATE INDEX IF NOT EXISTS idx_workspace_issues_assignee ON workspace_issues(workspaceId, assigneeId);
      CREATE INDEX IF NOT EXISTS idx_workspace_issues_priority ON workspace_issues(workspaceId, priority, status);
      CREATE TRIGGER IF NOT EXISTS workspace_issue_clear_assignee_after_member_removal
      AFTER DELETE ON workspace_members BEGIN
        UPDATE workspace_issues SET assigneeId = NULL WHERE workspaceId = OLD.workspaceId AND assigneeId = OLD.userId;
      END;
      CREATE TRIGGER IF NOT EXISTS workspace_issue_clear_assignee_after_disable
      AFTER UPDATE OF isDisabled ON users WHEN NEW.isDisabled = 1 BEGIN
        UPDATE workspace_issues SET assigneeId = NULL WHERE assigneeId = NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS workspace_issue_clear_task_on_scope_move
      AFTER UPDATE OF workspaceId ON tasks WHEN NEW.workspaceId IS NOT OLD.workspaceId BEGIN
        UPDATE workspace_issues SET relatedTaskId = NULL WHERE relatedTaskId = NEW.id AND workspaceId IS NOT NEW.workspaceId;
      END;
    `);
  },
};
