import { isProtectedNotePayload, withEncryptedBlocksSupport } from "../lib/encryptedNotes.js";
import {
  applyAssetMetadataLocal,
  normalizeIncomingAssetMetadata,
  readAssetMetadata,
} from "./assetOrganization";
import { getProfile } from "./profile";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { SYNC_TABLES } from "./constants";
import { SyncError } from "./errors";
import { getConflict, recordConflict, resolveConflict, validateEncryptedConflictPayload } from "./conflict";
import { enqueueMutation } from "./outbox";
import { applyRemoteChanges } from "./applyLocal";
import { applyKnowledgeTreeChangesLocal } from "./knowledgeTreeApplyLocal";
import { logSyncInfo } from "./log";
import { syncReferencesFromSync } from "../lib/attachmentRefs";
import type { SyncConflictRow, SyncNegotiatedEntityType } from "./types";

/**
 * 冲突解决（Phase 5）。
 *
 * 三条不可违背的规则：
 *
 * 1. **任何解决方式都不销毁另一方版本**。sync_conflicts 里的三方 payload
 *    永久保留（resolveConflict 只改状态），用户事后发现选错了仍能取回。
 *
 * 2. **不生成"xxx 冲突副本"污染知识树**。这是很多同步产品的做法，
 *    但会让用户的笔记列表被大量重复条目淹没。这里改为：内容留在冲突台账，
 *    用户在冲突中心里显式选择，只有主动"另存为新笔记"才会产生新条目。
 *
 * 3. **保留本机 = 重新入队推送**，而不是直接改远端。
 *    本地永远是权威，推送走正常的 Outbox → Push 链路，
 *    这样幂等、重试、失败保留等既有保证全部继续生效。
 */

export type ConflictResolution = "keep-local" | "keep-remote" | "manual";

export interface ResolveConflictInput {
  conflictId: string;
  resolution: ConflictResolution;
  /** manual 时必填：用户合并后的最终内容。 */
  mergedPayload?: Record<string, unknown>;
  /** 保留本机时用于重新入队；桌面端为本机 deviceId。 */
  deviceId: string;
  userId: string;
}

export interface ConflictDetail {
  id: string;
  entityType: SyncNegotiatedEntityType;
  entityId: string;
  localVersion: number | null;
  remoteVersion: number | null;
  status: string;
  createdAt: string;
  resolvedAt: string | null;
  base: Record<string, unknown> | null;
  local: Record<string, unknown> | null;
  remote: Record<string, unknown> | null;
  /** 供 UI 直接渲染的差异摘要，避免前端重复解析 JSON。 */
  diffFields: string[];
}

