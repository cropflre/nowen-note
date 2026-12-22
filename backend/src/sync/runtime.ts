/**
 * Sync Engine 运行时管理器。
 *
 * 职责：把"数据库里的 SyncProfile 状态"翻译成"进程里活着的引擎实例"。
 *
 * 为什么需要这一层而不是在 index.ts 直接 new SyncEngine：
 * - 引擎生命周期由用户行为驱动（连接服务器 / 关闭同步 / 切换服务器），
 *   这些动作发生在 HTTP 路由里，而路由拿不到启动时创建的局部变量；
 * - 凭据可能晚于启动才写入（用户启动后才去设置页连接服务器），
 *   启动时一次性创建的实例无法覆盖这种情况；
 * - 切换服务器必须**先停旧引擎再起新引擎**，否则两个引擎会同时
 *   往不同服务器推同一批 Outbox。
 *
 * 单例语义：同一进程同一时刻最多一个活跃引擎。这与产品约束一致 ——
 * 用户只能启用一个 SyncProfile。
 */

import type Database from "better-sqlite3";

import { SyncEngine } from "./engine";
import type { SyncEngineStatus } from "./engine";
import { isLocalFirstSyncV2Enabled } from "./flag";
import { logSyncInfo, logSyncWarn } from "./log";
import { ensureDevice } from "./device";
import { getActiveProfile, setProfileLocalUser } from "./profile";
import {
  createBlobClientForProfile,
  createRemoteClientForProfile,
  getRemoteCredential,
  refreshRemoteCredential,
} from "./credentials";
import { promoteLocalAttachments } from "./attachments";
import { downloadAttachmentBlobById } from "./blob";
import { isBootstrapReady } from "./bootstrap";
import { SyncRealtimeSubscription } from "./realtime";

interface ActiveEngine {
  engine: SyncEngine;
  profileId: string;
  deviceId: string;
  userId: string;
  /**
   * 远端变更通知订阅（阶段 L）。
   *
   * 只用于"尽快触发同步"，不是数据来源。连接失败或消息丢失时
   * 引擎的周期 Pull 仍然保证最终一致。
   */
  realtime: SyncRealtimeSubscription | null;
}

let active: ActiveEngine | null = null;

/** 当前活跃引擎；未启用同步时为 null。 */
export function getActiveEngine(): SyncEngine | null {
  return active?.engine ?? null;
}

/** 当前活跃引擎绑定的 Profile / Device，供诊断接口展示。 */
export function getActiveEngineInfo(): { profileId: string; deviceId: string } | null {
  if (!active) return null;
  return { profileId: active.profileId, deviceId: active.deviceId };
}

/**
 * 停止并释放当前引擎。
 *
 * 只停调度，**不动任何本地数据**。未推送的 Outbox 原样保留，
 * 下次启用同步时继续推送。
 */
export function stopSyncEngine(): void {
  if (!active) return;
  const { engine, profileId, deviceId, realtime } = active;
  active = null;
  // 先断订阅再停引擎：反过来的话订阅可能在这中间又触发一轮同步。
  try {
    realtime?.stop();
  } catch {
    /* 订阅断开失败不影响引擎停止 */
  }
  try {
    engine.stop();
  } catch (error) {
    logSyncWarn("runtime.stop-failed", {
      profileId,
      deviceId,
      errorCode: (error as Error)?.name || "UNKNOWN",
    });
  }
  logSyncInfo("runtime.stopped", { profileId, deviceId });
}

/**
 * 依据数据库当前状态同步引擎实例。
 *
 * 这是唯一的接线入口：启动时调一次，用户改动同步设置后再调一次。
 * 幂等 —— 重复调用不会产生第二个引擎。
 *
 * 不启动的四种情况（都属正常，不是错误）：
 * 1. Feature Flag 关闭；
 * 2. 没有任何启用的 Profile（用户选择"仅此设备"）；
 * 3. 尚未授权（凭据缺失）；
 * 4. userId 未知（Desktop 本地账号尚未就绪）。
 */
