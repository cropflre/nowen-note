import type { SyncDiagnostics, SyncSettingsResponse } from "./syncLocalApi";

/**
 * 手机的状态灯、列表状态行和同步设置页共用的状态。
 *
 * 只说这台手机和服务器之间的事：本机已保存不等于已同步，已同步也不代表其他设备已经收到。
 */
export type MobileSyncKind =
  | "localOnly" | "authExpired" | "conflicts" | "uploadsFailed" | "offline"
  | "unreachable" | "problem" | "firstSync" | "syncing" | "synced";

export interface MobileSyncInput {
  enabled: boolean;
  authExpired: boolean;
  online: boolean;
  conflicts: number;
  /** 不再自动重试的上传。 */
  failedUploads: number;
  pendingChanges: number;
  pendingUploads: number;
  lastError: string | null;
  lastSyncAt: string | null;
  bootstrap?: SyncDiagnostics["bootstrap"];
}

export interface MobileSyncState {
  kind: MobileSyncKind;
  /** mobileSyncState.<text> */
  text: string;
  values: Record<string, number>;
  action: "login" | "view" | "retry" | null;
}

/** 从上往下，先满足哪条就是哪条。 */
export function resolveMobileSyncState(input: MobileSyncInput): MobileSyncState {
  const state = (kind: MobileSyncKind, action: MobileSyncState["action"] = null, text: string = kind, values: Record<string, number> = {}): MobileSyncState =>
    ({ kind, text, values, action });
  const remaining = input.pendingChanges + input.pendingUploads;
  const interrupted = !input.lastSyncAt && input.bootstrap?.phase === "interrupted";

  if (!input.enabled) return state("localOnly");
  if (input.authExpired) return state("authExpired", "login");
  if (input.conflicts > 0) return state("conflicts", "view", "conflicts", { count: input.conflicts });
  if (input.failedUploads > 0) return state("uploadsFailed", "view", "uploadsFailed", { count: input.failedUploads });
  if (!input.online) {
    if (interrupted) return state("offline", null, "firstInterrupted");
    return remaining > 0 ? state("offline", null, "offline", { count: remaining }) : state("offline", null, "offlineIdle");
  }
  if (input.lastError === "NETWORK_UNAVAILABLE") return state("unreachable", "retry", interrupted ? "firstInterrupted" : "unreachable");
  if (input.lastError) return state("problem", "view");
  if (!input.lastSyncAt || input.bootstrap?.phase === "downloading") {
    const progress = input.bootstrap?.phase === "downloading" ? input.bootstrap : null;
    if (!progress) return state("firstSync");
    return progress.total === null
      ? state("firstSync", null, "downloaded", { notes: progress.notes })
      : state("firstSync", null, "downloading", { notes: progress.notes, total: progress.total });
  }
  if (remaining > 0) return state("syncing", null, "syncing", { count: remaining });
  return state("synced");
}

export function mobileSyncStateOf(settings: SyncSettingsResponse, diagnostics: SyncDiagnostics | null): MobileSyncState {
  return resolveMobileSyncState({
    enabled: settings.mode === "server",
    authExpired: settings.authorizationState === "expired",
    online: navigator.onLine !== false,
    conflicts: diagnostics?.conflictCount ?? 0,
    failedUploads: diagnostics?.attachmentUploads?.failed ?? 0,
    pendingChanges: diagnostics?.pendingMutations ?? 0,
    pendingUploads: diagnostics?.attachmentUploads?.pending ?? 0,
    lastError: diagnostics?.lastError ?? null,
    lastSyncAt: diagnostics?.lastSyncAt ?? null,
    bootstrap: diagnostics?.bootstrap,
  });
}
