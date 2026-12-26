import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getConflict, listUnresolvedConflicts, resolveConflict } from "./conflict.js";
import { toConflictDetail } from "./resolve.js";
import { applyKnowledgeTreeSnapshotLocal } from "./knowledgeTreeApplyLocal.js";
import { prepareKnowledgeTreeSnapshot, type KnowledgeTreeSnapshotItem } from "./knowledgeTreeSnapshot.js";
import { isKnowledgeTreeSyncReady } from "./knowledgeTreeReadiness.js";
import { listLockedFolderNodeIds } from "../lib/knowledgeTreePasswordAccess.js";
import { redactEntityId } from "./diagnostics.js";
import { getInstallationDeviceId } from "./device.js";
import { SyncError } from "./errors.js";
import { enqueueMutation } from "./outbox.js";
import { getActiveProfile, getSyncState } from "./profile.js";
import type { RemoteSnapshotOutline, SyncRemoteClient } from "./remote.js";
import { SYNC_V2_NEGOTIATED_ENTITY_TYPES, type SyncOutboxRow, type SyncNegotiatedEntityType } from "./types.js";

export type TreeRepairStrategy = "keep-local" | "keep-remote";
interface RepairRequest {
  userId: string;
  profileId: string;
  strategy: TreeRepairStrategy;
  conflictIds: string[];
  queueEntityId?: string;
}

const scopeKey = "personal";
const subscription = { entityTypes: SYNC_V2_NEGOTIATED_ENTITY_TYPES };
const snapshotFields = [
  "id", "userId", "workspaceId", "parentId", "nodeType", "resourceType", "resourceId",
  "sortOrder", "isDeleted", "deletedAt", "createdAt", "updatedAt",
];

function blocked(reason: string): never {
  throw new SyncError("VERSION_CONFLICT", reason);
}

// 只向本机所属账号展示标题，不写入错误诊断、日志或复制报告。
export function treeQueueIssues(db: Database.Database, profileId: string, userId: string) {
  const state = getSyncState(db, profileId, scopeKey);
  let blocker: string | undefined;
  if (state?.lastError === "VERSION_CONFLICT" && state.lastErrorDiagnostic) {
    try {
      const detail = JSON.parse(state.lastErrorDiagnostic);
      if (detail.entityType === "knowledge_tree_node" && typeof detail.entityId === "string") blocker = detail.entityId;
    } catch { /* 旧诊断可能无法解析，仍显示失败记录 */ }
  }
  const rows = db.prepare(`SELECT entityId, operation, status, lastError FROM sync_outbox
    WHERE profileId = ? AND scopeKey = 'personal' AND entityType = 'knowledge_tree_node'
      AND (status = 'failed' OR (status = 'pending' AND ? = 1))
    ORDER BY rowid`).all(profileId, blocker ? 1 : 0) as SyncOutboxRow[];
  const issues = new Map<string, { entityId: string; title: string | null; operation: string; reason: string }>();
  for (const row of rows) {
    const matches = blocker && redactEntityId(row.entityId) === blocker;
    if (!matches && row.status !== "failed") continue;
    if (issues.has(row.entityId) || (issues.size >= 20 && !matches)) continue;
    const local = readRepairNode(db, row.entityId, userId);
    const title = local && !isProtectedNode(db, local) ? treeRepairTitle(db, local, userId) : null;
    issues.set(row.entityId, { entityId: row.entityId, title, operation: row.operation,
      reason: row.lastError === "MISSING_DEPENDENCY" ? "MISSING_DEPENDENCY" : matches ? "VERSION_CONFLICT" : "FAILED" });
  }
  return [...issues.values()];
}

function readRepairNode(db: Database.Database, entityId: string, userId: string) {
  return db.prepare(`SELECT ${snapshotFields.join(", ")} FROM knowledge_tree_nodes
    WHERE id = ? AND userId = ? AND workspaceId IS NULL AND scopeKey = ?`)
    .get(entityId, userId, `personal:${userId}`) as Snapshot | undefined;
}

