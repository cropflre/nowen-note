import type Database from "better-sqlite3";
import { recordConflict } from "./conflict.js";
import { SYNC_SNAPSHOT_MAX_PAGE_SIZE, syncSnapshotMaxPages } from "./constants.js";
import { SyncError } from "./errors.js";
import { applyKnowledgeTreeSnapshotLocal } from "./knowledgeTreeApplyLocal.js";
import {
  isKnowledgeTreeSyncReady,
  markKnowledgeTreeSyncReady,
} from "./knowledgeTreeReadiness.js";
import { prepareKnowledgeTreeSnapshot, type KnowledgeTreeSnapshotItem } from "./knowledgeTreeSnapshot.js";
import type {
  RemoteSnapshotOutline,
  SyncRemoteClient,
  SyncProtocolSubscription,
} from "./remote.js";
import { SYNC_V2_NEGOTIATED_ENTITY_TYPES } from "./types.js";
import type { SyncNegotiatedEntityType } from "./types.js";

export type KnowledgeTreeBaselineStatus = "ready" | "conflict" | "unsupported";

export interface KnowledgeTreeBaselineResult {
  status: KnowledgeTreeBaselineStatus;
  scopeKey: string;
  snapshotSequence: number;
  conflictCount: number;
}

interface BaselineOptions {
  db: Database.Database;
  profileId: string;
  deviceId: string;
  userId: string;
  scopeKey: string;
  workspaceId: string | null;
  client: SyncRemoteClient;
  pageSize?: number;
}

const STRUCTURE_FIELDS = [
  "resourceType", "resourceId", "nodeType", "parentId", "sortOrder", "isDeleted", "deletedAt",
] as const;

function sameStructure(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return STRUCTURE_FIELDS.every((key) => (a[key] ?? null) === (b[key] ?? null));
}

// 旧版本可能在回收操作上传前就比较两端目录。仅当历史差异只有回收状态，
// 且当前两端都与当时的本机回收状态完全一致时，才关闭该条提示。
function closeAgreedTrashConflict(options: BaselineOptions, entityId: string, current: Record<string, unknown>): void {
  if (current.resourceType !== "note" || current.isDeleted !== 1 || entityId !== "note:" + current.resourceId) return;
  const { db, profileId, scopeKey, workspaceId } = options;
  const rows = db.prepare(`
    SELECT id,localPayload,remotePayload FROM sync_conflicts
    WHERE profileId=? AND scopeKey=? AND entityType='knowledge_tree_node' AND entityId=? AND status='unresolved'
      AND localPayload IS NOT NULL AND remotePayload IS NOT NULL AND basePayload IS NULL
  `).all(profileId, scopeKey, entityId) as Array<{ id: string; localPayload: string; remotePayload: string }>;
  for (const row of rows) {
    let local: Record<string, unknown>, remote: Record<string, unknown>;
    try {
      local = JSON.parse(row.localPayload);
      remote = JSON.parse(row.remotePayload);
    } catch { continue; }
    if (local?.id !== entityId || remote?.id !== entityId || local.workspaceId !== workspaceId || remote.workspaceId !== workspaceId
        || remote.isDeleted !== 0 || remote.deletedAt !== null || !sameStructure(local, current)
        || !sameStructure(remote, { ...current, isDeleted: 0, deletedAt: null })) continue;
    db.prepare("UPDATE sync_conflicts SET status='resolved',resolvedAt=datetime('now') WHERE id=?").run(row.id);
  }
}

function hasUnresolvedConflict(
  db: Database.Database,
  profileId: string,
  scopeKey: string,
  entityId: string,
): boolean {
  return Boolean(db.prepare(`
    SELECT 1 FROM sync_conflicts
    WHERE profileId = ? AND scopeKey = ?
      AND entityType = 'knowledge_tree_node' AND entityId = ?
      AND status = 'unresolved'
    LIMIT 1
  `).get(profileId, scopeKey, entityId));
}

function preparedLocalOverrideMatches(
  db: Database.Database,
  profileId: string,
  scopeKey: string,
  entityId: string,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
): boolean {
  const row = db.prepare(`
    SELECT payload FROM sync_outbox
    WHERE profileId = ? AND scopeKey = ?
      AND entityType = 'knowledge_tree_node' AND entityId = ?
      AND status IN ('pending', 'inflight', 'failed')
    ORDER BY rowid DESC LIMIT 1
  `).get(profileId, scopeKey, entityId) as { payload: string | null } | undefined;
  if (!row?.payload) return false;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(row.payload) as Record<string, unknown>;
  } catch {
    return false;
  }
  const desiredMatches = sameStructure(payload, local);
  const baseMatches =
    (payload.baseParentId ?? null) === (remote.parentId ?? null)
    && payload.baseSortOrder === remote.sortOrder
    && payload.baseIsDeleted === remote.isDeleted;
  return desiredMatches && baseMatches;
}

