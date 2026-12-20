import type Database from "better-sqlite3";
import { logSyncInfo } from "./log";
import { parseSyncScopeKey, resolveAuthorizedScope } from "./scope";

/**
 * Sync V2 实时通知（Phase 6）。
 *
 * 刻意**不**重新造一套 WebSocket 数据同步协议：
 * 消息里只带一个 sequence，客户端收到后照常走
 * GET /api/sync/v2/changes?after=<local cursor>。
 *
 * 这样做的价值在于容错：WebSocket 消息丢失、客户端断连期间的变更、
 * 消息乱序，全都由 Change Feed 的游标机制自然兜住。
 * 如果把数据塞进 WS 消息，一旦丢包就会永久缺失那条变更——
 * 而且没有任何机制能发现它缺了。
 *
 * 周期性 Pull 仍然保留作为最终兜底：即使 WS 完全不可用，同步照样收敛。
 */

export interface SyncChangedNotice {
  type: "sync.changed";
  scopeKey: string;
  accessFingerprint: string;
  sequence: number;
}

/** 由 realtime 服务注入，避免 sync 模块直接依赖 WebSocket 实现。 */
export type UserBroadcaster = (userId: string, message: unknown) => void;

let broadcaster: UserBroadcaster | null = null;

/**
 * 注册广播器。
 *
 * 用注入而非直接 import realtime：sync 模块要能在没有 WebSocket 的环境
 * （CLI、测试、迁移脚本）里正常工作，不该被实时层拖住。
 */
export function setSyncBroadcaster(fn: UserBroadcaster | null): void {
  broadcaster = fn;
}

export function hasSyncBroadcaster(): boolean {
  return broadcaster !== null;
}

/** 桌面端待办落库后，通知同一账号已打开的待办页面刷新。 */
export function notifyLocalTasksChanged(userId: string, workspaceId: string | null, attachmentTaskIds?: string[]): void {
  try {
    broadcaster?.(userId, { type: "tasks:changed", workspaceId, ...(attachmentTaskIds && { attachmentTaskIds }) });
  } catch {
    // 通知失败不影响已提交的数据。
  }
}

/**
 * 通知某用户的其他设备："有新变更，来拉。"
 *
 * 不携带任何业务内容，因此无需担心权限过滤——
 * 客户端拿着自己的凭据去 /changes，服务端照常按 userId 隔离。
 */
export function notifySyncChanged(
  db: Database.Database,
  userId: string,
  scopeKey = "personal",
): void {
  if (!broadcaster) return;
  const parsed = parseSyncScopeKey(scopeKey);
  const row = parsed.workspaceId
    ? db.prepare("SELECT MAX(sequence) AS sequence FROM sync_changes_v2 WHERE workspaceId = ?")
      .get(parsed.workspaceId) as { sequence: number | null } | undefined
    : db.prepare(`
        SELECT MAX(sequence) AS sequence FROM sync_changes_v2
        WHERE userId = ? AND workspaceId IS NULL
      `).get(userId) as { sequence: number | null } | undefined;
  const sequence = Number(row?.sequence || 0);
  if (sequence <= 0) return;

  const recipients = parsed.workspaceId
    ? (db.prepare("SELECT userId FROM workspace_members WHERE workspaceId = ?")
      .all(parsed.workspaceId) as Array<{ userId: string }>).map((row) => row.userId)
    : [userId];
  for (const recipient of recipients) {
    try {
      const accessFingerprint = resolveAuthorizedScope(db, recipient, scopeKey).accessFingerprint;
      const notice: SyncChangedNotice = {
        type: "sync.changed",
        scopeKey,
        accessFingerprint,
        sequence,
      };
      broadcaster(recipient, notice);
    } catch {
      // 通知失败或成员已撤权不影响正确性：周期性 Pull 会补上。
    }
  }

  logSyncInfo("realtime.notified", { pullSequence: sequence });
}
