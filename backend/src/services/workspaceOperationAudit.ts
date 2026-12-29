import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export type WorkspaceAuditAction = "member_added" | "member_joined" | "member_removed" | "member_left"
  | "member_role_changed" | "owner_transferred" | "group_created" | "group_updated"
  | "group_deleted" | "group_member_added" | "group_member_removed";

/** Call only inside the authoritative business transaction. Deliberately no note body,
 * description, email, token, invite code, IP or arbitrary metadata. User identities are IDs. */
export function recordWorkspaceOperation(db: Database.Database, input: {
  workspaceId: string; actorId: string; action: WorkspaceAuditAction;
  targetUserId?: string; groupId?: string; groupName?: string; beforeRole?: string; afterRole?: string;
}) {
  if (!db.inTransaction) throw new Error("WORKSPACE_AUDIT_REQUIRES_TRANSACTION");
  db.prepare(`INSERT INTO workspace_operation_audit
    (id,workspaceId,action,actorId,targetUserId,groupId,groupName,beforeRole,afterRole)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(randomUUID(), input.workspaceId, input.action, input.actorId,
    input.targetUserId ?? null, input.groupId ?? null, input.groupName ?? null,
    input.beforeRole ?? null, input.afterRole ?? null);
}
