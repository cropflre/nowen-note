import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import { realtime } from "@/lib/realtime";
import { getCurrentWorkspace } from "@/lib/api/connection";
import {
  SYNC_SNAPSHOT_APPLIED_EVENT,
  syncNow,
} from "@/lib/syncEngine";

const INSTALL_KEY = "__NOWEN_WORKSPACE_REFRESH_BRIDGE__" as const;
const BUTTON_ATTRIBUTE = "data-nowen-workspace-refresh";
export const WORKSPACE_REFRESH_APPLIED_EVENT = "nowen:workspace-refresh-applied";
const KNOWLEDGE_TREE_CHANGED_EVENT = "nowen:knowledge-tree-changed";
const AUTO_REFRESH_COOLDOWN_MS = 4_000;
const BACKGROUND_REFRESH_MIN_MS = 800;
const SLEEP_WAKE_RETRY_NOW_MIN_MS = 15_000;
const DESKTOP_POLL_INTERVAL_MS = 30_000;

type BridgeWindow = Window & typeof globalThis & {
  [INSTALL_KEY]?: () => void;
};

type RefreshResult = Awaited<ReturnType<typeof syncNow>>;

type RefreshReason =
  | "manual"
  | "window-focus"
  | "visibility"
  | "pageshow"
  | "poll"
  | "sync-snapshot"
  | "permissions-changed";

let refreshPromise: Promise<RefreshResult> | null = null;
let activeRefreshReason: RefreshReason | null = null;
let lastAutomaticRefreshAt = 0;
let lastSnapshotAnnouncementAt = 0;
let backgroundedAt = 0;
let refreshTimer: number | null = null;
let retryNowRequested = false;
let pollTimer: number | null = null;
let mutationFrame = 0;

function isMainAppRoute(): boolean {
  if (typeof window === "undefined") return false;
  return !/^\/(?:share|public|notebook-share|login)(?:\/|$)/.test(window.location.pathname);
}

function isAuthenticated(): boolean {
  try {
    return !!localStorage.getItem("nowen-token");
  } catch {
    return false;
  }
}

function isDesktopClient(): boolean {
  return !!(window as unknown as { nowenDesktop?: { isDesktop?: boolean } }).nowenDesktop?.isDesktop;
}

function resolveCopy() {
  const language = document.documentElement.lang || navigator.language || "en";
  const chinese = language.toLowerCase().startsWith("zh");
  return chinese
    ? {
        title: "刷新当前空间",
        success: "已刷新当前空间",
        failed: "刷新失败，请检查网络后重试",
      }
    : {
        title: "Refresh current space",
        success: "Current space refreshed",
        failed: "Refresh failed. Check the connection and try again.",
      };
}

export function emitKnowledgeTreeRefresh(reason: string): void {
  window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_CHANGED_EVENT, {
    detail: { reason, at: Date.now() },
  }));
}

function emitCollectionRefresh(reason: RefreshReason): void {
  // OfflineSyncRuntime refreshes the filtered list once. A synthetic import
  // would also trigger NoteList's real import listener and repeat the reads.
  const treeNotified = reason !== "poll";
  if (treeNotified) emitKnowledgeTreeRefresh(reason);
  window.dispatchEvent(new CustomEvent(WORKSPACE_REFRESH_APPLIED_EVENT, {
    detail: { reason, treeNotified, at: Date.now() },
  }));
}

function setButtonsBusy(busy: boolean): void {
  document.querySelectorAll<HTMLButtonElement>(`button[${BUTTON_ATTRIBUTE}]`).forEach((button) => {
    button.disabled = busy;
    button.setAttribute("aria-busy", busy ? "true" : "false");
    button.classList.toggle("opacity-60", busy);
    button.classList.toggle("cursor-wait", busy);
    button.querySelector("svg")?.classList.toggle("animate-spin", busy);
  });
}

async function showToast(kind: "success" | "error", message: string): Promise<void> {
  try {
    const { toast } = await import("@/lib/toast");
    if (kind === "success") toast.success(message);
    else toast.error(message);
  } catch {
    // Toast is a progressive enhancement. Refresh must still complete if the
    // notification chunk cannot be loaded.
  }
}

