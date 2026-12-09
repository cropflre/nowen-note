import React, { useCallback, useEffect, useRef, useState } from "react";
import "./NavRail.css";
import { motion } from "framer-motion";
import type { TFunction } from "i18next";
import {
  BrainCircuit,
  Archive,
  CircleDot,
  Bell,
  Cloud,
  CloudOff,
  FolderOpen,
  Files,
  ListTodo,
  Link2,
  LogIn,
  LogOut,
  NotebookPen,
  PanelLeft,
  PanelLeftClose,
  Settings,
  Sparkles,
  Star,
  Trash2,
  UsersRound,
  Wallet,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { PluginAppNavigation } from "./PluginApps";
import { PluginNavRailItems } from "./PluginSlotRenderer";
import { useApp, useAppActions } from "@/store/AppContext";
import { api, broadcastLogout, clearServerUrl, getCurrentWorkspace, getServerUrl } from "@/lib/api";
import { ViewMode, WorkspaceFeatures } from "@/types";
import { cn } from "@/lib/utils";
import { MOTION_SPRING } from "@/lib/motion";
import { openAICollaboration } from "@/lib/aiCollaboration";
import { openAIMemory } from "@/lib/aiMemory";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import { useSiteSettings } from "@/hooks/useSiteSettings";
import { openWorkspaceIssue, OPEN_NOTIFICATIONS_EVENT, parseIssueAppPath } from "@/lib/workspaceIssueNavigation";
import { resolveCurrentAppPathname } from "@/lib/appPathNavigation";
import { pushAppPathState } from "@/lib/appPathNavigation";
import { getCurrentMindMapAppRoute, pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import { useRailMode } from "@/hooks/useRailMode";
import { KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT, type KnowledgeTreeClearSearchDetail } from "@/lib/knowledgeTreeCreateVisibility";
import { useSidebarTextStyle } from "@/hooks/useSidebarTextStyle";
import { useMobileRailHidden } from "@/hooks/useMobileRailHidden";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import {
  NAVIGATION_MODULE_IDS,
  isNavigationModuleVisible,
  normalizeNavigationModuleOrder,
  type NavigationModuleId,
} from "@/lib/navigationVisibility";
import {
  clearDesktopLocalAuth,
  getAppInfo,
  getDiagnosticsInfo,
  isDesktop as isDesktopApp,
  switchDesktopToFull,
  type AppInfo,
} from "@/lib/desktopBridge";
import { clearDesktopDirectRemote } from "@/lib/desktopLocalSession";
import { clearLocalIdMap, clearQueue, getQueueLength } from "@/lib/offlineQueue";
import { AccountLoginHistoryDialog } from "@/components/AccountLoginHistory";
import { choose, confirm } from "@/components/ui/confirm";
import { isAccountLoginHistorySupported } from "@/lib/accountLoginHistory";
import {
  enterMobileLocalMode,
  hasSavedMobileAccountSession,
  isAndroidNativeRuntime,
  isMobileLocalMode,
  requestMobileAccountLogin,
  resumeMobileAccountMode,
} from "@/lib/mobileLocalMode";
import { connectSyncServer, disableSync, fetchSyncDiagnostics, fetchSyncSettings } from "@/lib/syncLocalApi";
import { toast } from "@/lib/toast";

type NavGroup = "workspace" | "modules" | "tools";

interface NavConfigItem {
  icon: React.ReactNode;
  labelKey: string;
  mode: ViewMode;
  feature?: keyof WorkspaceFeatures;
  group: NavGroup;
}

const RAIL_ICON_SIZE = 18;
const NON_NOTE_WORKSPACE_VIEWS = new Set<ViewMode>([
  "trash",
  "tasks",
  "mindmaps",
  "ai-chat",
  "diary",
  "files",
  "shares",
  "issues",
  "finance",
]);

// Keep the return to all notes fixed and available independently of optional modules.
const ALL_NOTES_ITEM: NavConfigItem = {
  icon: <Files size={RAIL_ICON_SIZE} />, labelKey: "sidebar.allNotes", mode: "all", group: "workspace",
};

// 财务是纯个人数据（不随工作区切换），连接服务器时始终可用。
const FINANCE_ITEM: NavConfigItem = {
  icon: <Wallet size={RAIL_ICON_SIZE} />, labelKey: "sidebar.finance", mode: "finance", group: "modules",
};

const NAV_CONFIG: NavConfigItem[] = [
  { icon: <Star size={RAIL_ICON_SIZE} />, labelKey: "sidebar.favorites", mode: "favorites", feature: "favorites", group: "workspace" },
  { icon: <FolderOpen size={RAIL_ICON_SIZE} />, labelKey: "sidebar.fileManager", mode: "files", feature: "files", group: "workspace" },
  { icon: <Trash2 size={RAIL_ICON_SIZE} />, labelKey: "sidebar.trash", mode: "trash", group: "workspace" },
  { icon: <NotebookPen size={RAIL_ICON_SIZE} />, labelKey: "sidebar.diary", mode: "diary", feature: "diaries", group: "modules" },
  { icon: <ListTodo size={RAIL_ICON_SIZE} />, labelKey: "sidebar.tasks", mode: "tasks", feature: "tasks", group: "modules" },
  { icon: <BrainCircuit size={RAIL_ICON_SIZE} />, labelKey: "sidebar.mindMaps", mode: "mindmaps", feature: "mindmaps", group: "modules" },
  { icon: <Sparkles size={RAIL_ICON_SIZE} />, labelKey: "sidebar.aiChat", mode: "ai-chat", group: "tools" },
  { icon: <Link2 size={RAIL_ICON_SIZE} />, labelKey: "sidebar.shareManagement", mode: "shares", group: "tools" },
];

/**
 * 安卓/鸿蒙的「切回本地」：优先在当前账号库里暂停同步，已同步的笔记照常离线可用；
 * 切到独立的「仅此设备」空间要再确认一次。两种做法都不改动账号库、Outbox 和登录会话
 * （DCC-006 / DCC-009）。
 */
async function chooseMobileOfflineMode(t: TFunction): Promise<void> {
  const [settings, diagnostics] = await Promise.all([
    fetchSyncSettings().catch(() => null),
    fetchSyncDiagnostics().catch(() => null),
  ]);
  const paused = settings?.mode === "device-only";
  const pending = diagnostics?.pendingMutations ?? 0;
  const pendingNotice = pending > 0 ? t("mobileSync.offline.pendingNotice", { count: pending }) : "";
  const paragraphs = (...items: string[]) => items.filter(Boolean).join("\n\n");

  const choice = await choose({
    title: paused ? t("mobileSync.offline.pausedTitle") : t("mobileSync.offline.chooseTitle"),
    description: paragraphs(paused ? t("mobileSync.offline.pausedBody") : t("mobileSync.offline.chooseBody"), pendingNotice),
    cancelText: t("common.cancel"),
    choices: [
      paused
        ? { value: "resume", label: t("mobileSync.offline.resumeSync") }
        : { value: "pause", label: t("mobileSync.offline.pauseSync") },
      { value: "local-space", label: t("mobileSync.offline.switchToLocalSpace"), variant: "outline" },
    ],
  });

  if (choice === "local-space") {
    const confirmed = await confirm({
      title: t("mobileSync.offline.confirmLocalSpaceTitle"),
      description: paragraphs(
        t("mobileSync.offline.confirmLocalSpaceBody"),
        pendingNotice,
        t("mobileSync.offline.localSpaceImportNotice"),
      ),
      confirmText: t("mobileSync.offline.confirmLocalSpace"),
      cancelText: t("common.cancel"),
    });
    if (!confirmed) return;
    enterMobileLocalMode();
    window.location.reload();
    return;
  }

  try {
    if (choice === "pause") {
      await disableSync();
      toast.success(t("mobileSync.offline.paused"), 6000);
    } else if (choice === "resume") {
      if (!settings?.authorized) {
        requestMobileAccountLogin();
        window.location.reload();
        return;
      }
      await connectSyncServer({ serverUrl: settings.profiles[0]?.serverUrl || getServerUrl() });
      toast.success(t("mobileSync.offline.resumed"));
    }
  } catch {
    toast.error(t("mobileSync.settingsChangeFailed"));
  }
}

export default function NavRail({ variant = "desktop", notificationCount = 0 }: { variant?: "desktop" | "mobile"; notificationCount?: number } = {}) {
  const { t } = useTranslation();
  const { state } = useApp();
  const actions = useAppActions();
  const { prefs: userPrefs } = useUserPreferences();
  // 服务端开启 AI 对话归档时才显示入口（默认开启，管理员可在「设置 → AI 助手」中关闭）。
  const { siteConfig } = useSiteSettings();
  const aiAvailable = useAIConnectionAvailable();
  const [railMode] = useRailMode();
  const [sidebarTextStyle] = useSidebarTextStyle();
  const classicText = sidebarTextStyle === "classic";
  const [, setMobileRailHidden] = useMobileRailHidden();
  const effectiveMode = variant === "mobile" ? "label" : railMode;
  const showLabel = effectiveMode === "label";
  const isMobile = variant === "mobile";
  const localDeviceMode = isMobileLocalMode();
  const savedAccountSession = localDeviceMode && hasSavedMobileAccountSession();
  const offlineChoiceOpenRef = useRef(false);
  const noteWorkspaceActive = !NON_NOTE_WORKSPACE_VIEWS.has(state.viewMode);

  const [workspaceId, setWorkspaceId] = useState(getCurrentWorkspace);
  const [features, setFeatures] = useState<WorkspaceFeatures | null>(null);
  const [loginHistoryOpen, setLoginHistoryOpen] = useState(false);
  const [desktopInfo, setDesktopInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    const load = () => {
      const ws = getCurrentWorkspace();
      setWorkspaceId(ws);
      if (!ws || ws === "personal") {
        setFeatures(null);
        return;
      }
      api.getWorkspaceFeatures(ws).then(setFeatures).catch(() => setFeatures(null));
    };
    load();
    window.addEventListener("nowen:workspace-changed", load);
    window.addEventListener("nowen:workspace-features-changed", load);
    return () => {
      window.removeEventListener("nowen:workspace-changed", load);
      window.removeEventListener("nowen:workspace-features-changed", load);
    };
  }, []);

  useEffect(() => {
    if (!isDesktopApp()) return;
    let cancelled = false;
    getAppInfo()
      .then((info) => {
        if (!cancelled) setDesktopInfo(info ?? null);
      })
      .catch(() => {
        if (!cancelled) setDesktopInfo(null);
      });
    getDiagnosticsInfo()
      .then((diag) => {
        if (!cancelled && diag) setDesktopInfo((previous) => (previous ? { ...previous, ...diag } : previous));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const normalizeUrl = (url: string) => url.replace(/\/+$/, "").toLowerCase();
  const isLoopbackUrl = (url: string) => {
    try {
      const parsed = new URL(url);
      return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
    } catch {
      return false;
    }
  };

  const serverUrl = getServerUrl();
  const currentOrigin = typeof window !== "undefined" && window.location.origin.startsWith("http") ? window.location.origin : "";
  const usingDesktopLiteMode = desktopInfo?.mode === "lite" && desktopInfo.runtime !== "local";
  const desktopLocalUrl = desktopInfo?.localServerUrl || (desktopInfo?.backendPort ? `http://127.0.0.1:${desktopInfo.backendPort}` : "");
  const usingCurrentLocalBackend = !!serverUrl && !!desktopLocalUrl && normalizeUrl(serverUrl) === normalizeUrl(desktopLocalUrl);
  const usingRemoteServer =
    !!serverUrl
    && !usingCurrentLocalBackend
    && (usingDesktopLiteMode || !isLoopbackUrl(serverUrl) || (!!currentOrigin && normalizeUrl(serverUrl) !== normalizeUrl(currentOrigin)));
  const canSwitchBackToLocal = isDesktopApp() && (usingRemoteServer || usingDesktopLiteMode);

  const availableItems = features ? NAV_CONFIG.filter((item) => !item.feature || features[item.feature] !== false) : NAV_CONFIG;
  const capabilityItems = localDeviceMode ? NAV_CONFIG : availableItems;
  const configurableItemById = new Map<NavigationModuleId, NavConfigItem>();
  configurableItemById.set("all", ALL_NOTES_ITEM);
  if (!localDeviceMode) configurableItemById.set("finance", FINANCE_ITEM);
  for (const item of capabilityItems) {
    if (item.mode === "ai-chat" && !aiAvailable) continue;
    if (NAVIGATION_MODULE_IDS.includes(item.mode as NavigationModuleId)) {
      configurableItemById.set(item.mode as NavigationModuleId, item);
    }
  }
  const orderedNavigationModuleIds = normalizeNavigationModuleOrder(userPrefs.navigationModuleOrder)
    .filter((id) => isNavigationModuleVisible(id, userPrefs.hiddenNavigationModules));

  const handleClick = useCallback((mode: ViewMode) => {
    if (localDeviceMode && (mode === "ai-chat" || mode === "shares")) {
      requestMobileAccountLogin();
      window.location.reload();
      return;
    }

    if (mode === "issues") {
      openWorkspaceIssue(null);
    } else if (parseIssueAppPath(resolveCurrentAppPathname()).matched) {
      pushAppPathState("/");
    }

    if (mode === "mindmaps") {
      // 点击模块入口回到 /mindmaps 列表；具体导图选择后再进入 /mindmaps/:id。
      pushMindMapAppPath(null);
    } else if (getCurrentMindMapAppRoute().matched) {
      // 用户主动离开脑图模块时保留一条可 Back 返回的历史记录。
      pushAppPathState("/");
    }

    actions.setViewMode(mode);
    actions.setSelectedNotebook(null);
    if (mode === "all") {
      actions.clearSelectedTags();
      actions.setSearchQuery("");
      window.dispatchEvent(new CustomEvent<KnowledgeTreeClearSearchDetail>(KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT, { detail: { clearOnly: true } }));
      actions.setMobileView("list");
      actions.setEditorFullscreen(false);
    }
    if (isMobile) actions.setMobileSidebar(false);
  }, [actions, isMobile, localDeviceMode]);

  const handleSwitchToLocal = useCallback(async () => {
    if (isAndroidNativeRuntime()) {
      if (offlineChoiceOpenRef.current) return;
      offlineChoiceOpenRef.current = true;
      try {
        await chooseMobileOfflineMode(t);
      } finally {
        offlineChoiceOpenRef.current = false;
      }
      return;
    }
    if (!canSwitchBackToLocal) return;

    const queuedCount = getQueueLength();
    if (queuedCount > 0) {
      const confirmed = window.confirm(
        t(
          "sidebar.switchToLocalConfirmWithQueue",
          "切回本地离线模式？当前云端账号还有未同步操作，切换后这些待同步操作会被丢弃，云端数据不会被删除。",
        ),
      );
      if (!confirmed) return;
    }

    const result = await switchDesktopToFull();
    if (result?.ok !== false) return;

      clearQueue();
      clearLocalIdMap();
      await broadcastLogout("switch_to_local");
      try {
        clearServerUrl();
        clearDesktopDirectRemote();
        localStorage.removeItem("nowen-prefer-cloud");
      localStorage.removeItem("nowen-offline-queue");
      localStorage.removeItem("nowen-offline-id-map");
    } catch {
      // ignore storage failures
    }
    window.location.reload();
  }, [canSwitchBackToLocal, t]);

  const handleLogout = useCallback(async () => {
    if (isAndroidNativeRuntime()) requestMobileAccountLogin();
    if (isDesktopApp()) {
      clearDesktopDirectRemote();
      try {
        localStorage.setItem("nowen-prefer-cloud", "1");
      } catch {
        // ignore storage failures
      }
      if (!canSwitchBackToLocal) {
        await clearDesktopLocalAuth().catch(() => ({ ok: false }));
        await broadcastLogout("desktop_logout_session");
      } else {
        await broadcastLogout("user_logout");
      }
    } else {
      await broadcastLogout("user_logout");
    }
    window.location.reload();
  }, [canSwitchBackToLocal]);

  const handleAccountLogin = useCallback(() => {
    requestMobileAccountLogin();
    window.location.reload();
  }, []);

  const handleResumeAccount = useCallback(() => {
    if (!resumeMobileAccountMode()) requestMobileAccountLogin();
    window.location.reload();
  }, []);

  // 本机保留着账号会话时，「登录」只用于换成其他账号；回到原账号走单独的按钮。
  const accountLoginLabel = savedAccountSession ? t("sidebar.loginOtherAccount") : t("sidebar.loginAndSync");
  const accountLoginShortLabel = savedAccountSession ? t("sidebar.loginOtherAccountShort") : t("sidebar.loginAndSync");

  const railWidthClass = showLabel ? "w-16" : "w-12";
  // nowen-press：颜色过渡 + 按下轻微缩放（motion.css，减少动态效果时不缩放）。
  const itemBaseClass = showLabel
    ? "relative w-14 py-1.5 rounded-lg flex flex-col items-center justify-center gap-0.5 nowen-press"
    : "relative w-10 h-10 rounded-lg flex items-center justify-center nowen-press";

  const renderItem = (item: NavConfigItem) => {
    const active = state.viewMode === item.mode && (item.mode !== "all" || (
      state.selectedNotebookId === null && state.selectedTagIds.length === 0 && !state.searchQuery.trim()
    ));
    const label = item.mode === "diary"
      ? t("sidebar.dailyRecords", { defaultValue: "每日记录" })
      : t(item.labelKey);
    return (
      <button
        key={item.mode}
        data-mobile-drawer-rail-item=""
        onClick={() => handleClick(item.mode)}
        title={showLabel ? undefined : label}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        className={cn(
          itemBaseClass,
          active ? "bg-accent-primary/12 text-accent-primary" : `${classicText ? "text-tx-tertiary" : "text-tx-secondary"} hover:bg-app-hover hover:text-tx-primary`,
          item.mode === "trash" && !active && "opacity-70 hover:opacity-100",
        )}
      >
        {/* 选中指示条在模块间滑动；桌面与移动抽屉各用独立 layoutId，互不干扰。 */}
        {active && (
          <motion.span
            layoutId={`nav-rail-active-${variant}`}
            transition={MOTION_SPRING.snappy}
            className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-accent-primary"
            aria-hidden
          />
        )}
        {item.icon}
        {showLabel && <span className={cn("mt-0.5 max-w-full truncate px-1", classicText ? "text-[10px] leading-none" : isMobile ? "text-[10px] leading-tight" : "text-[11px] font-medium leading-tight")}>{label}</span>}
      </button>
    );
  };

  const renderNotificationItem = () => {
    if (localDeviceMode) return null;
    const label = t("sidebar.notifications");
    return (
      <button
        key="notifications"
        data-mobile-drawer-rail-item=""
        onClick={() => {
          actions.setMobileSidebar(false);
          window.dispatchEvent(new Event(OPEN_NOTIFICATIONS_EVENT));
        }}
        aria-label={label}
        title={showLabel ? undefined : label}
        className={cn(itemBaseClass, "relative text-tx-tertiary hover:bg-app-hover hover:text-tx-primary")}
      >
        <Bell size={RAIL_ICON_SIZE} />
        {notificationCount > 0 && (
          <span className="absolute right-0 top-0 rounded-full bg-accent-primary px-1 text-[9px] text-white">
            {notificationCount > 99 ? "99+" : notificationCount}
          </span>
        )}
        {showLabel && <span className="mt-0.5 max-w-full truncate px-1 text-[10px]">{label}</span>}
      </button>
    );
  };

  return (
    <div
      data-mobile-drawer-rail={isMobile ? "" : undefined}
      className={cn(
        isMobile ? "flex md:hidden h-full" : "hidden md:flex h-full",
        "nav-rail vibrancy-sidebar bg-app-sidebar border-r border-app-border flex-col items-center shrink-0 transition-[width] duration-150",
        railWidthClass,
      )}
      style={{ paddingTop: `calc(var(--safe-area-top) + ${isMobile ? 8 : 4}px)`, paddingBottom: "8px" }}
    >
      {isMobile ? (
        <button
          type="button"
          data-mobile-rail-hide=""
          data-mobile-drawer-close=""
          onClick={() => setMobileRailHidden(true)}
          title={t("sidebar.hideMobileRail")}
          aria-label={t("sidebar.hideMobileRail")}
          className="h-11 w-10 shrink-0 rounded-lg flex items-center justify-center text-tx-tertiary hover:bg-app-hover hover:text-tx-primary transition-colors"
        >
          <PanelLeftClose size={16} />
        </button>
      ) : noteWorkspaceActive ? (
        <div
          data-note-workspace-layout-anchor=""
          className="h-10 w-10 shrink-0"
        />
      ) : (
        <button
          data-mobile-drawer-rail-item=""
          onClick={actions.toggleSidebar}
          title={t(state.sidebarCollapsed ? "common.expand" : "common.collapse")}
          aria-label={t(state.sidebarCollapsed ? "common.expand" : "common.collapse")}
          className="w-10 h-10 rounded-lg flex items-center justify-center text-tx-tertiary hover:bg-app-hover hover:text-tx-primary transition-colors"
        >
          {state.sidebarCollapsed ? <PanelLeft size={16} /> : <PanelLeftClose size={16} />}
        </button>
      )}

      <div className={cn("my-2 border-t border-app-border/60", showLabel ? "w-8" : "w-6")} aria-hidden />

      <div className="nav-rail-scroll flex min-h-0 flex-1 w-full flex-col items-center">
        <div data-nav-rail-navigation="" className="flex-1 min-h-0 w-full overflow-y-auto no-scrollbar flex flex-col items-center gap-1 px-1">
          {orderedNavigationModuleIds.map((id) => {
            if (id === "issues") {
              if (localDeviceMode || workspaceId === "personal") return null;
              return (
                <button key="issues" data-mobile-drawer-rail-item="" onClick={() => handleClick("issues")} aria-label={t("sidebar.issues")} title={t("sidebar.issues")} className={cn(itemBaseClass, state.viewMode === "issues" ? "text-accent-primary bg-app-hover" : "text-tx-tertiary hover:bg-app-hover")}>
                  <CircleDot size={RAIL_ICON_SIZE} />
                  {showLabel && <span className="mt-0.5 text-[10px]">{t("sidebar.issues")}</span>}
                </button>
              );
            }
            if (id === "ai-collaboration") {
              if (!aiAvailable) return null;
              return (
                <button key="ai-collaboration" data-mobile-drawer-rail-item="" onClick={() => { if (isMobile) actions.setMobileSidebar(false); openAICollaboration(); }} aria-label={t("aiCollaboration.entry")} title={t("aiCollaboration.entry")} className={cn(itemBaseClass, "text-accent-primary hover:bg-app-hover")}>
                  <Sparkles size={RAIL_ICON_SIZE} />
                  {showLabel && <span className="mt-0.5 max-w-full truncate text-[10px]">{t("aiCollaboration.entry")}</span>}
                </button>
              );
            }
            if (id === "ai-memory") {
              if (!aiAvailable || !siteConfig.aiMemoryEnabled || localDeviceMode) return null;
              return (
                <button key="ai-memory" data-mobile-drawer-rail-item="" onClick={() => { if (isMobile) actions.setMobileSidebar(false); openAIMemory(); }} aria-label={t("aiMemory.navLabel")} title={t("aiMemory.navLabel")} className={cn(itemBaseClass, "text-accent-primary hover:bg-app-hover")}>
                  <Archive size={RAIL_ICON_SIZE} />
                  {showLabel && <span className="mt-0.5 max-w-full truncate text-[10px]">{t("aiMemory.navLabel")}</span>}
                </button>
              );
            }
            if (id === "notifications") return renderNotificationItem();
            if (id === "apps") return <PluginAppNavigation key="apps" showLabel={showLabel} mode="center" />;
            const item = configurableItemById.get(id);
            return item ? renderItem(item) : null;
          })}
          <PluginAppNavigation showLabel={showLabel} mode="pinned" />
          <PluginNavRailItems showLabel={showLabel} onNavigate={() => actions.setMobileSidebar(false)} />
        </div>

        <div className={cn("my-2 border-t border-app-border/60", showLabel ? "w-8" : "w-6")} aria-hidden />

        <button
          data-mobile-drawer-rail-item=""
          onClick={() => window.dispatchEvent(new CustomEvent("nowen:open-settings"))}
          title={showLabel ? undefined : t("sidebar.settings")}
          aria-label={t("sidebar.settings")}
          className={cn(itemBaseClass, "text-tx-tertiary hover:bg-app-hover hover:text-tx-primary")}
        >
          <Settings size={16} />
          {showLabel && <span className={cn("mt-0.5 max-w-full truncate px-1", classicText ? "text-[10px] leading-none" : isMobile ? "text-[10px] leading-tight" : "text-[11px] font-medium leading-tight")}>{t("sidebar.settings")}</span>}
        </button>

        {!localDeviceMode && isAccountLoginHistorySupported() && (
          <button
            data-mobile-drawer-rail-item=""
            onClick={() => setLoginHistoryOpen(true)}
            title={showLabel ? undefined : t("auth.loginHistory.title")}
            aria-label={t("auth.loginHistory.title")}
            className={cn(itemBaseClass, "text-tx-tertiary hover:bg-app-hover hover:text-accent-primary")}
          >
            <UsersRound size={16} />
            {showLabel && <span className="text-[10px] leading-none mt-0.5 max-w-full truncate px-1">{t("auth.loginHistory.shortTitle")}</span>}
          </button>
        )}

        {(canSwitchBackToLocal || (isAndroidNativeRuntime() && !localDeviceMode)) && (
          <button
            data-mobile-drawer-rail-item=""
            onClick={handleSwitchToLocal}
            title={showLabel ? undefined : t("sidebar.switchToLocal", "切回本地离线模式")}
            aria-label={t("sidebar.switchToLocal", "切回本地离线模式")}
            className={cn(itemBaseClass, "text-tx-tertiary hover:bg-app-hover hover:text-accent-primary")}
          >
            <CloudOff size={16} />
            {showLabel && <span className="text-[10px] leading-none mt-0.5 max-w-full truncate px-1">{t("sidebar.switchToLocalShort", "本地")}</span>}
          </button>
        )}

        {savedAccountSession && (
          <button
            data-mobile-drawer-rail-item=""
            onClick={handleResumeAccount}
            title={showLabel ? undefined : t("sidebar.resumeAccount")}
            aria-label={t("sidebar.resumeAccount")}
            className={cn(itemBaseClass, "text-tx-tertiary hover:bg-app-hover hover:text-accent-primary")}
          >
            <Cloud size={16} />
            {showLabel && <span className="text-[10px] leading-none mt-0.5 max-w-full truncate px-1">{t("sidebar.resumeAccountShort")}</span>}
          </button>
        )}

        {localDeviceMode ? (
          <button
            data-mobile-drawer-rail-item=""
            onClick={handleAccountLogin}
            title={showLabel ? undefined : accountLoginLabel}
            aria-label={accountLoginLabel}
            className={cn(itemBaseClass, "text-tx-tertiary hover:bg-app-hover hover:text-accent-primary")}
          >
            <LogIn size={16} />
            {showLabel && <span className="text-[10px] leading-none mt-0.5 max-w-full truncate px-1">{accountLoginShortLabel}</span>}
          </button>
        ) : (
          <button
            data-mobile-drawer-rail-item=""
            onClick={handleLogout}
            title={showLabel ? undefined : t("sidebar.logout")}
            aria-label={t("sidebar.logout")}
            className={cn(itemBaseClass, "text-tx-tertiary hover:text-accent-danger hover:bg-accent-danger/10")}
          >
            <LogOut size={16} />
            {showLabel && <span className="text-[10px] leading-none mt-0.5 max-w-full truncate px-1">{t("sidebar.logout")}</span>}
          </button>
        )}
      </div>

      <AccountLoginHistoryDialog open={loginHistoryOpen} onClose={() => setLoginHistoryOpen(false)} />
    </div>
  );
}
