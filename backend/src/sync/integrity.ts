import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { isProtectedNotePayload } from "../lib/encryptedNotes";
import { applyRemoteChanges } from "./applyLocal";
import { SyncError } from "./errors";
import { announceAppliedLocalNotes, flushLocalNote } from "./localNoteBridge";
import { getActiveProfile, getSyncState } from "./profile";
import type { SyncRemoteClient } from "./remote";
import { fetchSnapshotEntities } from "./snapshotSeek";

type Row = Record<string, unknown>;
const queries = {
  note: "SELECT id,version,title,content,contentFormat,note_type,notebookId,isPinned,isFavorite,isArchived,isLocked,isTrashed,trashedAt,sortOrder,themeId FROM notes WHERE userId=@user AND workspaceId IS NULL",
  notebook:
    "SELECT id,parentId,name,isDeleted,deletedAt,sortOrder,color,icon,description FROM notebooks WHERE userId=@user AND workspaceId IS NULL",
  tag: "SELECT id,name,color FROM tags WHERE userId=@user AND workspaceId IS NULL",
  note_tag:
    "SELECT json_array(n.id,t.id) id FROM notes n JOIN note_tags nt ON n.id=nt.noteId JOIN tags t ON t.id=nt.tagId WHERE n.userId=@user AND t.userId=@user AND n.workspaceId IS NULL AND t.workspaceId IS NULL",
  attachment:
    "SELECT a.id,a.noteId,a.filename,a.mimeType,a.size,a.hash FROM attachments a JOIN notes n ON n.id=a.noteId WHERE a.userId=@user AND n.userId=@user AND a.workspaceId IS NULL AND n.workspaceId IS NULL",
} as const;
export type Kind = keyof typeof queries;
const fields = [
  "title",
  "contentFormat",
  "note_type",
  "notebookId",
  "isPinned",
  "isFavorite",
  "isArchived",
  "isLocked",
  "isTrashed",
  "trashedAt",
  "sortOrder",
  "themeId",
];
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const entry = (kind: Kind, row: Row) => ({
  id: String(row.id),
  meta: hash(
    kind === "note"
      ? fields.map((k) => row[k] ?? null)
      : Object.keys(row)
          .sort()
          .map((k) => [k, row[k]]),
  ),
  body: kind === "note" ? hash(row.content) : null,
  version: kind === "note" ? row.version : null,
});
type Entry = ReturnType<typeof entry>;
const limit = 128;
export function page(
  db: Database.Database,
  user: string,
  kind: Kind,
  after: string,
) {
  if (!Object.hasOwn(queries, kind) || after.length > 2048)
    throw new SyncError("INVALID_PAYLOAD");
  const result: Entry[] = [];
  for (const row of db
    .prepare(
      "SELECT * FROM (" +
        queries[kind] +
        ") WHERE id>@after ORDER BY id LIMIT " +
        limit,
    )
    .iterate({ user, after }) as Iterable<Row>)
    result.push(entry(kind, row));
  return result;
}
export const digest = (kind: Kind, entries: Entry[]) =>
  hash(["personal-v1", kind, entries]);
