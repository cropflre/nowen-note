import type Database from "better-sqlite3";
import { notifySyncChanged } from "../sync/notify.js";
import { broadcastToUser, reauthorizeWorkspaceRealtime } from "./realtime.js";

/** Access-only changes do not create content feed rows. Explicitly wake affected clients after commit. */
export function notifyWorkspaceGroupAclChanged(db: Database.Database, workspaceId: string): void {
  try { reauthorizeWorkspaceRealtime(workspaceId); } catch { /* Send-time checks remain authoritative. */ }
  const members = db.prepare("SELECT userId FROM workspace_members WHERE workspaceId=?").all(workspaceId) as Array<{ userId: string }>;
  if (!members.length) return;
  try {
    notifySyncChanged(db, members[0].userId, `workspace:${workspaceId}`);
  } catch { /* Permission is authoritative in the database, sync polling retries. */ }
  for (const { userId } of members) {
    try {
      broadcastToUser(userId, { type: "workspace:permissions-changed", workspaceId });
    } catch { /* Notification failure cannot undo committed access changes. */ }
  }
}


/** Team ACL authority remains the server: replicas have synthetic owners and cannot write group policy. */
export function isWorkspaceGroupReplica(db: Database.Database, workspaceId: string): boolean {
  return !!db.prepare(`
    SELECT 1 FROM sync_workspace_scopes s
    JOIN sync_profiles p ON p.id=s.profileId WHERE s.workspaceId=? LIMIT 1
  `).get(workspaceId);
}
