import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { SYNC_PERSONAL_SCOPE_KEY, SYNC_TABLES } from "./constants";
import { EncryptedNotePayloadError, guardEncryptedNoteMutation, guardEncryptedBlockWriter } from "../lib/encryptedNotes.js";
import { SyncError } from "./errors";
import type {
  SyncConflictRow,
  SyncNegotiatedEntityType,
} from "./types";

/**
 * 冲突台账。
 *
 * 核心原则：宁可留下一条待处理冲突，也不要用 Last Write Wins 覆盖正文。
 * 一旦覆盖，被覆盖那一侧的内容就永久消失了——用户既无法察觉，也无法恢复。
 * 因此这里要求三方内容（base / local / remote）尽量完整落库，
 * 保证任意一方都能被还原。
 */

export interface RecordConflictInput {
  profileId: string;
  scopeKey?: string;
  entityType: SyncNegotiatedEntityType;
  entityId: string;
  localVersion?: number | null;
  remoteVersion?: number | null;
  basePayload?: Record<string, unknown> | null;
  localPayload?: Record<string, unknown> | null;
  remotePayload?: Record<string, unknown> | null;
}

function serialize(value: Record<string, unknown> | null | undefined): string | null {
  return value == null ? null : JSON.stringify(value);
}

/** Push conflicts and later snapshot fills must not persist invalid encrypted payloads. */
export function validateEncryptedConflictPayload(
  db: Database.Database,
  entityType: SyncNegotiatedEntityType,
  entityId: string,
  payload: Record<string, unknown> | null | undefined,
  historical = false,
): void {
  if (entityType !== "note" || payload == null) return;
  const current = db.prepare("SELECT content, contentFormat FROM notes WHERE id = ?").get(entityId) as
    { content: string; contentFormat: string } | undefined;
  try {
    guardEncryptedNoteMutation({ ...payload }, current);
    if (!historical) {
      guardEncryptedBlockWriter({ ...payload, content: typeof payload.content === "string" ? payload.content : "{}" }, current);
    }
  }
  catch (error) {
    if (!(error instanceof EncryptedNotePayloadError)) throw error;
    throw new SyncError("INVALID_PAYLOAD", "加密笔记冲突载荷无效，原密文已保留");
  }
}

/**
 * 记录一次冲突。
 *
 * 必须至少保留 local 与 remote 两侧内容，否则"两个版本都能恢复"无法成立。
 * base 允许缺失（例如本地没有留存共同祖先），此时冲突中心只提供二选一，
 * 不提供三方合并。
 *
 * 同一实体只保留一条待处理冲突：重试、重复拉取会反复报告同一个实体，逐次新增会把台账
 * 撑到上万条（1.6.3 首次同步每重试一轮就把被拒收的实体全部再记一遍）。已有待处理冲突时，
 * 带来内容的一侧换成这次看到的内容和版本，没带的一侧与 base 沿用原记录。
 */
export function recordConflict(
  db: Database.Database,
  input: RecordConflictInput,
): string {
  if (input.localPayload == null && input.remotePayload == null) {
    throw new Error(
      "[sync-v2] recordConflict 至少需要 localPayload 或 remotePayload，否则冲突无法恢复",
    );
  }

  for (const payload of [input.basePayload, input.localPayload]) {
    validateEncryptedConflictPayload(db, input.entityType, input.entityId, payload, true);
  }
  validateEncryptedConflictPayload(db, input.entityType, input.entityId, input.remotePayload);

  const scopeKey = input.scopeKey ?? SYNC_PERSONAL_SCOPE_KEY;
  const open = db.prepare(`
    SELECT id FROM ${SYNC_TABLES.conflicts}
    WHERE profileId = ? AND scopeKey = ? AND entityType = ? AND entityId = ? AND status = 'unresolved'
    ORDER BY createdAt ASC, rowid ASC LIMIT 1
  `).get(input.profileId, scopeKey, input.entityType, input.entityId) as { id: string } | undefined;
  if (open) {
    const hasLocal = input.localPayload != null;
    const hasRemote = input.remotePayload != null;
    db.prepare(`
      UPDATE ${SYNC_TABLES.conflicts}
      SET localPayload = CASE WHEN ? THEN ? ELSE localPayload END,
          localVersion = CASE WHEN ? THEN ? ELSE localVersion END,
          remotePayload = CASE WHEN ? THEN ? ELSE remotePayload END,
          remoteVersion = CASE WHEN ? THEN ? ELSE remoteVersion END,
          basePayload = COALESCE(basePayload, ?)
      WHERE id = ?
    `).run(
      Number(hasLocal), serialize(input.localPayload),
      Number(hasLocal), input.localVersion ?? null,
      Number(hasRemote), serialize(input.remotePayload),
      Number(hasRemote), input.remoteVersion ?? null,
      serialize(input.basePayload),
      open.id,
    );
    return open.id;
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO ${SYNC_TABLES.conflicts} (
      id, profileId, scopeKey, entityType, entityId,
      localVersion, remoteVersion,
      basePayload, localPayload, remotePayload,
      status, createdAt, resolvedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unresolved', datetime('now'), NULL)
  `).run(
    id,
    input.profileId,
    scopeKey,
    input.entityType,
    input.entityId,
    input.localVersion ?? null,
    input.remoteVersion ?? null,
    serialize(input.basePayload),
    serialize(input.localPayload),
    serialize(input.remotePayload),
  );

  return id;
}

/** 冲突中心列表：只列未解决项，按发生时间正序便于逐个处理。 */
export function listUnresolvedConflicts(
  db: Database.Database,
  profileId?: string,
  scopeKey?: string,
): SyncConflictRow[] {
  if (profileId) {
    return db.prepare(`
      SELECT * FROM ${SYNC_TABLES.conflicts}
      WHERE profileId = ? AND status = 'unresolved'
        ${scopeKey ? "AND scopeKey = ?" : ""}
      ORDER BY createdAt ASC
    `).all(...(scopeKey ? [profileId, scopeKey] : [profileId])) as SyncConflictRow[];
  }
  return db.prepare(`
    SELECT * FROM ${SYNC_TABLES.conflicts}
    WHERE status = 'unresolved'
    ORDER BY createdAt ASC
  `).all() as SyncConflictRow[];
}

/** 已解决历史：最近处理的排在前面，供冲突中心回看和重新选择。 */
export function listResolvedConflicts(
  db: Database.Database,
  profileId?: string,
  scopeKey?: string,
  limit = 50,
  offset = 0,
  entityType?: SyncNegotiatedEntityType,
): SyncConflictRow[] {
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit) || 50));
  const safeOffset = Math.max(0, Math.trunc(offset) || 0);
  if (profileId) {
    return db.prepare(`
      SELECT * FROM ${SYNC_TABLES.conflicts}
      WHERE profileId = ? AND status = 'resolved'
        ${scopeKey ? "AND scopeKey = ?" : ""}
        ${entityType ? "AND entityType = ?" : ""}
      ORDER BY resolvedAt DESC, createdAt DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...(scopeKey
      ? [profileId, scopeKey, ...(entityType ? [entityType] : []), safeLimit, safeOffset]
      : [profileId, ...(entityType ? [entityType] : []), safeLimit, safeOffset])) as SyncConflictRow[];
  }
  return db.prepare(`
    SELECT * FROM ${SYNC_TABLES.conflicts}
    WHERE status = 'resolved'
      ${entityType ? "AND entityType = ?" : ""}
    ORDER BY resolvedAt DESC, createdAt DESC, id DESC
    LIMIT ? OFFSET ?
  `).all(...(entityType
    ? [entityType, safeLimit, safeOffset]
    : [safeLimit, safeOffset])) as SyncConflictRow[];
}

