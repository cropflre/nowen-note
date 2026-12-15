import type Database from "better-sqlite3";
import {
  normalizeIncomingAssetMetadata,
  prepareAssetBaseline,
  receiveAssetMetadata,
} from "./assetOrganization.js";
import { recordConflict } from "./conflict.js";
import { SyncError } from "./errors.js";
import { applyKnowledgeTreeSnapshotLocal } from "./knowledgeTreeApplyLocal.js";
import {
  isKnowledgeTreeSyncReady,
  markKnowledgeTreeSyncReady,
} from "./knowledgeTreeReadiness.js";
import { prepareKnowledgeTreeSnapshot, type KnowledgeTreeSnapshotItem } from "./knowledgeTreeSnapshot.js";
import { getProfile } from "./profile.js";
import type {
  RemoteSnapshotPage,
  SyncRemoteClient,
  SyncProtocolSubscription,
} from "./remote.js";
import { SYNC_V2_ASSET_ENTITY_TYPES, SYNC_V2_NEGOTIATED_ENTITY_TYPES } from "./types.js";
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
  /** 服务端是否支持个人附件目录（personal-v1）；不传时向 /scopes 探测。 */
  assetOrganization?: boolean;
}

type AssetSnapshotItem = { entityId: string; payload: Record<string, unknown> };

/**
 * 服务端支持个人附件目录时，基线直接按 12 类实体读快照、绑定，并顺带建立附件目录基线。
 * 否则先绑 11 类，引擎随后为附件目录改绑 12 类时，还要把整库再下载、写入一遍。
 */
async function withAssetBaseline(options: BaselineOptions): Promise<boolean> {
  if (options.workspaceId !== null) return false;
  if (options.assetOrganization !== undefined) return options.assetOrganization;
  try {
    const scopes = await options.client.listScopes();
    return scopes.some((scope) => scope.scopeKey === options.scopeKey && scope.assetOrganization === "personal-v1");
  } catch {
    // 探测失败就按旧流程绑 11 类，引擎稍后照常补附件目录绑定。
    return false;
  }
}

function baselineSubscription(options: BaselineOptions, withAssets: boolean): SyncProtocolSubscription {
  return {
    entityTypes: withAssets ? SYNC_V2_ASSET_ENTITY_TYPES : SYNC_V2_NEGOTIATED_ENTITY_TYPES,
    deviceId: options.deviceId,
  };
}

/** 与全量重建末尾相同：ACK 前登记本机整理意图并落远端目录，ACK 成功后才把绑定标为就绪。 */
function prepareAssetBaselineFromSnapshot(options: BaselineOptions, assets: AssetSnapshotItem[]): void {
  const remoteUserId = getProfile(options.db, options.profileId)?.remoteUserId ?? null;
  const entries = assets.map((item) => normalizeIncomingAssetMetadata(
    item.entityId, item.payload, options.userId, remoteUserId,
  ));
  options.db.transaction(() => {
    prepareAssetBaseline(options.db, entries, options.profileId, options.deviceId, options.userId);
    receiveAssetMetadata(options.db, entries, options.profileId, options.userId);
    options.db.prepare("INSERT INTO asset_sync_bindings(profileId,userId,ready) VALUES (?,?,0) ON CONFLICT(profileId) DO NOTHING")
      .run(options.profileId, options.userId);
  })();
}

function markAssetBindingReady(options: BaselineOptions): void {
  options.db.prepare(`INSERT INTO asset_sync_bindings(profileId,userId,ready) VALUES (?,?,1)
    ON CONFLICT(profileId) DO UPDATE SET ready=1`).run(options.profileId, options.userId);
}

const STRUCTURE_FIELDS = [
  "resourceType", "resourceId", "nodeType", "parentId", "sortOrder", "isDeleted", "deletedAt",
] as const;

function sameStructure(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return STRUCTURE_FIELDS.every((key) => (a[key] ?? null) === (b[key] ?? null));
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
): Promise<{ sequence: number; items: KnowledgeTreeSnapshotItem[]; assets: AssetSnapshotItem[] }> {
  const items: KnowledgeTreeSnapshotItem[] = [];
  const assets: AssetSnapshotItem[] = [];
  let cursor: string | null = null;
  let sequence = 0;
  let pages = 0;
  do {
    const page: RemoteSnapshotPage<SyncNegotiatedEntityType> =
      await options.client.snapshot<SyncNegotiatedEntityType>(
      cursor,
      sequence,
      options.pageSize ?? 200,
      options.scopeKey,
      subscription,
    );
    if (sequence === 0) sequence = page.snapshotSequence;
    for (const item of page.items) {
      if (item.entityType === "knowledge_tree_node") {
        items.push({ entityId: item.entityId, payload: item.payload });
      } else if (item.entityType === "attachment_organization") {
        assets.push({ entityId: item.entityId, payload: item.payload });
      }
    }
    cursor = page.nextCursor;
    pages += 1;
    if (pages > 10_000) {
      throw new SyncError("SERVER_ERROR", "知识树基线 Snapshot 分页超过安全上限");
    }
  } while (cursor);
  return { sequence, items, assets };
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
  const withAssets = await withAssetBaseline(options);
  const subscription = baselineSubscription(options, withAssets);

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
      // 升级自 v1.6.1 多账号错绑的库可能残留“localPayload IS NULL”的幽灵知识树冲突：
      // 切回正确本地账号后若两端结构已完全一致（零数据改写），自动销账让树同步恢复。
      options.db.prepare(`
        UPDATE sync_conflicts
        SET status = 'resolved', resolvedAt = datetime('now')
        WHERE profileId = ? AND scopeKey = ?
          AND entityType = 'knowledge_tree_node' AND entityId = ?
          AND status = 'unresolved' AND localPayload IS NULL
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

  if (conflicts > 0) {
    return {
      status: "conflict",
      scopeKey: options.scopeKey,
      snapshotSequence: remoteSnapshot.sequence,
      conflictCount: conflicts,
    };
  }

  if (withAssets) prepareAssetBaselineFromSnapshot(options, remoteSnapshot.assets);
  await options.client.ack(
    options.deviceId,
    remoteSnapshot.sequence,
    options.scopeKey,
    subscription,
  );
  if (withAssets) markAssetBindingReady(options);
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
  const withAssets = await withAssetBaseline(options);
  const subscription = baselineSubscription(options, withAssets);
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
        allowMissingProjection: true,
      });
    }
    if (withAssets) prepareAssetBaselineFromSnapshot(options, remoteSnapshot.assets);
    await options.client.ack(
      options.deviceId,
      remoteSnapshot.sequence,
      options.scopeKey,
      subscription,
    );
    if (withAssets) markAssetBindingReady(options);
    markKnowledgeTreeSyncReady(options.db, options.profileId, options.scopeKey);
    return "ready";
  } catch {
    // Window edits on remote during download can reference a brand-new resource not yet pulled;
    // defer safely so SyncEngine catches up on its next cycle without failing initial download.
    return "deferred";
  }
}
