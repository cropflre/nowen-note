import { useSyncExternalStore } from "react";
import { MOBILE_SYNC_SETTINGS_CHANGED_EVENT, MOBILE_SYNC_STATUS_CHANGED_EVENT } from "./mobileSyncStatus";
import { mobileSyncStateOf, type MobileSyncState } from "./mobileSyncState";
import { fetchSyncDiagnostics, fetchSyncSettings, type SyncDiagnostics, type SyncSettingsResponse } from "./syncLocalApi";

export interface MobileSyncStatusSnapshot {
  settings: SyncSettingsResponse | null;
  /** 未启用同步时不读取。 */
  diagnostics: SyncDiagnostics | null;
  state: MobileSyncState | null;
  readFailed: boolean;
}

const MERGE_MS = 300;
const FALLBACK_POLL_MS = 60_000;
const EMPTY: MobileSyncStatusSnapshot = { settings: null, diagnostics: null, state: null, readFailed: false };

// 状态灯、列表状态行和设置页共用一份，靠事件刷新，不各自轮询。
let snapshot = EMPTY;
let timer: ReturnType<typeof setTimeout> | null = null;
let poll: ReturnType<typeof setInterval> | null = null;
let running: Promise<void> | null = null;
let again = false;
const listeners = new Set<() => void>();

function publish(next: MobileSyncStatusSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

async function read(): Promise<void> {
  try {
    const settings = await fetchSyncSettings();
    const diagnostics = settings.mode === "server" ? await fetchSyncDiagnostics() : null;
    publish({ settings, diagnostics, state: mobileSyncStateOf(settings, diagnostics), readFailed: false });
  } catch {
    // 本机保存不受影响，保留上次的状态，下次事件再读。
    publish({ ...snapshot, readFailed: true });
  }
}

/** 立即重新读取；正在读时等它结束后再读一次，保证拿到最新结果。 */
export function refreshMobileSyncStatus(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  if (running) { again = true; return running; }
  running = (async () => {
    do { again = false; await read(); } while (again);
    running = null;
  })();
  return running;
}

function schedule(): void {
  if (document.visibilityState === "hidden" || timer) return;
  timer = setTimeout(() => { timer = null; void refreshMobileSyncStatus(); }, MERGE_MS);
}

const EVENTS = ["online", "offline", MOBILE_SYNC_STATUS_CHANGED_EVENT, MOBILE_SYNC_SETTINGS_CHANGED_EVENT];

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    for (const event of EVENTS) window.addEventListener(event, schedule);
    document.addEventListener("visibilitychange", schedule);
    poll = setInterval(schedule, FALLBACK_POLL_MS);
    void refreshMobileSyncStatus();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    for (const event of EVENTS) window.removeEventListener(event, schedule);
    document.removeEventListener("visibilitychange", schedule);
    if (poll) clearInterval(poll);
    if (timer) clearTimeout(timer);
    poll = null; timer = null;
  };
}

export function resetMobileSyncStatusForTests(): void { snapshot = EMPTY; }

const none = () => () => undefined;

/** `enabled` 为 false 时不监听也不读取，供其他平台共用的组件使用。 */
export function useMobileSyncStatus(enabled = true): MobileSyncStatusSnapshot {
  return useSyncExternalStore(enabled ? subscribe : none, () => enabled ? snapshot : EMPTY);
}
