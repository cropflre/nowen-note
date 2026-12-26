import { withEncryptedBlocksSupport } from "../lib/encryptedNotes.js";
import { normalizeNoteType, withExcelDocumentSupport } from "../services/excelData.js";
import { createHash } from 'node:crypto';
/**
 * Bootstrap / Reconcile：首次开启同步时的基线建立（阶段 D）。
 *
 * ## 核心原则
 *
 * 首次同步不是"重放历史操作"，而是"对账当前状态"。
 *
 * 三种场景：
 *   Local 有 / Remote 空  → 本地当前状态上传
 *   Local 空 / Remote 有  → Remote Snapshot 下载
 *   两边都有              → 按 Stable Entity ID 合并
 *
 * 合并规则（禁止标题匹配、禁止 LWW）：
 *   ID 只在本地      → 上传
 *   ID 只在远端      → 下载
 *   ID 相同 + 内容同 → 已一致，跳过
 *   ID 相同 + 内容异 → **进 sync_conflicts**，两个版本都保留
 *
 * ## 一致性：sequence high-water
 *
 *   plan → serverSequence = N
 *   snapshot(at N) 分页下载并应用
 *   changes(after N) 补齐窗口期增量
 *   → 收敛
 *
 * 少了最后一步就会丢掉 snapshot 下载期间服务端产生的变更。
 *
 * ## Resumable
 *
 * 进度全部落库（bootstrapStatus / bootstrapCursor / bootstrapSequence），
 * 任意阶段被强杀后重启可从当前阶段继续。已应用实体由 upsert 语义幂等。
 *
 * ## 本地编辑不被阻塞
 *
 * bootstrapStatus 未到 ready 时 v87 的触发器不写 Outbox，
 * 因此期间的本地修改只落本地库；pushing 阶段扫描的是当前最终状态，
 * 天然把这些修改一并上传。不需要"禁止用户编辑几分钟"。
 */

import type Database from "better-sqlite3";

import { SYNC_PERSONAL_SCOPE_KEY, SYNC_SNAPSHOT_PAGE_SIZE } from "./constants";
import { SyncError } from "./errors";
import { classifyApplyFailure, describeSyncFailure, diagnosticLogFields } from "./diagnostics";
import { orderNotebooksParentsFirst } from "./notebookApply";
import { logSyncInfo, logSyncWarn } from "./log";
import { getDb } from "../db/schema";
import { recordConflict } from "./conflict";
import { enqueueMutation } from './outbox';
import { advanceSyncState, getSyncState, setProfileLocalUser } from "./profile";
import { runWithOutboxSuppressed } from "./context";
import { runChangeFeedSuppressed } from "./suppression";
import { applyRemoteChanges, validateEncryptedRemoteNotes } from "./applyLocal";
import type { RemoteEntityPayload } from "./applyLocal";
import { resolveMissingNoteNotebooks } from "./missingNotebooks";
import type { RemoteSnapshotPage, SyncRemoteClient } from "./remote";
import { isSyncEntityType, type SyncEntityType } from "./types";
import { normalizeNoteThemeId } from "../lib/noteThemeId";
import { adoptKnowledgeTreeOnCleanDownload } from "./knowledgeTreeBaseline";
import {
  resetAllKnowledgeTreeSyncReadiness,
  resetKnowledgeTreeSyncReadiness,
} from "./knowledgeTreeReadiness";

export type BootstrapStatus =
  | "pending"
  | "preparing"
  | "pulling"
  | "reconciling"
  | "pushing"
  | "verifying"
  | "ready"
  | "failed";

export function validateBootstrapPage(items: RemoteSnapshotPage['items']): void {
  for (const item of items) {
    if (!isSyncEntityType(item.entityType) || !item.entityId || !item.payload
      || (item.entityType === 'note' && item.payload.__delete !== true && typeof item.payload.content !== 'string')) {
      throw new SyncError('INVALID_PAYLOAD', '首次下载包含未知实体或缺失正文，未确认完整基线');
    }
  }
}

export interface BootstrapProgress {
  status: BootstrapStatus;
  /** snapshot 时刻的服务端 high-water sequence。 */
  sequence: number | null;
  cursor: string | null;
  error: string | null;
  /** 本轮下载并应用的实体数。 */
  pulled: number;
  /** 本轮上传的实体数。 */
  pushed: number;
  /** 进入冲突台账的实体数。 */
  conflicts: number;
}

/**
 * 第一版同步实体的推送顺序。
 *
 * 父实体必须先于子实体：先 notebook 再 note，否则服务端会因缺少
 * 父实体而拒绝；note_tag / favorite 依赖 note 与 tag 都已存在。
 */
const BOOTSTRAP_ENTITY_ORDER: SyncEntityType[] = [
  "notebook",
  "tag",
  "note",
  "note_tag",
  "favorite",
  "attachment",
  "task",
  "task_reminder",
  "diary",
  "mindmap",
];

/** 每批上传的实体数，避免一次把整个知识库塞进一个请求。 */
const PUSH_BATCH_SIZE = 50;

interface ProfileBootstrapRow {
  id: string;
  bootstrapStatus: BootstrapStatus;
  bootstrapCursor: string | null;
  bootstrapSequence: number | null;
  bootstrapError: string | null;
}

function readProfile(db: Database.Database, profileId: string): ProfileBootstrapRow {
  const row = db.prepare(`
    SELECT id, bootstrapStatus, bootstrapCursor, bootstrapSequence, bootstrapError
    FROM sync_profiles WHERE id = ?
  `).get(profileId) as ProfileBootstrapRow | undefined;
  if (!row) throw new SyncError("INVALID_PAYLOAD", `Profile ${profileId} 不存在`);
  return row;
}