function isProtectedNode(db: Database.Database, node: Snapshot) {
  const type = node.resourceType;
  return (type !== "notebook" && type !== "note" && type !== "mindmap")
    || listLockedFolderNodeIds(db, String(node.resourceId), new Set(), { resourceType: type, includeDeleted: true }).length > 0;
}

function assertSafeLocalState(db: Database.Database, request: RepairRequest) {
  const profile = getActiveProfile(db);
  if (profile?.id !== request.profileId) blocked("同步账号已变化，请重新打开冲突中心");
  const queueId = request.queueEntityId;
  if (queueId && (request.strategy !== "keep-remote" || request.conflictIds.length
    || profile.localUserId !== request.userId || !profile.remoteUserId
    || !treeQueueIssues(db, profile.id, request.userId).some(issue => issue.entityId === queueId))) {
    blocked("未找到当前账号的异常目录队列，请刷新同步状态");
  }
  // 单节点队列修复只核对该节点，不触碰其他节点、笔记正文或附件的待上传记录。
  const outbox = db.prepare(`SELECT * FROM sync_outbox WHERE profileId = ? AND scopeKey = ?
    AND status IN ('pending', 'inflight', 'failed')
    AND (? IS NULL OR (entityType = 'knowledge_tree_node' AND entityId = ?)) ORDER BY rowid`)
    .all(profile.id, scopeKey, queueId ?? null, queueId ?? null) as SyncOutboxRow[];
  const selected = new Set(request.conflictIds);
  const targets = new Set(listUnresolvedConflicts(db, profile.id, scopeKey)
    .filter((row) => selected.has(row.id) && row.entityType === "knowledge_tree_node")
    .map((row) => row.entityId));
  if (queueId) {
    if (listUnresolvedConflicts(db, profile.id, scopeKey).some(row => row.entityId === queueId)) {
      blocked("请先在冲突中心处理该目录冲突");
    }
    targets.add(queueId);
    const local = readRepairNode(db, queueId, request.userId);
    if (local && (local.isDeleted || isProtectedNode(db, local))) blocked("已删除或受密码保护的节点不能直接修复");
  }
  const allowedFields = new Set([...snapshotFields, "scopeKey",
    "baseParentId", "baseSortOrder", "baseIsDeleted", "baseDeletedAt"]);
  const latest = new Map(outbox.map((mutation) => [mutation.entityId, mutation.id]));
  for (const mutation of outbox) {
    if (queueId && mutation.deviceId !== getInstallationDeviceId(db)) blocked("队列属于其他设备，请核对同步状态");
    if (queueId && mutation.operation === "delete" && !mutation.payload && mutation.status !== "inflight") continue;
    if (mutation.entityType !== "knowledge_tree_node" || !targets.has(mutation.entityId)
      || mutation.operation !== "upsert" || (mutation.status !== "pending" && !(queueId && mutation.status === "failed"))) {
      blocked("个人空间仍有其他待同步的修改，请先同步或导出备份");
    }
    let payload: Record<string, unknown> | null = null;
    try { payload = JSON.parse(mutation.payload ?? "null"); } catch { /* Reject an unreadable intent. */ }
    const local = readRepairNode(db, mutation.entityId, request.userId);
    const identity = ["id", "resourceType", "resourceId", "nodeType"];
    const position = ["parentId", "sortOrder", "isDeleted", "deletedAt"];
    if (!payload || !local || Object.keys(payload).some((key) => !allowedFields.has(key))
      || payload.userId !== request.userId || payload.workspaceId !== null
      || payload.isDeleted !== 0 || payload.deletedAt !== null || payload.baseIsDeleted !== 0
      || (payload.baseDeletedAt !== null && payload.baseDeletedAt !== undefined)
      || (payload.baseParentId !== null && typeof payload.baseParentId !== "string")
      || !Number.isSafeInteger(payload.baseSortOrder) || !Number.isSafeInteger(payload.sortOrder)
      || (payload.parentId !== null && typeof payload.parentId !== "string")
      || identity.some((key) => payload![key] !== local[key])
      || (latest.get(mutation.entityId) === mutation.id && position.some((key) => payload![key] !== local[key]))) {
      blocked("待同步结构与本机状态或安全基线不一致，请同步后重新预览");
    }
  }
  if (db.prepare(`SELECT 1 FROM attachments a JOIN notes n ON n.id = a.noteId
      LEFT JOIN attachment_sync_state s ON s.attachmentId = a.id
      WHERE n.userId = ? AND n.workspaceId IS NULL
        AND COALESCE(s.status, 'local') IN ('local', 'pending', 'uploading', 'failed')
        AND COALESCE(s.remoteOnly, 0) = 0 LIMIT 1`).get(request.userId)) {
    blocked("仍有未上传的附件，请先完成上传或导出备份");
  }
  if (db.prepare(`SELECT 1 FROM sync_conflicts WHERE profileId = ? AND scopeKey = ?
      AND status = 'unresolved' AND entityType <> 'knowledge_tree_node' LIMIT 1`).get(profile.id, scopeKey)) {
    blocked("请先处理正文、附件或其他资源冲突，再修复目录结构");
  }
  const state = getSyncState(db, profile.id, scopeKey);
  if (!state) blocked("尚未建立同步游标，请先同步");
  return { profile, sequence: state.lastSequence, outbox };
}