function parse(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function workspaceIdFromScope(scopeKey:string):string|null {
  return scopeKey.startsWith("workspace:") ? scopeKey.slice("workspace:".length) : null;
}

/**
 * 计算两侧差异字段。
 *
 * 只比较标量与字符串，正文（content）这类大字段仅标记"是否不同"，
 * 不在这里做逐字符 diff——那属于 UI 层职责，且大正文会拖慢列表加载。
 */
function diffFields(
  local: Record<string, unknown> | null,
  remote: Record<string, unknown> | null,
): string[] {
  if (!local || !remote) return [];
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
  const changed: string[] = [];
  for (const key of keys) {
    // 时间戳与版本号必然不同，列出来只会淹没真正的内容差异。
    if (key === "updatedAt" || key === "version") continue;
    const a = local[key];
    const b = remote[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.push(key);
  }
  return changed.sort();
}

export function toConflictDetail(row: SyncConflictRow): ConflictDetail {
  const local = parse(row.localPayload);
  const remote = parse(row.remotePayload);
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    localVersion: row.localVersion,
    remoteVersion: row.remoteVersion,
    status: row.status,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    base: parse(row.basePayload),
    local,
    remote,
    diffFields: diffFields(local, remote),
  };
}

/**
 * 补齐冲突的远端内容。
 *
 * Push 阶段判定冲突时只能拿到服务端版本号，完整内容要等后续 Pull。
 * Engine 在 Pull 到同一实体时调用本函数补齐，
 * 否则冲突中心只能显示"服务器版本 v7"而看不到内容，用户无法做选择。
 */
export function fillRemotePayload(
  db: Database.Database,
  entityType: SyncNegotiatedEntityType,
  entityId: string,
  remotePayload: Record<string, unknown>,
  remoteVersion?: number,
): number {
  validateEncryptedConflictPayload(db, entityType, entityId, remotePayload);
  const result = db.prepare(`
    UPDATE ${SYNC_TABLES.conflicts}
    SET remotePayload = ?, remoteVersion = COALESCE(?, remoteVersion)
    WHERE entityType = ? AND entityId = ? AND status = 'unresolved'
  `).run(
    JSON.stringify(remotePayload),
    remoteVersion ?? null,
    entityType,
    entityId,
  );
  return result.changes;
}

/**
 * 解决一个冲突。
 *
 * 整个过程在一个事务内：要么完整生效，要么完全不变，
 * 不允许出现"标记已解决但内容没写入"这种状态。
 */
export function applyConflictResolution(
  db: Database.Database,
  input: ResolveConflictInput,
): { conflictId: string; resolution: ConflictResolution } {
  const row = getConflict(db, input.conflictId);
  if (!row) throw new SyncError("INVALID_PAYLOAD", "冲突不存在");
  if (row.status === "resolved") {
    // 幂等：重复解决同一冲突直接返回，不报错也不重复写入。
    return { conflictId: row.id, resolution: input.resolution };
  }

  const local = parse(row.localPayload);
  const remote = parse(row.remotePayload);
  if (row.entityType === "note" && input.resolution === "manual" && [parse(row.basePayload), local, remote].some(isProtectedNotePayload)) throw new SyncError("INVALID_PAYLOAD", "加密内容冲突只能选择完整版本，不能手动合并密文");
  const workspaceId=workspaceIdFromScope(row.scopeKey);
  const applyOptions={userId:input.userId,scopeKey:row.scopeKey,workspaceId,profileId:row.profileId};

  // A choice made against an older draft must never consume a later local save.
  // Rotate the conflict id so a retry of the stale request remains harmless.
  if (row.entityType === "note" && local && !local._deletionRecovery) {
    const pending = db.prepare(`SELECT operation, payload, baseVersion FROM ${SYNC_TABLES.outbox}
      WHERE profileId=? AND scopeKey=? AND entityType='note' AND entityId=?
      ORDER BY createdAt DESC,rowid DESC LIMIT 1`)
      .get(row.profileId,row.scopeKey,row.entityId) as
        {operation:string;payload:string|null;baseVersion:number|null} | undefined;
    if (pending) {
      const next = parse(pending.payload);
      if (!next || (pending.operation==="delete" && !next._deletionRecovery)) {
        throw new SyncError("VERSION_CONFLICT");
      }
      if (["content","title","contentFormat","version","notebookId","isTrashed","_deletionRecovery"]
        .some(key => JSON.stringify(next[key]) !== JSON.stringify(local[key]))) {
        db.transaction(() => {
          resolveConflict(db,row.id);
          recordConflict(db,{
            profileId:row.profileId, scopeKey:row.scopeKey, entityType:"note", entityId:row.entityId,
            basePayload:parse(row.basePayload), localPayload:next, localVersion:pending.baseVersion,
            remotePayload:remote, remoteVersion:row.remoteVersion,
          });
        })();
        throw new SyncError("VERSION_CONFLICT");
      }
    }
  }

  const run = db.transaction(() => {
    // 冲突台账已经接管该实体；旧 Outbox 不能继续重放，否则“保留服务器”
    // 会被旧本机版本再次覆盖，“手动合并”也会多推一个过期 mutation。
    db.prepare(`DELETE FROM ${SYNC_TABLES.outbox}
      WHERE profileId=? AND scopeKey=? AND entityType=? AND entityId=?
        AND status IN ('pending','inflight','failed')`)
      .run(row.profileId,row.scopeKey,row.entityType,row.entityId);

    const deletion=local?._deletionRecovery as {note:Record<string,unknown>}|undefined;
    if(row.entityType === "note" && deletion && input.resolution === "keep-local") {
      if(!remote) throw new SyncError("INVALID_PAYLOAD","缺少服务器版本，删除恢复副本已保留");
      if(!remote.__delete) {
        if(!Number.isSafeInteger(row.remoteVersion) || Number(row.remoteVersion)<1) throw new SyncError("INVALID_PAYLOAD","缺少服务器删除基线");
        enqueueMutation(db,{profileId:row.profileId,deviceId:input.deviceId,scopeKey:row.scopeKey,
          entityType:"note",entityId:row.entityId,operation:"upsert",baseVersion:row.remoteVersion,
          payload:{...deletion.note,isTrashed:1,version:Number(row.remoteVersion)+1}});
      }
      enqueueMutation(db,{profileId:row.profileId,deviceId:input.deviceId,scopeKey:row.scopeKey,
        entityType:"note",entityId:row.entityId,operation:"delete",baseVersion:remote.__delete?undefined:Number(row.remoteVersion)+1,payload:local});
      resolveConflict(db,row.id);return;
    }
    if (row.entityType === "attachment_organization") {
      if (workspaceId || input.resolution === "manual") throw new SyncError("INVALID_PAYLOAD", "附件目录冲突请选择本机或服务器位置");
      if (!remote || remote.__delete || input.resolution !== "keep-remote" && remote.deleted === 1) {
        throw new SyncError("INVALID_PAYLOAD", "缺少有效的附件目录基线或远端资源已删除");
      }
      const remoteUserId = getProfile(db, row.profileId)?.remoteUserId ?? null;
      const normalizedRemote = normalizeIncomingAssetMetadata(row.entityId, remote, input.userId, remoteUserId);
      const chosen = input.resolution === "keep-remote"
        ? normalizedRemote
        : readAssetMetadata(db,row.entityId,input.userId) ?? (local ? normalizeIncomingAssetMetadata(row.entityId, local, input.userId, remoteUserId) : null);
      if (!chosen) {
        throw new SyncError("INVALID_PAYLOAD", "缺少有效的附件目录基线或远端资源已删除");
      }
      const version = Number(normalizedRemote.version) + (input.resolution === "keep-remote" ? 0 : 1);
      const payload = {...chosen,userId:input.userId,version};
      applyAssetMetadataLocal(db,[payload],input.userId);
      if (input.resolution !== "keep-remote") enqueueMutation(db, {
        profileId:row.profileId,deviceId:input.deviceId,scopeKey:row.scopeKey,entityType:row.entityType,
        entityId:row.entityId,operation:"upsert",baseVersion:Number(normalizedRemote.version),payload,
      });
      resolveConflict(db,row.id);
      return;
    }
    if (row.entityType === "knowledge_tree_node") {
      const chosen = input.resolution === "keep-remote"
        ? remote
        : input.resolution === "manual"
          ? input.mergedPayload ?? null
          : local;
      if (!chosen) {
        throw new SyncError(
          "INVALID_PAYLOAD",
          input.resolution === "keep-remote"
            ? "缺少服务器知识树结构"
            : input.resolution === "manual"
              ? "缺少合并后的知识树结构"
              : "缺少本机知识树结构",
        );
      }

      applyKnowledgeTreeChangesLocal(
        db,
        [{
          entityId: row.entityId,
          operation: "upsert",
          payload: chosen,
        }],
        { userId: input.userId, workspaceId, profileId: row.profileId },
      );

      if (input.resolution !== "keep-remote") {
        if (!remote) throw new SyncError("INVALID_PAYLOAD", "缺少服务器知识树基线");
        enqueueMutation(db, {
          entityType: "knowledge_tree_node",
          entityId: row.entityId,
          operation: "upsert",
          deviceId: input.deviceId,
          profileId: row.profileId,
          scopeKey: row.scopeKey,
          payload: {
            ...chosen,
            baseParentId: remote.parentId ?? null,
            baseSortOrder: remote.sortOrder,
            baseIsDeleted: remote.isDeleted,
            baseDeletedAt: remote.deletedAt ?? null,
          },
          mutationId: randomUUID(),
        });
      }

      resolveConflict(db, row.id);
      return;
    }

    if (input.resolution === "keep-remote") {
      // 采用服务端版本：写入本地并抑制 Outbox
      // （这是远端内容，不该被当成本地修改再推回去）。
      if (!remote) throw new SyncError("INVALID_PAYLOAD", "缺少服务器版本内容");
      applyRemoteChanges(
        db,
        [{
          entityType: row.entityType,
          entityId: row.entityId,
          operation: "upsert",
          payload: remote,
        }],
        applyOptions,
      );
      if(deletion) db.prepare("UPDATE sync_state SET lastSequence=0 WHERE profileId=? AND scopeKey=?").run(row.profileId,row.scopeKey);
      resolveConflict(db, row.id);
      return;
    }

    const chosen = input.resolution === "manual" ? input.mergedPayload : local;
    const payload = row.entityType === "note" && chosen ? withEncryptedBlocksSupport(chosen) : chosen;
    if (!payload) {
      throw new SyncError(
        "INVALID_PAYLOAD",
        input.resolution === "manual" ? "缺少合并后的内容" : "缺少本机版本内容",
      );
    }

    // 保留本机 / 手动合并：先落本地，再重新入队推送。
    // 关键是 baseVersion 用服务端当前版本——只有这样服务端才会接受，
    // 否则会立刻再次判定为冲突，陷入死循环。
    applyRemoteChanges(
      db,
      [{
        entityType: row.entityType,
        entityId: row.entityId,
        operation: "upsert",
        payload,
      }],
      applyOptions,
    );

    const outboundPayload = (row.entityType === "task" || row.entityType === "mindmap")
      && typeof remote?.updatedAt === "string"
      ? {...payload,baseUpdatedAt:remote.updatedAt}
      : payload;

    enqueueMutation(db, {
      entityType: row.entityType,
      entityId: row.entityId,
      operation: "upsert",
      deviceId: input.deviceId,
      profileId: row.profileId,
      scopeKey:row.scopeKey,
      baseVersion: row.remoteVersion ?? undefined,
      payload:outboundPayload,
      mutationId: randomUUID(),
    });

    resolveConflict(db, row.id);
  });

  run();

  logSyncInfo("conflict.resolved", {
    profileId: row.profileId,
    entityType: row.entityType,
    entityId: row.entityId,
    state: input.resolution,
  });

  return { conflictId: row.id, resolution: input.resolution };
}

/**
 * 把冲突的某一方另存为新笔记。
 *
 * 只在用户显式要求时使用——这是"两个版本我都想留着"的出口，
 * 但绝不自动执行，否则知识树会被冲突副本淹没。
 */
export function forkConflictVersion(
  db: Database.Database,
  input: {
    conflictId: string;
    side: "local" | "remote";
    userId: string;
    deviceId: string;
    /** 为 true 时，在另存为新笔记的同时把原冲突按另一侧版本标为已解决（保留两份）。 */
    resolveOriginal?: boolean;
  },
): { noteId: string; resolvedOriginal: boolean } {
  const row = getConflict(db, input.conflictId);
  if (!row) throw new SyncError("INVALID_PAYLOAD", "冲突不存在");
  if (row.entityType !== "note") {
    throw new SyncError("INVALID_PAYLOAD", "只有笔记支持另存为新条目");
  }
  // 保留两份已经处理过这条冲突：再点一次或响应丢失后重试，都不能再存一份副本（与安卓一致）。
  if (input.resolveOriginal && row.status === "resolved") {
    throw new SyncError("INVALID_PAYLOAD", "该冲突已处理，请刷新列表");
  }

  const payload = parse(input.side === "local" ? row.localPayload : row.remotePayload);
  if (!payload) throw new SyncError("INVALID_PAYLOAD", "该版本内容不存在");

  const newId = randomUUID();
  const title = typeof payload.title === "string" ? payload.title : "无标题笔记";
  const suffix = input.side === "local" ? "本机版本" : "服务器版本";
  const workspaceId = workspaceIdFromScope(row.scopeKey);
  const keepOtherResolution: ConflictResolution = input.side === "remote" ? "keep-local" : "keep-remote";
  const shouldResolveOriginal = Boolean(input.resolveOriginal && row.status !== "resolved");

  const run = db.transaction(() => {
    db.prepare(`
      INSERT INTO notes (
        id, userId, notebookId, workspaceId, title, content, contentText, contentFormat,
        version, sortOrder, createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, datetime('now'), datetime('now'))
    `).run(
      newId,
      input.userId,
      typeof payload.notebookId === "string" ? payload.notebookId : "",
      workspaceId,
      `${title}（${suffix}）`,
      typeof payload.content === "string" ? payload.content : "{}",
      typeof payload.contentText === "string" ? payload.contentText : "",
      typeof payload.contentFormat === "string" ? payload.contentFormat : "richtext",
    );
    syncReferencesFromSync(db, newId, typeof payload.content === "string" ? payload.content : "{}",
      typeof payload.contentFormat === "string" ? payload.contentFormat : "richtext");

    // 新笔记是本地新建，正常入队同步。
    enqueueMutation(db, {
      entityType: "note",
      entityId: newId,
      operation: "upsert",
      deviceId: input.deviceId,
      profileId: row.profileId,
      scopeKey: row.scopeKey,
      payload: { ...payload, id: newId, workspaceId, title: `${title}（${suffix}）`, version: 1 },
    });

    if (shouldResolveOriginal) {
      applyConflictResolution(db, {
        conflictId: row.id,
        resolution: keepOtherResolution,
        deviceId: input.deviceId,
        userId: input.userId,
      });
    }
  });

  run();
  return { noteId: newId, resolvedOriginal: shouldResolveOriginal };
}