function setStatus(
  db: Database.Database,
  profileId: string,
  status: BootstrapStatus,
  extra: { cursor?: string | null; sequence?: number | null; error?: string | null } = {},
): void {
  const sets = ["bootstrapStatus = ?", "updatedAt = datetime('now')"];
  const args: unknown[] = [status];
  if ("cursor" in extra) { sets.push("bootstrapCursor = ?"); args.push(extra.cursor ?? null); }
  if ("sequence" in extra) { sets.push("bootstrapSequence = ?"); args.push(extra.sequence ?? null); }
  if ("error" in extra) { sets.push("bootstrapError = ?"); args.push(extra.error ?? null); }
  if (status === "ready") sets.push("bootstrapReadyAt = datetime('now')");
  args.push(profileId);
  db.prepare(`UPDATE sync_profiles SET ${sets.join(", ")} WHERE id = ?`).run(args);
}

/**
 * 把所有 Profile 标记为需要重新对账（阶段 N）。
 *
 * 用于恢复备份之后：本地内容退回到过去，但服务端序号仍在前进，
 * 沿用旧游标会让引擎误以为"这段时间的远端变更都已应用"，
 * 从而永久丢失其他设备在这期间的全部修改。
 *
 * 只重置对账进度与游标，**不动任何业务数据、不动 Outbox、不动冲突台账** ——
 * 恢复出来的笔记是用户明确要的，未推送的修改也必须保留。
 *
 * 用独立函数而非直接调 resetBootstrap：这里要处理"所有 Profile"，
 * 而且必须能在没有 sync 表的老库上安全降级（备份可能来自更早版本）。
 */
export function markSyncNeedsReconcile(db: Database.Database = getDb()): number {
  // 表可能不存在（备份来自 v88 之前）：静默跳过而不是抛错，
  // 否则恢复流程会因为一个可选功能而失败。
  const hasTable = db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_profiles'
  `).get();
  if (!hasTable) return 0;

  const run = db.transaction(() => {
    const result = db.prepare(`
      UPDATE sync_profiles
         SET bootstrapStatus = 'pending',
             bootstrapCursor = NULL,
             bootstrapSequence = NULL,
             bootstrapReadyAt = NULL,
             bootstrapError = '恢复备份后需要重新对账',
             updatedAt = datetime('now')
    `).run();

    // 备份恢复意味着所有 Profile 的树结构基线也不再可信。
    // 老备份没有 readiness 表时 helper 会安全 no-op。
    resetAllKnowledgeTreeSyncReadiness(db);

    // 游标归零：下次同步从头对账。
    // 不删除 sync_state 行，保留 lastSyncAt 等诊断信息。
    try {
      db.prepare(`
        UPDATE sync_state
           SET lastSequence = 0,
               lastError = '恢复备份后需要重新对账'
      `).run();
    } catch {
      /* sync_state 可能不存在于更老的备份 */
    }

    return result.changes;
  });

  const changed = run();
  if (changed > 0) {
    logSyncWarn("bootstrap.needs-reconcile", { pendingCount: changed });
  }
  return changed;
}

/**
 * 直接把 Profile 标记为基线就绪并落定游标。
 *
 * 供 Lite 迁移使用：那条路径刚把远端数据完整下载到本地，
 * 两端此刻定义上一致，再跑一次全量对账等于重新下载一遍。
 *
 * 普通场景不要用这个 —— 必须走 runBootstrap 的完整对账，
 * 否则会跳过冲突检测。
 */
export function markBootstrapReady(
  db: Database.Database,
  profileId: string,
  sequence: number,
): void {
  const run = db.transaction(() => {
    setStatus(db, profileId, "ready", { cursor: null, sequence, error: null });
    // 同时推进同步游标：否则增量引擎会从 0 开始重新拉取全部变更。
    advanceSyncState(db, profileId, sequence);
  });
  run();
}

// ---------------------------------------------------------------------------
// 本地状态快照（用于对账与上传）
// ---------------------------------------------------------------------------

/**
 * 读取本地个人空间的当前状态。
 *
 * 只读个人空间（workspaceId IS NULL）—— 与 Sync V2 第一版范围一致。
 * 分实体类型返回，便于按依赖顺序上传。
 *
 * entityIds：只读这些实体。首次下载每页都要核对本机状态，每次读整张表会让总耗时按篇数的平方增长。
 */
export function readLocalState(
  db: Database.Database,
  userId: string,
  entityType: SyncEntityType,
  entityIds?: readonly string[],
): RemoteEntityPayload[] {
  const wanted = entityIds && new Set(entityIds);
  // 标签关联和收藏的 ID 由两段拼成，按其中的笔记 ID 取出后再核对完整 ID。
  const keys = entityType === "note_tag" ? entityIds?.map((id) => id.split(":")[0])
    : entityType === "favorite" ? entityIds?.map((id) => id.split(":").at(-1)!)
      : entityIds;
  const only = (column: string) => keys ? `AND ${column} IN (SELECT value FROM json_each(?))` : "";
  const args = keys ? [userId, JSON.stringify(keys)] : [userId];
  const items = readLocalRows(db, entityType, only, args);
  return wanted ? items.filter((item) => wanted.has(item.entityId)) : items;
}

function readLocalRows(
  db: Database.Database,
  entityType: SyncEntityType,
  only: (column: string) => string,
  args: string[],
): RemoteEntityPayload[] {
  switch (entityType) {
    case "notebook":
      return (db.prepare(`
        SELECT id, parentId, name, description, icon, color, sortOrder,
               isExpanded, isDeleted, deletedAt, createdAt
        FROM notebooks WHERE userId = ? AND workspaceId IS NULL ${only("id")}
        ORDER BY createdAt ASC
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "notebook" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: r,
      }));

    case "tag":
      return (db.prepare(`
        SELECT id, name, color, createdAt
        FROM tags WHERE userId = ? AND workspaceId IS NULL ${only("id")}
        ORDER BY createdAt ASC
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "tag" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: r,
      }));

    case "note":
      return (db.prepare(`
        SELECT id, notebookId, title, content, contentText, contentFormat, note_type,
               isPinned, isFavorite, isLocked, isArchived, isTrashed,
               trashedAt, themeId, sortOrder, version, createdAt
        FROM notes WHERE userId = ? AND workspaceId IS NULL ${only("id")}
        ORDER BY createdAt ASC
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "note" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: withExcelDocumentSupport(db, withEncryptedBlocksSupport(r)),
      }));

    case "note_tag":
      // 关系型：复合 ID，与 apply.ts applyNoteTag 的解析一致。
      return (db.prepare(`
        SELECT nt.noteId, nt.tagId FROM note_tags nt
        JOIN notes n ON n.id = nt.noteId
        WHERE n.userId = ? AND n.workspaceId IS NULL ${only("nt.noteId")}
      `).all(...args) as Array<{ noteId: string; tagId: string }>).map((r) => ({
        entityType: "note_tag" as const,
        operation: "upsert" as const,
        entityId: `${r.noteId}:${r.tagId}`,
        payload: { noteId: r.noteId, tagId: r.tagId },
      }));

    case "favorite":
      return (db.prepare(`
        SELECT userId, noteId FROM favorites
        WHERE userId = ? AND workspaceId IS NULL ${only("noteId")}
      `).all(...args) as Array<{ userId: string; noteId: string }>).map((r) => ({
        entityType: "favorite" as const,
        operation: "upsert" as const,
        entityId: `${r.userId}:${r.noteId}`,
        payload: { noteId: r.noteId },
      }));

    case "attachment":
      // 只上传元数据，绝不含 path（服务器本机路径对其他设备无意义）。
      return (db.prepare(`
        SELECT id, noteId, filename, mimeType, size, hash, uploadSource
        FROM attachments WHERE userId = ? AND workspaceId IS NULL ${only("id")}
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "attachment" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: r,
      }));

    case "task":
      return (db.prepare(`
        SELECT id, title, isCompleted, completedAt, archivedAt, description, dueAt, startDate, projectId, status, priority, dueDate,
               noteId, parentId, sortOrder, createdAt, updatedAt, repeatRule, repeatInterval, repeatEndDate, repeatGroupId, repeatGeneratedFromId, repeatNextGeneratedId, repeatEndCount, repeatSequenceIndex, repeatRuleJson
        FROM tasks WHERE userId = ? AND workspaceId IS NULL ${only("id")}
        ORDER BY createdAt ASC
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "task" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: r,
      }));

    case "task_reminder":
      return (db.prepare(`
        SELECT r.id, r.taskId, r.offsetMinutes, r.enabled, r.createdAt
        FROM task_reminders r
        JOIN tasks t ON t.id = r.taskId
        WHERE r.userId = ? AND t.workspaceId IS NULL ${only("r.id")}
        ORDER BY r.createdAt ASC
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "task_reminder" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: r,
      }));

    case "diary":
      return (db.prepare(`
        SELECT id, contentText, mood, images, media, attachments, createdAt
        FROM diaries WHERE userId = ? AND workspaceId IS NULL ${only("id")}
        ORDER BY createdAt ASC
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "diary" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: r,
      }));

    case "mindmap":
      return (db.prepare(`
        SELECT id, title, data, createdAt, updatedAt
        FROM mindmaps WHERE userId = ? AND workspaceId IS NULL ${only("id")}
        ORDER BY createdAt ASC
      `).all(...args) as Array<Record<string, unknown>>).map((r) => ({
        entityType: "mindmap" as const,
        operation: "upsert" as const,
        entityId: String(r.id),
        payload: r,
      }));

    default:
      return [];
  }
}