export async function fetchTreeRepairSnapshot(
  db: Database.Database, client: SyncRemoteClient, request: RepairRequest,
) {
  const { profile, sequence } = assertSafeLocalState(db, request);
  // 真实 Sync V2 服务端（含 v1.6.3 / v1.6.4）在声明 entityTypes 时要求提供有效的 deviceId，
  // 且未绑定订阅的会话必须从 cursor=null、snapshotSequence=0 顺序翻页；
  // 使用只读临时 deviceId（且绝不调用 ack）既兼容旧版服务端，又不会污染本机真实设备的订阅状态。
  const repairSubscription = {
    ...subscription,
    deviceId: `tree-repair:${randomUUID()}`,
  };
  const expectedFingerprint = profile.remoteUserId
    ? createHash("sha256").update(`personal:${profile.remoteUserId}`).digest("hex") : null;
  // 拉取可能正卡在目标节点。允许云端领先，但整个修复期间必须保持同一个快照版本。
  let remoteSequence = request.queueEntityId ? undefined : sequence;
  const checkPlan = async () => {
    const plan = await client.plan(sequence, scopeKey, repairSubscription);
    // 真实服务端对尚未绑定知识树订阅的临时 deviceId 会固定返回 resetRequired=true；
    // 只有当服务端实际压缩过日志导致本地游标落到 minAvailableSequence 之前时，才算真正的游标失效。
    const cursorCompacted = typeof plan.minAvailableSequence === "number" && Number.isFinite(plan.minAvailableSequence)
      ? sequence > 0 && plan.minAvailableSequence > 0 && sequence < plan.minAvailableSequence - 1
      : Boolean(plan.resetRequired);
    if (plan.scopeKey !== scopeKey || !plan.accessFingerprint || cursorCompacted
      || !Number.isSafeInteger(plan.serverSequence) || plan.serverSequence < sequence
      || (remoteSequence !== undefined && plan.serverSequence !== remoteSequence)
      || (expectedFingerprint && plan.accessFingerprint !== expectedFingerprint)) {
      blocked("云端或同步游标已变化，请先同步再重新预览");
    }
    remoteSequence = plan.serverSequence;
    return plan.accessFingerprint;
  };
  const fingerprint = await checkPlan();
  const items = new Map<string, Record<string, unknown>>();
  let cursor: string | null = null;
  let requestedSequence = 0;
  const seen = new Set<string>();
  let pages = 0;
  do {
    if (cursor !== null && (seen.has(cursor) || pages >= 2000)) blocked("云端知识树快照分页无效");
    if (cursor !== null) seen.add(cursor);
    pages += 1;
    const page: RemoteSnapshotOutline<SyncNegotiatedEntityType> = await client.snapshot(
      cursor,
      requestedSequence,
      500,
      scopeKey,
      repairSubscription,
      ["knowledge_tree_node"],
    );
    if (page.scopeKey !== scopeKey || page.accessFingerprint !== fingerprint
      || page.snapshotSequence !== remoteSequence || page.hasMore !== Boolean(page.nextCursor)) {
      blocked("云端知识树快照已变化，请重新预览");
    }
    requestedSequence = page.snapshotSequence;
    for (const item of page.items) {
      if (item.entityType !== "knowledge_tree_node") continue;
      if (!item.payload || item.payload.__delete) blocked("云端目录快照无效");
      if (items.has(item.entityId) || item.payload.id !== item.entityId || item.payload.workspaceId !== null) {
        blocked("云端知识树包含重复或跨空间节点");
      }
      const payload = item.payload;
      items.set(item.entityId, Object.fromEntries(snapshotFields.map((key) => [key, payload[key]])));
    }
    cursor = page.nextCursor;
  } while (cursor);
  // 双端均缺失时仅凭快照不能认定删除。必须在本设备已订阅的变更流中看到明确的删除事件。
  let confirmedDelete = false;
  const queueId = request.queueEntityId;
  if (queueId && !items.has(queueId) && remoteSequence !== undefined && sequence < remoteSequence) {
    const deviceId = getInstallationDeviceId(db);
    if (!deviceId) blocked("请先完成同步初始化");
    let after = sequence;
    while (after < remoteSequence) {
      const changes = await client.changes<SyncNegotiatedEntityType>(after, 1000, scopeKey, { ...subscription, deviceId });
      if (changes.resetRequired || changes.accessFingerprint !== fingerprint || changes.scopeKey !== scopeKey
        || changes.serverSequence !== remoteSequence || !Number.isSafeInteger(changes.nextSequence)
        || changes.nextSequence <= after || changes.nextSequence > remoteSequence) blocked("无法核实云端删除记录");
      for (const change of changes.items) {
        if (!Number.isSafeInteger(change.sequence) || change.sequence <= after || change.sequence > changes.nextSequence) {
          blocked("云端变更顺序无效");
        }
        if (change.entityType === "knowledge_tree_node" && change.entityId === queueId) {
          confirmedDelete = change.operation === "delete";
        }
        after = change.sequence;
      }
      after = changes.nextSequence;
    }
  }
  if (await checkPlan() !== fingerprint) blocked("云端访问范围已变化，请重新预览");
  return { sequence, remoteSequence, confirmedDelete, remoteUserId: profile.remoteUserId, fingerprint, items, checkPlan };
}

