import { SYNC_SNAPSHOT_APPLIED_EVENT } from "./syncEngine";

/**
 * 桌面端同步状态变更事件。
 *
 * 用于在「立即同步」「解决冲突」「另存副本」「开启/关闭同步」完成后，
 * 立即联动刷新 SyncSettingsPanel、ConflictCenter、SyncStatusBadge 以及编辑区/知识树，
 * 避免用户在点完按钮后还要干等 5~15 秒轮询，误以为操作没生效。
 */
export const DESKTOP_SYNC_CHANGED_EVENT = "nowen:desktop-sync-changed";

export function notifyDesktopSyncChanged(options?: {
  /** 是否同时刷新当前工作区笔记列表、编辑器与知识树。 */
  refreshWorkspace?: boolean;
  reason?: string;
}): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(DESKTOP_SYNC_CHANGED_EVENT, { detail: options ?? {} }));
    if (options?.refreshWorkspace) {
      window.dispatchEvent(new Event(SYNC_SNAPSHOT_APPLIED_EVENT));
      window.dispatchEvent(
        new CustomEvent("nowen:knowledge-tree-changed", {
          detail: { reason: options.reason || "sync-v2" },
        }),
      );
    }
  } catch {
    /* ignore in non-browser tests */
  }
}

export function openSyncSettings(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent("nowen:open-settings", { detail: { tab: "sync" } }));
  } catch {
    /* ignore */
  }
}
