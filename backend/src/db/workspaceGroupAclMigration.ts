import type Database from "better-sqlite3";
import type { Migration } from "./migrations.impl.js";

/** v177: grant a directory role to a group, not a snapshot of its members. */
export const workspaceGroupAclMigration: Migration = {
  version: 177,
  name: "workspace-group-acl",
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_tree_group_acl (
        nodeId TEXT NOT NULL REFERENCES knowledge_tree_nodes(id) ON DELETE CASCADE,
        groupId TEXT NOT NULL REFERENCES workspace_groups(id) ON DELETE CASCADE,
        rolePreset TEXT NOT NULL CHECK(rolePreset IN ('readonly','editor','maintainer','admin')),
        grantedBy TEXT REFERENCES users(id) ON DELETE SET NULL,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (nodeId, groupId)
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_tree_group_acl_group
        ON knowledge_tree_group_acl(groupId, nodeId);
      CREATE TRIGGER IF NOT EXISTS workspace_group_acl_scope_guard_insert
      BEFORE INSERT ON knowledge_tree_group_acl
      WHEN NOT EXISTS (
        SELECT 1 FROM knowledge_tree_nodes n JOIN workspace_groups g ON g.id=NEW.groupId
        WHERE n.id=NEW.nodeId AND n.workspaceId=g.workspaceId AND n.isDeleted=0
      ) BEGIN SELECT RAISE(ABORT, 'KNOWLEDGE_TREE_GROUP_SCOPE_MISMATCH'); END;
      CREATE TRIGGER IF NOT EXISTS workspace_group_acl_scope_guard_update
      BEFORE UPDATE OF nodeId, groupId ON knowledge_tree_group_acl
      WHEN NOT EXISTS (
        SELECT 1 FROM knowledge_tree_nodes n JOIN workspace_groups g ON g.id=NEW.groupId
        WHERE n.id=NEW.nodeId AND n.workspaceId=g.workspaceId AND n.isDeleted=0
      ) BEGIN SELECT RAISE(ABORT, 'KNOWLEDGE_TREE_GROUP_SCOPE_MISMATCH'); END;
      CREATE TRIGGER IF NOT EXISTS workspace_group_acl_scope_cleanup
      AFTER UPDATE OF workspaceId ON knowledge_tree_nodes
      WHEN OLD.workspaceId IS NOT NEW.workspaceId
      BEGIN DELETE FROM knowledge_tree_group_acl WHERE nodeId=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS workspace_group_membership_cleanup
      AFTER DELETE ON workspace_members
      BEGIN
        DELETE FROM workspace_group_members WHERE userId=OLD.userId AND groupId IN
          (SELECT id FROM workspace_groups WHERE workspaceId=OLD.workspaceId);
      END;
      DELETE FROM workspace_group_members
        WHERE NOT EXISTS (
          SELECT 1 FROM workspace_groups g JOIN workspace_members wm ON wm.workspaceId=g.workspaceId
          WHERE g.id=workspace_group_members.groupId AND wm.userId=workspace_group_members.userId
        );
    `);
  },
};

// Standalone/reduced fixtures may not have run the optional workspace migrations yet.
const ready = new WeakSet<Database.Database>();
export function hasWorkspaceGroupAcl(db: Database.Database): boolean {
  if (ready.has(db)) return true;
  const exists = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_tree_group_acl'").get();
  if (exists && !db.inTransaction) ready.add(db);
  return exists;
}
