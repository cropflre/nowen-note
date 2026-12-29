import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { applyRemoteChanges } from "./applyLocal";
import { SYNC_SNAPSHOT_MAX_PAGE_SIZE, syncSnapshotMaxPages } from "./constants";
import { enqueueMutation } from "./outbox";
import { runChangeFeedSuppressed } from "./suppression";
import type { SyncScopeDescriptor } from "./scope";
import type { SyncRemoteClient, RemoteSnapshotOutline } from "./remote";
import type { CoalescedMutation } from "./push";
import { SyncError } from "./errors";

interface Context {
  db: Database.Database;
  profileId: string;
  userId: string;
  deviceId: string;
  scope: SyncScopeDescriptor;
  client: SyncRemoteClient;
  stopped: () => boolean;
}

interface Candidate {
  id: string;
  name: string;
  mutationId: string;
}

// 与标签唯一索引的 SQLite lower(trim(name)) 一致。
const normalize = (name: string) => name.replace(/^ +| +$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase());

function candidates({ db, profileId, userId, deviceId, scope }: Context): Candidate[] {
  return db.prepare(`
    SELECT t.id,t.name,o.mutationId FROM transfer_tag_queue q
    JOIN sync_outbox o ON o.mutationId=q.mutationId
    JOIN tags t ON t.id=o.entityId
    JOIN sync_profiles p ON p.id=o.profileId AND p.localUserId=t.userId AND p.enabled=1
    WHERE q.supersededBy IS NULL AND o.profileId=? AND o.scopeKey=? AND o.deviceId=?
      AND t.userId=? AND t.workspaceId IS ? AND o.entityType='tag' AND o.operation='upsert'
      AND o.status IN ('pending','failed') AND json_valid(o.payload)
      AND json_extract(o.payload,'$.name')=t.name AND json_extract(o.payload,'$.color')=t.color
      AND json_extract(o.payload,'$.id')=t.id AND json_extract(o.payload,'$.workspaceId') IS t.workspaceId
  `).all(profileId, scope.scopeKey, deviceId, userId, scope.workspaceId) as Candidate[];
}