const LOCAL_ID_SOURCES: Record<SyncEntityType, string> = {
  notebook: "id FROM notebooks WHERE userId = ? AND workspaceId IS NULL",
  tag: "id FROM tags WHERE userId = ? AND workspaceId IS NULL",
  note: "id FROM notes WHERE userId = ? AND workspaceId IS NULL",
  note_tag: "nt.noteId || ':' || nt.tagId AS id FROM note_tags nt JOIN notes n ON n.id = nt.noteId WHERE n.userId = ? AND n.workspaceId IS NULL",
  favorite: "userId || ':' || noteId AS id FROM favorites WHERE userId = ? AND workspaceId IS NULL",
  attachment: "id FROM attachments WHERE userId = ? AND workspaceId IS NULL",
  task: "id FROM tasks WHERE userId = ? AND workspaceId IS NULL",
  task_reminder: "r.id FROM task_reminders r JOIN tasks t ON t.id = r.taskId WHERE r.userId = ? AND t.workspaceId IS NULL",
  diary: "id FROM diaries WHERE userId = ? AND workspaceId IS NULL",
  mindmap: "id FROM mindmaps WHERE userId = ? AND workspaceId IS NULL",
};

/** 本机个人空间里某类实体的全部 ID。只为找出少数几条时，不必把整库正文读进内存。 */
export function listLocalIds(db: Database.Database, userId: string, entityType: SyncEntityType): string[] {
  return (db.prepare(`SELECT ${LOCAL_ID_SOURCES[entityType]}`).all(userId) as Array<{ id: string }>).map((row) => row.id);
}