type Snapshot = Record<string, unknown>;

function orderedRepairs(graph: Map<string, Snapshot>, selected: Set<string>): KnowledgeTreeSnapshotItem[] {
  const ordered: KnowledgeTreeSnapshotItem[] = [];
  const visited = new Set<string>();
  for (const id of graph.keys()) {
    const path = new Map<string, Snapshot>();
    let current: string | null = id;
    while (current !== null && !visited.has(current)) {
      if (path.has(current)) blocked("修复后的目录会形成循环，请调整所选冲突");
      const node = graph.get(current);
      if (!node) blocked("修复所需的父目录缺失或不在个人空间，请先同步");
      path.set(current, node);
      const parent = node.parentId;
      if (parent !== null && (typeof parent !== "string" || !parent)) blocked("目录父节点无效");
      if (typeof parent === "string" && node.isDeleted === 0 && graph.get(parent)?.isDeleted === 1) {
        blocked("修复会把活动节点放入已删除目录，请先处理回收站冲突");
      }
      current = parent as string | null;
    }
    for (const [entityId, payload] of [...path].reverse()) {
      visited.add(entityId);
      if (selected.has(entityId)) ordered.push({ entityId, payload });
    }
  }
  return ordered;
}

export function treeRepairTitle(db: Database.Database, node: Snapshot | null, userId: string): string | null {
  const source = node?.resourceType === "notebook" ? "notebooks.name"
    : node?.resourceType === "note" ? "notes.title"
    : node?.resourceType === "mindmap" ? "mindmaps.title"
    : node?.resourceType === "file" ? "attachments.filename" : null;
  if (!source || !node || typeof node.resourceId !== "string") return null;
  const [table, column] = source.split(".");
  const row = db.prepare(`SELECT ${column} AS title FROM ${table}
    WHERE id = ? AND workspaceId IS NULL AND userId = ?`).get(node.resourceId, userId) as
    | { title: string } | undefined;
  return row?.title ?? null;
}

