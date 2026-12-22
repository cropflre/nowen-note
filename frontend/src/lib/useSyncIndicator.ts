import { useEffect, useState } from "react";
import { isAndroidNativeRuntime } from "./mobileLocalMode";
import { MOBILE_SYNC_STATUS_CHANGED_EVENT } from "./mobileSyncStatus";
import type { MobileSyncState } from "./mobileSyncState";
import { useMobileSyncStatus } from "./useMobileSyncStatus";
import { DESKTOP_SYNC_CHANGED_EVENT } from "./desktopSyncEvents";
import {
  fetchSyncDiagnostics,
  fetchSyncSettings,
  SyncV2DisabledError,
} from "@/lib/syncLocalApi";

/**
 * 同步状态指示（Phase 7）。
 *
 * 措辞是这里最要紧的事，因为它直接决定用户对"数据是否安全"的认知：
 *
 *   仅本地       ✓ 已保存
 *   同步完成     ✓ 已同步
 *   正在同步     同步中…
 *   断网         离线 · 已保存到本机
 *   异常         同步遇到问题
 *
 * **本地写入成功就叫"已保存"**。远端失败只能叫"等待同步 / 同步失败"，
 * 绝不能显示"保存失败"——用户数据是否安全由本地 DB 决定，
 * 远端 ACK 只代表同步成功。
 *
 * 另一条约束：不为每次重试弹 Toast。同步是后台行为，
 * 频繁打扰会让用户以为出了大问题。
 */

export type SyncIndicatorState =
  | "local-only"
  | "synced"
  | "syncing"
  | "offline"
  | "problem";

export interface SyncIndicatorSnapshot {
  state: SyncIndicatorState;
  pendingMutations: number;
  conflictCount: number;
  /** Sync V2 未启用或纯本地模式时为 false，UI 可隐藏同步相关入口。 */
  syncEnabled: boolean;
  /** 手机的完整状态，文字和操作以它为准。 */
  mobile?: MobileSyncState;
}

function resolveState(input: {
  syncEnabled: boolean;
  online: boolean;
  pending: number;
  lastError: string | null;
  lastSyncAt?: string | null;
}): SyncIndicatorState {
  if (!input.syncEnabled) return "local-only";
  // 断网优先于错误：此时"离线"比"出问题"更准确，也更让人安心。
  if (!input.online) return "offline";
  if (input.lastError === "NETWORK_UNAVAILABLE") return "offline";
  if (input.lastError) return "problem";
  if (input.pending > 0) return "syncing";
  if (!input.lastSyncAt) return "syncing";
  return "synced";
}

const MOBILE_STATES: Partial<Record<MobileSyncState["kind"], SyncIndicatorState>> = {
  synced: "synced", syncing: "syncing", firstSync: "syncing", offline: "offline", unreachable: "offline",
};

const POLL_INTERVAL_MS = 15_000;

/**
 * 轮询同步状态。
 *
 * Android 用 useMobileSyncStatus，靠本机保存、同步完成、网络切换和回到前台的事件刷新；
 * 其它端保留 15 秒轮询，不为状态灯维护额外的网络连接。
 */
export function useSyncIndicator(saving = false): SyncIndicatorSnapshot {
  const [snapshot, setSnapshot] = useState<SyncIndicatorSnapshot>({
    state: "local-only",
    pendingMutations: 0,
    conflictCount: 0,
    syncEnabled: false,
  });

  const android = isAndroidNativeRuntime();
  const mobile = useMobileSyncStatus(android);

  useEffect(() => {
    if (android) return;
    let cancelled = false;
    let refreshing = false;

    const tick = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const settings = await fetchSyncSettings();
        const syncEnabled = settings.mode === "server";

        if (!syncEnabled) {
          if (!cancelled) {
            setSnapshot({
              state: "local-only",
              pendingMutations: 0,
              conflictCount: 0,
              syncEnabled: false,
            });
          }
          return;
        }

        const diagnostics = await fetchSyncDiagnostics();
        const pending = diagnostics.pendingMutations + (diagnostics.pendingAttachments || 0);
        const state = resolveState({
          syncEnabled,
          online: typeof navigator === "undefined" ? true : navigator.onLine,
          pending,
          lastError: settings.authorizationState === "expired" ? "AUTH_EXPIRED" : diagnostics.lastError,
          lastSyncAt: diagnostics.lastSyncAt,
        });

        if (!cancelled) {
          setSnapshot({
            state,
            pendingMutations: pending,
            conflictCount: diagnostics.conflictCount,
            syncEnabled: true,
          });
        }
      } catch (error) {
        // Sync V2 未启用是默认状态，不是错误：静默退回"已保存"。
        if (!cancelled && error instanceof SyncV2DisabledError) {
          setSnapshot({
            state: "local-only",
            pendingMutations: 0,
            conflictCount: 0,
            syncEnabled: false,
          });
        }
        // 其他异常同样不打扰用户：本地保存不受影响，下次轮询会自愈。
      } finally {
        refreshing = false;
      }
    };

    // 保存开始时尚无新回执。完成后立即刷新，期间仍响应网络与同步事件。
    if (!saving) void tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);

    // 网络恢复或桌面/移动端完成同步、解决冲突时立即刷新，让指示灯不必等下个周期。
    const onOnline = () => { void tick(); };
    if (typeof window !== "undefined") window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOnline);
    window.addEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, onOnline);
    window.addEventListener(DESKTOP_SYNC_CHANGED_EVENT, onOnline);

    return () => {
      cancelled = true;
      clearInterval(timer);
      if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOnline);
      window.removeEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, onOnline);
      window.removeEventListener(DESKTOP_SYNC_CHANGED_EVENT, onOnline);
    };
  }, [saving, android]);

  if (!android) return snapshot;
  const { state, diagnostics } = mobile;
  return {
    state: !state || state.kind === "localOnly" ? "local-only" : MOBILE_STATES[state.kind] ?? "problem",
    pendingMutations: (diagnostics?.pendingMutations ?? 0) + (diagnostics?.attachmentUploads?.pending ?? 0),
    conflictCount: diagnostics?.conflictCount ?? 0,
    syncEnabled: !!state && state.kind !== "localOnly",
    mobile: state ?? undefined,
  };
}