/** 本地个人空间是否为空 —— 决定走"下载"还是"合并"。 */
export function isLocalEmpty(db: Database.Database, userId: string): boolean {
  for (const type of BOOTSTRAP_ENTITY_ORDER) {
    if (readLocalState(db, userId, type).length > 0) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 对账
// ---------------------------------------------------------------------------

/**
 * 判断两个 payload 是否语义等价。
 *
 * 只比较参与同步的字段，忽略 updatedAt 这类必然不同的时间戳。
 * 相等则说明两端已一致，无需上传也无需判冲突。
 *
 * a 是本机状态（readLocalState 读出的同步字段），b 是远端载荷。字段集合以 a 为准：
 * 服务端载荷还带着 userId、workspaceId 等本机读出时没有的账号/作用域字段，它们不是内容差异。
 * 以并集比较会让每个同 ID 实体都被判成"内容不同"——中断后重放、重新对账时
 * 就会把已经一致的数据整批记成冲突。
 */
const SCHEMA_DEFAULT_OMITTED_VALUES: Record<string, Set<string>> = {
  note_type: new Set(["normal"]),
  icon: new Set(["📒"]),
  isExpanded: new Set(["1"]),
  isDeleted: new Set(["0"]),
  sortOrder: new Set(["0"]),
  repeatRule: new Set(["none"]),
  repeatInterval: new Set(["1"]),
  status: new Set(["todo"]),
  priority: new Set(["2"]),
  images: new Set(["[]"]),
  media: new Set(["[]"]),
  attachments: new Set(["[]"]),
};

function normalizeComparableField(key: string, value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (key === "themeId") return normalizeNoteThemeId(value);
  return String(value);
}

function payloadEquals(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
  // uploadSource：旧服务端不返回附件来源，来源不同也不是内容冲突。
  ignore: string[] = ["updatedAt", "version", "encryptedBlocksVersion", "excelRevision", "uploadSource"],
): boolean {
  if (!a || !b) return false;
  for (const key of Object.keys(a)) {
    if (ignore.includes(key)) continue;
    const va = a[key];
    const vb = b[key];
    // null 与 undefined 视为等价：不同来源对"空"的表示可能不同。
    if (va == null && vb == null) continue;
    // 演示文稿和日记的类型在旧版本或对方库里可能写成普通笔记，不是内容差异。
    if (key === "note_type" && normalizeNoteType(va, "normal", a.contentFormat) === normalizeNoteType(vb, "normal", b.contentFormat)) continue;
    const na = normalizeComparableField(key, va);
    const nb = normalizeComparableField(key, vb);
    if (na === nb) continue;
    // 旧版服务端未返回新增列或返回 null 时，本机落库采用 schema 默认值，不应误判为内容冲突。
    if (nb === null && na !== null && SCHEMA_DEFAULT_OMITTED_VALUES[key]?.has(na)) continue;
    return false;
  }
  return true;
}

export interface ReconcilePlan {
  /** 需要上传到远端的实体。 */
  toPush: RemoteEntityPayload[];
  /** 需要写入本地的远端实体。 */
  toApply: RemoteEntityPayload[];
  /** 两端同 ID 但内容不同 —— 进冲突台账，绝不 LWW。 */
  conflicts: Array<{
    local: RemoteEntityPayload;
    remote: RemoteEntityPayload;
  }>;
}

/**
 * 按 Stable Entity ID 对账。
 *
 * **禁止按标题匹配**：Local ID 与 Remote ID 不同就是两个实体，
 * 哪怕标题完全一样。两者并存是正确结果 —— 用户在两台设备上
 * 各自新建了一篇同名笔记，本来就是两篇。
 */
export function reconcile(
  localItems: RemoteEntityPayload[],
  remoteItems: RemoteEntityPayload[],
): ReconcilePlan {
  const plan: ReconcilePlan = { toPush: [], toApply: [], conflicts: [] };
  const remoteById = new Map(remoteItems.map((r) => [r.entityId, r]));
  const localIds = new Set(localItems.map((l) => l.entityId));

  for (const local of localItems) {
    const remote = remoteById.get(local.entityId);
    if (!remote) {
      // 只在本地存在 → 上传
      plan.toPush.push(local);
      continue;
    }
    if (payloadEquals(local.payload, remote.payload)) {
      // 两端一致，什么都不用做
      continue;
    }
    // 关系型 / 集合型实体没有独立版本，同 ID 即同内容（ID 本身就编码了全部信息），
    // 走到这里说明只是字段表示差异，按远端为准即可，不构成用户可感知的冲突。
    if (local.entityType === "note_tag" || local.entityType === "favorite") {
      continue;
    }
    // 同 ID 内容不同 → 冲突。两个版本都保留，绝不静默覆盖任一方。
    plan.conflicts.push({ local, remote });
  }

  for (const remote of remoteItems) {
    if (!localIds.has(remote.entityId)) {
      // 只在远端存在 → 下载
      plan.toApply.push(remote);
    }
  }

  return plan;
}

/** 上次同步到 after 之后，服务端又改过的笔记。从没同步过或变更流已不完整时返回 null。 */
async function remoteNoteEditsSince(client: SyncRemoteClient, after: number, limit: number): Promise<Set<string> | null> {
  if (after <= 0) return null;
  const edited = new Set<string>();
  for (let cursor = after; ;) {
    const changes = await client.changes(cursor, limit);
    if (changes.resetRequired) return null;
    for (const item of changes.items) if (item.entityType === "note") edited.add(item.entityId);
    if (!changes.hasMore) return edited;
    cursor = changes.nextSequence;
  }
}

// ---------------------------------------------------------------------------
// Bootstrap 主流程
// ---------------------------------------------------------------------------

export interface BootstrapOptions {
  db: Database.Database;
  profileId: string;
  deviceId: string;
  userId: string;
  client: SyncRemoteClient;
  /** 每页 snapshot 条数，测试可调小以覆盖分页逻辑。 */
  pageSize?: number;
}

/**
 * 执行（或续跑）Bootstrap。
 *
 * 幂等且 resumable：可以反复调用。已 ready 时直接返回，不做任何网络请求。
 *
 * 失败时置为 failed 并记录原因，**不改动任何本地业务数据** ——
 * 用户的笔记在整个过程中始终完好，最差情况只是同步没建立起来。
 */
export async function runBootstrap(
  options: BootstrapOptions,
): Promise<BootstrapProgress> {
  const { db, profileId, deviceId, userId, client } = options;
  const pageSize = options.pageSize ?? SYNC_SNAPSHOT_PAGE_SIZE;
  setProfileLocalUser(db, profileId, userId);

  let profile = readProfile(db, profileId);
  if (profile.bootstrapStatus === "ready") {
    return progressOf(db, profileId, { pulled: 0, pushed: 0, conflicts: 0 });
  }

  let pulled = 0;
  let pushed = 0;
  let conflictCount = 0;

  try {
    // --- preparing：取服务端 high-water sequence ---
    if (profile.bootstrapStatus === "pending" || profile.bootstrapStatus === "failed") {
      setStatus(db, profileId, "preparing", { error: null, cursor: null });
      db.prepare(
        "UPDATE sync_profiles SET bootstrapStartedAt = COALESCE(bootstrapStartedAt, datetime('now')) WHERE id = ?",
      ).run(profileId);
      profile = readProfile(db, profileId);
    }

    if (profile.bootstrapSequence == null) {
      const plan = await client.plan(0);
      setStatus(db, profileId, "pulling", { sequence: plan.serverSequence });
      logSyncInfo("bootstrap.prepared", {
        profileId,
        deviceId,
        pullSequence: plan.serverSequence,
      });
      profile = readProfile(db, profileId);
    } else if (profile.bootstrapStatus === "preparing") {
      setStatus(db, profileId, "pulling");
      profile = readProfile(db, profileId);
    }

    const snapshotSequence = profile.bootstrapSequence ?? 0;
    setStatus(db, profileId, "pulling", { cursor: null });
    profile = readProfile(db, profileId);

    // --- pulling：分页下载 snapshot ---
    //
    // 全量收集后再对账，而不是边下边应用：对账需要知道"远端有哪些 ID"，
    // 边下边写会让"只在本地存在"的判定失准。
    const remoteItems: RemoteEntityPayload[] = [];
    if (profile.bootstrapStatus === "pulling" || profile.bootstrapStatus === "reconciling") {
      // The accumulated payload is in memory, so a persisted page cursor cannot
      // resume it after a process restart. Reread the complete baseline.
      let cursor: string | null = null;
      for (;;) {
        const page: RemoteSnapshotPage = await client.snapshot(cursor, snapshotSequence, pageSize);
        validateBootstrapPage(page.items);
        validateEncryptedRemoteNotes(db, page.items.map((item) => ({ ...item, operation: "upsert" as const })), { userId });
        for (const item of page.items) {
          remoteItems.push({
            entityType: item.entityType,
            entityId: item.entityId,
            // snapshot 只包含"当前存在"的实体，因此一律 upsert。
            operation: "upsert",
            payload: item.payload,
          });
        }
        cursor = page.nextCursor;
        // 游标落库：中途被强杀后可从这里续传。
        setStatus(db, profileId, "pulling", { cursor });
        if (!page.hasMore) break;
      }
      setStatus(db, profileId, "reconciling", { cursor: null });
      profile = readProfile(db, profileId);
    }

    // --- reconciling：按 Stable Entity ID 对账 ---
    const localEmpty = isLocalEmpty(db, userId);
    const remoteEmpty = remoteItems.length === 0;

    logSyncInfo("bootstrap.reconciling", {
      profileId,
      deviceId,
      applyCount: remoteItems.length,
    });

    const toPushAll: RemoteEntityPayload[] = [];

    // 停用同步期间只有本机改过的笔记不是冲突：服务器上的仍是上次同步到的那一份，本机版本号也只会更大。
    const lastSequence = getSyncState(db, profileId)?.lastSequence ?? 0;
    let remoteEdits: Promise<Set<string> | null> | undefined;
    const editedOnlyHere = async (local: RemoteEntityPayload, remote: RemoteEntityPayload): Promise<boolean> => {
      if (local.entityType !== "note" || !(Number(local.payload?.version) >= Number(remote.payload?.version))) return false;
      const edited = await (remoteEdits ??= remoteNoteEditsSince(client, lastSequence, pageSize));
      return edited !== null && !edited.has(local.entityId);
    };

    for (const entityType of BOOTSTRAP_ENTITY_ORDER) {
      const localItems = readLocalState(db, userId, entityType);
      const remoteOfType = remoteItems.filter((r) => r.entityType === entityType);

      if (localEmpty) {
        // Local 空：全部下载，无需对账。
        continue;
      }
      if (remoteEmpty) {
        // Remote 空：全部上传。
        toPushAll.push(...localItems);
        continue;
      }

      const plan = reconcile(localItems, remoteOfType);
      toPushAll.push(...plan.toPush);

      // 冲突入台账：两个版本都保留，用户之后在冲突中心决定。
      for (const { local, remote } of plan.conflicts) {
        // 停用前就排着队的修改要换成现在的内容，否则旧内容推送后撞上冲突，会把台账里较新的本机内容盖掉。
        const queued = db.prepare(`
          SELECT baseVersion FROM sync_outbox
          WHERE profileId = ? AND scopeKey = ? AND entityType = ? AND entityId = ? AND operation = 'upsert'
          ORDER BY rowid LIMIT 1
        `).get(profileId, SYNC_PERSONAL_SCOPE_KEY, local.entityType, local.entityId) as { baseVersion: number | null } | undefined;
        if (queued || await editedOnlyHere(local, remote)) {
          enqueueMutation(db, { profileId, deviceId, entityType: local.entityType, entityId: local.entityId, operation: "upsert",
            baseVersion: queued ? queued.baseVersion : Number(remote.payload?.version), payload: local.payload });
          continue;
        }
        const alreadyOpen = db.prepare(`
          SELECT 1 FROM sync_conflicts
          WHERE profileId = ? AND scopeKey = ? AND entityType = ? AND entityId = ? AND status = 'unresolved'
          LIMIT 1
        `).get(profileId, SYNC_PERSONAL_SCOPE_KEY, local.entityType, local.entityId);
        if (alreadyOpen) continue;
        recordConflict(db, {
          profileId,
          entityType: local.entityType,
          entityId: local.entityId,
          localVersion: Number(local.payload?.version) || null,
          remoteVersion: Number(remote.payload?.version) || null,
          localPayload: local.payload ?? null,
          remotePayload: remote.payload ?? null,
          basePayload: null,
        });
        conflictCount += 1;
      }
    }

    // 应用远端独有的实体（含 Local 空的全量下载场景）。
    // 双层抑制：Node 侧防 enqueue，SQLite 侧防 Change Feed —— 缺一层就回环。
    const toApply = localEmpty
      ? remoteItems
      : BOOTSTRAP_ENTITY_ORDER.flatMap((type) => {
        const localItems = readLocalState(db, userId, type);
        const remoteOfType = remoteItems.filter((r) => r.entityType === type);
        return remoteEmpty ? [] : reconcile(localItems, remoteOfType).toApply;
      });

    if (toApply.length > 0) {
      const missingNotebooks = await resolveMissingNoteNotebooks({
        db,
        items: toApply,
        scope: { scopeKey: SYNC_PERSONAL_SCOPE_KEY, workspaceId: null },
        fetchSnapshotPage: (seekCursor, limit) => client.snapshot(seekCursor, 0, limit),
      });
      const effectiveToApply = missingNotebooks.length > 0 ? [...missingNotebooks, ...toApply] : toApply;
      runWithOutboxSuppressed(() => {
        runChangeFeedSuppressed(db, () => {
          // 按依赖顺序应用：父实体先于子实体。
          for (const entityType of BOOTSTRAP_ENTITY_ORDER) {
            const batch = effectiveToApply.filter((i) => i.entityType === entityType);
            if (batch.length === 0) continue;
            const result = applyRemoteChanges(db, batch, { userId, profileId });
            pulled += result.applied;
          }
        });
      });
    }

    // 同名标签落库时会并入服务器上的标签（见 applyTagLocal）：本机标签和它的笔记关联的 ID 已经变了，
    // 上传计划里按旧 ID 算出的标签与关联必须按现状重算，否则会把已经并掉的标签再传一遍并被服务端拒绝。
    if (!localEmpty && !remoteEmpty && toApply.some((item) => item.entityType === "tag")) {
      const kept = toPushAll.filter((item) => item.entityType !== "tag" && item.entityType !== "note_tag");
      toPushAll.length = 0;
      toPushAll.push(...kept);
      for (const type of ["tag", "note_tag"] as const) {
        toPushAll.push(...reconcile(
          readLocalState(db, userId, type),
          remoteItems.filter((remote) => remote.entityType === type),
        ).toPush);
      }
    }

    setStatus(db, profileId, "pushing");
    const readCurrent = () => new Map(BOOTSTRAP_ENTITY_ORDER.flatMap(type => readLocalState(db, userId, type))
      .map(item => [`${item.entityType}:${item.entityId}`, item] as const));
    let observedLocal = readCurrent();
    const captureLocalEdits = () => {
      const current = readCurrent();
      for (const [key, item] of current) {
        const previous = observedLocal.get(key);
        if (JSON.stringify(previous?.payload) === JSON.stringify(item.payload)) continue;
        enqueueMutation(db, { profileId, deviceId, entityType: item.entityType, entityId: item.entityId,
          operation: 'upsert', baseVersion: item.entityType === 'note' ? Number(previous?.payload?.version) || 0 : null, payload: item.payload });
      }
      for (const [key, previous] of observedLocal) if (!current.has(key)) {
        enqueueMutation(db, { profileId, deviceId, entityType: previous.entityType, entityId: previous.entityId,
          operation: 'delete', baseVersion: Number(previous.payload?.version) || null });
      }
      observedLocal = current;
    };

    // --- pushing：上传本地独有的实体 ---
    //
    // 直接调 client.push 而不走 Outbox：Bootstrap 期间触发器不写 Outbox
    // （闸门要求 ready），这里上传的是"当前最终状态"而非操作流。
    // 服务端拒收（缺少依赖、载荷无效、服务端异常）不是内容冲突：就绪时转进待上传队列，由引擎按常规重试并显示原因。
    const refused: RemoteEntityPayload[] = [];
    if (toPushAll.length > 0) {
      // 服务端只接受 128 个字符以内的 mutationId。标签关联、收藏的 entityId 由两个 ID 拼成，原样拼进来会超长，
      // 每条都被拒收。实体和内容一起折进哈希：同一份内容重传仍是同一个 ID，内容变了就换新 ID。
      const mutationIdFor = (item: RemoteEntityPayload) => `bootstrap-${profileId}-${createHash('sha256')
        .update(JSON.stringify([item.entityType, item.entityId, item.payload ?? null])).digest('hex').slice(0, 48)}`;
      for (const entityType of BOOTSTRAP_ENTITY_ORDER) {
        const ofType = toPushAll.filter((i) => i.entityType === entityType);
        // 本机目录按 createdAt 读出，但子目录可能早于后来才被移入的父目录创建：
        // NAS 同样有父目录守卫，必须父先子后，否则整批上传被拒。
        const items = entityType === "notebook" ? orderNotebooksParentsFirst(ofType).ordered : ofType;
        for (let i = 0; i < items.length; i += PUSH_BATCH_SIZE) {
          const batch = items.slice(i, i + PUSH_BATCH_SIZE);
          const response = await client.push(
            deviceId,
            batch.map((item) => ({
              mutationId: mutationIdFor(item),
              entityType: item.entityType,
              entityId: item.entityId,
              operation: "upsert" as const,
              // 不带 baseVersion：这是首次建立基线，服务端上不存在该实体。
              // 若服务端已存在（对账阶段漏判）会返回 VERSION_CONFLICT，
              // 下面按冲突记录而不是覆盖。
              payload: item.payload,
            })),
          );
          const byMutation = new Map(batch.map((item) => [mutationIdFor(item), item] as const));
          if (response.results.length !== byMutation.size || new Set(response.results.map(result => result.mutationId)).size !== byMutation.size
            || response.results.some(result => !byMutation.has(result.mutationId) || !['applied','duplicate','conflict'].includes(result.status))) {
            throw new SyncError('SERVER_ERROR', '首次同步尚未获得完整确认，本机内容已保留，请重试');
          }
          for (const r of response.results) {
            const item = byMutation.get(r.mutationId)!;
            if (r.status === "applied" || r.status === "duplicate") {
              pushed += 1;
            } else if (r.code === "VERSION_CONFLICT") {
              // 首次同步失败后用户会反复重试，同一实体每轮都会再传一次：已有未处理的冲突就不再重复记账。
              const alreadyOpen = db.prepare(`
                SELECT 1 FROM sync_conflicts
                WHERE profileId = ? AND scopeKey = ? AND entityType = ? AND entityId = ? AND status = 'unresolved'
                LIMIT 1
              `).get(profileId, SYNC_PERSONAL_SCOPE_KEY, item.entityType, item.entityId);
              if (alreadyOpen) continue;
              recordConflict(db, {
                profileId,
                entityType: item.entityType,
                entityId: item.entityId,
                localVersion: Number(item.payload?.version) || null,
                remoteVersion: r.serverVersion ?? null,
                localPayload: item.payload ?? null,
                // 远端内容留待下一轮 Pull 补齐，此处不猜。
                remotePayload: null,
                basePayload: null,
              });
              conflictCount += 1;
            } else {
              refused.push(item);
            }
          }
        }
      }
    }

    setStatus(db, profileId, "verifying");

    // --- verifying：补齐 snapshot 窗口期的服务端增量 ---
    //
    // 这一步不能省：snapshot 是 sequence N 时刻的快照，
    // 下载与上传期间服务端可能又产生了变更。
    let cursor = snapshotSequence;
    // Change Feed 只回"哪些实体变了"，不含正文（SyncChangeItem 无 payload）。
    // 因此先收集变更清单，再按需从 snapshot 拉取完整内容 —— 与增量引擎同一策略。
    const pendingDeletes: RemoteEntityPayload[] = [];
    const wantedUpserts = new Map<string, { entityType: SyncEntityType; entityId: string }>();

    for (;;) {
      const changes = await client.changes(cursor, pageSize);
      for (const item of changes.items) {
        const key = `${item.entityType}\u0000${item.entityId}`;
        if (item.operation === "delete") {
          // 删除不需要内容，直接应用；同时撤销可能已登记的 upsert 意图
          // （同一实体先改后删，最终态是删除）。
          wantedUpserts.delete(key);
          pendingDeletes.push({
            entityType: item.entityType,
            entityId: item.entityId,
            operation: "delete",
          });
        } else {
          wantedUpserts.set(key, { entityType: item.entityType, entityId: item.entityId });
        }
      }
      cursor = changes.nextSequence;
      if (!changes.hasMore) break;
    }

    // 从 snapshot 补齐 upsert 的完整内容，拿齐即提前终止，避免整库扫描。
    const windowUpserts: RemoteEntityPayload[] = [];
    if (wantedUpserts.size > 0) {
      let snapCursor: string | null = null;
      for (;;) {
        const page: RemoteSnapshotPage = await client.snapshot(snapCursor, cursor, pageSize);
        for (const entry of page.items) {
          const key = `${entry.entityType}\u0000${entry.entityId}`;
          if (!wantedUpserts.has(key)) continue;
          windowUpserts.push({
            entityType: entry.entityType,
            entityId: entry.entityId,
            operation: "upsert",
            payload: entry.payload,
          });
          wantedUpserts.delete(key);
        }
        snapCursor = page.nextCursor;
        if (!page.hasMore || wantedUpserts.size === 0) break;
      }
    }

    if (wantedUpserts.size > 0) {
      throw new SyncError(
        "SERVER_ERROR",
        `Snapshot 未返回 ${wantedUpserts.size} 个 Change Feed upsert payload，禁止推进同步游标`,
      );
    }

    const windowItems = [...windowUpserts, ...pendingDeletes];
    const missingWindowNotebooks = await resolveMissingNoteNotebooks({
      db,
      items: windowItems,
      scope: { scopeKey: SYNC_PERSONAL_SCOPE_KEY, workspaceId: null },
      fetchSnapshotPage: (seekCursor, limit) => client.snapshot(seekCursor, 0, limit),
    });
    const effectiveWindowItems = missingWindowNotebooks.length > 0
      ? [...missingWindowNotebooks, ...windowItems]
      : windowItems;
    db.transaction(captureLocalEdits)();
    if (effectiveWindowItems.length > 0) {
      runWithOutboxSuppressed(() => {
        runChangeFeedSuppressed(db, () => {
          // 仍按依赖顺序：父实体先于子实体。
          for (const entityType of BOOTSTRAP_ENTITY_ORDER) {
            const batch = effectiveWindowItems.filter((i) => i.entityType === entityType);
            if (batch.length === 0) continue;
            const result = applyRemoteChanges(db, batch, { userId, profileId });
            for (const item of result.pendingConflicts) {
              const [local] = readLocalState(db, userId, item.entityType, [item.entityId]);
              recordConflict(db, { profileId, entityType: item.entityType, entityId: item.entityId,
                localPayload: local?.payload ?? null, remotePayload: item.payload ?? { __delete: true }, basePayload: null,
                localVersion: Number(local?.payload?.version) || null, remoteVersion: Number(item.payload?.version) || null });
            }
            pulled += result.applied;
          }
        });
      });
    }

    observedLocal = readCurrent();
    // 游标落到收敛点，之后由增量引擎接手。
    advanceSyncState(db, profileId, cursor, SYNC_PERSONAL_SCOPE_KEY);
    await client.ack(deviceId, cursor);

    if (localEmpty) {
      await adoptKnowledgeTreeOnCleanDownload({
        db,
        profileId,
        deviceId,
        userId,
        scopeKey: SYNC_PERSONAL_SCOPE_KEY,
        workspaceId: null,
        client,
        pageSize,
      });
    }

    // --- ready：基线建立完成，触发器开始写 Outbox，增量引擎可启动 ---
    db.transaction(() => {
      // 被拒收的条目按 ACK 前的本机内容入队（本机已删除的不再上传），排在 ACK 期间的新修改之前。
      for (const item of refused) {
        const current = observedLocal.get(`${item.entityType}:${item.entityId}`);
        if (current) {
          enqueueMutation(db, { profileId, deviceId, entityType: current.entityType, entityId: current.entityId,
            operation: 'upsert', payload: current.payload });
        }
      }
      // 旧版本把被拒收的标签关联、收藏记成了冲突（服务器一侧为空，只有这条路径会这样记）。关联同 ID 即同内容，
      // 到这里本机的每条关联要么已在服务器上，要么已进待上传队列，这些冲突都不成立了。
      db.prepare(`
        UPDATE sync_conflicts SET status = 'resolved', resolvedAt = datetime('now')
        WHERE profileId = ? AND scopeKey = ? AND status = 'unresolved'
          AND entityType IN ('note_tag', 'favorite') AND remotePayload IS NULL
      `).run(profileId, SYNC_PERSONAL_SCOPE_KEY);
      captureLocalEdits();
      setStatus(db, profileId, "ready", { cursor: null, error: null });
    })();
    logSyncInfo("bootstrap.ready", {
      profileId,
      deviceId,
      pullSequence: cursor,
      applyCount: pulled,
      pushCount: pushed,
      conflictCount,
    });
  } catch (error) {
    // 失败时库里的状态仍停在出错的那个阶段，据此报告"卡在哪一步"。
    let stage = "unknown";
    try { stage = readProfile(db, profileId).bootstrapStatus; } catch { /* 诊断不能再制造新的失败 */ }
    // 约束类失败归为 DATA_STRUCTURE（同一份数据重试必然再次失败）；其余保持原有的可重试语义。
    const classified = classifyApplyFailure(error, { stage: `bootstrap:${stage}` });
    const failure = describeSyncFailure(classified, `bootstrap:${stage}`);
    setStatus(db, profileId, "failed", { error: failure.code });
    logSyncWarn("bootstrap.failed", {
      profileId,
      deviceId,
      ...diagnosticLogFields(failure.code, failure.diagnostic, failure.retryable),
    });
    // 重新抛出让调用方决定是否提示用户；本地数据未受任何影响。
    throw classified;
  }

  return progressOf(db, profileId, { pulled, pushed, conflicts: conflictCount });
}

function progressOf(
  db: Database.Database,
  profileId: string,
  counts: { pulled: number; pushed: number; conflicts: number },
): BootstrapProgress {
  const row = readProfile(db, profileId);
  return {
    status: row.bootstrapStatus,
    sequence: row.bootstrapSequence,
    cursor: row.bootstrapCursor,
    error: row.bootstrapError,
    pulled: counts.pulled,
    pushed: counts.pushed,
    conflicts: counts.conflicts,
  };
}

/** 读取 Bootstrap 进度，供设置页展示阶段与失败原因。 */
export function getBootstrapProgress(
  db: Database.Database,
  profileId: string,
): BootstrapProgress {
  return progressOf(db, profileId, { pulled: 0, pushed: 0, conflicts: 0 });
}

/** 是否已完成基线建立 —— 增量引擎的启动前置条件。 */
export function isBootstrapReady(db: Database.Database, profileId: string): boolean {
  const row = db.prepare(
    "SELECT bootstrapStatus FROM sync_profiles WHERE id = ?",
  ).get(profileId) as { bootstrapStatus?: string } | undefined;
  return row?.bootstrapStatus === "ready";
}

/**
 * 重置 Bootstrap 以便重新对账。
 *
 * 用于恢复备份之后（旧 cursor 不再可信）或用户手动重试。
 * 只清 Bootstrap 进度，**不动任何本地业务数据、不动 Outbox、不动冲突台账**。
 */
export function resetBootstrap(db: Database.Database, profileId: string): void {
  resetKnowledgeTreeSyncReadiness(db, profileId);
  db.prepare(`
    UPDATE sync_profiles
    SET bootstrapStatus = 'pending',
        bootstrapCursor = NULL,
        bootstrapSequence = NULL,
        bootstrapError = NULL,
        bootstrapReadyAt = NULL,
        updatedAt = datetime('now')
    WHERE id = ?
  `).run(profileId);
}