function prepareRepair(
  db: Database.Database, request: RepairRequest,
  snapshot: Awaited<ReturnType<typeof fetchTreeRepairSnapshot>>,
) {
  const { sequence, outbox } = assertSafeLocalState(db, request);
  if (sequence !== snapshot.sequence) blocked("本机同步游标已变化，请重新预览");
  const localRows = db.prepare(`SELECT ${snapshotFields.join(", ")} FROM knowledge_tree_nodes
    WHERE scopeKey = ? AND workspaceId IS NULL AND userId = ? ORDER BY id`)
    .all(`personal:${request.userId}`, request.userId) as Array<Snapshot & { id: string }>;
  const localGraph = new Map(localRows.map((node) => [node.id, node]));
  const selected = new Set<string>();
  const rows = [...request.conflictIds].sort().map((id) => {
    const row = getConflict(db, id, request.profileId);
    if (!row || row.status !== "unresolved" || row.scopeKey !== scopeKey
      || row.entityType !== "knowledge_tree_node") {
      blocked("所选冲突已变化，或属于暂不支持批量修复的工作区");
    }
    selected.add(row.entityId);
    return row;
  });
  // Do not leave an unresolved duplicate behind to block tree baseline binding.
  const open = listUnresolvedConflicts(db, request.profileId, scopeKey);
  for (const row of open) {
    const { local, remote } = toConflictDetail(row);
    if (local?.lifecycle || remote?.lifecycle || remote?.lifecycleSubtree || local?.__delete || remote?.__delete
      || (local && remote && local.isDeleted !== undefined && remote.isDeleted !== undefined
        && local.isDeleted !== remote.isDeleted)) {
      blocked("仍有删除或恢复冲突，请先核对并处理回收站状态");
    }
  }
  const ids = new Set(request.conflictIds);
  if (open.some((row) => selected.has(row.entityId) && !ids.has(row.id))) {
    blocked("同一节点存在多条冲突，请一并选择");
  }
  if (request.strategy === "keep-local" && open.length !== rows.length
    && !isKnowledgeTreeSyncReady(db, request.profileId, scopeKey)) {
    blocked("首次建立知识树同步时，请一并选择个人空间内的所有结构冲突");
  }

  const graph = request.strategy === "keep-remote"
    ? new Map<string, Snapshot>(localGraph) : new Map(snapshot.items);
  const targets = request.queueEntityId ? [{ id: request.queueEntityId, entityId: request.queueEntityId }] : rows;
  const changes = targets.map((row) => {
    const local = localGraph.get(row.entityId) ?? null;
    const remote = snapshot.items.get(row.entityId);
    if (request.queueEntityId) {
      if (!remote && !local && snapshot.confirmedDelete && outbox.every(m => m.operation === "delete")) {
        return { id: row.id, title: null, local: null, remote: null };
      }
      if (!remote || remote.userId !== snapshot.remoteUserId || !local || remote.isDeleted !== 0) {
        blocked("无法核实两端的节点或删除状态，已保留本机队列");
      }
      selected.add(row.entityId);
    }
    if (!remote) blocked("云端缺少所选节点。请在云端恢复对应资源或检查同步诊断");
    if (!local && request.strategy === "keep-local") blocked("本机缺少所选节点，请先同步并检查对应资源");
    const bothDeleted = Boolean(local && local.isDeleted === 1 && remote.isDeleted === 1);
    const lifecycleMismatch = (!local && remote.isDeleted !== 0)
      || (local && local.isDeleted !== remote.isDeleted)
      || (!bothDeleted && local && local.deletedAt !== remote.deletedAt);
    if (lifecycleMismatch) {
      blocked("所选节点涉及删除或恢复，请先核对并处理回收站状态");
    }
    if (!Number.isSafeInteger(remote.sortOrder) || (remote.isDeleted !== 0 && remote.isDeleted !== 1)) {
      blocked("云端结构字段无效，请检查同步诊断");
    }
    if (local && (local.resourceType !== remote.resourceType || local.resourceId !== remote.resourceId
      || local.nodeType !== remote.nodeType)) {
      blocked("两端资源身份或类型不同，请先完成业务资源同步");
    }
    graph.set(row.entityId, request.strategy === "keep-remote" ? remote : local!);
    return { id: row.id, title: treeRepairTitle(db, local ?? remote, request.userId), local, remote };
  });
  const ordered = orderedRepairs(graph, selected);
  const token = createHash("sha256").update(JSON.stringify({
    request: { ...request, conflictIds: [...ids].sort() },
    sequence, remoteSequence: snapshot.remoteSequence, fingerprint: snapshot.fingerprint, rows, changes, localRows, outbox,
    remote: [...snapshot.items],
  })).digest("hex");
  return { token, changes, ordered, rows, localGraph, selected, outbox };
}