export interface IntegrityPage {
  version: 1;
  sequence: number;
  instance: string;
  fingerprint: string;
  end: string | null;
  digest: string;
  items?: Entry[];
}
function changed(): never {
  throw new SyncError("VERSION_CONFLICT", "INTEGRITY_RECHECK_REQUIRED");
}
export async function inspectPersonal(
  db: Database.Database,
  client: SyncRemoteClient,
  profileId: string,
  user: string,
  signal?: AbortSignal,
) {
  const profile = getActiveProfile(db);
  const seq = getSyncState(db, profileId)?.lastSequence;
  if (
    !profile?.serverInstanceId ||
    !profile.remoteUserId ||
    profile.localUserId !== user ||
    seq === undefined
  )
    changed();
  const fingerprint = createHash("sha256")
    .update("personal:" + profile.remoteUserId)
    .digest("hex");
  const guard = () => {
    const active = getActiveProfile(db),
      state = getSyncState(db, profileId);
    if (
      active?.id !== profileId ||
      active.enabled !== 1 ||
      active.localUserId !== user ||
      active.remoteUserId !== profile.remoteUserId ||
      active.serverUrl !== profile.serverUrl ||
      active.serverInstanceId !== profile.serverInstanceId ||
      state?.lastSequence !== seq ||
      state.accessStatus !== "active" ||
      state.accessFingerprint !== fingerprint ||
      state.lastError ||
      db
        .prepare(
          "SELECT 1 FROM sync_outbox WHERE profileId=? AND scopeKey='personal' LIMIT 1",
        )
        .get(profileId) ||
      db
        .prepare(
          "SELECT 1 FROM sync_conflicts WHERE profileId=? AND scopeKey='personal' AND status='unresolved' LIMIT 1",
        )
        .get(profileId)
    )
      changed();
    signal?.throwIfAborted();
  };
  guard();
  const scope = (await client.listScopes()).find(
    (s) => s.scopeKey === "personal",
  );
  if (scope?.integrity !== "personal-v1")
    throw new SyncError("INVALID_PAYLOAD", "INTEGRITY_UNSUPPORTED");
  const deadline = Date.now() + 120000;
  let budget = 2048;
  const request = async (kind: Kind, after: string, detail = false) => {
    guard();
    if (--budget < 0 || Date.now() > deadline) changed();
    const p = await client.integrity(kind, after, seq, detail);
    if (
      p.version !== 1 ||
      p.instance !== profile.serverInstanceId ||
      p.fingerprint !== fingerprint ||
      p.sequence !== seq ||
      (p.end !== null &&
        (typeof p.end !== "string" ||
          Buffer.compare(Buffer.from(p.end), Buffer.from(after)) <= 0))
    )
      changed();
    return p;
  };
  const repairs = new Map<string, { local: Entry; remote: Entry }>();
  const differences: Record<string, number> = {};
  const proofs: string[] = [];
  for (const kind of Object.keys(queries) as Kind[]) {
    let after = "";
    for (;;) {
      const summary = await request(kind, after);
      const local = page(db, user, kind, after).filter(
        (i) =>
          !summary.end ||
          Buffer.compare(Buffer.from(i.id), Buffer.from(summary.end)) <= 0,
      );
      const own = digest(kind, local);
      proofs.push(own, summary.digest);
      if (own !== summary.digest) {
        const p = await request(kind, after, true);
        if (
          !Array.isArray(p.items) ||
          p.items.length > limit ||
          digest(kind, p.items) !== summary.digest ||
          p.end !== summary.end
        )
          changed();
        // A remote key interval can contain arbitrarily many local-only rows.
        // Keep at most a page of matches and hash each overflow page into the preview.
        const wanted = new Set(p.items.map((e) => e.id));
        const byId = new Map<string, Entry>();
        let diff = 0,
          chunk = local;
        for (;;) {
          for (const entry of chunk) {
            if (wanted.has(entry.id)) byId.set(entry.id, entry);
            else diff++;
          }
          if (chunk.length < limit || chunk.at(-1)!.id === p.end) break;
          if (--budget < 0 || Date.now() > deadline) changed();
          await new Promise<void>((resolve) => setImmediate(resolve));
          guard();
          chunk = page(db, user, kind, chunk.at(-1)!.id).filter(
            (i) =>
              !p.end ||
              Buffer.compare(Buffer.from(i.id), Buffer.from(p.end)) <= 0,
          );
          proofs.push(digest(kind, chunk));
        }
        for (const remote of p.items) {
          const current = byId.get(remote.id);
          byId.delete(remote.id);
          if (!current || hash(current) !== hash(remote)) {
            diff++;
            if (
              kind === "note" &&
              current &&
              current.meta === remote.meta &&
              current.version === remote.version &&
              repairs.size < 20
            ) {
              const row = db
                .prepare(
                  "SELECT * FROM notes WHERE id=? AND userId=? AND workspaceId IS NULL",
                )
                .get(remote.id, user) as Row;
              if (
                row.contentFormat === "markdown" &&
                row.note_type === "normal" &&
                !row.isTrashed &&
                !row.isLocked &&
                !isProtectedNotePayload(row)
              )
                repairs.set(remote.id, { local: current, remote });
            }
          }
        }
        differences[kind] = (differences[kind] ?? 0) + byId.size + diff;
      }
      if (!summary.end) break;
      after = summary.end;
    }
  }
  await request("note", "");
  guard();
  const preview = {
    differences,
    repairable: repairs.size,
    token: hash([profileId, profile.serverInstanceId, seq, proofs]),
  };
  return {
    preview,
    async apply(token: string) {
      if (token !== preview.token || !repairs.size) changed();
      const snapshots = await fetchSnapshotEntities({
        wanted: [...repairs.keys()].map((entityId) => ({
          entityType: "note" as const,
          entityId,
        })),
        fetchPage: (cursor, n) => client.snapshot(cursor, 0, n, "personal"),
      });
      if (snapshots.length !== repairs.size) changed();
      await request("note", "");
      for (const item of snapshots) flushLocalNote(item.entityId, true);
      const count = db.transaction(() => {
        guard();
        for (const { entityId, payload } of snapshots) {
          const row = db
            .prepare(
              "SELECT * FROM notes WHERE id=? AND userId=? AND workspaceId IS NULL",
            )
            .get(entityId, user) as Row | undefined;
          const proof = repairs.get(entityId);
          if (
            !proof ||
            !row ||
            payload.id !== entityId ||
            payload.userId !== profile.remoteUserId ||
            payload.workspaceId !== null ||
            typeof payload.content !== "string" ||
            isProtectedNotePayload(payload) ||
            hash(entry("note", row)) !== hash(proof.local) ||
            hash(entry("note", payload)) !== hash(proof.remote)
          )
            changed();
        }
        const result = applyRemoteChanges(
          db,
          snapshots.map((s) => ({ ...s, operation: "upsert" as const })),
          { profileId, userId: user, scopeKey: "personal", workspaceId: null },
        );
        if (result.applied !== repairs.size || result.skipped) changed();
        for (const [id, proof] of repairs)
          if (
            hash(
              entry(
                "note",
                db.prepare("SELECT * FROM notes WHERE id=?").get(id) as Row,
              ),
            ) !== hash(proof.remote)
          )
            changed();
        return result.applied;
      })();
      announceAppliedLocalNotes(
        user,
        snapshots.map((s) => ({ noteId: s.entityId, operation: "upsert" })),
      );
      return count;
    },
  };
}
