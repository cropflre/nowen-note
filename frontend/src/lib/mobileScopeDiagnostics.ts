import type { NativeDatabase } from "./nativeDatabase";
import type { RecoveryScopeDisposition, RecoveryScopeSummary, SyncScopeStatus, SyncScopesResponse } from "./syncLocalApi";

type ScopeRow = Omit<SyncScopeStatus, "profileId"> & {
  profileId: string | null;
  inflightMutations: number;
};

/** One read-only SQLite statement: counts must refer to the same profile and
 * scope snapshot, including retained rows that no longer have a scope record. */
export async function readMobileWorkspaceScopes(db: NativeDatabase, profileId: string): Promise<SyncScopesResponse> {
  const rows = await db.query<ScopeRow>(`
    WITH queue AS (
      SELECT scopeKey,
        SUM(CASE WHEN status IN ('pending','failed') THEN 1 ELSE 0 END) pendingMutations,
        SUM(CASE WHEN status='inflight' THEN 1 ELSE 0 END) inflightMutations
      FROM sync_outbox WHERE profileId=? GROUP BY scopeKey
    ), conflicts AS (
      SELECT scopeKey,COUNT(*) conflictCount FROM sync_conflicts
      WHERE profileId=? AND status='unresolved' GROUP BY scopeKey
    ), keys AS (
      SELECT scopeKey FROM sync_workspace_scopes WHERE profileId=?
      UNION SELECT scopeKey FROM queue UNION SELECT scopeKey FROM conflicts
    )
    SELECT k.scopeKey,s.profileId,s.workspaceId,s.workspaceName,s.role,s.canWrite,
      s.accessFingerprint,s.accessStatus,s.updatedAt,
      COALESCE(q.pendingMutations,0) pendingMutations,COALESCE(q.inflightMutations,0) inflightMutations,
      COALESCE(c.conflictCount,0) conflictCount,st.lastSyncAt,st.lastError
    FROM keys k
    LEFT JOIN sync_workspace_scopes s ON s.profileId=? AND s.scopeKey=k.scopeKey
    LEFT JOIN sync_state st ON st.profileId=? AND st.scopeKey=k.scopeKey
    LEFT JOIN queue q ON q.scopeKey=k.scopeKey
    LEFT JOIN conflicts c ON c.scopeKey=k.scopeKey
    ORDER BY s.workspaceName,k.scopeKey
  `, [profileId,profileId,profileId,profileId,profileId]);
  const scopes: RecoveryScopeSummary[] = rows.map(row => {
    const disposition: RecoveryScopeDisposition = row.scopeKey === "personal" ? "personal"
      : !row.workspaceId ? "unverified"
      : row.accessStatus === "access_revoked" ? "access_revoked"
      : !row.canWrite ? "read_only"
      : row.accessStatus === "active" ? "active" : "unverified";
    return {
      scopeKey: row.scopeKey, workspaceName: row.workspaceName,
      disposition, frozen: disposition !== "active" && disposition !== "personal",
      pendingMutations: Number(row.pendingMutations), inflightMutations: Number(row.inflightMutations), conflictCount: Number(row.conflictCount),
    };
  });
  const sum = (field: "pendingMutations" | "conflictCount", frozen: boolean) =>
    scopes.reduce((count,scope) => count + (scope.frozen === frozen ? scope[field] : 0),0);
  return {
    profileId,
    items: rows.filter(row => row.profileId === profileId).map(row => ({...row, profileId})),
    recovery: {
      activePendingMutations: sum("pendingMutations",false), frozenPendingMutations: sum("pendingMutations",true),
      activeConflicts: sum("conflictCount",false), frozenConflicts: sum("conflictCount",true), scopes,
    },
  };
}