export function previewTreeRepair(
  db: Database.Database, request: RepairRequest,
  snapshot: Awaited<ReturnType<typeof fetchTreeRepairSnapshot>>,
) {
  const previewRollback = new Error("preview");
  const plan = prepareRepair(db, request, snapshot);
  // Exercise the real local snapshot validator (including resource ownership and
  // projection checks) without committing any tree or ledger updates.
  try {
    db.transaction(() => {
      for (const mutation of plan.outbox) {
        db.prepare("DELETE FROM sync_outbox WHERE id = ? AND profileId = ?").run(mutation.id, request.profileId);
      }
      applyKnowledgeTreeSnapshotLocal(db, request.strategy === "keep-remote" ? plan.ordered
        : orderedRepairs(plan.localGraph, plan.selected), {
        userId: request.userId, workspaceId: null, profileId: request.profileId, allowMissingProjection: request.strategy === "keep-remote",
      });
      prepareKnowledgeTreeSnapshot(db, request.userId, null);
      throw previewRollback;
    })();
  } catch (error) {
    if (error !== previewRollback) throw error;
  }
  if (!request.queueEntityId) return { token: plan.token, changes: plan.changes };
  // 父目录名只用于本机预览。沿用本机权限，找不到可展示的名称时由界面显示 ID。
  const withParent = (node: Snapshot | null) => {
    if (!node || typeof node.parentId !== "string") return node;
    const parent = plan.localGraph.get(node.parentId);
    const parentTitle = parent && !isProtectedNode(db, parent) ? treeRepairTitle(db, parent, request.userId) : null;
    return { ...node, parentTitle };
  };
  return {
    token: plan.token,
    changes: plan.changes.map(change => ({
      ...change, local: withParent(change.local), remote: withParent(change.remote),
    })),
  };
}

export function applyTreeRepair(
  db: Database.Database, request: RepairRequest,
  snapshot: Awaited<ReturnType<typeof fetchTreeRepairSnapshot>>,
  token: string, deviceId: string,
) {
  return db.transaction(() => {
    const plan = prepareRepair(db, request, snapshot);
    if (token !== plan.token) blocked("预览后结构或同步状态已变化，请重新预览");
    for (const mutation of plan.outbox) {
      db.prepare("DELETE FROM sync_outbox WHERE id = ? AND profileId = ?").run(mutation.id, request.profileId);
    }
    if (request.strategy === "keep-remote") {
      applyKnowledgeTreeSnapshotLocal(db, plan.ordered, {
        userId: request.userId, workspaceId: null, profileId: request.profileId, allowMissingProjection: true,
      });
    } else {
      for (const { entityId, payload } of plan.ordered) {
        const remote = snapshot.items.get(entityId)!;
        enqueueMutation(db, {
          profileId: request.profileId, scopeKey, deviceId,
          entityType: "knowledge_tree_node", entityId, operation: "upsert",
          payload: {
            ...payload, baseParentId: remote.parentId, baseSortOrder: remote.sortOrder,
            baseIsDeleted: remote.isDeleted, baseDeletedAt: remote.deletedAt,
          },
        });
      }
    }
    prepareKnowledgeTreeSnapshot(db, request.userId, null);
    for (const row of plan.rows) resolveConflict(db, row.id);
    return { resolved: request.queueEntityId ? plan.outbox.length : plan.rows.length };
  })();
}