export function reconcileSyncEngine(
  db: Database.Database,
  options: { userId?: string | null; intervalMs?: number } = {},
): SyncEngine | null {
  if (!isLocalFirstSyncV2Enabled()) {
    stopSyncEngine();
    return null;
  }

  // getActiveProfile 依赖 v88 的 partial unique index 保证唯一性，
  // 不再需要在应用层扫描全部 Profile 找"第一个 enabled"。
  const enabled = getActiveProfile(db);

  // 用户关闭了同步，或切走了 Profile：停掉现有引擎。
  if (!enabled) {
    stopSyncEngine();
    return null;
  }

  const userId = resolveLocalUserId(db, options.userId ?? enabled.localUserId);

  // 已经在跑同一个 Profile 且绑定同一本地用户：无需重建，保住它的内存状态与退避节奏。
  if (active && active.profileId === enabled.id && (!userId || active.userId === userId)) {
    return active.engine;
  }

  // Profile 或绑定的本地用户变了：必须先停旧的，否则会双写或继续用错误 userId 撞 NOTEBOOK_ID_COLLISION。
  stopSyncEngine();

  const client = createRemoteClientForProfile(enabled.id, enabled.serverUrl);
  if (!client) {
    // 尚未授权。这不是错误：用户可能刚填了地址还没登录。
    logSyncInfo("runtime.awaiting-credentials", { profileId: enabled.id });
    return null;
  }

  if (!userId) {
    logSyncWarn("runtime.no-user", { profileId: enabled.id });
    return null;
  }
  if (!enabled.localUserId) {
    try { setProfileLocalUser(db, enabled.id, userId); } catch { /* 绑定失败不阻断启动 */ }
  }

  const device = ensureDevice(db, {
    profileId: enabled.id,
    platform: process.platform,
  });

  // 把"关闭同步期间新增的附件"（status='local'）提升为待上传。
  // 不做这一步，用户开启同步前插入的图片永远不会上传，
  // 其他设备上会全是破图 —— 而且笔记正文同步成功，问题极难定位。
  try {
    const promoted = promoteLocalAttachments(db, enabled.id, userId);
    if (promoted > 0) {
      logSyncInfo("runtime.promoted-attachments", {
        profileId: enabled.id,
        pendingCount: promoted,
      });
    }
  } catch (error) {
    // 提升失败不该阻止同步启动：笔记同步比附件补传更要紧。
    logSyncWarn("runtime.promote-attachments-failed", {
      profileId: enabled.id,
      errorCode: (error as Error)?.name || "UNKNOWN",
    });
  }

  // Bootstrap 前置闸门：基线未建立时不启动增量引擎。
  //
  // 首次开启同步必须先由 Bootstrap/Reconcile 按当前最终状态对账
  // （见 sync/bootstrap.ts）。在此之前 v87 的触发器也不写 Outbox
  // （闸门条件含 bootstrapStatus='ready'），因此不会有半成品 mutation 被推送。
  //
  // Bootstrap 由 /api/sync/local/bootstrap 显式触发并可断点续跑，
  // 不在 reconcile 里同步执行 —— 那会让启动阻塞在一次全量下载上。
  if (!isBootstrapReady(db, enabled.id)) {
    logSyncInfo("runtime.awaiting-bootstrap", { profileId: enabled.id });
    return null;
  }

  // 附件二进制通道与元数据通道使用同一凭据但独立参数。
  const blobClient = createBlobClientForProfile(enabled.id, enabled.serverUrl);

  const engine = new SyncEngine({
    db,
    profileId: enabled.id,
    deviceId: device.id,
    userId,
    client,
    blobClient,
    intervalMs: options.intervalMs,
  });

  // 订阅远端变更通知（阶段 L）。
  //
  // 建立订阅**不是**同步正确性的前提：它只是把"其他设备改了东西"的
  // 感知延迟从一个周期缩短到几乎实时。因此任何失败都只记日志，
  // 绝不阻止引擎启动 —— 周期 Pull 始终是兜底的事实来源。
  let realtime: SyncRealtimeSubscription | null = null;
  const credential = getRemoteCredential(enabled.id);
  if (credential) {
    try {
      realtime = new SyncRealtimeSubscription({
        serverUrl: enabled.serverUrl,
        token: credential.token,
        getToken: () => getRemoteCredential(enabled.id)?.token ?? credential.token,
        refreshToken: () => refreshRemoteCredential(enabled.id),
        // 收到通知只触发同步，不做任何 apply ——
        // Change Feed 才是数据来源（第二十八条）。
        onNotice: () => {
          try {
            engine.notifyNetworkOnline();
          } catch {
            /* 引擎已停止时忽略 */
          }
        },
      });
      realtime.start();
    } catch (error) {
      logSyncWarn("runtime.realtime-failed", {
        profileId: enabled.id,
        errorCode: (error as Error)?.name || "UNKNOWN",
      });
      realtime = null;
    }
  }

  active = { engine, profileId: enabled.id, deviceId: device.id, userId, realtime };
  engine.start();
  logSyncInfo("runtime.started", { profileId: enabled.id, deviceId: device.id });
  return engine;
}

/**
 * 推断本地用户 ID。
 *
 * 优先级：
 * 1. 显式传入或 sync_profiles.localUserId 已绑定的真实本地账号；
 * 2. 兼容老版本升级（localUserId 为空且本地库存在多个账号，如手动登录账号 + 旧默认账号 / sync-remote-*）：
 *    优先选择真正持有个人空间笔记与目录的启用本地账号，避免误选空账号导致 NOTEBOOK_ID_COLLISION；
 * 3. 其次选择最近登录会话所属的启用本地账号；
 * 4. 最后回退到最早创建的非同步占位账号。
 */
