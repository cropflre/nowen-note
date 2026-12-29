import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { ensureScopedTag, trackTransferredTag } from "../services/tagScope.js";
import type { Migration } from "./migrations.impl.js";

interface Binding {
  noteId: string;
  oldTagId: string;
  userId: string;
  workspaceId: string | null;
  oldWorkspaceId: string | null;
  name: string;
  color: string | null;
}

// 旧转移逻辑只会复用操作人自己的标签。不能把别人的私人标签或另一个团队的标签公开。
const bindings = `
  SELECT n.id AS noteId, t.id AS oldTagId, n.userId, n.workspaceId,
         t.workspaceId AS oldWorkspaceId, t.name, t.color
  FROM note_tags nt
  JOIN notes n ON n.id=nt.noteId
  JOIN tags t ON t.id=nt.tagId AND t.userId=n.userId
  JOIN users u ON u.id=n.userId
  JOIN workspaces w ON w.id=COALESCE(n.workspaceId,t.workspaceId)
  JOIN workspace_members m ON m.workspaceId=w.id AND m.userId=n.userId
  WHERE (n.workspaceId IS NULL) <> (t.workspaceId IS NULL)
    AND (n.workspaceId IS NULL OR m.role IN ('owner','admin','editor'))
    AND length(trim(t.name)) > 0`;

function sameBinding(json: string | null, row: Binding): boolean {
  if (!json) return false;
  try {
    const data = JSON.parse(json);
    return (
      data?.noteId === row.noteId &&
      data.tagId === row.oldTagId &&
      (data.workspaceId === undefined || data.workspaceId === row.workspaceId)
    );
  } catch {
    return false;
  }
}

interface Intent {
  profileId: string;
  scopeKey: string;
  operation: string;
  payload: string | null;
  remote: string | null;
  base: string | null;
  deviceId: string | null;
}

function repair(db: Database.Database, pendingProfile?: string) {
  const candidates = db
    .prepare(
      bindings +
        (pendingProfile
          ? `
    AND (nt.noteId, nt.tagId) IN (
      SELECT noteId, oldTagId FROM transfer_tag_repairs WHERE profileId=? AND newTagId IS NULL
    )
    AND EXISTS (SELECT 1 FROM transfer_tag_repairs r WHERE r.noteId=n.id AND r.oldTagId=t.id
      AND r.userId=n.userId AND r.workspaceId IS n.workspaceId AND r.oldWorkspaceId IS t.workspaceId)`
          : " AND NOT EXISTS (SELECT 1 FROM transfer_tag_repairs r WHERE r.noteId=n.id AND r.oldTagId=t.id)"),
    )
    .all(...(pendingProfile ? [pendingProfile] : [])) as Binding[];
  if (!candidates.length) return;
  const active = db
    .prepare(
      `
    SELECT p.id, p.localUserId, d.deviceId FROM sync_v2_outbox_target target
    JOIN sync_profiles p ON p.id=target.profileId CROSS JOIN sync_v2_local_device d
    WHERE (SELECT enabled FROM sync_v2_should_enqueue)=1
  `,
    )
    .get() as { id: string; localUserId: string | null; deviceId: string } | undefined;
  const intents = db.prepare(`
    SELECT profileId,scopeKey,operation,payload,NULL AS remote,NULL AS base,deviceId FROM sync_outbox
    WHERE entityType='note_tag' AND entityId=?
    UNION ALL
    SELECT profileId,scopeKey,'upsert',localPayload,remotePayload,basePayload,NULL FROM sync_conflicts
    WHERE entityType='note_tag' AND entityId=? AND status='unresolved'`);
  const profiles = db.prepare(`
    SELECT p.id,p.localUserId,s.accessStatus,s.canWrite FROM sync_profiles p
    LEFT JOIN sync_workspace_scopes s ON s.profileId=p.id AND s.scopeKey=?
    WHERE p.id=? OR (? IS NULL AND p.localUserId=? AND (s.scopeKey IS NOT NULL OR ?='personal'))`);
  const remember = db.prepare(`
    INSERT INTO transfer_tag_repairs (noteId,oldTagId,userId,workspaceId,oldWorkspaceId,profileId)
    VALUES (?,?,?,?,?,?)`);
  const attach = db.prepare("INSERT OR IGNORE INTO note_tags (noteId,tagId) VALUES (?,?)");
  const check = db.prepare("SELECT 1 FROM note_tags WHERE noteId=? AND tagId=?");
  const detach = db.prepare("DELETE FROM note_tags WHERE noteId=? AND tagId=?");
  const finish = db.prepare(`UPDATE transfer_tag_repairs SET newTagId=?,repairedAt=datetime('now')
    WHERE noteId=? AND oldTagId=? AND newTagId IS NULL`);
  const lastRow = db.prepare("SELECT COALESCE(MAX(rowid),0) FROM sync_outbox").pluck();
  const queued = db.prepare(`SELECT 1 FROM sync_outbox WHERE profileId=? AND scopeKey=?
    AND entityType=? AND entityId=? AND operation=? AND rowid>?`);
  // 同一实体按 createdAt、rowid 依次合并。即使用户调回时钟，解除也要排在旧写入之后。
  const orderDetach = db.prepare(`
    UPDATE sync_outbox SET createdAt=(
      SELECT MAX(createdAt) FROM sync_outbox
      WHERE profileId=? AND scopeKey=? AND entityType='note_tag' AND entityId=?
    ) WHERE profileId=? AND scopeKey=? AND entityType='note_tag' AND entityId=?
      AND operation='delete' AND rowid>?`);
  const resolve = db.prepare(`UPDATE sync_conflicts SET status='resolved',resolvedAt=datetime('now')
    WHERE profileId=? AND scopeKey=? AND entityType='note_tag' AND entityId=? AND status='unresolved'`);

  for (const row of candidates) {
    const scopeKey = row.workspaceId ? "workspace:" + row.workspaceId : "personal";
    const entityId = row.noteId + ":" + row.oldTagId;
    const entries = intents.all(entityId, entityId) as Intent[];
    const expectedProfile = pendingProfile ?? entries[0]?.profileId ?? null;
    // 只处理与现存错绑完全相符的写入。删除意图、其他服务器、内容不明的冲突均原样保留。
    if (
      entries.some(
        (e) =>
          e.profileId !== expectedProfile ||
          e.scopeKey !== scopeKey ||
          e.operation !== "upsert" ||
          (!e.payload && !e.remote) ||
          (e.payload !== null && !sameBinding(e.payload, row)) ||
          (e.remote !== null && !sameBinding(e.remote, row)) ||
          (e.base !== null && !sameBinding(e.base, row)),
      )
    )
      continue;
    const matches = profiles.all(scopeKey, expectedProfile, expectedProfile, row.userId, scopeKey) as Array<{
      id: string;
      localUserId: string | null;
      accessStatus: string | null;
      canWrite: number | null;
    }>;
    if (matches.length > 1 || (expectedProfile && !matches.length)) continue;
    const profile = matches[0];
    if (profile && profile.localUserId !== row.userId) continue;
    if (!profile && active) continue;
    // 先保存原始关联。停用或撤权期间不替用户写队列，原账号恢复同步时再核对一次。
    if (!pendingProfile) {
      remember.run(row.noteId, row.oldTagId, row.userId, row.workspaceId, row.oldWorkspaceId, profile?.id ?? null);
    }
    if (
      profile &&
      (profile.id !== active?.id ||
        active.localUserId !== row.userId ||
        (profile.accessStatus !== null && (profile.accessStatus !== "active" || !profile.canWrite)) ||
        entries.some((e) => e.deviceId && e.deviceId !== active.deviceId))
    )
      continue;

    const before = profile ? lastRow.get() : 0;
    const { tag, created } = ensureScopedTag(db, {
      id: randomUUID(),
      userId: row.userId,
      workspaceId: row.workspaceId,
      name: row.name,
      color: row.color || "#58a6ff",
    });
    const attached = attach.run(row.noteId, tag.id).changes;
    if (!check.get(row.noteId, tag.id)) throw new Error("目标标签关联未写入，升级已回滚");
    // 触发器生成新关联和旧关联的解除。同步引擎按实体合并旧 upsert 与 delete，
    // 仅收到服务端 ACK 后才会一起出队，不清除原 mutation 或改写其载荷。
    if (
      detach.run(row.noteId, row.oldTagId).changes !== 1 ||
      finish.run(tag.id, row.noteId, row.oldTagId).changes !== 1
    ) {
      throw new Error("原标签关联未完整迁移，升级已回滚");
    }
    if (profile) {
      if (
        (created && !queued.get(profile.id, scopeKey, "tag", tag.id, "upsert", before)) ||
        (attached && !queued.get(profile.id, scopeKey, "note_tag", row.noteId + ":" + tag.id, "upsert", before)) ||
        !queued.get(profile.id, scopeKey, "note_tag", entityId, "delete", before)
      ) {
        throw new Error("标签修复未完整入队，操作已回滚");
      }
      if (created) trackTransferredTag(db, tag.id);
      if (entries.some((e) => e.deviceId)) {
        orderDetach.run(profile.id, scopeKey, entityId, profile.id, scopeKey, entityId, before);
      }
      resolve.run(profile.id, scopeKey, entityId);
    }
  }
}

