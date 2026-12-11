import { isDesktop } from "./desktopBridge";
import { getOfflineQueueStorageKey } from "./offlineScope";

const TASK_CHANGE_KEY_PREFIX = "nowen-desktop-tasks-changed:";

export function notifyOtherDesktopTaskWindows(accountScope: string): void {
  if (!isDesktop()) return;
  try {
    localStorage.setItem(`${TASK_CHANGE_KEY_PREFIX}${accountScope}`, `${Date.now()}-${Math.random()}`);
  } catch {
    // 刷新通知失败不影响已经提交的任务写入。
  }
}

export function onOtherDesktopTasksChanged(refresh: () => void): () => void {
  if (!isDesktop()) return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.newValue && event.key === `${TASK_CHANGE_KEY_PREFIX}${getOfflineQueueStorageKey()}`) refresh();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