function resolveLocalUserId(db: Database.Database, preferredUserId?: string | null): string | null {
  try {
    if (preferredUserId) {
      const hit = db.prepare(
        "SELECT id FROM users WHERE id = ? AND id NOT GLOB 'sync-remote-*' LIMIT 1",
      ).get(preferredUserId) as { id?: string } | undefined;
      if (hit?.id) return hit.id;
    }

    const ownerByContent = db.prepare(`
      SELECT u.id
      FROM users u
      WHERE u.id NOT GLOB 'sync-remote-*' AND COALESCE(u.isDisabled, 0) = 0
      ORDER BY (
        (SELECT COUNT(*) FROM notes n WHERE n.userId = u.id AND n.workspaceId IS NULL)
        + (SELECT COUNT(*) FROM notebooks nb WHERE nb.userId = u.id AND nb.workspaceId IS NULL)
      ) DESC,
      u.createdAt ASC
      LIMIT 1
    `).get() as { id?: string } | undefined;

    if (ownerByContent?.id) {
      const hasData = db.prepare(`
        SELECT 1 FROM notes WHERE userId = ? AND workspaceId IS NULL
        UNION ALL
        SELECT 1 FROM notebooks WHERE userId = ? AND workspaceId IS NULL
        LIMIT 1
      `).get(ownerByContent.id, ownerByContent.id);
      if (hasData) return ownerByContent.id;
    }

    try {
      const recentSession = db.prepare(`
        SELECT s.userId AS id
        FROM user_sessions s
        JOIN users u ON u.id = s.userId
        WHERE u.id NOT GLOB 'sync-remote-*' AND COALESCE(u.isDisabled, 0) = 0
          AND s.revokedAt IS NULL
        ORDER BY COALESCE(s.lastSeenAt, s.createdAt) DESC
        LIMIT 1
      `).get() as { id?: string } | undefined;
      if (recentSession?.id) return recentSession.id;
    } catch { /* user_sessions 可能不存在于极简测试库 */ }

    const fallback = db.prepare(`
      SELECT id FROM users
      WHERE id NOT GLOB 'sync-remote-*' AND COALESCE(isDisabled, 0) = 0
      ORDER BY createdAt ASC LIMIT 1
    `).get() as { id?: string } | undefined;
    if (fallback?.id) return fallback.id;

    const anyUser = db.prepare("SELECT id FROM users ORDER BY createdAt ASC LIMIT 1")
      .get() as { id?: string } | undefined;
    return anyUser?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * 立即触发一轮同步。
 *
 * 用于："保存后尽快同步"、"用户点了立即同步"、"WebSocket 收到 sync.changed"。
 * 引擎未运行时返回 null，调用方不应把它当成失败 —— 本地保存早已成功。
 */
export async function triggerSyncNow(): Promise<SyncEngineStatus | null> {
  const engine = getActiveEngine();
  if (!engine) return null;
  return engine.syncOnce();
}

/** 网络恢复时立刻补一轮，不必等周期到点。 */
export function notifyNetworkOnline(): void {
  getActiveEngine()?.notifyNetworkOnline();
}

const ON_DEMAND_BLOB_TIMEOUT_MS = 15_000;

/**
 * 桌面本地优先模式下读取待下载附件（`pending-sync:<id>`）时，优先按需向活跃同步服务端拉取该文件。
 * 仅在同步已启用、存在活跃 Profile 且已授权时生效；失败不抛出、不删本地记录，交由调用方回退到 409 BLOB_NOT_READY。
 */
export async function tryPullAttachmentBlobOnDemand(
  db: Database.Database,
  attachmentId: string,
): Promise<string | null> {
  if (!isLocalFirstSyncV2Enabled()) return null;
  const enabled = getActiveProfile(db);
  if (!enabled) return null;
  const row = db.prepare(`
    SELECT a.path, n.workspaceId
    FROM attachments a
    JOIN notes n ON n.id = a.noteId
    WHERE a.id = ?
  `).get(attachmentId) as { path: string | null; workspaceId: string | null } | undefined;
  if (!row || (row.path && !row.path.startsWith("pending-sync:"))) return null;

  const client = createBlobClientForProfile(enabled.id, enabled.serverUrl, {
    timeoutMs: ON_DEMAND_BLOB_TIMEOUT_MS,
  });
  if (!client) return null;

  const scopeKey = row.workspaceId ? `workspace:${row.workspaceId}` : "personal";
  const outcome = await downloadAttachmentBlobById(db, client, attachmentId, {
    scopeKey,
    profileId: enabled.id,
  });
  return outcome.ok ? outcome.path : null;
}