export function resumeTransferTagRepair(db: Database.Database, profileId: string, userId: string): void {
  if (
    !db
      .prepare(
        `SELECT 1 FROM transfer_tag_repairs r JOIN sync_profiles p ON p.id=r.profileId
      WHERE r.profileId=? AND r.newTagId IS NULL AND p.localUserId=? AND r.userId=p.localUserId LIMIT 1`,
      )
      .get(profileId, userId)
  )
    return;
  db.transaction(() => repair(db, profileId))();
}

export const transferTagRepairMigration: Migration = {
  version: 175,
  name: "repair-cross-space-note-tags",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS transfer_tag_repairs (
        noteId TEXT NOT NULL, oldTagId TEXT NOT NULL, userId TEXT NOT NULL,
        workspaceId TEXT, oldWorkspaceId TEXT, profileId TEXT, newTagId TEXT, repairedAt TEXT,
        PRIMARY KEY (noteId,oldTagId)
      );
      CREATE INDEX IF NOT EXISTS idx_transfer_tag_pending ON transfer_tag_repairs(profileId) WHERE newTagId IS NULL;
    `);
    // 旧进程异常退出可能残留防回环标记，常规启动复位晚于迁移。
    db.exec("UPDATE sync_v2_suppression SET suppressed=0 WHERE id=1 AND suppressed<>0");
    installTransferTagQueue(db);
    repair(db);
  },
};

// v175 执行修复时需要记录自动新建标签的来源。早期已执行 v175 的开发库由 v176 补表。
function installTransferTagQueue(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS transfer_tag_queue (
      mutationId TEXT PRIMARY KEY REFERENCES sync_outbox(mutationId) ON DELETE CASCADE,
      supersededBy TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_transfer_tag_replacement ON transfer_tag_queue(supersededBy);
  `);
}

export const transferTagQueueMigration: Migration = {
  version: 176,
  name: "track-transferred-tag-queue",
  up: installTransferTagQueue,
};
