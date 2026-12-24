export const MOBILE_SYNC_STATUS_CHANGED_EVENT = "nowen:mobile-sync-status-changed";
export const MOBILE_SYNC_SETTINGS_CHANGED_EVENT = "nowen:mobile-sync-settings-changed";
export const MOBILE_SYNC_APPLIED_EVENT = "nowen:mobile-sync-applied";
/** `nowen:knowledge-tree-changed` 的 reason：手机本机目录刚换成服务器的新快照。 */
export const KNOWLEDGE_TREE_SNAPSHOT_REFRESHED = "snapshot-refreshed";
export interface MobileSyncAppliedDetail {
  scopeKey: string;
  noteIds: string[];
  deletedNoteIds: string[];
  tasksChanged?: boolean;
  /** Explicit conflict choices can replace a higher local revision with a lower server version. */
  resolvedNote?: { id: string; previousVersion: number; version: number };
}
let syncEnabled = false;

export function isMobileSyncEnabled(): boolean { return syncEnabled; }

export function setMobileSyncEnabled(enabled: boolean): void {
  if (syncEnabled === enabled) return;
  syncEnabled = enabled;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MOBILE_SYNC_SETTINGS_CHANGED_EVENT));
  notifyMobileSyncStatusChanged();
}

export function notifyMobileSyncStatusChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MOBILE_SYNC_STATUS_CHANGED_EVENT));
}
