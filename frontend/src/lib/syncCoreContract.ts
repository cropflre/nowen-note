/**
 * 跨端 Local-first 同步核心契约（E08）。
 *
 * 纯 TypeScript 实现，不静态依赖 Capacitor、Electron、DOM 或特定存储驱动，
 * 供 Web（syncEngine）、移动端（mobileSyncEngine）与桌面同步适配器共同复用：
 *   1. 核心同步实体白名单与笔记类型归一化；
 *   2. 忽略挥发性元数据（updatedAt/createdAt/version/isFavorite）的稳定业务负载比较；
 *   3. 跨端一致的错误分类与有上限指数退避策略；
 *   4. 笔记收敛状态机（回声识别 / 无冲突覆盖 / 仅本地脏推 / 并发冲突保留双份）。
 */

export const CORE_SYNC_ENTITY_TYPES = [
  "notebook",
  "note",
  "tag",
  "note_tag",
  "favorite",
  "attachment",
  "task",
  "task_reminder",
  "diary",
  "mindmap",
] as const;

export type CoreSyncEntityType = typeof CORE_SYNC_ENTITY_TYPES[number];
export type SyncedNoteType = "normal" | "word" | "ppt" | "journal" | "sheet" | "excel";

const CORE_ENTITY_SET = new Set<string>(CORE_SYNC_ENTITY_TYPES);
const IGNORED_SYNC_DIFF_KEYS = new Set(["updatedAt", "createdAt", "version", "isFavorite"]);
const BACKOFF_SCHEDULE_MS = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000] as const;

export function isCoreSyncEntityType(value: unknown): value is CoreSyncEntityType {
  return typeof value === "string" && CORE_ENTITY_SET.has(value);
}

export function normalizeSyncedNoteType(value: unknown): SyncedNoteType {
  return value === "word" || value === "ppt" || value === "journal" || value === "sheet" || value === "excel"
    ? value
    : "normal";
}

/**
 * 序列化用于业务等价比较的稳定字符串。
 * 忽略 updatedAt、createdAt、version 与历史废弃列 isFavorite（收藏由独立实体同步）。
 */
export function stableSyncPayload(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSyncPayload).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !IGNORED_SYNC_DIFF_KEYS.has(key))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableSyncPayload(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

export type SyncFailureCategory =
  | "auth"
  | "forbidden"
  | "conflict"
  | "payload_too_large"
  | "storage_full"
  | "rate_limited"
  | "transient_network"
  | "server_error"
  | "client_error";

export interface SyncFailureClassification {
  category: SyncFailureCategory;
  retryable: boolean;
  requiresReauth: boolean;
  backoffMs: number;
}

export function computeCappedBackoffMs(attempt: number, retryAfterMs?: number): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.trunc(attempt)) : 1;
  const scheduled = BACKOFF_SCHEDULE_MS[Math.min(safeAttempt - 1, BACKOFF_SCHEDULE_MS.length - 1)];
  const hinted = typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? retryAfterMs
    : 0;
  return Math.max(scheduled, hinted);
}

/**
 * 统一的跨端同步错误分类：
 * - 401 -> 需重登，禁止盲目重试；
 * - 403 -> 权限被收回，禁止盲目重试；
 * - 409 -> 版本冲突，走冲突解决流程；
 * - 413 -> 载荷过大，永久错误不循环；
 * - 429 / 408 / 425 / 5xx / 网络中断 -> 可重试并按上限退避；
 * - 磁盘/存储空间不足 -> 暂停重试并提示用户释放空间。
 */