function recordBaselineConflict(
  db: Database.Database,
  options: Pick<BaselineOptions, "profileId" | "scopeKey">,
  entityId: string,
  local: Record<string, unknown> | null,
  remote: Record<string, unknown> | null,
): void {
  if (hasUnresolvedConflict(db, options.profileId, options.scopeKey, entityId)) return;
  recordConflict(db, {
    profileId: options.profileId,
    scopeKey: options.scopeKey,
    entityType: "knowledge_tree_node",
    entityId,
    localPayload: local,
    remotePayload: remote,
  });
}

async function readRemoteTreeSnapshot(
  options: BaselineOptions,
  subscription: SyncProtocolSubscription,
): Promise<{ sequence: number; items: KnowledgeTreeSnapshotItem[] }> {
  const items: KnowledgeTreeSnapshotItem[] = [];
  let cursor: string | null = null;
  let sequence = 0;
  let pages = 0;
  let pageSize = options.pageSize ?? 200;
  do {
    // 协议要求从头走完整份快照才能绑定知识树，但这里只用得到树节点，其余实体只要 ID。
    const page: RemoteSnapshotOutline<SyncNegotiatedEntityType> =
      await options.client.snapshot<SyncNegotiatedEntityType>(
      cursor,
      sequence,
      pageSize,
      options.scopeKey,
      subscription,
      ["knowledge_tree_node"],
    );
    if (page.nextCursor && page.nextCursor === cursor) {
      throw new SyncError("SERVER_ERROR", "知识树基线 Snapshot 分页游标没有前进");
    }
    if (sequence === 0) sequence = page.snapshotSequence;
    for (const item of page.items) {
      if (item.entityType === "knowledge_tree_node") {
        items.push({ entityId: item.entityId, payload: item.payload! });
      } else if (!item.payload) {
        // 服务端支持只回 ID，每页都很小，改用最大页减少往返。
        pageSize = SYNC_SNAPSHOT_MAX_PAGE_SIZE;
      }
    }
    cursor = page.nextCursor;
    pages += 1;
    if (pages > syncSnapshotMaxPages(options.pageSize ?? 200)) {
      throw new SyncError("SERVER_ERROR", "知识树基线 Snapshot 分页超过安全上限");
    }
  } while (cursor);
  return { sequence, items };
}

/**
 * Establish the tree protocol only after local and remote structural state is safe to converge.
 *
 * No tree data is overwritten here. A structural mismatch is stored in the existing conflict
 * ledger and leaves the scope locked. After the user chooses "keep local", the queued CAS
 * mutation is recognized on the next run and the scope can be bound safely.
 */