/** 已解决历史总数：与列表使用完全相同的 Profile、Scope 和实体筛选。 */
export function countResolvedConflicts(
  db: Database.Database,
  profileId?: string,
  scopeKey?: string,
  entityType?: SyncNegotiatedEntityType,
): number {
  const row = db.prepare(`
    SELECT COUNT(*) AS count FROM ${SYNC_TABLES.conflicts}
    WHERE status = 'resolved'
      ${profileId ? "AND profileId = ?" : ""}
      ${profileId && scopeKey ? "AND scopeKey = ?" : ""}
      ${entityType ? "AND entityType = ?" : ""}
  `).get(...[
    ...(profileId ? [profileId] : []),
    ...(profileId && scopeKey ? [scopeKey] : []),
    ...(entityType ? [entityType] : []),
  ]) as { count: number } | undefined;
  return Number(row?.count || 0);
}

export function countUnresolvedConflicts(
  db: Database.Database,
  profileId?: string,
  scopeKey?: string,
): number {
  const row = db.prepare(`
    SELECT COUNT(*) AS count FROM ${SYNC_TABLES.conflicts} WHERE status = 'unresolved'
      ${profileId ? "AND profileId = ?" : ""}
      ${profileId && scopeKey ? "AND scopeKey = ?" : ""}
  `).get(...(profileId ? (scopeKey ? [profileId,scopeKey] : [profileId]) : [])) as
    | { count: number }
    | undefined;
  return Number(row?.count || 0);
}

export function getConflict(
  db: Database.Database,
  conflictId: string,
  profileId?: string,
): SyncConflictRow | null {
  const row = db.prepare(`SELECT * FROM ${SYNC_TABLES.conflicts} WHERE id = ?
    ${profileId ? "AND profileId = ?" : ""}`)
    .get(...(profileId ? [conflictId,profileId] : [conflictId])) as SyncConflictRow | undefined;
  return row || null;
}

/**
 * 标记冲突已解决。
 *
 * 注意只改状态、不删除记录：三方内容继续保留，
 * 用户事后发现选错了仍可回到冲突详情取回另一版本。
 */
export function resolveConflict(db: Database.Database, conflictId: string): void {
  db.prepare(`
    UPDATE ${SYNC_TABLES.conflicts}
    SET status = 'resolved', resolvedAt = datetime('now')
    WHERE id = ?
  `).run(conflictId);
}

/**
 * 撤销“已处理”状态，让用户重新选择版本。
 *
 * 这里只重新打开台账，不回滚当前业务数据，也不删除该实体后来产生的 Outbox。
 * 自动回滚会误删用户在解决冲突后的新修改，风险高于保留现状并显式重选。
 */
export function reopenConflict(
  db: Database.Database,
  conflictId: string,
  profileId?: string,
): boolean {
  const result = db.prepare(`
    UPDATE ${SYNC_TABLES.conflicts}
    SET status = 'unresolved', resolvedAt = NULL
    WHERE id = ? AND status = 'resolved'
      ${profileId ? "AND profileId = ?" : ""}
  `).run(...(profileId ? [conflictId, profileId] : [conflictId]));
  return result.changes > 0;
}