export function classifySyncFailure(input: {
  status?: number | null;
  code?: string | null;
  attempt?: number;
  retryAfterMs?: number;
  offline?: boolean;
  storageFull?: boolean;
}): SyncFailureClassification {
  const attempt = input.attempt ?? 1;
  const status = input.status ?? null;
  const code = (input.code || "").toUpperCase();

  if (input.storageFull || code === "STORAGE_FULL" || code === "ENOSPC") {
    return { category: "storage_full", retryable: false, requiresReauth: false, backoffMs: 0 };
  }
  if (status === 401 || code === "AUTH_REQUIRED" || code === "TOKEN_EXPIRED") {
    return { category: "auth", retryable: false, requiresReauth: true, backoffMs: 0 };
  }
  if (status === 403 || code === "FORBIDDEN" || code === "KNOWLEDGE_CAPABILITY_FORBIDDEN") {
    return { category: "forbidden", retryable: false, requiresReauth: false, backoffMs: 0 };
  }
  if (status === 409 || code === "VERSION_CONFLICT") {
    return { category: "conflict", retryable: false, requiresReauth: false, backoffMs: 0 };
  }
  if (status === 413 || code === "PAYLOAD_TOO_LARGE") {
    return { category: "payload_too_large", retryable: false, requiresReauth: false, backoffMs: 0 };
  }
  if (status === 429 || code === "RATE_LIMITED") {
    return {
      category: "rate_limited",
      retryable: true,
      requiresReauth: false,
      backoffMs: computeCappedBackoffMs(attempt, input.retryAfterMs),
    };
  }
  if (input.offline || status === null || status === 0 || status === 408 || status === 425) {
    return {
      category: "transient_network",
      retryable: true,
      requiresReauth: false,
      backoffMs: computeCappedBackoffMs(attempt, input.retryAfterMs),
    };
  }
  if (status >= 500) {
    return {
      category: "server_error",
      retryable: true,
      requiresReauth: false,
      backoffMs: computeCappedBackoffMs(attempt, input.retryAfterMs),
    };
  }
  return { category: "client_error", retryable: false, requiresReauth: false, backoffMs: 0 };
}

export interface SyncNoteSnapshot {
  accountId: string;
  noteId: string;
  title: string;
  content: string;
  contentFormat: string;
  version: number;
  isTrashed?: number;
}

export type NoteConvergenceDecision =
  | { action: "reject_cross_account" }
  | { action: "noop_already_converged" }
  | { action: "apply_remote" }
  | { action: "keep_local_dirty_push" }
  | { action: "record_conflict_preserve_both" };

/**
 * 纯状态机：给定当前账号、本机笔记、远端笔记及待发状态，给出跨端一致的收敛决策。
 * 保证跨账号队列绝不重放、双端并发修改必保留两侧正文。
 */
export function decideNoteSyncAction(input: {
  activeAccountId: string;
  local: SyncNoteSnapshot | null;
  remote: SyncNoteSnapshot;
  hasLocalPendingMutation: boolean;
  isConfirmedOwnEcho?: boolean;
}): NoteConvergenceDecision {
  if (
    input.remote.accountId !== input.activeAccountId
    || (input.local && input.local.accountId !== input.activeAccountId)
  ) {
    return { action: "reject_cross_account" };
  }
  if (!input.local) {
    return { action: "apply_remote" };
  }
  if (input.isConfirmedOwnEcho) {
    return input.hasLocalPendingMutation
      ? { action: "keep_local_dirty_push" }
      : { action: "noop_already_converged" };
  }
  const sameBusinessBody = stableSyncPayload({
    title: input.local.title,
    content: input.local.content,
    contentFormat: input.local.contentFormat,
    isTrashed: input.local.isTrashed ?? 0,
  }) === stableSyncPayload({
    title: input.remote.title,
    content: input.remote.content,
    contentFormat: input.remote.contentFormat,
    isTrashed: input.remote.isTrashed ?? 0,
  });
  if (sameBusinessBody) {
    return input.local.version === input.remote.version
      ? { action: "noop_already_converged" }
      : { action: "apply_remote" };
  }
  if (!input.hasLocalPendingMutation) {
    return { action: "apply_remote" };
  }
  if (input.remote.version <= input.local.version) {
    return { action: "keep_local_dirty_push" };
  }
  return { action: "record_conflict_preserve_both" };
}
