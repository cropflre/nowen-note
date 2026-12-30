import { useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import * as apiModule from "@/lib/api";
import type { LibraryCatalog, NowenDesktopAPI } from "@/lib/desktopBridge";
import { DESKTOP_SYNC_CHANGED_EVENT } from "@/lib/desktopSyncEvents";
import { fetchSyncSettings, type SyncSettingsResponse } from "@/lib/syncLocalApi";

export type DesktopAccountDisplayKind =
  | "local-only"
  | "local-sync"
  | "local-offline"
  | "local-auth-expired"
  | "local-sync-error"
  | "online-direct";

export interface DesktopActiveLibrary {
  id: string;
  username: string;
  serverUrl: string;
}

export interface DesktopAccountDisplayInput {
  isDesktop: boolean;
  serverUrl: string;
  username?: string | null;
  online?: boolean;
  syncSettings?: Pick<
    SyncSettingsResponse,
    "mode" | "activeProfile" | "authorized" | "authorizationState" | "engineRunning" | "engineState" | "lastError"
  > | null;
  syncedAccountUsername?: string | null;
  activeLibrary?: DesktopActiveLibrary | null;
}

export interface DesktopAccountDisplayModel {
  kind: DesktopAccountDisplayKind;
  /** 面向用户的远端/在线账号标识（如 @zhangsan），不露出底层 desktop。 */
  accountHandle: string | null;
  /** 完整面向用户的身份状态文案（如「本地模式」「@zhangsan · 本地同步」）。 */
  label: string;
  /** 纯状态短标签（如「本地模式」「本地同步」「离线使用」「在线模式」）。 */
  statusLabel: string;
  /** 关联的远端服务器短地址（host/path），纯本地模式为 null。 */
  serverLabel: string | null;
  /** 是否处于独立本地库。 */
  isIndependentLibrary: boolean;
  /** 独立本地库标签（如「@zhangsan · 独立本地库」），默认库为 null。 */
  libraryLabel: string | null;
  /** 是否为底层托管的本机 desktop 账号。 */
  isManagedDesktop: boolean;
}

export function isLoopbackServerUrl(serverUrl: string): boolean {
  if (!serverUrl) return false;
  try {
    const url = new URL(serverUrl);
    return url.hostname === "127.0.0.1"
      || url.hostname === "localhost"
      || url.hostname === "::1"
      || url.hostname === "[::1]";
  } catch {
    return false;
  }
}

export function formatServerHostLabel(serverUrl: string): string {
  try {
    const url = new URL(serverUrl);
    return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return serverUrl;
  }
}

function normalizeHandle(raw: string | null | undefined): string | null {
  const trimmed = (raw || "").trim().replace(/^@+/, "");
  if (!trimmed) return null;
  return `@${trimmed}`;
}

export function extractDesktopSyncedHandle(
  syncSettings?: DesktopAccountDisplayInput["syncSettings"],
  syncedAccountUsername?: string | null,
  activeLibrary?: DesktopActiveLibrary | null,
): string | null {
  const fromHistory = normalizeHandle(syncedAccountUsername);
  if (fromHistory) return fromHistory;
  const profile = syncSettings?.activeProfile;
  if (profile?.remoteUserId && profile.name?.startsWith("@")) {
    const fromProfile = normalizeHandle(profile.name);
    if (fromProfile) return fromProfile;
  }
  if (activeLibrary && activeLibrary.id !== "default") {
    return normalizeHandle(activeLibrary.username);
  }
  return null;
}

/**
 * 统一派生桌面端面向用户的账户与连接状态展示，避免在界面露出底层 `desktop` 内部账号。
 *
 * 状态诚实约束（DCC-001 / DCC-009）：
 * - 离线/网络不可用时呈现「离线使用」，不误报为正常同步；
 * - 授权失效或缺失时呈现「需重新登录」；
 * - 不可重试或服务端异常时呈现「同步异常」。
 */
export function resolveDesktopAccountDisplay(
  input: DesktopAccountDisplayInput,
  t: TFunction,
): DesktopAccountDisplayModel | null {
  if (!input.isDesktop) return null;

  const isLocalServer = isLoopbackServerUrl(input.serverUrl);
  const isManagedDesktop = isLocalServer && (!input.username || input.username === "desktop");
  const activeLibrary = input.activeLibrary && input.activeLibrary.id !== "default"
    ? input.activeLibrary
    : null;
  const isIndependentLibrary = Boolean(activeLibrary);
  const libraryAccountHandle = activeLibrary ? normalizeHandle(activeLibrary.username) : null;
  const libraryLabel = activeLibrary
    ? (libraryAccountHandle
      ? t("desktopSyncPanel.accountDisplay.withLibrary", { account: libraryAccountHandle })
      : t("desktopSyncPanel.accountDisplay.separateLibrary"))
    : null;

  if (!isLocalServer && /^https?:\/\//i.test(input.serverUrl)) {
    const accountHandle = normalizeHandle(input.username);
    const statusLabel = t("desktopSyncPanel.accountDisplay.onlineDirect");
    const label = accountHandle
      ? t("desktopSyncPanel.accountDisplay.withAccount", { account: accountHandle, status: statusLabel })
      : statusLabel;
    return {
      kind: "online-direct",
      accountHandle,
      label,
      statusLabel,
      serverLabel: formatServerHostLabel(input.serverUrl),
      isIndependentLibrary: false,
      libraryLabel: null,
      isManagedDesktop: false,
    };
  }

  const sync = input.syncSettings;
  const activeProfile = sync?.mode === "server" ? sync.activeProfile : null;
  const accountHandle = isLocalServer && !isManagedDesktop && !activeProfile
    ? normalizeHandle(input.username)
    : extractDesktopSyncedHandle(sync, input.syncedAccountUsername, activeLibrary);
  const remoteServerUrl = activeProfile?.serverUrl || activeLibrary?.serverUrl || "";
  const serverLabel = remoteServerUrl ? formatServerHostLabel(remoteServerUrl) : null;

  if (!activeProfile) {
    const statusLabel = t("desktopSyncPanel.accountDisplay.localOnly");
    const label = accountHandle
      ? t("desktopSyncPanel.accountDisplay.withAccount", { account: accountHandle, status: statusLabel })
      : statusLabel;
    return {
      kind: "local-only",
      accountHandle,
      label,
      statusLabel,
      serverLabel,
      isIndependentLibrary,
      libraryLabel,
      isManagedDesktop,
    };
  }

  const isOnline = input.online !== false;
  const lastError = sync?.lastError ?? null;
  const engineState = sync?.engineState;
  const authExpired = sync?.authorizationState === "expired"
    || sync?.authorizationState === "missing"
    || !sync?.authorized
    || lastError === "AUTH_EXPIRED";
  const offline = !isOnline || engineState === "offline" || lastError === "NETWORK_UNAVAILABLE";
  const hasError = !authExpired && !offline && (engineState === "error" || (Boolean(lastError) && lastError !== "VERSION_CONFLICT"));

  const kind: DesktopAccountDisplayKind = authExpired
    ? "local-auth-expired"
    : offline
      ? "local-offline"
      : hasError
        ? "local-sync-error"
        : "local-sync";

  const statusKey = kind === "local-auth-expired"
    ? "desktopSyncPanel.accountDisplay.authExpired"
    : kind === "local-offline"
      ? "desktopSyncPanel.accountDisplay.localOffline"
      : kind === "local-sync-error"
        ? "desktopSyncPanel.accountDisplay.syncError"
        : "desktopSyncPanel.accountDisplay.localSync";
  const statusLabel = t(statusKey);
  const displayTarget = accountHandle || serverLabel;
  const label = displayTarget
    ? t("desktopSyncPanel.accountDisplay.withAccount", { account: displayTarget, status: statusLabel })
    : statusLabel;

  return {
    kind,
    accountHandle,
    label,
    statusLabel,
    serverLabel,
    isIndependentLibrary,
    libraryLabel,
    isManagedDesktop,
  };
}

function getDesktopBridgeWindow(): NowenDesktopAPI | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { nowenDesktop?: NowenDesktopAPI }).nowenDesktop;
}

