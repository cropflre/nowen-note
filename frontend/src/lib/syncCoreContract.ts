/**
 * 手机端同步用到的协议约定：认得哪些实体、哪些笔记类型，比较内容时忽略哪些字段。不依赖平台接口。
 *
 * 电脑端引擎在 backend/src/sync，另有一份实现。两边对同样的输入必须得出同样的结果，
 * 由 backend/tests/sync-v2-two-engines-contract.test.ts 用两个真实引擎核对；改这里时一起跑。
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

export function isCoreSyncEntityType(value: unknown): value is CoreSyncEntityType {
  return typeof value === "string" && CORE_ENTITY_SET.has(value);
}

export function normalizeSyncedNoteType(value: unknown): SyncedNoteType {
  return value === "word" || value === "ppt" || value === "journal" || value === "sheet" || value === "excel"
    ? value
    : "normal";
}

/** 两份登记说的是同一个文件：挂在同一篇笔记、名字和内容都一样。上传进度、本机路径等只属于本机的字段不算。 */
export function isSameAttachmentRecord(local: Record<string, unknown> | null, remote: Record<string, unknown> | null): boolean {
  if (!local || !remote || remote.__delete) return false;
  const digest = (value: unknown) => String(value ?? "").replace(/^sha256:/, "");
  return (["noteId", "filename", "mimeType", "size"] as const).every((key) => local[key] === remote[key])
    && (!local.hash || !remote.hash || digest(local.hash) === digest(remote.hash));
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