export async function refreshWorkspaceCollections(
  reason: RefreshReason = "manual",
  options: { notify?: boolean; force?: boolean; retryNow?: boolean } = {},
): Promise<RefreshResult | null> {
  if (!isMainAppRoute() || !isAuthenticated()) return null;
  if (refreshPromise) return refreshPromise;

  const automatic = reason !== "manual";
  const now = Date.now();
  if (automatic && !options.force && now - lastAutomaticRefreshAt < AUTO_REFRESH_COOLDOWN_MS) {
    return null;
  }
  if (automatic) lastAutomaticRefreshAt = now;

  const copy = resolveCopy();
  const showBusy = reason === "manual";
  if (showBusy) setButtonsBusy(true);
  activeRefreshReason = reason;
  refreshPromise = syncNow({ retryNow: options.retryNow ?? !automatic })
    .then(async (result) => {
      // syncNow normally dispatches SYNC_SNAPSHOT_APPLIED_EVENT. Keep this direct
      // fallback for older builds and partial hot-reload sessions where the event
      // listener may not have been installed when the snapshot completed.
      if (result.ok && Date.now() - lastSnapshotAnnouncementAt > 500) {
        emitCollectionRefresh(reason);
      }
      if (options.notify) {
        await showToast(result.ok ? "success" : "error", result.ok ? copy.success : (result.error || copy.failed));
      }
      return result;
    })
    .catch(async (error) => {
      if (options.notify) {
        await showToast("error", error instanceof Error ? error.message : copy.failed);
      }
      throw error;
    })
    .finally(() => {
      refreshPromise = null;
      activeRefreshReason = null;
      if (showBusy) setButtonsBusy(false);
    });

  return refreshPromise;
}

function scheduleAutomaticRefresh(
  reason: Exclude<RefreshReason, "manual" | "sync-snapshot">,
  delay = 180,
  retryNow = false,
): void {
  if (!isMainAppRoute() || !isAuthenticated()) return;
  if (isAndroidNativeRuntime() || document.visibilityState === "hidden") return;
  // 回到页面时可见、聚焦和桌面轮询会接连到来，后一个只顶替计时，不能把前一个要求的立即重试也顶掉。
  if (retryNow) retryNowRequested = true;
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    const retryNow = retryNowRequested;
    retryNowRequested = false;
    const refresh = () => refreshWorkspaceCollections(reason, { retryNow, force: retryNow });
    // 休眠前没跑完的那次不带立即重试，等它结束后再跑一次，不能沿用它的结果。
    const unfinished = retryNow ? refreshPromise : null;
    void (unfinished ? unfinished.then(refresh, refresh) : refresh()).catch((error) => {
      console.warn(`[workspaceRefreshBridge] ${reason} refresh failed:`, error);
    });
  }, delay);
}