function safeIsDesktop(): boolean {
  return Boolean(getDesktopBridgeWindow()?.isDesktop);
}

function safeGetServerUrl(): string {
  try {
    return typeof apiModule.getServerUrl === "function" ? apiModule.getServerUrl() : "";
  } catch {
    try {
      return typeof localStorage !== "undefined" ? localStorage.getItem("nowen-server-url") || "" : "";
    } catch {
      return "";
    }
  }
}

function safeGetAccountLibraries() {
  return getDesktopBridgeWindow()?.accountLibraries ?? null;
}

export function useDesktopAccountDisplay(options: {
  enabled?: boolean;
  username?: string | null;
  syncedAccountUsername?: string | null;
  t: TFunction;
}): DesktopAccountDisplayModel | null {
  const desktop = safeIsDesktop();
  const enabled = options.enabled !== false && desktop;
  const serverUrl = safeGetServerUrl();
  const isLocalServer = isLoopbackServerUrl(serverUrl);
  const [syncSettings, setSyncSettings] = useState<SyncSettingsResponse | null>(null);
  const [catalog, setCatalog] = useState<LibraryCatalog | null>(null);
  const [online, setOnline] = useState<boolean>(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));

  useEffect(() => {
    if (!enabled) return;
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !isLocalServer) {
      setSyncSettings(null);
      setCatalog(null);
      return;
    }
    let requestId = 0;
    const refresh = async () => {
      const current = ++requestId;
      const [settings, libraries] = await Promise.all([
        fetchSyncSettings().catch(() => null),
        safeGetAccountLibraries()?.list().catch(() => null) ?? Promise.resolve(null),
      ]);
      if (current !== requestId) return;
      setSyncSettings(settings);
      setCatalog(libraries);
    };
    void refresh();
    const onSyncChanged = () => { void refresh(); };
    window.addEventListener(DESKTOP_SYNC_CHANGED_EVENT, onSyncChanged);
    return () => {
      requestId += 1;
      window.removeEventListener(DESKTOP_SYNC_CHANGED_EVENT, onSyncChanged);
    };
  }, [enabled, isLocalServer]);

  const activeLibrary = useMemo<DesktopActiveLibrary | null>(() => {
    if (!catalog || catalog.activeId === "default") return null;
    return catalog.libraries.find((item) => item.id === catalog.activeId) ?? null;
  }, [catalog]);

  return useMemo(() => {
    if (!enabled) return null;
    return resolveDesktopAccountDisplay({
      isDesktop: desktop,
      serverUrl,
      username: options.username,
      online,
      syncSettings,
      syncedAccountUsername: options.syncedAccountUsername,
      activeLibrary,
    }, options.t);
  }, [enabled, desktop, serverUrl, options.username, online, syncSettings, options.syncedAccountUsername, activeLibrary, options.t]);
}
