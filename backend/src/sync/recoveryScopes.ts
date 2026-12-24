import type Database from "better-sqlite3";
import { SYNC_PERSONAL_SCOPE_KEY } from "./constants";
import type { SyncWorkspaceScopeRow } from "./types";
import { listWorkspaceScopeStates } from "./workspaceScopes";

export type RecoveryScopeDisposition = "personal" | "active" | "read_only" | "access_revoked" | "unverified";

export function recoveryScopeDisposition(scopeKey: string, scope?: SyncWorkspaceScopeRow): RecoveryScopeDisposition {
  if (scopeKey === SYNC_PERSONAL_SCOPE_KEY) return "personal";
  if (!scope?.workspaceId) return "unverified";
  if (scope.accessStatus === "access_revoked") return "access_revoked";
  if (!scope.canWrite) return "read_only";
  return scope.accessStatus === "active" ? "active" : "unverified";
}

export function recoveryScopeIsFrozen(disposition: RecoveryScopeDisposition): boolean {
  return disposition !== "personal" && disposition !== "active";
}

/** Additive, read-only accounting. Existing totals still include every saved intent. */
export function readRecoveryScopes(db: Database.Database, profileId: string) {
  const states = new Map(listWorkspaceScopeStates(db, profileId).map((row) => [row.scopeKey, row]));
  const counts = db.prepare(`
    SELECT scopeKey, SUM(pending) AS pending, SUM(inflight) AS inflight, SUM(conflicts) AS conflicts FROM (
      SELECT scopeKey, SUM(status IN ('pending','failed')) pending, SUM(status='inflight') inflight, 0 conflicts
      FROM sync_outbox WHERE profileId=? GROUP BY scopeKey
      UNION ALL
      SELECT scopeKey, 0, 0, COUNT(*) FROM sync_conflicts
      WHERE profileId=? AND status='unresolved' GROUP BY scopeKey
    ) GROUP BY scopeKey
  `).all(profileId, profileId) as Array<{scopeKey: string; pending: number; inflight: number; conflicts: number}>;
  const scopes = counts.map((row) => {
    const state = states.get(row.scopeKey);
    const disposition = recoveryScopeDisposition(row.scopeKey, state);
    return {
      scopeKey: row.scopeKey, workspaceName: state?.workspaceName ?? null,
      disposition, frozen: recoveryScopeIsFrozen(disposition),
      pendingMutations: Number(row.pending), inflightMutations: Number(row.inflight), conflictCount: Number(row.conflicts),
    };
  });
  const sum = (field: "pendingMutations"|"inflightMutations"|"conflictCount", frozen: boolean) =>
    scopes.reduce((n, scope) => n + (scope.frozen === frozen ? scope[field] : 0), 0);
  return {
    activePendingMutations: sum("pendingMutations", false),
    frozenPendingMutations: sum("pendingMutations", true),
    activeConflicts: sum("conflictCount", false),
    frozenConflicts: sum("conflictCount", true),
    scopes,
  };
}

/** Export only the explicitly requested profile and scope. Preserve raw payloads and statuses. */
export function exportRecoveryIntent(db: Database.Database, profileId: string, scopeKey: string) {
  return {
    format: "nowen-sync-recovery-intent-v1", profileId, scopeKey, exportedAt: new Date().toISOString(),
    pendingMutations: db.prepare("SELECT * FROM sync_outbox WHERE profileId=? AND scopeKey=? ORDER BY rowid").all(profileId, scopeKey),
    conflicts: db.prepare("SELECT * FROM sync_conflicts WHERE profileId=? AND scopeKey=? ORDER BY rowid").all(profileId, scopeKey),
  };
}
