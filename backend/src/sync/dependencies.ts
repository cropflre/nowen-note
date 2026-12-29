import type Database from "better-sqlite3";
export const entityKey = (type: string, id: string) => type + "\u0000" + id;
export function parents(type: string, p?: Record<string, unknown>) {
  const result: string[] = [];
  function link(t: string, id: unknown) {
    if (typeof id === "string" && id) result.push(entityKey(t, id));
  }
  if (type === "notebook" || type === "task" || type === "knowledge_tree_node")
    link(type, p?.parentId);
  if (type === "note") link("notebook", p?.notebookId);
  if (["attachment", "note_tag", "favorite"].includes(type))
    link("note", p?.noteId);
  if (type === "note_tag") link("tag", p?.tagId);
  if (type === "task_reminder") link("task", p?.taskId);
  if (type === "knowledge_tree_node" && typeof p?.resourceType === "string")
    link(
      p.resourceType === "file" ? "attachment" : p.resourceType,
      p.resourceId,
    );
  return result;
}

// Compute transitive dependents only for a scope that actually has blocked work.
export function heldEntities(
  db: Database.Database,
  profile: string,
  scope: string,
  retryOnly: boolean,
) {
  const roots = db
    .prepare(
      `SELECT entityType,entityId,'conflict' AS reason,remotePayload FROM sync_conflicts
    WHERE profileId=? AND scopeKey=? AND status='unresolved'
    UNION ALL SELECT entityType,entityId,lastError,NULL AS remotePayload FROM sync_outbox WHERE profileId=? AND scopeKey=? AND status='failed'`,
    )
    .all(profile, scope, profile, scope) as {
    entityType: string;
    entityId: string;
    reason: string;
    remotePayload: string | null;
  }[];
  if (!roots.length) return [];
  const blocked = new Set<string>(),
    propagate = new Set<string>(),
    queue: string[] = [];
  const hold = (k: string, cascade = true) => {
    blocked.add(k);
    if (cascade && !propagate.has(k)) {
      propagate.add(k);
      queue.push(k);
    }
  };
  const remoteExists = (raw: string | null) => {
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      return Boolean(parsed && typeof parsed === "object" && parsed.deleted !== true);
    } catch {
      return false;
    }
  };
  for (const r of roots) {
    const key = entityKey(r.entityType, r.entityId);
    if (r.reason === "conflict") {
      // Unresolved conflict always holds edits to the same entity, but only cascades
      // to child upserts when the remote entity is absent/deleted.
      hold(key, !remoteExists(r.remotePayload));
    } else if (
      !retryOnly &&
      [
        "INVALID_PAYLOAD",
        "VALIDATION_FAILED",
        "DATA_STRUCTURE",
        "NOTE_LOCKED",
        "NOTE_NOT_TRASHED",
      ].includes(r.reason)
    ) {
      hold(key, true);
    }
  }
  if (!blocked.size) return [];
  const edges = new Map<string, string[]>();
  for (const row of db
    .prepare(
      "SELECT entityType,entityId,operation,payload FROM sync_outbox WHERE profileId=? AND scopeKey=?",
    )
    .iterate(profile, scope) as Iterable<{
    entityType: string;
    entityId: string;
    operation: string;
    payload: string;
  }>) {
    const key = entityKey(row.entityType, row.entityId);
    let data;
    try {
      data = JSON.parse(row.payload);
    } catch {
      hold(key, true);
      continue;
    }
    if (row.operation === "delete") continue;
    for (const parent of parents(row.entityType, data)) {
      const list = edges.get(parent) ?? [];
      list.push(key);
      edges.set(parent, list);
    }
  }
  for (let i = 0; i < queue.length; i++)
    for (const child of edges.get(queue[i]) ?? []) hold(child, true);
  return [...blocked].map((k) => k.split("\u0000"));
}