export async function runKnowledgeTreeBaseline(
  options: BaselineOptions,
): Promise<KnowledgeTreeBaselineResult> {
  if (isKnowledgeTreeSyncReady(options.db, options.profileId, options.scopeKey)) {
    return { status: "ready", scopeKey: options.scopeKey, snapshotSequence: 0, conflictCount: 0 };
  }
  const subscription: SyncProtocolSubscription = {
    entityTypes: SYNC_V2_NEGOTIATED_ENTITY_TYPES,
    deviceId: options.deviceId,
  };

  let remoteSnapshot: Awaited<ReturnType<typeof readRemoteTreeSnapshot>>;
  try {
    remoteSnapshot = await readRemoteTreeSnapshot(options, subscription);
  } catch (error) {
    if (error instanceof SyncError && error.code === "INVALID_PAYLOAD") {
      return { status: "unsupported", scopeKey: options.scopeKey, snapshotSequence: 0, conflictCount: 0 };
    }
    throw error;
  }

  const localItems = prepareKnowledgeTreeSnapshot(
    options.db,
    options.userId,
    options.workspaceId,
  );
  const local = new Map(localItems.map((item) => [item.entityId, item.payload]));
  const remote = new Map(remoteSnapshot.items.map((item) => [item.entityId, item.payload]));
  const ids = new Set([...local.keys(), ...remote.keys()]);
  let conflicts = 0;

  for (const entityId of ids) {
    const localPayload = local.get(entityId) ?? null;
    const remotePayload = remote.get(entityId) ?? null;
    if (!localPayload || !remotePayload) {
      recordBaselineConflict(options.db, options, entityId, localPayload, remotePayload);
      conflicts += 1;
      continue;
    }
    if (sameStructure(localPayload, remotePayload)) {
      closeAgreedTrashConflict(options, entityId, localPayload);
      // 两端结构已完全一致（零数据改写）时，自动销账因升级错绑（localPayload IS NULL）
      // 或本机笔记尚在上传队列中（remotePayload IS NULL）产生的单侧幽灵知识树冲突，让树同步自然收敛。
      options.db.prepare(`
        UPDATE sync_conflicts
        SET status = 'resolved', resolvedAt = datetime('now')
        WHERE profileId = ? AND scopeKey = ?
          AND entityType = 'knowledge_tree_node' AND entityId = ?
          AND status = 'unresolved' AND (localPayload IS NULL OR remotePayload IS NULL)
      `).run(options.profileId, options.scopeKey, entityId);
      continue;
    }
    if (preparedLocalOverrideMatches(
      options.db,
      options.profileId,
      options.scopeKey,
      entityId,
      localPayload,
      remotePayload,
    )) {
      continue;
    }
    recordBaselineConflict(options.db, options, entityId, localPayload, remotePayload);
    conflicts += 1;
  }

  // 复核旧回收差异时，同一空间还可能有用户未处理的目录移动，不能提前确认整棵树。
  if (!conflicts) {
    conflicts = options.db.prepare(`
      SELECT count(*) FROM sync_conflicts WHERE profileId=? AND scopeKey=?
        AND entityType='knowledge_tree_node' AND status='unresolved'
    `).pluck().get(options.profileId, options.scopeKey) as number;
  }
  if (conflicts > 0) {
    return {
      status: "conflict",
      scopeKey: options.scopeKey,
      snapshotSequence: remoteSnapshot.sequence,
      conflictCount: conflicts,
    };
  }

  await options.client.ack(
    options.deviceId,
    remoteSnapshot.sequence,
    options.scopeKey,
    subscription,
  );
  markKnowledgeTreeSyncReady(options.db, options.profileId, options.scopeKey);
  return {
    status: "ready",
    scopeKey: options.scopeKey,
    snapshotSequence: remoteSnapshot.sequence,
    conflictCount: 0,
  };
}

/**
 * Adopt the remote knowledge tree immediately after a clean initial download
 * (when the local database had zero pre-existing tree nodes before import).
 *
 * Without this, local triggers synthesize default sortOrder/parentId rows during
 * legacy-entity import and omit file nodes / doc-under-doc links, causing
 * runKnowledgeTreeBaseline to flag hundreds of false conflicts on brand-new devices.
 *
 * Strictly safe under DCC-004: callers only invoke this when the local tree was
 * empty before the initial download, so zero user tree edits exist to overwrite.
 */
export async function adoptKnowledgeTreeOnCleanDownload(
  options: BaselineOptions,
): Promise<"ready" | "unsupported" | "deferred"> {
  if (isKnowledgeTreeSyncReady(options.db, options.profileId, options.scopeKey)) {
    return "ready";
  }
  const subscription: SyncProtocolSubscription = {
    entityTypes: SYNC_V2_NEGOTIATED_ENTITY_TYPES,
    deviceId: options.deviceId,
  };
  let remoteSnapshot: Awaited<ReturnType<typeof readRemoteTreeSnapshot>>;
  try {
    remoteSnapshot = await readRemoteTreeSnapshot(options, subscription);
  } catch (error) {
    if (error instanceof SyncError && error.code === "INVALID_PAYLOAD") {
      return "unsupported";
    }
    return "deferred";
  }
  try {
    if (remoteSnapshot.items.length > 0) {
      applyKnowledgeTreeSnapshotLocal(options.db, remoteSnapshot.items, {
        userId: options.userId,
        workspaceId: options.workspaceId,
        profileId: options.profileId,
        allowMissingProjection: true,
      });
    }
    await options.client.ack(
      options.deviceId,
      remoteSnapshot.sequence,
      options.scopeKey,
      subscription,
    );
    markKnowledgeTreeSyncReady(options.db, options.profileId, options.scopeKey);
    return "ready";
  } catch {
    // Window edits on remote during download can reference a brand-new resource not yet pulled;
    // defer safely so SyncEngine catches up on its next cycle without failing initial download.
    return "deferred";
  }
}
