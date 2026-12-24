import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { transferWorkspaceNotesToOwner } from "../services/workspace-deletion";
import { applyRemoteChanges, type RemoteEntityPayload } from "./applyLocal";
import { recordConflict } from "./conflict";
import { runWithOutboxSuppressed } from "./context";
import { SyncError } from "./errors";
import { flushLocalNote } from "./localNoteBridge";
import { enqueueMutation } from "./outbox";
import { getProfile } from "./profile";
import type { SyncScopeDescriptor } from "./scope";
import { fetchSnapshotEntities, type SnapshotSeekPage } from "./snapshotSeek";
import { runChangeFeedSuppressed } from "./suppression";
import { logSyncInfo, logSyncWarn } from "./log";
import type { SyncEntityType } from "./types";

type Entity = "notebook" | "note" | "attachment" | "tag" | "note_tag" | "favorite";
type Local = Record<string, unknown> & { id: string; userId: string; workspaceId: string };
type Wanted = { entityType: Entity; entityId: string };
type TransferScope = { workspaceId: string; scopeKey: string };
type Snapshot = Record<string, unknown>;
const key = (type: string, id: string) => `${type}\u0000${id}`;
const NOTE_FIELDS = ["notebookId","title","content","contentText","contentFormat","note_type","themeId","isPinned","isFavorite","isArchived","isLocked","isTrashed","trashedAt","sortOrder"] as const;
const NOTEBOOK_FIELDS = ["parentId","name","description","icon","color","sortOrder","isDeleted","deletedAt"] as const;
function differs(local: Snapshot, remote: Snapshot, fields: readonly string[]): boolean {
  return fields.some(field => (local[field] ?? null) !== (remote[field] ?? null));
}

interface Options {
  db: Database.Database;
  profileId: string;
  userId: string;
  deviceId: string;
  descriptors: readonly SyncScopeDescriptor[];
  /** Read from the current authenticated remote personal snapshot, never a local export. */
  fetchPage: (cursor: string|null, limit: number|undefined) => Promise<SnapshotSeekPage<SyncEntityType>>;
  isStopped: () => boolean;
  /** Cache only confirmed-empty ordinary revocations in this engine instance. */
  checked: Set<string>;
  blocked?: Set<string>;
}
interface Candidate { scope: TransferScope; notebooks: Local[]; notes: Local[]; attachments: Local[]; tags: Local[];
  noteTags: Array<{noteId:string;tagId:string}>; favorites: Array<{userId:string;noteId:string;createdAt:string}>; }