// 旧版 NAS 也支持从 tag: 开始的只读快照。只在桌面尚有转移新建的标签时查，
// 不改变同步游标或设备订阅，等所有标签页读完再判断本机 ID 是否也已在远端存在。
export async function reconcileTransferTags(ctx: Context): Promise<void> {
  const { db, scope, client, profileId, userId, deviceId } = ctx;
  if (!scope.canWrite) return;
  const pending = candidates(ctx);
  if (!pending.length) return;
  const originals = new Set(pending.map((tag) => tag.mutationId));
  const names = new Set(pending.map((tag) => normalize(tag.name)));
  const remote = new Map<string, Record<string, unknown>>();
  const ids = new Set<string>();
  let cursor: string | null = "tag:";
  let sequence = 0;
  let pages = 0;
  while (cursor?.startsWith("tag:")) {
    const page: RemoteSnapshotOutline = await client.snapshot(cursor, sequence, SYNC_SNAPSHOT_MAX_PAGE_SIZE, scope.scopeKey, undefined, ["tag"]);
    if (ctx.stopped()) return;
    pages++;
    if (page.scopeKey !== scope.scopeKey || (scope.accessFingerprint && page.accessFingerprint !== scope.accessFingerprint)
        || (page.nextCursor?.startsWith("tag:") && page.nextCursor <= cursor)
        || pages > syncSnapshotMaxPages(SYNC_SNAPSHOT_MAX_PAGE_SIZE)) {
      throw new SyncError("INVALID_PAYLOAD", "标签快照作用域或分页异常，本地记录已保留");
    }
    sequence = page.snapshotSequence;
    for (const item of page.items) {
      if (item.entityType !== "tag") continue;
      const p = item.payload;
      if (!p || p.id !== item.entityId || !item.entityId
          || p.workspaceId !== scope.workspaceId || typeof p.name !== "string" || (p.color != null && typeof p.color !== "string")) {
        throw new SyncError("INVALID_PAYLOAD", "标签快照不完整，本地记录已保留");
      }
      ids.add(item.entityId);
      const key = normalize(p.name);
      if (!names.has(key)) continue;
      if (remote.has(key) || item.entityId.includes(":")) {
        throw new SyncError("INVALID_PAYLOAD", "服务器标签身份不明确，本地记录已保留");
      }
      remote.set(key, p);
    }
    cursor = page.nextCursor;
  }
  if (!remote.size) return;
  db.transaction(() => {
    for (const tag of candidates(ctx)) {
      const payload = remote.get(normalize(tag.name));
      if (!payload || ids.has(tag.id) || !originals.has(tag.mutationId)) continue;
      const target = payload.id as string;
      if (!scope.workspaceId && !db.prepare("SELECT 1 FROM sync_profiles WHERE id=? AND remoteUserId=?")
        .get(profileId, payload.userId ?? null)) continue;
      const references = `((entityType='tag' AND entityId IN (?,?))
        OR (entityType='note_tag' AND (substr(entityId,-length(?)-1)=':'||? OR substr(entityId,-length(?)-1)=':'||?)))`;
      const args = [tag.id, target, tag.id, tag.id, target, target];
      // 其他账号、其他连接、未解决的冲突或用户另行编辑过的标签都不能被自动合并。
      if (db.prepare("SELECT 1 FROM tags WHERE id=?").get(target)
        || db.prepare(`SELECT 1 FROM sync_conflicts WHERE status='unresolved' AND ${references}`).get(...args)) continue;
      const links = db.prepare(`
        SELECT nt.noteId,o.mutationId FROM note_tags nt
        JOIN notes n ON n.id=nt.noteId AND n.workspaceId IS ? AND n.userId=?
        JOIN sync_outbox o ON o.entityType='note_tag' AND o.entityId=nt.noteId||':'||nt.tagId
        WHERE nt.tagId=? AND o.operation='upsert' AND o.profileId=? AND o.scopeKey=? AND o.deviceId=?
          AND o.status IN ('pending','failed') AND json_valid(o.payload)
          AND json_extract(o.payload,'$.tagId')=nt.tagId AND json_extract(o.payload,'$.noteId')=nt.noteId
          AND json_extract(o.payload,'$.workspaceId') IS n.workspaceId
      `).all(scope.workspaceId, userId, tag.id, profileId, scope.scopeKey, deviceId) as Array<{ noteId: string; mutationId: string }>;
      if (!links.length || new Set(links.map((link) => link.noteId)).size !== links.length
          || db.prepare("SELECT count(*) FROM note_tags WHERE tagId=?").pluck().get(tag.id) !== links.length
          || db.prepare(`SELECT count(*) FROM sync_outbox WHERE ${references}`).pluck().get(...args) !== links.length + 1) continue;

      runChangeFeedSuppressed(db, () => {
        db.prepare("UPDATE tags SET name=? WHERE id=?").run("__merging__:" + randomUUID(), tag.id);
        const applied = applyRemoteChanges(db, [{ entityType: "tag", entityId: target, operation: "upsert", payload }],
          { profileId, userId, workspaceId: scope.workspaceId, scopeKey: scope.scopeKey });
        if (applied.applied !== 1) throw new SyncError("DATA_STRUCTURE", "未能接收服务器标签");
        const copied = db.prepare("INSERT INTO note_tags(noteId,tagId) SELECT noteId,? FROM note_tags WHERE tagId=?")
          .run(target, tag.id);
        if (copied.changes !== links.length) throw new SyncError("DATA_STRUCTURE", "标签关联未完整迁移");
        db.prepare("DELETE FROM tags WHERE id=?").run(tag.id);
      });
      // 原请求可能送达过，不能复用其 mutationId 发送不同载荷。保留原队列至新关联获确认。
      for (const [index, link] of links.entries()) {
        const replacement = enqueueMutation(db, {
          profileId, deviceId, scopeKey: scope.scopeKey, entityType: "note_tag", operation: "upsert",
          entityId: link.noteId + ":" + target, payload: { noteId: link.noteId, tagId: target, workspaceId: scope.workspaceId },
        });
        if (!replacement || !db.prepare("SELECT 1 FROM sync_outbox WHERE mutationId=?").get(replacement))
          throw new SyncError("DATA_STRUCTURE", "标签关联未成功入队");
        db.prepare("INSERT INTO transfer_tag_queue(mutationId,supersededBy) VALUES (?,?)").run(link.mutationId, replacement);
        if (!index) db.prepare("UPDATE transfer_tag_queue SET supersededBy=? WHERE mutationId=?").run(replacement, tag.mutationId);
      }
      db.prepare("UPDATE transfer_tag_repairs SET newTagId=? WHERE profileId=? AND newTagId=?").run(target, profileId, tag.id);
    }
  })();
}

export function includeTransferTagPredecessors(db: Database.Database, batch: CoalescedMutation[]): void {
  const previous = db.prepare(`
    SELECT q.mutationId FROM transfer_tag_queue q
    JOIN sync_outbox original ON original.mutationId=q.mutationId
    JOIN sync_outbox replacement ON replacement.mutationId=q.supersededBy
    WHERE q.supersededBy=? AND original.profileId=replacement.profileId
      AND original.scopeKey=replacement.scopeKey AND original.deviceId=replacement.deviceId
  `).pluck();
  for (const item of batch) {
    if (item.entityType !== "note_tag") continue;
    for (const id of [item.mutationId, ...item.supersededIds]) {
      item.supersededIds.push(...previous.all(id) as string[]);
    }
  }
}
