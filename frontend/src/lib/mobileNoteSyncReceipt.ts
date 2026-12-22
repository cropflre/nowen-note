import type { NativeDatabase } from "./nativeDatabase";
import type { NoteReceiptPhase } from "./noteSyncReceipt";

export interface NativeNoteSyncReceipt {
  phase: NoteReceiptPhase;
  localRevision: number | null;
  acknowledgedRevision: number | null;
}
export function nativeReceiptKey(profileId: string, noteId: string): string {
  return `note-receipt:v1:${profileId}:${noteId}`;
}
/** Persisted mutation-specific ACK, scoped to the profile and note. */
export async function readNativeNoteSyncReceipt(
  db: NativeDatabase, profileId: string, noteId: string,
): Promise<NativeNoteSyncReceipt> {
  const conflicts = await db.query<{ id: string }>(
    `SELECT id FROM sync_conflicts WHERE profileId=? AND status='unresolved' AND (
      (entityType='note' AND entityId=?) OR (entityType='knowledge_tree_node' AND scopeKey='personal'
        AND EXISTS (SELECT 1 FROM json_each(localPayload,'$.lifecycleNodes') node
          WHERE json_extract(node.value,'$.resourceType')='note' AND json_extract(node.value,'$.resourceId')=?))) LIMIT 1`,
    [profileId, noteId, noteId],
  );
  if (conflicts.length) return { phase: "conflict", localRevision: null, acknowledgedRevision: null };
  const pending = await db.query<{ status: string; lastError: string | null }>(
    `SELECT status,lastError FROM sync_outbox WHERE profileId=? AND status IN ('pending','failed','inflight') AND (
      (entityType='note' AND entityId=?) OR (entityType='attachment' AND json_extract(payload,'$.noteId')=?)
      OR (entityType='knowledge_tree_node' AND scopeKey='personal'
        AND EXISTS (SELECT 1 FROM json_each(payload,'$.lifecycleNodes') node
          WHERE json_extract(node.value,'$.resourceType')='note' AND json_extract(node.value,'$.resourceId')=?))) LIMIT 20`,
    [profileId, noteId, noteId, noteId],
  );
  // Attachment bytes this device has not uploaded yet. Download-only states
  // mean the server already has the bytes, so they do not block confirmation.
  const upload = (await db.query<{ transferStatus: string }>(
    `SELECT transferStatus FROM attachments WHERE transferStatus IN ('local','pending_upload','uploading','failed')
      AND noteId=? AND (transferStatus<>'failed' OR available=1 OR transferError='LOCAL_FILE_MISSING') ORDER BY transferStatus='failed' DESC LIMIT 1`,
    [noteId],
  ))[0];
  if (upload?.transferStatus === "failed" || pending.some((row) => row.status === "failed" || !!row.lastError))
    return { phase: "error", localRevision: null, acknowledgedRevision: null };
  if (upload || pending.length) return { phase: "pending", localRevision: null, acknowledgedRevision: null };
  const rows = await db.query<{ value: string }>(
    "SELECT value FROM native_runtime_meta WHERE key=? LIMIT 1", [nativeReceiptKey(profileId, noteId)],
  );
  try {
    const receipt = rows[0] && JSON.parse(rows[0].value) as { mutationId?: unknown; serverVersion?: unknown };
    if (typeof receipt?.mutationId === "string" && receipt.mutationId
      && typeof receipt.serverVersion === "number" && Number.isSafeInteger(receipt.serverVersion)
      && receipt.serverVersion > 0) {
      const version = receipt.serverVersion;
      return { phase: "confirmed", localRevision: null, acknowledgedRevision: version };
    }
  } catch { /* Corrupt metadata cannot prove an ACK. */ }
  return { phase: "unverified", localRevision: null, acknowledgedRevision: null };
}