function readCandidate(db:Database.Database,scope:TransferScope,userId:string):Candidate {
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} WHERE workspaceId=? ORDER BY id`).all(scope.workspaceId) as Local[];
  const tags=db.prepare(`SELECT DISTINCT t.* FROM tags t JOIN note_tags nt ON nt.tagId=t.id
    JOIN notes n ON n.id=nt.noteId WHERE n.workspaceId=? ORDER BY t.id`).all(scope.workspaceId) as Local[];
  const noteTags=db.prepare(`SELECT nt.noteId,nt.tagId FROM note_tags nt JOIN notes n ON n.id=nt.noteId
    WHERE n.workspaceId=? ORDER BY nt.noteId,nt.tagId`).all(scope.workspaceId) as Candidate["noteTags"];
  const favorites=db.prepare(`SELECT f.userId,f.noteId,f.createdAt FROM favorites f JOIN notes n ON n.id=f.noteId
    WHERE f.workspaceId=? AND n.workspaceId=? AND f.userId=? ORDER BY f.noteId`).all(scope.workspaceId,scope.workspaceId,userId) as Candidate["favorites"];
  return {scope,notebooks:rows("notebooks"),notes:rows("notes"),attachments:rows("attachments"),tags,noteTags,favorites};
}
function wantedFor(candidate:Candidate,remoteUserId:string):Wanted[] {
  return ([
    ...candidate.notebooks.map(row=>({entityType:"notebook" as const,entityId:row.id})),
    ...candidate.notes.map(row=>({entityType:"note" as const,entityId:row.id})),
    ...candidate.attachments.map(row=>({entityType:"attachment" as const,entityId:row.id})),
    ...candidate.tags.map(row=>({entityType:"tag" as const,entityId:row.id})),
    ...candidate.noteTags.map(row=>({entityType:"note_tag" as const,entityId:`${row.noteId}:${row.tagId}`})),
    ...candidate.favorites.map(row=>({entityType:"favorite" as const,entityId:`${remoteUserId}:${row.noteId}`})),
  ]);
}

/**
 * Reconcile an already-revoked owner's workspace with a verified personal
 * snapshot containing its original IDs. Revocation ALONE grants no authority:
 * ordinary member revocations are never considered, the remote account
 * fingerprint must match the profile, and every candidate ID (including
 * attachments) needs an authenticated personal-row proof.
 *
 * Partial or stale proof is never permission to promote local-only resources.
 * Such a workspace stays frozen for explicit export/recovery. Old outbox and
 * conflict records are never removed or silently rebound to another scope.
 */
export async function recoverVerifiedOwnerWorkspaceTransfers(options: Options):Promise<number> {
  const { db,profileId,userId,deviceId,descriptors,fetchPage,isStopped,checked,blocked }=options;
  blocked?.clear();
  const profile=getProfile(db,profileId);
  const personal=descriptors.find(d=>d.scopeKey==="personal"&&d.workspaceId===null);
  if (!profile?.remoteUserId || profile.localUserId!==userId || !personal
    || personal.accessFingerprint!==createHash("sha256").update(`personal:${profile.remoteUserId}`).digest("hex")) return 0;
  const live = new Set(descriptors.map(d=>d.scopeKey));
  const scopes=(db.prepare(`SELECT workspaceId,scopeKey FROM sync_workspace_scopes
    WHERE profileId=? AND role='owner' AND accessStatus='access_revoked' AND workspaceId IS NOT NULL`).all(profileId) as TransferScope[])
    .filter(s=>!live.has(s.scopeKey)&&!checked.has(s.scopeKey)&&s.scopeKey===`workspace:${s.workspaceId}`);
  const candidates=scopes.map(s=>readCandidate(db,s,userId)).filter(c=>c.notebooks.length+c.notes.length>0);
  if (!candidates.length) return 0;

  const entries=await fetchSnapshotEntities<SyncEntityType>({wanted:candidates.flatMap(c=>wantedFor(c,profile.remoteUserId!)),fetchPage});
  if (isStopped()) return 0;
  const proof=new Map(entries.filter(e=>{
    const p=e.payload;
    if (e.entityType==="note_tag") return p?.workspaceId===null && typeof p.noteId==="string"&&typeof p.tagId==="string"&&e.entityId===`${p.noteId}:${p.tagId}`;
    if (e.entityType==="favorite") return p?.userId===profile.remoteUserId&&typeof p.noteId==="string"&&e.entityId===`${p.userId}:${p.noteId}`;
    return p?.id===e.entityId&&p.workspaceId===null&&p.userId===profile.remoteUserId;
  }).map(e=>[key(e.entityType,e.entityId),e.payload]));

  let transferred=0;
  for(const candidate of candidates) {
    const wanted=wantedFor(candidate,profile.remoteUserId);
    const matched=wanted.filter(w=>proof.has(key(w.entityType,w.entityId))).length;
    if (!matched) {
      // A later remote deletion may migrate these IDs; check again next cycle.
      continue;
    }
    if (matched!==wanted.length) {
      // Some local-only documents/attachments remain. Do not leak them into
      // the personal namespace or alter their ownership to make a guard pass.
      blocked?.add(candidate.scope.scopeKey);
      logSyncWarn("engine.workspace-transfer-unverified", {profileId,scopeKey:candidate.scope.scopeKey,applyCount:matched,state:"partial-proof"});
      continue;
    }
    // Ensure no note editor holds unpersisted input. Network await happened
    // before this flush and the candidate is re-read under the transaction.
    for (const note of candidate.notes) flushLocalNote(note.id);
    if (isStopped()) return transferred;
    const moved=db.transaction(()=>{
      const currentProfile=getProfile(db,profileId);
      if (currentProfile?.enabled!==1 || currentProfile.localUserId!==userId || currentProfile.remoteUserId!==profile.remoteUserId) {
        throw new SyncError("DATA_STRUCTURE","同步账号已变化，工作区恢复未执行，数据已保留",{reason:"WORKSPACE_TRANSFER_PROFILE_CHANGED"});
      }
      const state=db.prepare("SELECT role,accessStatus FROM sync_workspace_scopes WHERE profileId=? AND scopeKey=? AND workspaceId=?")
        .get(profileId,candidate.scope.scopeKey,candidate.scope.workspaceId) as {role:string;accessStatus:string}|undefined;
      if (state?.role!=="owner" || state.accessStatus!=="access_revoked") return 0;
      const now=readCandidate(db,candidate.scope,userId);
      const currentWanted=wantedFor(now,profile.remoteUserId!);
      if (currentWanted.length!==wanted.length || currentWanted.some(w=>!proof.has(key(w.entityType,w.entityId)))) return 0;
      if ([...now.notebooks,...now.notes,...now.attachments].some(row=>row.userId!==userId)) return 0;

      // A personal pending operation with the same identity belongs to a
      // different intent; never overwrite/rebind it on behalf of a revoked scope.
      const personalPending=db.prepare(`SELECT 1 FROM sync_outbox WHERE profileId=? AND scopeKey='personal'
        AND entityType=? AND entityId=? AND status IN ('pending','inflight','failed') LIMIT 1`);
      const personalConflict=db.prepare(`SELECT 1 FROM sync_conflicts WHERE profileId=? AND scopeKey='personal'
        AND entityType=? AND entityId=? AND status='unresolved' LIMIT 1`);
      const localIdentity=(w:Wanted)=>w.entityType==="favorite" ? `${userId}:${w.entityId.slice(profile.remoteUserId!.length+1)}` : w.entityId;
      if (currentWanted.some(w=>personalPending.get(profileId,w.entityType,localIdentity(w))||personalConflict.get(profileId,w.entityType,localIdentity(w)))) return 0;
      // Old attachment binaries are not disposable. If metadata differs or
      // attachment ownership lacks an exact remote proof, retain the full scope
      // instead of risking replacement of the only local file.
      if (now.attachments.some(a=>{
        const r=proof.get(key("attachment",a.id))!;
        return a.noteId!==r.noteId || a.size!==r.size || (a.hash??null)!==(r.hash??null);
      })) return 0;
      // Tags/relations and favorites are independently authorized. The old
      // server didn't move these: absent proofs above freeze the whole scope.
      // Do not overwrite a locally edited tag/relationship or perform implicit
      // personal tag merging. A newer server's deterministic transfer rename is
      // accepted only if its exact new name does not collide locally.
      const oldMetadataPending=db.prepare(`SELECT 1 FROM sync_outbox WHERE profileId=? AND scopeKey=?
        AND entityType IN ('tag','note_tag','favorite') AND status IN ('pending','inflight','failed') LIMIT 1`);
      if (oldMetadataPending.get(profileId,candidate.scope.scopeKey)) return 0;
      const oldMetadataConflict=db.prepare(`SELECT 1 FROM sync_conflicts WHERE profileId=? AND scopeKey=?
        AND entityType IN ('tag','note_tag','favorite') AND status='unresolved' LIMIT 1`);
      if (oldMetadataConflict.get(profileId,candidate.scope.scopeKey)) return 0;
      const occupied=db.prepare(`SELECT 1 FROM tags WHERE userId=? AND workspaceId IS NULL AND lower(trim(name))=lower(trim(?)) AND id<>? LIMIT 1`);
      if(now.tags.some(t=>{
        const remote=proof.get(key("tag",t.id))!;
        if(t.workspaceId!==candidate.scope.workspaceId && !(t.workspaceId===null&&t.userId===userId)) return true;
        if((t.color??null)!==(remote.color??null) || typeof remote.name!=="string") return true;
        // A rename is permitted only in the server's explicit transfer naming
        // convention; any other divergence requires manual recovery.
        const prefix=`${t.name}（工作区迁移 ${t.id.slice(0,8)}）`;
        if(remote.name!==t.name && remote.name!==prefix && !remote.name.startsWith(prefix+"-")) return true;
        return Boolean(occupied.get(userId,remote.name,t.id));
      })) return 0;
      const localPending=db.prepare(`SELECT operation,baseVersion FROM sync_outbox WHERE profileId=? AND scopeKey=?
        AND entityType='note' AND entityId=? AND status IN ('pending','inflight','failed') ORDER BY createdAt,rowid`);
      const replay:Array<{id:string;baseVersion:number;payload:Snapshot}>=[];
      const divergent:Array<{entityType:"notebook"|"note";entityId:string;localPayload:Snapshot;remotePayload:Snapshot}>=[];
      const remoteItems:RemoteEntityPayload[]=[];
      const liveAncestors = (notebookId: unknown): boolean => {
        const seen=new Set<string>();
        while (typeof notebookId === "string" && notebookId) {
          if (seen.has(notebookId)) return false;
          seen.add(notebookId);
          const nb=proof.get(key("notebook",notebookId));
          if (!nb || Number(nb.isDeleted??0)!==0) return false;
          notebookId=nb.parentId;
        }
        return notebookId===null;
      };
      for (const nb of now.notebooks) {
        const remote=proof.get(key("notebook",nb.id))!;
        const local:Snapshot={...nb,workspaceId:null,userId};
        if (differs(local,remote,NOTEBOOK_FIELDS)) divergent.push({entityType:"notebook",entityId:nb.id,localPayload:local,remotePayload:remote});
        remoteItems.push({entityType:"notebook",entityId:nb.id,operation:"upsert",payload:remote});
      }
      for (const note of now.notes) {
        const remote=proof.get(key("note",note.id))!;
        const local:Snapshot={...note,workspaceId:null,userId};
        const pending=localPending.all(profileId,candidate.scope.scopeKey,note.id) as Array<{operation:string;baseVersion:number|null}>;
        // Automatically replay only a non-destructive, unchanged-base edit in
        // the same authenticated directory. Keep the old mutations frozen and
        // create a NEW idempotent personal mutation in the same transaction.
        if (pending.length&&pending.every(row=>row.operation==="upsert")&&Number.isSafeInteger(pending[0].baseVersion)
          &&pending[0].baseVersion===remote.version&&local.notebookId===remote.notebookId
          &&(local.isTrashed??0)===(remote.isTrashed??0)&&liveAncestors(remote.notebookId)) {
          replay.push({id:note.id,baseVersion:Number(pending[0].baseVersion),payload:local});
        } else if (pending.length || differs(local,remote,NOTE_FIELDS)) {
          divergent.push({entityType:"note",entityId:note.id,localPayload:local,remotePayload:remote});
        }
        remoteItems.push({entityType:"note",entityId:note.id,operation:"upsert",payload:remote});
      }
      for (const a of now.attachments) remoteItems.push({entityType:"attachment",entityId:a.id,operation:"upsert",payload:proof.get(key("attachment",a.id))!});

      // Relocation and conflict/replay registration must succeed or rollback
      // together. Do not change existing queue rows or resolved history.
      runWithOutboxSuppressed(()=>runChangeFeedSuppressed(db,()=>{
        transferWorkspaceNotesToOwner(db,candidate.scope.workspaceId,userId);
        // The remote server may have chosen a collision suffix different from
        // this device's available names. Adopt only proven exact tag identity.
        for(const tag of now.tags) {
          const remote=proof.get(key("tag",tag.id))!;
          db.prepare("UPDATE tags SET name=? WHERE id=? AND userId=? AND workspaceId IS NULL").run(remote.name,tag.id,userId);
        }
        for(const conflict of divergent) recordConflict(db,{profileId,scopeKey:"personal",...conflict,
          localVersion: typeof conflict.localPayload.version==="number"?conflict.localPayload.version:null,
          remoteVersion: typeof conflict.remotePayload.version==="number"?conflict.remotePayload.version:null});
      }));
      for(const row of replay) enqueueMutation(db,{
        profileId,scopeKey:"personal",deviceId,entityType:"note",entityId:row.id,operation:"upsert",baseVersion:row.baseVersion,payload:row.payload,
      });
      const result=applyRemoteChanges(db,remoteItems,{userId,scopeKey:"personal",workspaceId:null,profileId});
      // All skipped items must be our intentional personal replays, not an
      // accidental overlapping preexisting outbox/conflict.
      if (result.pendingConflicts.length || result.skipped!==replay.length) {
        throw new SyncError("DATA_STRUCTURE","工作区恢复的本地修改边界已变化，已回滚并保留数据",{reason:"WORKSPACE_TRANSFER_PENDING_CHANGED"});
      }
      return currentWanted.length;
    })();
    if (moved) {
      checked.add(candidate.scope.scopeKey);
      transferred+=moved;
      logSyncInfo("engine.workspace-owner-transfer",{profileId,scopeKey:candidate.scope.scopeKey,applyCount:moved});
    } else {
      blocked?.add(candidate.scope.scopeKey);
      logSyncWarn("engine.workspace-transfer-unverified",{profileId,scopeKey:candidate.scope.scopeKey,applyCount:matched,state:"local-state-changed"});
    }
  }
  return transferred;
}