function createRefreshButton(): HTMLButtonElement {
  const button = document.createElement("button");
  const copy = resolveCopy();
  button.type = "button";
  button.setAttribute(BUTTON_ATTRIBUTE, "true");
  button.setAttribute("aria-label", copy.title);
  button.title = copy.title;
  button.className = "p-1.5 rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary transition-colors disabled:pointer-events-none";
  button.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
      stroke-linejoin="round" class="lucide lucide-refresh-cw transition-transform" aria-hidden="true">
      <path d="M21 12a9 9 0 0 1-15.17 6.36L3 21" />
      <path d="M3 21v-6h6" />
      <path d="M3 12a9 9 0 0 1 15.17-6.36L21 3" />
      <path d="M21 3v6h-6" />
    </svg>`;
  button.addEventListener("click", () => {
    void refreshWorkspaceCollections("manual", { notify: true, force: true }).catch((error) => {
      console.warn("[workspaceRefreshBridge] manual refresh failed:", error);
    });
  });
  return button;
}

function mountDesktopRefreshButton(): void {
  // Sidebar's notebook sort action is the stable desktop anchor. Keep refresh
  // with the notebook controls instead of the global panel-collapse control.
  document.querySelectorAll<HTMLButtonElement>("button[data-nowen-notebook-sort]").forEach((sortButton) => {
    const toolbar = sortButton.parentElement;
    if (!toolbar) return;
    if (toolbar.querySelector(`button[${BUTTON_ATTRIBUTE}]`)) return;
    toolbar.insertBefore(createRefreshButton(), sortButton);
  });
}

export function installWorkspaceRefreshBridge(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const bridgeWindow = window as BridgeWindow;
  if (bridgeWindow[INSTALL_KEY]) return;

  const scheduleMount = () => {
    if (mutationFrame) return;
    mutationFrame = window.requestAnimationFrame(() => {
      mutationFrame = 0;
      mountDesktopRefreshButton();
    });
  };

  const onSnapshotApplied = () => {
    lastSnapshotAnnouncementAt = Date.now();
    emitCollectionRefresh(activeRefreshReason || "sync-snapshot");
  };
  const onNotesImported = (payload: unknown) => {
    const detail = typeof payload === "object" && payload !== null
      ? payload as { reason?: unknown }
      : null;
    const reason = detail && "reason" in detail
      ? String(detail.reason || "notes-imported")
      : "notes-imported";
    emitKnowledgeTreeRefresh(reason);
  };
  const onBlur = () => {
    backgroundedAt = Date.now();
  };
  const onFocus = () => {
    if (backgroundedAt && Date.now() - backgroundedAt >= BACKGROUND_REFRESH_MIN_MS) {
      scheduleAutomaticRefresh("window-focus");
    }
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      backgroundedAt = Date.now();
      return;
    }
    const hiddenMs = backgroundedAt ? Date.now() - backgroundedAt : 0;
    if (hiddenMs >= BACKGROUND_REFRESH_MIN_MS) {
      scheduleAutomaticRefresh("visibility", 180, hiddenMs >= SLEEP_WAKE_RETRY_NOW_MIN_MS);
    }
  };
  // useNetworkStatus owns online recovery after confirming reachability.
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) scheduleAutomaticRefresh("pageshow", 60, true);
  };

  mountDesktopRefreshButton();
  const observer = new MutationObserver(scheduleMount);
  observer.observe(document.body, { childList: true, subtree: true });
  const unsubscribeNotesImported = realtime.on("notes:imported", onNotesImported);
  const unsubscribePermissionChange = realtime.on("workspace:permissions-changed", (payload: { workspaceId?: string }) => {
    if (!payload?.workspaceId) return;
    // Native and Desktop refresh from the permission-fingerprint replan, not stale local rows.
    if (isAndroidNativeRuntime() || isDesktopClient()) return;
    if (payload.workspaceId === getCurrentWorkspace()) emitCollectionRefresh("permissions-changed");
    else emitKnowledgeTreeRefresh("permissions-changed"); // shared-with-me may contain another workspace

  });

  // Electron/desktop keeps polling only while visible. This covers MCP/CLI writes
  // from older servers that do not yet broadcast note creation events, while the
  // focus/visibility hooks provide an immediate catch-up after background use.
  if (isDesktopClient()) {
    pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") scheduleAutomaticRefresh("poll", 0);
    }, DESKTOP_POLL_INTERVAL_MS);
  }

  window.addEventListener(SYNC_SNAPSHOT_APPLIED_EVENT, onSnapshotApplied);
  window.addEventListener("blur", onBlur);
  window.addEventListener("focus", onFocus);
  window.addEventListener("pageshow", onPageShow);
  document.addEventListener("visibilitychange", onVisibilityChange);

  bridgeWindow[INSTALL_KEY] = () => {
    observer.disconnect();
    unsubscribeNotesImported();
    unsubscribePermissionChange();
    if (mutationFrame) window.cancelAnimationFrame(mutationFrame);
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    if (pollTimer !== null) window.clearInterval(pollTimer);
    window.removeEventListener(SYNC_SNAPSHOT_APPLIED_EVENT, onSnapshotApplied);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("pageshow", onPageShow);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    document.querySelectorAll(`button[${BUTTON_ATTRIBUTE}]`).forEach((button) => button.remove());
    delete bridgeWindow[INSTALL_KEY];
  };
}

installWorkspaceRefreshBridge();
