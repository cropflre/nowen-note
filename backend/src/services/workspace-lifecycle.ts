import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

export type WorkspaceResourceDisposition = "transfer" | "remove" | "retain" | "blocked";
export interface WorkspaceResourceImpact {
  resource: string;
  count: number;
  disposition: WorkspaceResourceDisposition;
}
export interface WorkspaceDeletionPreview {
  workspaceId: string;
  workspaceName: string;
  ownerId: string;
  archivedAt: string | null;
  requiresServer: boolean;
  canDelete: boolean;
  token: string;
  resources: WorkspaceResourceImpact[];
}

const quote = (identifier: string) => '"' + identifier.replaceAll('"', '""') + '"';

export function isWorkspaceSyncReplica(db: Database.Database, workspaceId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sync_workspace_scopes s
    JOIN sync_profiles p ON p.id=s.profileId WHERE s.workspaceId=? LIMIT 1`).get(workspaceId);
}

// Derived index rows contain document text, so their ownership must follow the
// exact transferred resources. In-flight workers captured the old scope and
// are deliberately blocked until they finish rather than racing their writes.
const INDEX_TRANSFER_PREDICATES: Record<string, string> = {
  embedding_queue: "status<>'processing' AND noteId IN (SELECT id FROM notes WHERE workspaceId=?)",
  note_embeddings: `noteId IN (SELECT id FROM notes WHERE workspaceId=?)
    AND (entityType='note' OR (entityType='attachment' AND attachmentId IN
      (SELECT id FROM attachments WHERE workspaceId=? AND noteId IN (SELECT id FROM notes WHERE workspaceId=?))))`,
  attachment_embedding_queue: `status<>'processing' AND attachmentId IN
    (SELECT id FROM attachments WHERE workspaceId=? AND noteId IN (SELECT id FROM notes WHERE workspaceId=?))`,
};

function indexTransferArgs(table: string, workspaceId: string): string[] {
  return Array((INDEX_TRANSFER_PREDICATES[table].match(/\?/g) ?? []).length + 1).fill(workspaceId);
}

export function transferWorkspaceDerivedIndexes(db: Database.Database, workspaceId: string, ownerId: string): void {
  for (const [table, predicate] of Object.entries(INDEX_TRANSFER_PREDICATES)) {
    db.prepare(`UPDATE ${quote(table)} SET workspaceId=NULL,userId=? WHERE workspaceId=? AND ${predicate}`)
      .run(ownerId, ...indexTransferArgs(table, workspaceId));
  }
}

/** Build a count-only, fail-closed impact review. A future workspace-scoped table
 * is blocked by default until its data disposition has an explicit policy. */
export function workspaceDeletionPreview(db: Database.Database, workspaceId: string, actorId: string): WorkspaceDeletionPreview | null {
  const ws = db.prepare("SELECT id,name,ownerId,archivedAt FROM workspaces WHERE id=?").get(workspaceId) as
    | { id: string; name: string; ownerId: string; archivedAt: string | null }
    | undefined;
  if (!ws) return null;
  const resources: WorkspaceResourceImpact[] = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
  const relevant = new Set(tables.filter(({ name }) =>
    (db.prepare(`PRAGMA table_info(${quote(name)})`).all() as Array<{ name: string }>).some(c => c.name === "workspaceId")
  ).map(({ name }) => name));

  const add = (resource: string, count: number, disposition: WorkspaceResourceDisposition) => {
    resources.push({ resource, count, disposition });
  };
  const all = (table: string) => Number(db.prepare(`SELECT count(*) FROM ${quote(table)} WHERE workspaceId=?`).pluck().get(workspaceId));
  const selected = (statement: string, ...args: unknown[]) => Number(db.prepare(statement).pluck().get(...args));

  for (const table of relevant) {
    const total = all(table);
    switch (table) {
      case "notes":
      case "notebooks":
      case "novel_projects":
        add(table, total, "transfer");
        break;
      case "attachments": {
        const movable = selected("SELECT count(*) FROM attachments WHERE workspaceId=? AND noteId IN (SELECT id FROM notes WHERE workspaceId=?)", workspaceId, workspaceId);
        add(table, movable, "transfer");
        if (total > movable) add("untransferred_attachments", total - movable, "blocked");
        break;
      }
      case "tags": {
        const movable = selected(`SELECT count(*) FROM tags t WHERE t.workspaceId=? AND EXISTS(SELECT 1 FROM note_tags nt JOIN notes n ON n.id=nt.noteId WHERE nt.tagId=t.id AND n.workspaceId=?)`, workspaceId, workspaceId);
        add(table, movable, "transfer");
        if (total > movable) add("untransferred_tags", total - movable, "blocked");
        break;
      }
      case "favorites": {
        const movable = selected("SELECT count(*) FROM favorites WHERE workspaceId=? AND userId=? AND noteId IN (SELECT id FROM notes WHERE workspaceId=?)", workspaceId, ws.ownerId, workspaceId);
        add(table, movable, "transfer");
        if (total > movable) add("untransferred_favorites", total - movable, "blocked");
        break;
      }
      case "knowledge_tree_nodes": {
        const movable = selected("SELECT count(*) FROM knowledge_tree_nodes WHERE workspaceId=? AND resourceType IN ('notebook','note')", workspaceId);
        add(table, movable, "transfer");
        if (total > movable) add("untransferred_tree_nodes", total - movable, "blocked");
        break;
      }
      case "workspace_members":
      case "workspace_invites":
      case "workspace_groups":
      case "workspace_notification_preferences":
        // Personal attention settings are meaningful only while membership exists.
        // The membership foreign key removes them without touching notification history.
      case "workspace_operation_audit":

        add(table, total, "remove");
        break;
      case "embedding_queue":
      case "note_embeddings":
      case "attachment_embedding_queue": {
        const movable = selected(`SELECT count(*) FROM ${quote(table)} WHERE workspaceId=? AND ${INDEX_TRANSFER_PREDICATES[table]}`, ...indexTransferArgs(table, workspaceId));
        add(table, movable, "transfer");
        if (total > movable) add("untransferred_" + table, total - movable, "blocked");
        break;
      }
      case "automation_events": {
        // A completed event is historical evidence, not an unfinished workflow.
        // Leave it with its original workspace/actor for ordinary retention;
        // pending, processing and failed events still require explicit recovery.
        const completed = selected("SELECT count(*) FROM automation_events WHERE workspaceId=? AND dispatchState='dispatched'", workspaceId);
        if (completed) add(table, completed, "retain");
        if (total > completed) add("unsettled_automation_events", total - completed, "blocked");
        break;
      }
      case "sync_changes_v2":
      case "offline_sync_changes":
      case "offline_changes":
      case "sync_workspace_scopes":
        // Historical sync journals are neither user resources nor permission to
        // delete local data. Existing sync/retention policy remains authoritative.
        if (total) add(table, total, "retain");
        break;
      default:
        // Issues, journals, tasks, sheets, mindmaps, standalone files, exports,
        // future durable rows: existing deletion does not transfer them.
        if (total || ["workspace_issues", "workspace_journals", "tasks", "mindmaps", "files"].includes(table)) {
          add(table, total, "blocked");
        }
    }
  }
  if (relevant.has("workspace_groups") && tables.some(t => t.name === "workspace_group_members")) {
    add("workspace_group_members", selected(`SELECT count(*) FROM workspace_group_members gm JOIN workspace_groups g ON g.id=gm.groupId WHERE g.workspaceId=?`, workspaceId), "remove");
  }
  if (relevant.has("workspace_issues")) {
    for (const child of ["workspace_issue_comments", "workspace_issue_events", "workspace_issue_workflow_events"]) {
      if (tables.some(t => t.name === child)) add(child, selected(`SELECT count(*) FROM ${quote(child)} c JOIN workspace_issues i ON i.id=c.issueId WHERE i.workspaceId=?`, workspaceId), "blocked");
    }
  }
  const requiresServer = isWorkspaceSyncReplica(db, workspaceId);
  const canDelete = !requiresServer && !resources.some(item => item.disposition === "blocked" && item.count > 0);
  // The token is a review version, not a bearer credential. Every call is owner-
  // authorized independently and DELETE recomputes inside its write transaction.
  const token = createHash("sha256").update(JSON.stringify([ws, actorId, requiresServer, resources])).digest("hex");
  return { workspaceId, workspaceName: ws.name, ownerId: ws.ownerId, archivedAt: ws.archivedAt,
    requiresServer, canDelete, token, resources };
}
