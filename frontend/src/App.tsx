import { ensureTranslationModule } from "@/i18n";
import { ClipperPairDialog } from "@/components/settings/DesktopClipper";
import React, { useState, useEffect, useRef, useCallback } from "react";
import { fetchWebUiEnabled } from "@/lib/webUiAccess";
import WebUiDisabledPage from "@/components/WebUiDisabledPage";
import { motion, AnimatePresence } from "framer-motion";
import { Archive, ChevronLeft, Menu, Sparkles } from "lucide-react";
import useReducedMotion from "@/hooks/useReducedMotion";
import { useViewSwitchFade } from "@/hooks/useViewSwitchFade";
import { MOTION_DURATION, MOTION_EASE, MOTION_SPRING, overlayMotion } from "@/lib/motion";
import { openAICollaboration } from "@/lib/aiCollaboration";
import AICollaborationCenter from "@/components/AICollaborationCenter";
import AIMemoryCenter from "@/components/AIMemoryCenter";
import { openAIMemory } from "@/lib/aiMemory";
import { useAIConnectionAvailable, useAIConnectionStatus } from "@/lib/aiConnection";
import { useWorkspaceFeatures } from "@/hooks/useWorkspaceFeatures";
import LazyWorkspaceFallback from "@/components/LazyWorkspaceFallback";
import { useTranslation } from "react-i18next";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import Sidebar from "@/components/Sidebar";
import NotificationCenterHost from "@/components/issues/NotificationCenterHost";
import CommentManagementCenter from "@/components/CommentManagementCenter";
import { openNoteComment } from "@/lib/noteCommentNavigation";
import { openWorkspaceIssue, parseIssueAppPath } from "@/lib/workspaceIssueNavigation";
import NavRail from "@/components/NavRail";
import type { SettingsModalProps } from "@/components/SettingsModal";
import { useRailMode } from "@/hooks/useRailMode";
import { useMobileRailHidden } from "@/hooks/useMobileRailHidden";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import MobileLiteBottomBar, { type MobileLiteActiveTab } from "@/components/mobileLite/MobileLiteBottomBar";
import MobileLiteDirectorySheet from "@/components/mobileLite/MobileLiteDirectorySheet";
import MobileLiteMoreSheet from "@/components/mobileLite/MobileLiteMoreSheet";
import MobileLiteCreateSheet from "@/components/mobileLite/MobileLiteCreateSheet";
import { useLiteQuickCreate } from "@/components/mobileLite/useLiteQuickCreate";
import {
  isNoteWorkspaceViewMode,
  MOBILE_LITE_CLOSE_SEARCH_EVENT,
  MOBILE_LITE_OPEN_DIRECTORY_EVENT,
  MOBILE_LITE_OPEN_SEARCH_EVENT,
  MOBILE_LITE_SCROLL_LIST_TOP_EVENT,
  MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT,
} from "@/lib/mobileLiteMode";
import NoteList from "@/components/NoteList";
import EditorPane from "@/components/EditorPane";
import { NovelStudioHost } from "@/components/novel-studio/NovelStudioHost";
import { PluginEditorSidebarHost } from "@/components/PluginEditorSidebarHost";
import { UnrestrictedPluginRuntime } from "@/components/PluginSlotRenderer";
import EditorSplitView from "@/components/EditorSplitView";
import BuiltinModuleView from "@/components/BuiltinModuleView";
import { LoadOnDemand } from "@/components/LoadOnDemand";
import type { MindMapCenterProps } from "@/components/MindMapEditor";
import type { SheetEditorProps } from "@/components/SheetEditor";
import type { ExcelEditorProps } from "@/components/ExcelEditor";
// 设置包含备份、同步、AI 等全部管理页面，是启动包里最大的一块，打开时才加载。
const loadSettings = async () => {
  await Promise.all([ensureTranslationModule("settings-details"), ensureTranslationModule("mcp")]);
  return import("@/components/SettingsModal");
};
// 表格编辑器带着压缩库和 Univer，打开表格时才加载。来源：cropflre/nowen-note PR #802。
const loadSheetEditor = () => import("@/components/SheetEditor");
const loadExcelEditor = () => import("@/components/ExcelEditor");
import SharedNoteView from "@/components/SharedNoteView";
import NotebookShareJoinView from "@/components/NotebookShareJoinView";
const McpOAuthConsent = React.lazy(async () => { await ensureTranslationModule("mcp"); return import("@/components/McpOAuthConsent"); });
import LoginPage from "@/components/LoginPage";
import QuickLoginGate from "@/components/QuickLoginGate";
import QuickLoginEnrollDialog from "@/components/QuickLoginEnrollDialog";
import WhatsNewModal, { useWhatsNew } from "@/components/WhatsNewModal";
import { AppProvider, useApp, useAppActions, useAppStateRef, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH, DEFAULT_SIDEBAR_WIDTH, MIN_NOTELIST_WIDTH, MAX_NOTELIST_WIDTH, DEFAULT_NOTELIST_WIDTH } from "@/store/AppContext";
import { ThemeProvider } from "@/components/ThemeProvider";
import { useSiteSettings } from "@/hooks/useSiteSettings";
import { UserPreferencesProvider, useUserPreferences } from "@/hooks/useUserPreferences";
import { TooltipProvider } from "@/components/ui/tooltip";
import Toaster from "@/components/Toaster";
import { User } from "@/types";
import { api, getBaseUrl, getCurrentWorkspace, getServerUrl, setCurrentWorkspace, setServerUrl, clearServerUrl, broadcastLogout } from "@/lib/api";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { listenForMobileTaskWidgetOpen } from "@/lib/mobileTaskWidget";
import { getDesktopQuickNoteBridge, getDesktopTaskWidgetBridge, onDocAiAsk, onFileImport, onLibraryContext } from "@/lib/desktopBridge";
import {
  KNOWLEDGE_TREE_REVEAL_NOTE_EVENT,
  type KnowledgeTreeRevealNoteDetail,
} from "@/lib/knowledgeTreeCreateVisibility";
import { TASK_VIEW_SHELL_CLASS } from "@/lib/taskLayout";
import { useReminderNotifier } from "@/components/tasks/useReminderNotifier";
import { resolveEditorFocusLayout } from "@/lib/editorFocusLayout";
import {
  resolveAdaptiveNoteWorkspacePanes,
  resolveMediumNoteListWidth,
} from "@/lib/adaptiveWindowLayout";
import { useAdaptiveWindowLayout } from "@/hooks/useAdaptiveWindowLayout";
import { bootstrap as syncBootstrap, teardown as syncTeardown, resumeBootstrapOnOpen, syncNow } from "@/lib/syncEngine";
import { realtime } from "@/lib/realtime";
import { installLockedNoteListRefresh } from "@/lib/lockedNoteListRefresh";
import { deleteNotes as deleteLocalNotes } from "@/lib/localStore";
import { useBackButton, hideSplashScreen, useStatusBarSync, useKeyboardLayout, isNativePlatform } from "@/hooks/useCapacitor";
import { useDesktopMenuBridge } from "@/hooks/useDesktopMenuBridge";
import { useQuickCreateNote } from "@/hooks/useQuickCreateNote";
import { createNoteWithoutNotebook } from "@/lib/rootDocumentCreate";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import CommandPalette from "@/components/common/CommandPalette";
import ShortcutHelpCenter from "@/components/ShortcutHelpCenter";
import ShortcutRuntimeBridge from "@/components/ShortcutRuntimeBridge";
import NoteCardTouchSelectionGuard from "@/components/NoteCardTouchSelectionGuard";
import OfflineSyncRuntime from "@/components/OfflineSyncRuntime";
import UpdateNotifier from "@/components/common/UpdateNotifier";
import FolderSyncScheduler from "@/components/FolderSyncScheduler";
import NoteWorkspaceLayoutController from "@/components/NoteWorkspaceLayoutController";
import WechatClipboardBridge from "@/components/WechatClipboardBridge";
import { primaryNoteLoadCoordinator } from "@/lib/noteLoadCoordinator";
import NoteDeepLinkBridge from "@/components/NoteDeepLinkBridge";
import { PhaseAPerfProfiler } from "@/components/PhaseAPerfProfiler";
import { isAccountLoginHistorySupported, saveAccountLoginHistory } from "@/lib/accountLoginHistory";
import SidebarSearchExperienceBridge from "@/components/SidebarSearchExperienceBridge";
import FloatingLayerHost from "@/components/FloatingLayerHost";
import HtmlAttachmentConvertHost from "@/components/HtmlAttachmentConvertHost";
import { parsePluginAppPath } from "@/lib/pluginApps";
import { isNativeClientRuntime, stripServerBasePath } from "@/lib/serverUrl";
import { reportBootStage } from "@/lib/bootSplash";
import {
  APP_PATH_CHANGED_EVENT,
  pushAppPathState,
  replaceAppPathState,
  resolveCurrentAppPathname,
} from "@/lib/appPathNavigation";
import {
  evaluateModuleRouteAccess,
  getModuleRoutePath,
  parseStaticModulePath,
} from "@/lib/moduleRoutes";
import { isAnyModuleRoutePath, navigateToModulePath } from "@/lib/moduleNavigation";
import {
  getCurrentMindMapAppRoute,
  isMindMapId,
  parseMindMapAppPath,
  pushMindMapAppPath,
  type MindMapAppRoute,
} from "@/lib/mindMapDeepLink";
import {
  getCurrentSheetAppRoute,
  parseSheetAppPath,
  type SheetAppRoute,
} from "@/lib/sheetDeepLink";
import {
  getCurrentExcelAppRoute,
  parseExcelAppPath,
  type ExcelAppRoute,
} from "@/lib/excelDeepLink";
import {
  clearAuthTokens,
  fetchWithAuthRefresh,
  getAccessToken,
  getRefreshToken,
  isSameAuthSession,
  refreshAccessToken,
  storeAuthTokens,
} from "@/lib/authSession";
import {
  completeMobileAccountLogin,
  continueMobileLocalMode,
  getMobileLocalUser,
  isAndroidNativeRuntime,
  isMobileAccountLoginRequested,
  isMobileLocalMode,
} from "@/lib/mobileLocalMode";
import { getDesktopStartupSession } from "@/lib/desktopLocalSession";
import DesktopOfflineSyncGate from '@/components/DesktopOfflineSyncGate';
import { shouldRetainNativeOfflineSession, MOBILE_SYNC_AUTH_REQUIRED_EVENT } from '@/lib/nativeOfflineSession';
import { hasMobileBoundLocalAccount } from '@/lib/nativeRuntimeState';
import { importLocalFile, isSameLocalFileScope, localFileScope, runIdempotentLocalImport } from "@/lib/importLocalFile";
import { getOfflineQueueStorageKey } from '@/lib/offlineScope';
import { reloadApp } from "@/lib/nativeRuntimeReload";
import { tokenRenewalDelay } from "@/lib/tokenRenewalSchedule";
import { requestedSettingsTab, type OpenableSettingsTab } from "@/lib/settingsTarget";

const AUTH_USER_CACHE_PREFIX = "nowen-auth-user:";

function normalizeAuthUrl(url: string): string {
  return url.replace(/\/+$/, "").toLowerCase();
}

function isLoopbackAuthUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || (u.hostname === "::1" || u.hostname === "[::1]");
  } catch {
    return false;
  }
}

function getAuthCacheScope(serverUrl: string): string {
  const origin = typeof window !== "undefined" && window.location.origin.startsWith("http")
    ? window.location.origin
    : "";
  const isDesktop = typeof window !== "undefined" && !!(window as any).nowenDesktop?.isDesktop;
  if (isDesktop && ((serverUrl && isLoopbackAuthUrl(serverUrl)) || (!serverUrl && origin && isLoopbackAuthUrl(origin)))) {
    return "local-desktop";
  }
  if (serverUrl) return normalizeAuthUrl(serverUrl);
  if (origin) return normalizeAuthUrl(origin);
  return "same-origin";
}

function getAuthUserCacheKey(scope: string): string {
  return `${AUTH_USER_CACHE_PREFIX}${scope}`;
}

function decodeUserFromToken(token: string): User | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")))
        .map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`)
        .join("")
    );
    const data = JSON.parse(json) as { userId?: string; username?: string };
    if (!data.userId || !data.username) return null;
    return {
      id: data.userId,
      username: data.username,
      email: null,
      avatarUrl: null,
      displayName: data.username,
      createdAt: new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

function saveCachedAuthUser(scope: string, token: string, user: User): void {
  try {
    localStorage.setItem(
      getAuthUserCacheKey(scope),
      JSON.stringify({ token, user, cachedAt: Date.now() }),
    );
  } catch { /* ignore */ }
}

function loadCachedAuthUser(scope: string, token: string): User | null {
  try {
    const raw = localStorage.getItem(getAuthUserCacheKey(scope));
    if (raw) {
      const cached = JSON.parse(raw) as { token?: string; user?: User };
      const decoded = decodeUserFromToken(token);
      if (cached.user?.id && (cached.token === token || cached.user.id === decoded?.id)) {
        return cached.user;
      }
    }
  } catch { /* ignore */ }
  return decodeUserFromToken(token);
}

function isVerifyNetworkFailure(err: any): boolean {
  if (err?.authInvalid) return false;
  return err?.networkLike === true
    || err?.name === "RefreshUnavailableError"
    || err?.name === "AbortError"
    || err instanceof TypeError
    || (err instanceof Error && typeof (err as { status?: unknown }).status !== "number");
}

function SidebarResizeHandle() {
  const { t } = useTranslation();
  const { state } = useApp("sidebarWidth", "sidebarCollapsed");
  const actions = useAppActions();
  const isDragging = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    startX.current = e.clientX;
    startWidth.current = state.sidebarWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isDragging.current) return;
      const newWidth = startWidth.current + (ev.clientX - startX.current);
      actions.setSidebarWidth(Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, newWidth)));
    };

    const handleMouseUp = () => {
      isDragging.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }, [state.sidebarWidth, actions]);

  if (state.sidebarCollapsed) return null;

  return (
    <div
      onMouseDown={handleMouseDown}
      onDoubleClick={() => actions.setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
      className="hidden md:flex w-1 cursor-col-resize items-center justify-center hover:bg-accent-primary/30 active:bg-accent-primary/50 transition-colors shrink-0 group"
      title={t("coreUiI18n.sidebarResize")}
    >
      <div className="w-[2px] h-8 rounded-full bg-transparent group-hover:bg-accent-primary/60 transition-colors" />
    </div>
  );
}

function NoteListResizeHandle() {
  const { state } = useApp("noteListWidth", "noteListCollapsed");
  const actions = useAppActions();
  const isDragging = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    startX.current = e.clientX;
    startWidth.current = state.noteListWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isDragging.current) return;
      const newWidth = startWidth.current + (ev.clientX - startX.current);
      actions.setNoteListWidth(Math.max(MIN_NOTELIST_WIDTH, Math.min(MAX_NOTELIST_WIDTH, newWidth)));
    };

    const handleMouseUp = () => {
      isDragging.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }, [state.noteListWidth, actions]);

  if (state.noteListCollapsed) return null;

  return (
    <div
      onMouseDown={handleMouseDown}
      onDoubleClick={() => actions.setNoteListWidth(DEFAULT_NOTELIST_WIDTH)}
      className="hidden md:flex w-1 cursor-col-resize items-center justify-center hover:bg-accent-primary/30 active:bg-accent-primary/50 transition-colors shrink-0 group"
    >
      <div className="w-[2px] h-8 rounded-full bg-transparent group-hover:bg-accent-primary/60 transition-colors" />
    </div>
  );
}


/**
 * P3: 侧边栏边缘滑动手势 Hook
 * 从屏幕左侧 30px 区域右滑打开侧边栏，侧边栏打开时左滑关闭
 *
 * 重要：本 hook 在 document 上挂全局 touchstart/touchend。设置等 Portal 浮层打开时，
 * 浮层内的长按、滚动或横向触摸不应触发侧边栏开关。React 合成事件的 stopPropagation
 * 拦不住 document 原生监听，因此必须在监听内部主动跳过。
 *
 * 修复：在 touchstart 时，沿事件 target 向上查找是否处于带 `[data-swipe-blocker]` 的子树。
 * 是则置 isSwiping=false，本次手势整段不参与 sidebar 开关判定。任何想屏蔽 sidebar 全局
 * 滑动手势的浮层（设置弹窗、未来的对话框等）只需在自身根节点加上这个 data 属性即可，
 * 不需要改 hook 也不需要污染全局 store。
 */
function useSwipeGesture({
  onSwipeRight,
  onSwipeLeft,
  mobileSidebarOpen,
  disabled = false,
}: {
  onSwipeRight: () => void;
  onSwipeLeft: () => void;
  mobileSidebarOpen: boolean;
  disabled?: boolean;
}) {
  const touchStartX = useRef(0);
  const touchStartY = useRef(0);
  const isSwiping = useRef(false);

  useEffect(() => {
    if (disabled) {
      isSwiping.current = false;
      return;
    }
    // 仅在小屏幕（移动端）上启用手势
    const EDGE_THRESHOLD = 30; // 边缘检测区域宽度
    const SWIPE_MIN_DISTANCE = 60; // 最小滑动距离
    const SWIPE_MAX_Y_RATIO = 0.6; // y 偏移不超过 x 偏移的 60%

    // 触摸起点是否落在"屏蔽该手势"的浮层内。
    // 用 closest 走 DOM 树而非比较具体节点，能兼容 portal 渲染的浮层（document.body 直挂）。
    const isInsideSwipeBlocker = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return target.closest("[data-swipe-blocker]") !== null;
    };

    const handleTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      touchStartX.current = touch.clientX;
      touchStartY.current = touch.clientY;
      // 起点在屏蔽层内：本次手势全程禁用，避免误关 Sidebar 顺带卸掉浮层。
      if (isInsideSwipeBlocker(e.target)) {
        isSwiping.current = false;
        return;
      }
      // 仅在左边缘区域或侧边栏已打开时激活
      isSwiping.current = touch.clientX <= EDGE_THRESHOLD || mobileSidebarOpen;
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (!isSwiping.current) return;
      const touch = e.changedTouches[0];
      const deltaX = touch.clientX - touchStartX.current;
      const deltaY = Math.abs(touch.clientY - touchStartY.current);

      // 确保是水平滑动而非垂直滑动
      if (deltaY > Math.abs(deltaX) * SWIPE_MAX_Y_RATIO) return;

      if (deltaX > SWIPE_MIN_DISTANCE && touchStartX.current <= EDGE_THRESHOLD && !mobileSidebarOpen) {
        onSwipeRight();
      } else if (deltaX < -SWIPE_MIN_DISTANCE && mobileSidebarOpen) {
        onSwipeLeft();
      }

      isSwiping.current = false;
    };

    document.addEventListener("touchstart", handleTouchStart, { passive: true });
    document.addEventListener("touchend", handleTouchEnd, { passive: true });

    return () => {
      document.removeEventListener("touchstart", handleTouchStart);
      document.removeEventListener("touchend", handleTouchEnd);
    };
  }, [disabled, mobileSidebarOpen, onSwipeRight, onSwipeLeft]);
}

/**
 * 跟随当前笔记的全局副作用。单独成一个空组件，切换笔记和自动保存时只有它重跑，
 * 不会带着整个主界面一起重画。
 */
function ActiveNoteEffects({ isTableDocument }: { isTableDocument: boolean }) {
  const { state } = useApp("activeNote", "editorFullscreen");
  const actions = useAppActions();
  const { t } = useTranslation();
  const { prefs: userPrefs } = useUserPreferences();
  const { siteConfig } = useSiteSettings();
  const hasActiveNote = Boolean(state.activeNote);
  const activeNoteTitle = (state.activeNote?.title || "").trim();

  useEffect(() => {
    if (state.editorFullscreen && !hasActiveNote && !isTableDocument) {
      actions.setEditorFullscreen(false);
    }
  }, [actions, hasActiveNote, isTableDocument, state.editorFullscreen]);

  // 标签页/Electron 窗口标题同步：
  //   关闭"标题跟随笔记标题"开关 → 沿用 useSiteSettings 设置的站点名（默认行为）；
  //   开启时 → 标题改为 "笔记标题 - 站点名"，没选中笔记则回退站点名。
  // 之所以放在主界面而不是 useSiteSettings：noteTitleAsAppTitle 依赖
  // AppContext.activeNote，而 AppContext 是在 AuthGate → AppProvider 之后才挂的，
  // useSiteSettings 是分享页/登录页等更外层场景也会用到的更基础 Provider。
  useEffect(() => {
    const baseTitle = siteConfig.title && siteConfig.title !== "nowen-note" ? siteConfig.title : t("auth.appTitle");
    document.title = userPrefs.noteTitleAsAppTitle && activeNoteTitle ? `${activeNoteTitle} - ${baseTitle}` : baseTitle;
  }, [activeNoteTitle, siteConfig.title, t, userPrefs.noteTitleAsAppTitle]);

  return null;
}

function AppLayout() {
  const { state } = useApp(
    "viewMode", "mobileView", "mobileSidebarOpen", "sidebarCollapsed", "sidebarWidth",
    "noteListCollapsed", "noteListWidth", "editorFullscreen", "editorSplit",
  );
  // 其余字段只在事件里用到，读引用即可，不订阅。
  const stateRef = useAppStateRef();
  const actions = useAppActions();
  const { t } = useTranslation();
  const aiStatus = useAIConnectionStatus();
  const aiAvailable = aiStatus === "available";
  const workspaceFeaturesState = useWorkspaceFeatures();
  const localDeviceMode = isMobileLocalMode();
  const [mindMapRoute, setMindMapRoute] = useState<MindMapAppRoute>(() => getCurrentMindMapAppRoute());
  const [sheetRoute, setSheetRoute] = useState<SheetAppRoute>(() => getCurrentSheetAppRoute());
  const [excelRoute, setExcelRoute] = useState<ExcelAppRoute>(() => getCurrentExcelAppRoute());
  const viewModeRef = useRef(state.viewMode);
  viewModeRef.current = state.viewMode;
  const [pluginAppRoute, setPluginAppRoute] = useState(() => parsePluginAppPath(resolveCurrentAppPathname()));
  const [issueRoute, setIssueRoute] = useState(() => parseIssueAppPath(resolveCurrentAppPathname()));
  const [notificationCount, setNotificationCount] = useState(0);
  const [appPathReady, setAppPathReady] = useState(false);

  useEffect(() => {
    const resetPluginApp = () => {
      if (!parsePluginAppPath(resolveCurrentAppPathname()).matched) return;
      replaceAppPathState("/"); actions.setViewMode("all");
    };
    window.addEventListener("nowen:token-changed", resetPluginApp);
    return () => window.removeEventListener("nowen:token-changed", resetPluginApp);
  }, [actions]);

  useEffect(() => {
    const applyRoute = (event?: Event) => {
      const pathname = resolveCurrentAppPathname();
      const nextPluginAppRoute = parsePluginAppPath(pathname);
      setPluginAppRoute(nextPluginAppRoute);
      const route = parseMindMapAppPath(pathname);
      const nextSheetRoute = parseSheetAppPath(pathname);
      setMindMapRoute(route);
      setSheetRoute(nextSheetRoute);
      const nextExcelRoute = parseExcelAppPath(pathname);
      setExcelRoute(nextExcelRoute);
      const nextIssueRoute = parseIssueAppPath(pathname);
      setIssueRoute(nextIssueRoute);
      const staticModule = parseStaticModulePath(pathname);

      if (nextPluginAppRoute.matched) {
        actions.setViewMode("plugin-apps");
        actions.setEditorFullscreen(false);
        actions.setMobileSidebar(false);
      } else if (staticModule) {
        actions.setViewMode(staticModule);
        actions.setEditorFullscreen(false);
        actions.setMobileSidebar(false);
      } else if (nextIssueRoute.matched) {
        actions.setViewMode("issues");
        actions.setEditorFullscreen(false);
        actions.setMobileSidebar(false);
      } else if (nextSheetRoute.matched || nextExcelRoute.matched || route.mindMapId) {
        // 单张导图和表格只替换编辑区，保留当前目录、筛选和列表滚动位置。
        primaryNoteLoadCoordinator.cancel();
        if (!isNoteWorkspaceViewMode(viewModeRef.current)) {
          actions.setViewMode("all");
        }
        actions.setActiveNote(null);
        actions.setMobileView("editor");
        actions.setMobileSidebar(false);
      } else if (route.matched) {
        actions.setViewMode("mindmaps");
        actions.setMobileSidebar(false);
      } else if (
        pathname === "/"
        && (
          event?.type === "popstate"
          || (event?.type === APP_PATH_CHANGED_EVENT && !isNoteWorkspaceViewMode(viewModeRef.current))
        )
      ) {
        // 浏览器后退/前进，或从非笔记模块显式切回 "/" 时收敛回所有笔记。
        // 从搜索结果里打开的笔记、导图和表格，后退回到那份结果。
        if (viewModeRef.current !== "search") actions.setViewMode("all");
      }
      setAppPathReady(true);
    };

    applyRoute();
    window.addEventListener("popstate", applyRoute);
    window.addEventListener(APP_PATH_CHANGED_EVENT, applyRoute);
    return () => {
      window.removeEventListener("popstate", applyRoute);
      window.removeEventListener(APP_PATH_CHANGED_EVENT, applyRoute);
    };
  }, [actions]);

  const moduleRouteAccess = evaluateModuleRouteAccess(state.viewMode, {
    localDeviceMode,
    workspaceId: workspaceFeaturesState.workspaceId,
    workspaceFeatures: workspaceFeaturesState.features,
    workspaceFeaturesStatus: workspaceFeaturesState.status,
    aiStatus,
  });

  useEffect(() => {
    if (!appPathReady || moduleRouteAccess.status !== "deny") return;
    if (resolveCurrentAppPathname() !== "/") replaceAppPathState("/");
    actions.setViewMode("all");
    actions.setMobileView("list");
  }, [actions, appPathReady, moduleRouteAccess.status]);

  useEffect(() => {
    if (!appPathReady || moduleRouteAccess.status === "deny") return;
    const pathname = resolveCurrentAppPathname();

    if (state.viewMode === "plugin-apps") {
      if (!parsePluginAppPath(pathname).matched) pushAppPathState("/apps");
      return;
    }
    if (state.viewMode === "issues") {
      if (!parseIssueAppPath(pathname).matched) pushAppPathState("/issues");
      return;
    }
    if (state.viewMode === "mindmaps") {
      const currentRoute = parseMindMapAppPath(pathname);
      if (!currentRoute.matched) {
        const pendingId = sessionStorage.getItem("pendingOpenMindMapId");
        pushMindMapAppPath(isMindMapId(pendingId) ? pendingId : null);
      }
      return;
    }

    const targetModulePath = getModuleRoutePath(state.viewMode);
    if (targetModulePath) {
      if (pathname !== targetModulePath) pushAppPathState(targetModulePath);
      return;
    }

    // 笔记工作区：允许单张脑图/表格/Excel 文档路由共存；若地址栏仍停留在其他模块路由则回到 "/"。
    const currentMindMap = parseMindMapAppPath(pathname);
    if (currentMindMap.mindMapId || parseSheetAppPath(pathname).matched || parseExcelAppPath(pathname).matched) {
      return;
    }
    if (isAnyModuleRoutePath(pathname)) {
      pushAppPathState("/");
    }
  }, [appPathReady, moduleRouteAccess.status, state.viewMode]);
  const { prefs: userPrefs } = useUserPreferences();
  // v16 P3 后续：Rail 视觉模式三档（icon / label / hidden）。
  // 约束：主侧栏折叠时强制显示 Rail（即便偏好是 hidden），
  // 否则用户会陷入"既无 Rail 又无主侧栏"的死局，找不到任何导航入口。
  const [railMode] = useRailMode();
  const [mobileRailHidden] = useMobileRailHidden();
  const { active: mobileLiteActive, setEnabled: setMobileLiteEnabled } = useMobileLiteMode();
  const { visible: keyboardVisible } = useKeyboardVisible();
  const [liteDirectoryOpen, setLiteDirectoryOpen] = useState(false);
  const [liteMoreOpen, setLiteMoreOpen] = useState(false);
  const [liteCreateOpen, setLiteCreateOpen] = useState(false);
  const [liteSearchFocused, setLiteSearchFocused] = useState(false);
  const liteQuickCreate = useLiteQuickCreate({
    onOpenDirectory: () => setLiteDirectoryOpen(true),
  });

  useEffect(() => {
    if (mobileLiteActive) {
      if (state.mobileSidebarOpen) actions.setMobileSidebar(false);
      return;
    }
    setLiteDirectoryOpen(false);
    setLiteMoreOpen(false);
    setLiteCreateOpen(false);
    setLiteSearchFocused(false);
  }, [actions, mobileLiteActive, state.mobileSidebarOpen]);

  useEffect(() => {
    if (!mobileLiteActive) return;
    const onOpenDirectory = () => setLiteDirectoryOpen(true);
    const onSearchFocus = (event: Event) => {
      const focused = Boolean((event as CustomEvent<{ focused?: boolean }>).detail?.focused);
      setLiteSearchFocused(focused);
    };
    window.addEventListener(MOBILE_LITE_OPEN_DIRECTORY_EVENT, onOpenDirectory);
    window.addEventListener(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, onSearchFocus);
    return () => {
      window.removeEventListener(MOBILE_LITE_OPEN_DIRECTORY_EVENT, onOpenDirectory);
      window.removeEventListener(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, onSearchFocus);
    };
  }, [mobileLiteActive]);
  const isFavoritesView = state.viewMode === "favorites";
  const isSheetView = sheetRoute.matched && sheetRoute.sheetId !== null;
  const isExcelView = excelRoute.matched && excelRoute.excelId !== null;
  const isMindMapDocumentView = mindMapRoute.mindMapId !== null;
  const isRoutedDocument = isSheetView || isExcelView || isMindMapDocumentView;
  const isTaskView = state.viewMode === "tasks";
  const isMindMapView = state.viewMode === "mindmaps";
  const isAIChatView = state.viewMode === "ai-chat" && moduleRouteAccess.status === "allow";
  const isDiaryView = state.viewMode === "diary";
  const isFilesView = state.viewMode === "files";
  const isSharesView = state.viewMode === "shares";
  const isIssuesView = state.viewMode === "issues";
  const hideDesktopSidebar = isFilesView || isFavoritesView || state.viewMode === "plugin-apps";
  const railVisible = railMode !== "hidden" || state.sidebarCollapsed || hideDesktopSidebar;
  // 页面级切换淡入：同一视图内切笔记本 / 笔记不触发（见 useViewSwitchFade）。
  const appShellRef = useRef<HTMLDivElement>(null);
  const viewSurfaceKey = state.viewMode === "trash" ? "trash"
    : isFavoritesView ? "favorites"
    : state.viewMode === "finance" ? "finance"
    : isIssuesView ? "issues"
    : isTaskView ? "tasks"
    : isMindMapView ? "mindmaps"
    : isAIChatView ? "ai-chat"
    : isDiaryView ? "diary"
    : isFilesView ? "files"
    : isSharesView ? "shares"
    : "notes";
  useViewSwitchFade(appShellRef, viewSurfaceKey);
  const reduceMotion = useReducedMotion();
  const editorFocusLayout = resolveEditorFocusLayout({
    editorFullscreen: state.editorFullscreen,
    railVisible,
    sidebarCollapsed: state.sidebarCollapsed,
    noteListCollapsed: state.noteListCollapsed,
  });
  const showRail = editorFocusLayout.showRail;
  const showSidebar = editorFocusLayout.showSidebar;
  const showDesktopNoteList = editorFocusLayout.showNoteList;
  const adaptiveWindow = useAdaptiveWindowLayout();
  const workspacePanes = resolveAdaptiveNoteWorkspacePanes({
    windowClass: adaptiveWindow.windowClass,
    editorFullscreen: state.editorFullscreen,
    hasSplit: Boolean(state.editorSplit),
    showDesktopNoteList,
    mobileView: isRoutedDocument ? "editor" : state.mobileView,
  });
  const mediumNoteWorkspace = workspacePanes.mediumTwoPane;
  const noteListWidth = mediumNoteWorkspace
    ? resolveMediumNoteListWidth(adaptiveWindow.width)
    : state.noteListWidth;

  // 显式在目录中定位文档时，若左侧栏处于折叠、全屏专注或移动端抽屉未打开状态，自动展开目录容器
  useEffect(() => {
    const onRevealNote = (event: Event) => {
      const detail = (event as CustomEvent<KnowledgeTreeRevealNoteDetail>).detail;
      if (!detail?.noteId || detail.revealTree === false) return;
      if (state.editorFullscreen) actions.setEditorFullscreen(false);
      if (mobileLiteActive) {
        setLiteDirectoryOpen(true);
      } else if (mediumNoteWorkspace || window.innerWidth < 768) {
        actions.setMobileSidebar(true);
      } else if (state.sidebarCollapsed) {
        actions.toggleSidebar();
      }
    };
    window.addEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, onRevealNote);
    return () => window.removeEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, onRevealNote);
  }, [actions, mediumNoteWorkspace, mobileLiteActive, state.editorFullscreen, state.sidebarCollapsed]);
  const sidebarBackdropPointerStart = useRef<{ x: number; y: number } | null>(null);

  const handleSidebarBackdropPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    sidebarBackdropPointerStart.current = { x: e.clientX, y: e.clientY };
  }, []);

  const handleSidebarBackdropPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const start = sidebarBackdropPointerStart.current;
    sidebarBackdropPointerStart.current = null;
    if (!start || e.target !== e.currentTarget) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (dx * dx + dy * dy <= 64) {
      actions.setMobileSidebar(false);
    }
  }, [actions]);

  const handleSidebarBackdropPointerCancel = useCallback(() => {
    sidebarBackdropPointerStart.current = null;
  }, []);

  /**
   * Cmd-K 全局搜索面板开关
   * ----------------------------------------------------------------
   * 三种来源：
   *   1) 组件内部 Cmd-K 键盘事件自己派发 "nowen:open-command-palette"；
   *   2) macOS 原生菜单 "搜索笔记…" / Dock 右键 → useDesktopMenuBridge.onOpenSearch；
   *   3) 未来若需要业务代码编程式打开，同样 dispatch 上述事件即可。
   * 统一从外部事件驱动 setOpen(true)，组件只负责展示 + Esc 关闭。
   */
  const { loadNote } = useNoteLoader();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<OpenableSettingsTab | undefined>(undefined);
  const [settingsPreferencesPage, setSettingsPreferencesPage] = useState<"navigation" | undefined>(undefined);
  useEffect(() => {
    const onOpen = () => setCommandPaletteOpen(true);
    window.addEventListener("nowen:open-command-palette", onOpen);
    return () => window.removeEventListener("nowen:open-command-palette", onOpen);
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ preferencesPage?: string } | null>).detail;
      setSettingsTab(requestedSettingsTab(event));
      setSettingsPreferencesPage(detail?.preferencesPage === "navigation" ? "navigation" : undefined);
      setSettingsOpen(true);
    };
    window.addEventListener("nowen:open-settings", onOpen);
    return () => window.removeEventListener("nowen:open-settings", onOpen);
  }, []);

  // 离线队列入队事件 → 把 syncStatus 切到 "queued"（让 UI 展示"已暂存"而非"已同步"）
  useEffect(() => {
    const onQueued = (event: Event) => {
      const noteId = (event as CustomEvent<{ noteId?: string } | undefined>).detail?.noteId;
      if (noteId && noteId !== stateRef.current.activeNote?.id) return;
      actions.setSyncStatus("queued");
    };
    window.addEventListener("nowen:offline-queued", onQueued);
    return () => window.removeEventListener("nowen:offline-queued", onQueued);
  }, [actions, stateRef]);

  useEffect(() => {
    const off = realtime.on("open", () => {
      // Android 已登录客户端的 Native SQLite + Sync V2 是唯一同步写入链路。
      // WebSocket 重连不得再触发旧版 IndexedDB 全量补拉，避免双引擎争用与重复加载。
      if (isAndroidNativeRuntime()) return;
      if (resumeBootstrapOnOpen()) return;
      void syncNow().catch((e) => console.warn("[App] sync after realtime open failed:", e));
    });
    // 不等编辑器和列表的异步模块加载，尽早建立首次订阅。connect 自身会去重。
    if (!isAndroidNativeRuntime()) realtime.connect();
    return off;
  }, []);

  // 加密码目录里的笔记在别处保存后，服务端不推送标题；解锁过的页面自己重读。
  useEffect(() => installLockedNoteListRefresh(), []);

  // SYNC-DELETE-01-B: 当前打开的笔记被其它端删除/回收时，关闭编辑器并提示
  useEffect(() => {
    const off = realtime.on("note:deleted", (msg: any) => {
      const noteId = msg?.noteId || msg?.id;
      if (!noteId) return;
      if (stateRef.current.activeNote?.id === noteId) {
        console.log("[App] note:deleted for active note, closing editor", { noteId, trashed: msg.trashed });
        actions.setActiveNote(null);
        actions.removeNoteTab(noteId);
        import("@/lib/toast").then(({ toast }) => {
          if (msg.trashed) {
            toast.info(t('noteList.noteMovedToTrash') || "该笔记已被移入回收站");
          } else {
            toast.info(t('noteList.noteDeleted') || "该笔记已被删除");
          }
        }).catch(() => {});
      }
    });
    return off;
  }, [actions, stateRef, t]);

  // 清空回收站使用单条批量事件，避免其它标签页收到数万条 note:deleted 后
  // 逐条 dispatch / IndexedDB delete。列表、标签页和本地缓存都一次性收敛。
  useEffect(() => {
    const off = realtime.on("notes:deleted", (msg: any) => {
      const noteIds = Array.isArray(msg?.noteIds)
        ? msg.noteIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
        : [];
      if (noteIds.length === 0) return;
      const deletedIds = new Set(noteIds);
      const { activeNote, notes, openNoteTabs } = stateRef.current;
      actions.setNotes(notes.filter((note) => !deletedIds.has(note.id)));
      actions.setNoteTabs(openNoteTabs.filter((tab) => !deletedIds.has(tab.id)));
      void deleteLocalNotes(noteIds).catch(() => {});
      void syncNow().catch(() => {});

      if (activeNote && deletedIds.has(activeNote.id)) {
        actions.setActiveNote(null);
        import("@/lib/toast").then(({ toast }) => {
          toast.info(t('noteList.noteDeleted') || "笔记已被删除");
        }).catch(() => {});
      }
    });
    return off;
  }, [actions, stateRef, t]);

  // P0: Android 返回键处理
  const closeRoutedDocument = () => {
    if (state.editorFullscreen) actions.setEditorFullscreen(false);
    replaceAppPathState("/");
    actions.setMobileView("list");
  };
  const handleBackToList = useCallback(() => {
    if (isRoutedDocument) replaceAppPathState("/");
    actions.setMobileView("list");
  }, [actions, isRoutedDocument]);
  const handleCloseSidebar = useCallback(() => {
    actions.setMobileSidebar(false);
  }, [actions]);
  const handleBackToNotes = useCallback(() => {
    if (!mobileLiteActive) return false;
    if (isRoutedDocument || !isNoteWorkspaceViewMode(state.viewMode)) {
      if (resolveCurrentAppPathname() !== "/") replaceAppPathState("/");
      actions.setViewMode("all");
      actions.setMobileView("list");
      return true;
    }
    return false;
  }, [actions, isRoutedDocument, mobileLiteActive, state.viewMode]);

  useBackButton({
    mobileView: state.mobileView,
    mobileSidebarOpen: state.mobileSidebarOpen,
    onBackToList: handleBackToList,
    onCloseSidebar: handleCloseSidebar,
    onBackToNotes: handleBackToNotes,
  });

  // P2: 状态栏与主题同步
  useStatusBarSync();

  const { siteConfig } = useSiteSettings();

  // P5: 键盘弹出布局适配
  useKeyboardLayout();

  const handleOpenTaskNotification = useCallback((_taskId: string) => {
    navigateToModulePath("tasks");
    actions.setViewMode("tasks");
    actions.setMobileSidebar(false);
  }, [actions]);
  useReminderNotifier(handleOpenTaskNotification);
  useEffect(() => listenForMobileTaskWidgetOpen(() => {
    if (getCurrentWorkspace() !== "personal") {
      setCurrentWorkspace("personal");
      window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: "personal" } }));
    }
    handleOpenTaskNotification("");
  }), [handleOpenTaskNotification]);
  useEffect(() => {
    const onOpenTaskCenter = (event: Event) => {
      const taskId = (event as CustomEvent<{ taskId?: string }>).detail?.taskId || "";
      handleOpenTaskNotification(taskId);
    };
    window.addEventListener("nowen:open-task-center", onOpenTaskCenter);
    return () => window.removeEventListener("nowen:open-task-center", onOpenTaskCenter);
  }, [handleOpenTaskNotification]);

  // P3: 侧边栏边缘滑动手势
  const handleSwipeOpen = useCallback(() => {
    actions.setMobileSidebar(true);
  }, [actions]);
  const ignoreSwipeClose = useCallback(() => {}, []);

  useSwipeGesture({
    onSwipeRight: handleSwipeOpen,
    onSwipeLeft: ignoreSwipeClose,
    mobileSidebarOpen: state.mobileSidebarOpen,
    disabled: mobileLiteActive,
  });

  // 快捷键 / 空白页按钮 / 桌面端菜单"新建笔记"共用同一入口
  const quickCreateNote = useQuickCreateNote();

  // ── 工作区切换：清空当前会话态，回到空态页 ──────────────────────────
  //
  // WorkspaceSwitcher 切换后会广播 "nowen:workspace-changed"。之前只有 Sidebar /
  // TaskCenter / FileManager / DiaryCenter / MindMap 自己监听并各自重拉，但
  // App 顶层并没有清理"正在编辑的笔记 + 笔记列表 + 选择/筛选状态"——于是会
  // 出现两类问题：
  //   1) 切到 A 空间后，右侧仍显示着 B 空间的 activeNote，且该笔记被 B 空间
  //      的权限/归属保护，任何保存操作都可能落到错误的上下文里；
  //   2) 上一次选中的 notebookId / tagId 仍在 state 中，下一次"快速新建"会
  //      把新笔记塞到不属于当前空间的笔记本里（后端已拒，但 UX 很糟）。
  //
  // 切换工作区是一次强隔离事件，正确的交互是：**回到"选择一条笔记开始编辑
  // / Alt+N 快速新建"空态页**。因此这里统一做：
  //   - activeNote = null      → EditorPane 渲染空态
  //   - notes = []             → 避免旧空间的列表残留（后续 refresh 会填）
  //   - selectedNotebookId/Tag = null
  //   - viewMode = "all"       → 回到"所有笔记"默认视图
  //   - mobileView = "list"    → 移动端从编辑页退回列表页
  //   - searchQuery = ""       → 搜索词也一并清掉，避免跨空间的语义错位
  //   - refreshNotes/Notebooks → 触发重拉，让 Sidebar/NoteList 拿到新空间数据
  //
  // 注：notebooks/tags 本身由 Sidebar 监听同一事件重拉，这里不重复；但我们
  //     显式调用 refreshNotebooks 以统一触发一次订阅刷新，保持一致性。
  useEffect(() => {
    const onWorkspaceChanged = (event: Event) => {
      actions.setActiveNote(null);
      actions.setNotes([]);
      actions.setNotebooks([]);
      actions.setTags([]);
      actions.setSelectedNotebook(null);
      actions.setSelectedTag(null);
      const currentPath = resolveCurrentAppPathname();
      const nextWorkspace = getCurrentWorkspace() || "personal";
      const issuePath = parseIssueAppPath(currentPath);
      const keepIssueRoute = issuePath.matched && nextWorkspace !== "personal";
      if (keepIssueRoute) {
        if (!(event as CustomEvent<{ preserveIssueRoute?: boolean }>).detail?.preserveIssueRoute) {
          replaceAppPathState("/issues");
        }
      } else if (currentPath !== "/") {
        replaceAppPathState("/");
      }
      actions.setViewMode(keepIssueRoute ? "issues" : "all");
      actions.setMobileView("list");
      actions.setSearchQuery("");
      actions.clearNoteTabs();
      actions.refreshNotes();
      actions.refreshNotebooks();
    };
    window.addEventListener("nowen:workspace-changed", onWorkspaceChanged);
    return () => window.removeEventListener("nowen:workspace-changed", onWorkspaceChanged);
  }, [actions]);

  // Electron 桌面端：快速笔记小窗保存/跳转联动
  useEffect(() => {
    const rawBridge = getDesktopQuickNoteBridge();
    const bridge = rawBridge && "onSaved" in rawBridge ? rawBridge : null;
    if (!bridge) return;
    const offSaved = bridge.onSaved(() => {
      emitKnowledgeTreeRefresh("quick-note-saved");
      actions.refreshNotes();
      actions.refreshNotebooks();
    });
    const offOpen = bridge.onOpenNoteInMain(({ noteId }) => {
      if (!noteId) return;
      void loadNote({
        noteId,
        summary: { title: "…", notebookId: "" },
        request: () => api.getNote(noteId),
        onSuccess: (note) => {
          actions.setActiveNote(note);
          actions.setSelectedNotebook(note.notebookId);
          actions.setViewMode("notebook");
          actions.setMobileView("editor");
          actions.refreshNotes();
        },
      });
    });
    return () => {
      offSaved();
      offOpen();
    };
  }, [actions, loadNote]);

  const docAiControllersRef = useRef<Map<string, AbortController>>(new Map());
  useEffect(() => {
    const map = docAiControllersRef.current;
    return () => {
      for (const ctrl of map.values()) ctrl.abort();
      map.clear();
    };
  }, []);

  // Electron 桌面端：菜单 / 托盘动作 IPC 桥
  useDesktopMenuBridge({
    onNewNote: () => void quickCreateNote(),
    onToggleSidebar: () => actions.toggleSidebar(),
    // 焦点在笔记外或使用 Dock 搜索时，与 Cmd-K 共用命令面板。
    onOpenSearch: () => setCommandPaletteOpen(true),
    // 仅当用户在独立文档窗口点击导入或文档 AI 时按需查询笔记本与脱敏 AI 配置（绝不泄露密钥）
    onLibraryContext: async () => {
      const { notebooks, selectedNotebookId, activeNote } = stateRef.current;
      let ai: { configured: boolean; provider?: string; model?: string } = { configured: false };
      try {
        const s = await api.getAISettings();
        ai = {
          configured: Boolean(s.localCli || s.ai_api_key_set || s.ai_provider === "ollama" || (s.ai_api_url && s.ai_model)),
          provider: s.localCli?.provider || s.ai_provider || undefined,
          model: s.localCli?.model || s.ai_model || undefined,
        };
      } catch {
        ai = { configured: false };
      }
      return {
        ok: true,
        notebooks: notebooks.map(nb => ({ id: nb.id, name: nb.name })),
        selectedNotebookId: selectedNotebookId ?? null,
        activeNote: activeNote && !activeNote.isTrashed
          ? { id: activeNote.id, title: activeNote.title, locked: Boolean(activeNote.isLocked) }
          : null,
        ai,
      };
    },
    // 独立文档窗口显式点击“发送给 AI”后通过主窗口复用已配置 AI 通道，含防 Prompt Injection 与取消支持
    onDocAiAsk: async (req) => {
      const scope = localFileScope();
      const ctrl = new AbortController();
      docAiControllersRef.current.set(req.id, ctrl);
      const timer = window.setTimeout(() => ctrl.abort(), 60_000);
      try {
        const { buildHardenedDocAiPayload } = await import("@/lib/documentAssist");
        const { systemInstruction, wrappedDocument } = buildHardenedDocAiPayload({
          fileName: req.fileName,
          kind: req.kind,
          scope: req.scope,
          location: req.location,
          prompt: req.prompt,
          content: req.content,
        });
        const settings = await api.getAISettings().catch(() => null);
        const answer = await api.aiChat("custom", wrappedDocument, undefined, undefined, systemInstruction, ctrl.signal);
        if (!isSameLocalFileScope(scope)) return { ok: false, reason: "login" };
        return {
          ok: true,
          answer: answer.trim(),
          provider: settings?.localCli?.provider || settings?.ai_provider || undefined,
          model: settings?.localCli?.model || settings?.ai_model || undefined,
        };
      } catch (err: any) {
        if (ctrl.signal.aborted) return { ok: false, reason: "cancelled" };
        return { ok: false, reason: "failed", error: err?.message || "AI request failed" };
      } finally {
        window.clearTimeout(timer);
        docAiControllersRef.current.delete(req.id);
      }
    },
    onDocAiCancel: (reqId) => {
      const ctrl = docAiControllersRef.current.get(reqId);
      if (ctrl) {
        ctrl.abort();
        docAiControllersRef.current.delete(reqId);
      }
    },
    // 独立文件窗口主动导入当前版本，不改变本地文件的保存状态。
    onFileImport: async (file) => {
      const scope = localFileScope();
      const { toast } = await import("@/lib/toast");
      try {
        return await runIdempotentLocalImport(file.id, scope, async () => {
          if ("bytes" in file) {
            await importLocalFile(file, scope);
            if (!isSameLocalFileScope(scope)) return false;
            actions.setViewMode("files");
            window.dispatchEvent(new Event("nowen:local-file-imported"));
            toast.success(t("urlImport.importSuccess", { title: file.name }));
            return true;
          }

          // 追加到当前激活笔记（阅读摘录 / 富导入 insert 模式）
          if (file.mode === "insert") {
            const current = stateRef.current.activeNote;
            if (!current || current.isTrashed || current.isLocked) {
              toast.error(t("urlImport.importFailed", { defaultValue: "请先打开一条未锁定的笔记" }));
              return false;
            }
            const latest = await api.getNote(current.id);
            if (!isSameLocalFileScope(scope) || !latest || latest.isLocked || latest.isTrashed) return false;
            const addition = file.content.trim();
            if (!addition) return false;

            let nextContent = latest.content || "";
            const fmt = latest.contentFormat || "markdown";
            if (fmt === "tiptap" || nextContent.trim().startsWith("{")) {
              try {
                const parsed = JSON.parse(nextContent);
                if (parsed && parsed.type === "doc" && Array.isArray(parsed.content)) {
                  const paragraphs = addition.split(/\n{2,}/).map(block => ({
                    type: "paragraph",
                    content: [{ type: "text", text: block }],
                  }));
                  parsed.content.push(...paragraphs);
                  nextContent = JSON.stringify(parsed);
                } else {
                  nextContent = `${nextContent}\n\n${addition}`;
                }
              } catch {
                nextContent = `${nextContent}\n\n${addition}`;
              }
            } else if (fmt === "html") {
              const esc = addition.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");
              nextContent = `${nextContent}<p>${esc}</p>`;
            } else {
              nextContent = nextContent ? `${nextContent}\n\n${addition}` : addition;
            }

            const nextText = latest.contentText ? `${latest.contentText}\n\n${addition}` : addition;
            const updated = await api.updateNote(latest.id, {
              content: nextContent,
              contentText: nextText,
              version: latest.version,
            });
            if (!isSameLocalFileScope(scope)) return false;
            actions.setActiveNote(updated);
            actions.refreshNotes();
            toast.success(t("urlImport.importSuccess", { defaultValue: "已追加到：{{title}}", title: updated.title }));
            return true;
          }

          // 新建笔记（尊重用户选定的目标笔记本与标题，校验笔记本归属当前账号）
          const title = (file.title && file.title.trim())
            || file.name.replace(/\.(md|markdown|txt|docx|xlsx|pptx|pdf|csv|tsv|json|yaml|yml|log|html|htm|rtf|epub)$/i, "")
            || file.name;

          const { notebooks, selectedNotebookId } = stateRef.current;
          const requestedNb = file.notebookId && notebooks.some(nb => nb.id === file.notebookId)
            ? file.notebookId
            : null;
          const target = requestedNb || selectedNotebookId || notebooks[0]?.id;
          const contentFormat = file.mode === "markdown" || file.excerpt
            ? "markdown" as const
            : /\.txt$/i.test(file.name) ? "plaintext" as const : "markdown" as const;
          const input = { title, content: file.content, contentText: file.content, contentFormat };
          const note = target ? await api.createNote({ notebookId: target, ...input }) : await createNoteWithoutNotebook(input);
          if (!isSameLocalFileScope(scope)) return false;
          const notebookId = isRootDocumentNotebookId(note.notebookId) ? null : note.notebookId;

          actions.setActiveNote(note);
          actions.setSelectedNotebook(notebookId);
          actions.setViewMode(notebookId ? "notebook" : "all");
          actions.setMobileView("editor");
          actions.refreshNotes();
          actions.refreshNotebooks();

          toast.success(t('urlImport.importSuccess', { defaultValue: '已导入：{{title}}', title }));
          return true;
        });
      } catch (err: any) {
        toast.error(err?.message || t('urlImport.importFailed', { defaultValue: '导入失败' }));
        return false;
      }
    },
  });

  const handleOpenComment = (noteId: string, commentId: string) => openNoteComment(noteId, commentId, (note) => {
    actions.setActiveNote(note);
    actions.setSelectedNotebook(note.notebookId);
    actions.setViewMode("notebook");
    actions.setMobileView("editor");
    actions.setMobileSidebar(false);
    if (userPrefs.enableNoteTabs) actions.openNoteTab({ id: note.id, title: note.title, notebookId: note.notebookId, workspaceId: note.workspaceId, contentFormat: note.contentFormat, colorMark: note.colorMark, isLocked: note.isLocked, isTrashed: note.isTrashed, updatedAt: note.updatedAt });
  });

  const isNoteWorkspaceSurface = !isRoutedDocument && isNoteWorkspaceViewMode(state.viewMode);
  const liteBottomBarHidden = (isNoteWorkspaceSurface && state.mobileView === "editor")
    || isRoutedDocument
    || keyboardVisible
    || liteSearchFocused;
  const liteActiveTab: MobileLiteActiveTab = liteMoreOpen
    ? "more"
    : liteDirectoryOpen
      ? "directory"
      : state.viewMode === "search"
        ? "search"
        : isNoteWorkspaceSurface
          ? "notes"
          : "more";

  const handleLiteTapNotes = useCallback(() => {
    setLiteDirectoryOpen(false);
    setLiteMoreOpen(false);
    setLiteCreateOpen(false);
    window.dispatchEvent(new Event(MOBILE_LITE_CLOSE_SEARCH_EVENT));
    if (!isNoteWorkspaceSurface) {
      if (resolveCurrentAppPathname() !== "/") replaceAppPathState("/");
    }
    const { selectedNotebookId, selectedTagIds, searchQuery } = stateRef.current;
    const alreadyAllRoot = isNoteWorkspaceSurface
      && state.viewMode === "all"
      && !selectedNotebookId
      && selectedTagIds.length === 0
      && !searchQuery.trim()
      && state.mobileView === "list";
    if (alreadyAllRoot) {
      window.dispatchEvent(new Event(MOBILE_LITE_SCROLL_LIST_TOP_EVENT));
      return;
    }
    actions.setSelectedNotebook(null);
    actions.clearSelectedTags();
    actions.setSearchQuery("");
    actions.setViewMode("all");
    actions.setMobileView("list");
  }, [actions, isNoteWorkspaceSurface, state.mobileView, state.viewMode, stateRef]);

  const handleLiteLongPressNotes = useCallback(() => {
    setLiteDirectoryOpen(false);
    setLiteMoreOpen(false);
    setLiteCreateOpen(false);
    window.dispatchEvent(new Event(MOBILE_LITE_CLOSE_SEARCH_EVENT));
    actions.setSelectedNotebook(null);
    actions.clearSelectedTags();
    actions.setSearchQuery("");
    actions.setViewMode(state.viewMode === "favorites" ? "all" : "favorites");
    actions.setMobileView("list");
  }, [actions, state.viewMode]);

  const handleLiteTapSearch = useCallback(() => {
    setLiteDirectoryOpen(false);
    setLiteMoreOpen(false);
    setLiteCreateOpen(false);
    if (!isNoteWorkspaceSurface) {
      if (resolveCurrentAppPathname() !== "/") replaceAppPathState("/");
      actions.setViewMode("search");
      actions.setMobileView("list");
    } else if (state.mobileView !== "list") {
      actions.setMobileView("list");
    }
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event(MOBILE_LITE_OPEN_SEARCH_EVENT));
    });
  }, [actions, isNoteWorkspaceSurface, state.mobileView]);

  const handleLiteSwitchToFullMode = useCallback(() => {
    setMobileLiteEnabled(false);
    void import("@/lib/toast").then(({ toast }) => {
      toast.info(t("mobileLite.exitedToast"));
    }).catch(() => {});
  }, [setMobileLiteEnabled, t]);

  return (
    <div
      ref={appShellRef}
      data-mobile-lite-mode={mobileLiteActive ? "true" : undefined}
      className={`flex h-[100dvh] w-screen bg-app-bg overflow-hidden transition-colors duration-200 ${mobileLiteActive ? "max-md:flex-col" : ""}`}
    >
      <NoteDeepLinkBridge />
      <ActiveNoteEffects isTableDocument={isSheetView || isExcelView} />
      {/* 移动端目录使用全屏抽屉；精简模式下禁用旧抽屉避免与底部操作栏冲突。 */}
      <AnimatePresence>
        {!mobileLiteActive && state.mobileSidebarOpen && (
          <>
            <motion.div
              initial={overlayMotion.initial}
              animate={overlayMotion.animate}
              exit={overlayMotion.exit}
              onPointerDown={handleSidebarBackdropPointerDown}
              onPointerUp={handleSidebarBackdropPointerUp}
              onPointerCancel={handleSidebarBackdropPointerCancel}
              className="fixed inset-0 z-40 bg-zinc-900/60 backdrop-blur-sm md:hidden"
            />
            <motion.div
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={MOTION_SPRING.panel}
              className="fixed inset-y-0 left-0 z-50 flex w-screen max-w-none overflow-hidden shadow-2xl md:hidden"
              // 底部避让 home indicator / 手势栏：抽屉容器统一处理，
              // 内部 NavRail / Sidebar 不再各自加 safe-area-bottom，避免重复 padding。
              // 顶部状态栏避让仍由 NavRail / Sidebar Header 各自的 paddingTop 处理
              // （桌面端两者也复用，写在子组件里更通用）。
              style={{ paddingBottom: 'var(--safe-area-bottom)' }}
            >
              {!mobileRailHidden && <NavRail variant="mobile" notificationCount={notificationCount} />}
              <div className="flex-1 min-w-0 overflow-hidden">
                <Sidebar variant="mobile" />
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ===== 桌面端：永久 Rail + 可折叠主侧栏 + 拖拽条 =====
          v16 P3：左侧 Rail 永久可见（含模块切换 + 设置/登出 + 折叠按钮）；
          主侧栏（笔记本 + 标签）由 sidebarCollapsed 控制显隐——折叠时主侧栏整块消失，
          但 Rail 仍在，模块切换永远 1 次点击可达。
          v16 P3 后续：Rail 三档模式（icon=48px 纯图标 / label=64px 图标+文字 / hidden=完全隐藏）；
          hidden 模式下若主侧栏也折叠，强制保留 Rail（避免完全无侧栏入口）。 */}
      {showRail && <PhaseAPerfProfiler id="NavRail"><NavRail notificationCount={notificationCount} /></PhaseAPerfProfiler>}
      {/* 折叠 / 展开时外层宽度在 0 与内容宽度之间过渡，内层保持固定宽度，侧栏文字不会被挤压重排。
          动画结束后外层回到 width:auto，拖拽调整宽度仍是 1:1 跟手。首次渲染不播放。 */}
      <AnimatePresence initial={false}>
        {showSidebar && !mediumNoteWorkspace && !hideDesktopSidebar && (
          <motion.div
            key="desktop-sidebar"
            className="hidden md:flex shrink-0 overflow-hidden"
            initial={{ width: 0 }}
            animate={{ width: "auto" }}
            exit={{ width: 0 }}
            // width 不属于 transform，MotionConfig 的 reducedMotion 管不到，这里手动归零。
            transition={reduceMotion ? { duration: 0 } : { duration: MOTION_DURATION.slow, ease: MOTION_EASE.standard }}
          >
            <div
              className="flex shrink-0"
              style={{ width: `${state.sidebarWidth}px` }}
            >
              <PhaseAPerfProfiler id="Sidebar"><Sidebar variant="desktop" /></PhaseAPerfProfiler>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {showSidebar && !mediumNoteWorkspace && !hideDesktopSidebar && <SidebarResizeHandle />}

      {/* ===== 主内容区 ===== */}
      <div
        data-app-main-content=""
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden md:pt-[var(--safe-area-top)]"
      >
      {moduleRouteAccess.status === "pending" ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <MobileTopBar />
          <LazyWorkspaceFallback label={t("common.loading")} />
        </div>
      ) : moduleRouteAccess.status === "deny" ? null : state.viewMode === "plugin-apps" ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"><MobileTopBar /><BuiltinModuleView id="apps" dashboard={pluginAppRoute.dashboard} discover={pluginAppRoute.discover} studio={pluginAppRoute.studio} studioId={pluginAppRoute.studioId} personalId={pluginAppRoute.personalId} pluginId={pluginAppRoute.pluginId} pageId={pluginAppRoute.pageId} extPluginId={pluginAppRoute.extPluginId} extPath={pluginAppRoute.extPath} /></div>
      ) : isFavoritesView ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView id="favorites" />
        </div>
      ) : state.viewMode === "trash" ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView id="trash" />
        </div>
      ) : state.viewMode === "finance" ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView id="finance" />
        </div>
      ) : isIssuesView ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView id="issues" key={issueRoute.issueId ?? "issues-list"} issueId={issueRoute.issueId} />
        </div>
      ) : isTaskView ? (
        <div className={TASK_VIEW_SHELL_CLASS}>
          {/* 移动端顶栏 */}
          <MobileTopBar />
          <BuiltinModuleView id="tasks" />
        </div>
      ) : isMindMapView ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView<MindMapCenterProps> id="mindmaps" routeMindMapId={null} />
        </div>
      ) : isAIChatView ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView
            id="ai-chat"
            onClose={() => {
              navigateToModulePath("all");
              actions.setViewMode("all");
            }}
            onNavigateToNote={async (noteId: string) => {
              try {
                const { api } = await import("@/lib/api");
                const note = await api.getNote(noteId);
                if (note) {
                  actions.setActiveNote(note);
                  actions.setViewMode("all");
                  actions.setMobileView("editor");
                }
              } catch (err) {
                console.error("Navigate to note failed:", err);
              }
            }}
          />
        </div>
      ) : isDiaryView ? (
        <div className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView id="diary" />
        </div>
      ) : isFilesView ? (
        <div className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView id="files" />
        </div>
      ) : isSharesView ? (
        <div className="flex-1 min-h-0 flex min-w-0 flex-col overflow-hidden">
          <MobileTopBar />
          <BuiltinModuleView id="shares" />
        </div>
      ) : (
        <div
          className="flex-1 min-h-0 flex relative overflow-hidden"
          data-note-workspace-window={adaptiveWindow.windowClass}
          data-note-workspace-two-pane={mediumNoteWorkspace ? "true" : "false"}
          data-note-workspace-width={adaptiveWindow.width}
          data-note-workspace-height={adaptiveWindow.height}
        >
          {/*
            移动端与桌面端共用同一个 NoteList 实例。仅靠 CSS 隐藏两个独立实例会让
            隐藏列表也执行数据请求，导致一次 refreshNotes 产生重复的 /api/notes 调用。
          */}
          {workspacePanes.mountNoteList && (
            <div
              data-testid="note-workspace-list-pane"
              className={`
                flex-col shrink-0 h-full
                ${mediumNoteWorkspace ? "flex border-r border-app-border" : "w-full md:w-[var(--note-list-width)]"}
                ${workspacePanes.showMobileNoteList ? "flex" : "hidden"}
                ${mediumNoteWorkspace ? "" : showDesktopNoteList ? "md:flex" : "md:hidden"}
              `}
              style={mediumNoteWorkspace
                ? { width: `${noteListWidth}px` }
                : { "--note-list-width": `${noteListWidth}px` } as React.CSSProperties}
            >
              <PhaseAPerfProfiler id="NoteList"><NoteList /></PhaseAPerfProfiler>
            </div>
          )}

          {showDesktopNoteList && !mediumNoteWorkspace && <NoteListResizeHandle />}

          {/* 编辑器（含思维导图 / 表格 / Excel 文档）— 桌面三栏保持列表可见，移动端全屏覆盖 */}
          <div
            data-testid="note-workspace-editor-pane"
            className={`
              flex flex-col min-w-0
              ${mediumNoteWorkspace
                ? "relative z-auto flex-1"
                : "absolute inset-0 z-20 md:static md:z-auto md:flex-1"}
              ${workspacePanes.showEditorPane ? "flex" : "hidden md:flex"}
            `}
          >
            {isMindMapDocumentView ? (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <MobileTopBar />
                <BuiltinModuleView<MindMapCenterProps>
                  id="mindmaps"
                  documentMode
                  routeMindMapId={mindMapRoute.mindMapId}
                  onRequestClose={closeRoutedDocument}
                />
              </div>
            ) : isSheetView ? (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <MobileTopBar />
                <LoadOnDemand<SheetEditorProps>
                  id="sheet"
                  name={t("note.format.sheet")}
                  load={loadSheetEditor}
                  noteId={sheetRoute.sheetId!}
                  isFullscreen={state.editorFullscreen}
                  onToggleFullscreen={actions.toggleEditorFullscreen}
                  onRequestClose={closeRoutedDocument}
                />
              </div>
            ) : isExcelView ? (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <MobileTopBar />
                <LoadOnDemand<ExcelEditorProps>
                  key={excelRoute.excelId!}
                  id="excel"
                  name={t("note.format.excel")}
                  load={loadExcelEditor}
                  noteId={excelRoute.excelId!}
                  isFullscreen={state.editorFullscreen}
                  onToggleFullscreen={actions.toggleEditorFullscreen}
                  onRequestClose={closeRoutedDocument}
                />
              </div>
            ) : (
              <PhaseAPerfProfiler id="EditorPane">
                {state.editorSplit ? <EditorSplitView /> : <EditorPane />}
              </PhaseAPerfProfiler>
            )}
          </div>
        </div>
      )}
      </div>

      {/* 手机端精简模式：底部操作栏与弹出底抽屉（桌面端与完整模式零渲染） */}
      {mobileLiteActive && (
        <>
          <MobileLiteBottomBar
            activeTab={liteActiveTab}
            hidden={liteBottomBarHidden}
            onTapNotes={handleLiteTapNotes}
            onLongPressNotes={handleLiteLongPressNotes}
            onTapDirectory={() => {
              setLiteMoreOpen(false);
              setLiteCreateOpen(false);
              setLiteDirectoryOpen(true);
            }}
            onQuickCreate={() => {
              setLiteDirectoryOpen(false);
              setLiteMoreOpen(false);
              setLiteCreateOpen(true);
            }}
            onLongPressCreate={() => { void liteQuickCreate.createNote("normal"); }}
            onTapSearch={handleLiteTapSearch}
            onTapMore={() => {
              setLiteDirectoryOpen(false);
              setLiteCreateOpen(false);
              setLiteMoreOpen(true);
            }}
          />
          <MobileLiteDirectorySheet
            open={liteDirectoryOpen}
            onClose={() => setLiteDirectoryOpen(false)}
          />
          <MobileLiteMoreSheet
            open={liteMoreOpen}
            onClose={() => setLiteMoreOpen(false)}
            onSwitchToFullMode={handleLiteSwitchToFullMode}
          />
          <MobileLiteCreateSheet
            open={liteCreateOpen}
            onClose={() => setLiteCreateOpen(false)}
            onCreateNote={(kind) => liteQuickCreate.createNote(kind)}
            onCreateFolder={(title) => liteQuickCreate.createFolder(title)}
            onCreateMindMap={(title) => liteQuickCreate.createMindMap(title)}
            onCreateExcel={(title) => liteQuickCreate.createExcel(title)}
          />
        </>
      )}

      {aiAvailable && <AICollaborationCenter />}
      {aiAvailable && siteConfig.aiMemoryEnabled && <AIMemoryCenter />}
      <CommentManagementCenter onOpenComment={handleOpenComment} />
      <NotificationCenterHost onUnreadChange={setNotificationCount} onOpenComment={handleOpenComment} onOpenIssue={(issueId, workspaceId) => { openWorkspaceIssue(issueId, workspaceId); actions.setViewMode("issues"); actions.setMobileSidebar(false); }} />

      {/* 全局命令面板（Cmd-K / 菜单搜索 / Dock 搜索统一入口） */}
      <FloatingLayerHost />
      {/* API V4 插件的前端：加载、快捷键、状态栏和对话框。 */}
      <UnrestrictedPluginRuntime />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
      />

      {/* 快捷键运行时与帮助中心要常驻：构建里 CommandPalette 是关闭时不渲染的懒加载壳，
          挂在它里面会让自定义键位、帮助和工具栏快捷键提示全部失效。 */}
      <ShortcutRuntimeBridge />
      {/* HTML 附件转笔记向导：抽屉、编辑器菜单与知识树菜单派发事件后统一在这里打开。 */}
      <HtmlAttachmentConvertHost />
      <ShortcutHelpCenter />
      {/* 同理：手机长按笔记卡片的选字守卫原本也挂在命令面板里，构建中从未生效。 */}
      <NoteCardTouchSelectionGuard />

      <AnimatePresence>
        {settingsOpen && (
          <LoadOnDemand<SettingsModalProps>
            id="settings"
            name={t("sidebar.settings")}
            load={loadSettings}
            dialog
            defaultTab={settingsTab}
            defaultPreferencesPage={settingsPreferencesPage}
            onClose={() => { setSettingsOpen(false); setSettingsPreferencesPage(undefined); }}
          />
        )}
      </AnimatePresence>

      {/* 无 UI 的网络探活、离线队列重放与同步后数据刷新 */}
      <OfflineSyncRuntime />

      {/* 服务端版本升级提示（前端 bundle 与服务端不一致时） */}
      <UpdateNotifier />

      {/* 桌面宽屏笔记布局：标准 / 三栏 / 专注，移动端保持逐级导航。 */}
      <NoteWorkspaceLayoutController />

      {/* 桌面端文件夹自动同步调度器（仅 Electron，无 UI） */}
      <FolderSyncScheduler />
    </div>
  );
}

function MobileTopBar() {
  const { t } = useTranslation();
  const { state } = useApp("viewMode");
  const actions = useAppActions();
  const { siteConfig } = useSiteSettings();
  const aiAvailable = useAIConnectionAvailable();
  const { active: mobileLiteActive } = useMobileLiteMode();

  if (mobileLiteActive) {
    const modeTitles: Partial<Record<typeof state.viewMode, string>> = {
      favorites: t("mobileLite.more.favorites"),
      tasks: t("mobileLite.more.tasks"),
      mindmaps: t("mobileLite.more.mindmaps"),
      diary: t("mobileLite.more.diary"),
      files: t("mobileLite.more.files"),
      "ai-chat": t("mobileLite.more.aiChat"),
      shares: t("mobileLite.more.shares"),
      issues: t("mobileLite.more.issues"),
      trash: t("mobileLite.more.trash"),
      finance: t("mobileLite.more.finance"),
    };
    const title = modeTitles[state.viewMode] || siteConfig.title;
    const hasTaskSlot = state.viewMode === "tasks";
    return (
      <header
        data-mobile-lite-topbar=""
        className="flex items-center gap-2 px-3 py-2 border-b border-app-border bg-app-surface/70 md:hidden shrink-0"
        style={{ paddingTop: "calc(var(--safe-area-top) + 4px)" }}
      >
        <div className="flex flex-1 min-w-0 items-center justify-start">
          <button
            type="button"
            data-mobile-lite-back-to-notes=""
            onClick={() => {
              if (resolveCurrentAppPathname() !== "/") replaceAppPathState("/");
              actions.setViewMode("all");
              actions.setMobileView("list");
            }}
            aria-label={t("mobileLite.header.backToNotes")}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2 -ml-1 text-sm font-medium text-accent-primary active:bg-app-hover"
          >
            <ChevronLeft size={20} />
            <span>{t("mobileLite.nav.notes")}</span>
          </button>
        </div>
        <span className="shrink-0 max-w-[44%] truncate text-center text-sm font-semibold text-tx-primary">
          {title}
        </span>
        <div
          data-mobile-task-header-slot={hasTaskSlot ? "" : undefined}
          className="flex flex-1 min-w-0 items-center justify-end gap-0.5"
        />
      </header>
    );
  }

  return (
    <header className="flex items-center px-4 py-3 border-b border-app-border bg-app-surface/50 md:hidden" style={{ paddingTop: 'calc(var(--safe-area-top) + 4px)' }}>
      <button
        onClick={() => actions.setMobileSidebar(true)}
        aria-label={t("common.expand")}
        className="p-2 -ml-2 rounded-lg text-tx-secondary hover:bg-app-hover active:bg-app-active"
      >
        <Menu size={24} />
      </button>
      <span className="ml-3 min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{siteConfig.title}</span>
      {state.viewMode === "tasks" && (
        <div data-mobile-task-header-slot="" className="flex shrink-0 items-center gap-0.5 mr-1" />
      )}
      {aiAvailable && <button onClick={openAICollaboration} aria-label={t("aiCollaboration.entry")} title={t("aiCollaboration.entry")} className="shrink-0 rounded-lg p-2 text-accent-primary hover:bg-app-hover"><Sparkles size={18} /></button>}
      {aiAvailable && siteConfig.aiMemoryEnabled && <button onClick={() => openAIMemory()} aria-label={t("aiMemory.title")} title={t("aiMemory.title")} className="shrink-0 rounded-lg p-2 text-accent-primary hover:bg-app-hover"><Archive size={18} /></button>}
    </header>
  );
}

function AuthGate() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null>(null);
  // Phase 7: 快速登录（生物识别）网关 —— 在客户端模式下、isAuthenticated=false
  // 时优先尝试用 Keystore 中的 token + 指纹/人脸完成无密码登录。
  //   "pending"：刚确认未登录，正交给 QuickLoginGate 决定是否唤起
  //   "skipped" / null：QuickLoginGate 决定不展示（不支持 / 未启用 / 已尝试过）
  //                    或用户取消，UI 应渲染 LoginPage 让用户输密码
  const [quickLoginState, setQuickLoginState] = useState<"pending" | "skipped">("pending");
  const { t } = useTranslation();

  // 首次打开笔记库落到登录页时立即结束导入/上下文/文档 AI，登录后由用户重新发起。
  useEffect(() => {
    if (isAuthenticated === false) {
      const off1 = onFileImport(null);
      const off2 = onLibraryContext(null);
      const off3 = onDocAiAsk(null, null);
      return () => { off1(); off2(); off3(); };
    }
  }, [isAuthenticated]);

  // P1: Splash Screen — 应用就绪后隐藏启动屏（必须在条件返回之前调用）
  useEffect(() => {
    if (isAuthenticated !== null) {
      hideSplashScreen();
    }
  }, [isAuthenticated]);

  const isClientMode = isNativeClientRuntime();

  const checkAuth = useCallback(() => {
    reportBootStage("authentication");
    const token = getAccessToken();
    if (isAndroidNativeRuntime() && isMobileAccountLoginRequested()) {
      setIsAuthenticated(false);
      return;
    }
    if (isMobileLocalMode()) {
      setUser(getMobileLocalUser());
      setIsAuthenticated(true);
      return;
    }
    if (!token) {
      setUser(null);
      setIsAuthenticated(false);
      return;
    }

    const serverUrl = getServerUrl();
    const authScope = getAuthCacheScope(serverUrl);
    // 原生 APP（Capacitor）里没有 vite proxy，也没有同源后端 ——
    // 如果拿不到 serverUrl，直接回登录页让用户重新输，避免打到 "/api"
    // 后请求挂起导致白屏。
    const isCap = !!(window as any).Capacitor?.isNativePlatform?.();
    if (isCap && !serverUrl) {
      setIsAuthenticated(false);
      return;
    }
    const baseUrl = getBaseUrl();
    const requestScope = getOfflineQueueStorageKey();
    const isCurrentSession = () => !!getAccessToken() && !isMobileLocalMode() && getOfflineQueueStorageKey() === requestScope;
    const cachedUser = loadCachedAuthUser(authScope, token);
    if (cachedUser) {
      setUser(cachedUser);
      setIsAuthenticated(true);
    }

    // 8s 超时兜底：网络不通 / 服务器未启动时 fetch 会一直挂起，
    // 没有超时的话 UI 会永远停在 loading（splash 已被手动隐藏 → 白屏）。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    // /me 经过服务端完整的 session 校验；旧版 /auth/verify 不检查已撤销 jti。
    fetchWithAuthRefresh(`${baseUrl}/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    }, baseUrl)
      .then(async (res) => {
        if (!isCurrentSession()) return null;
        if (res.ok) return res.json();
        let body: any = {};
        try { body = await res.clone().json(); } catch { /* ignore */ }
        // 401 / 会话吊销类 403 才是真正的"登录态失效"，需要清 token。
        // 网络抖动、远端 5xx、超时不应把用户踢回登录页，否则云端离线缓存无法使用。
        const code = body?.code as string | undefined;
        if (res.status === 401 && cachedUser
          && hasMobileBoundLocalAccount() && shouldRetainNativeOfflineSession(code, token)) {
          window.dispatchEvent(new Event(MOBILE_SYNC_AUTH_REQUIRED_EVENT));
          return cachedUser;
        }
        const authInvalid =
          res.status === 401 ||
          code === "ACCOUNT_DISABLED" ||
          code === "TOKEN_REVOKED" ||
          code === "USER_NOT_FOUND" ||
          code === "TOKEN_INVALID" ||
          code === "SESSION_REVOKED" ||
          code === "UNAUTHENTICATED";
        if (authInvalid) {
          const err = new Error(body?.error || "Invalid token") as Error & { authInvalid?: boolean };
          err.authInvalid = true;
          throw err;
        }
        const err = new Error(body?.error || `Verify failed: ${res.status}`) as Error & { networkLike?: boolean; status?: number };
        err.status = res.status;
        err.networkLike = res.status >= 500 || res.status === 408 || res.status === 425 || res.status === 429;
        throw err;
      })
      .then((data) => {
        if (!data || !isCurrentSession()) return;
        const verifiedUser = data as User;
        saveCachedAuthUser(authScope, getAccessToken() || token, verifiedUser);
        setUser(verifiedUser);
        setIsAuthenticated(true);
      })
      .catch((err) => {
        if (!isCurrentSession()) return;
        if ((err as any)?.authInvalid) {
          // 只有明确的鉴权失效才广播登出；网络/远端不可达不能清 token。
          broadcastLogout("verify_failed");
          setIsAuthenticated(false);
          return;
        }

        if (isVerifyNetworkFailure(err)) {
          if (cachedUser) {
            // 云端降级：保留 token + serverUrl，使用上次用户信息进入主界面。
            // 后续读请求会走 offlineRead，本地缓存可用；写请求失败会进 offlineQueue。
            try {
              window.dispatchEvent(new CustomEvent("nowen:cloud-degraded", {
                detail: {
                  reason: "verify_network_failure",
                  serverUrl,
                },
              }));
            } catch { /* ignore */ }
            return;
          }
          // 无缓存时无法绑定 localStore 用户 id，只能展示登录页；但仍不清 token，
          // 网络恢复后刷新即可重新 verify 进入。
          setIsAuthenticated(false);
          return;
        }

        setIsAuthenticated(false);
      })
      .finally(() => clearTimeout(timer));
  }, []);

  useEffect(() => {
    // Phase A: Electron 桌面端零登录优先 —— 在任何"客户端模式 + 无 serverUrl 即回登录页"
    // 的判断之前先问主进程要本地账号 token。
    //   - 如果 localStorage 里已有 token（用户已显式登录过），优先尊重之，不覆盖；
    //   - 仅当未登录且 nowenDesktop.isDesktop+getLocalAuth 可用时才走零登录路径；
    //   - lite 模式（连远端）下主进程会返回 null，自动回落到原有登录流程；
    //   - 拿到 token 时同时把 window.location.origin（http://127.0.0.1:<port>）
    //     写入 nowen-server-url，让后续 API 调用照常走 ${serverUrl}/api，
    //     避免 verify / fetch 落空。
    //   - 整体放到最前面是因为：桌面端首启 localStorage 一片空白，
    //     原先 "isClientMode && !getServerUrl()" 会直接 return，零登录代码永远走不到。
    const desktopApi = (window as any).nowenDesktop;
    const existingToken = (() => {
      return getAccessToken();
    })();
    // D-1：桌面端"切换到云端"开关。
    //   用户在 NavRail 点击云端入口后会写 nowen-prefer-cloud=1，
    //   此时强制跳过零登录，直接进登录页（让用户输入 fnos 服务器地址）。
    //   返回本地模式时 LoginPage 会清除该标记 + reload，零登录恢复。
    const preferCloud = (() => {
      try { return localStorage.getItem("nowen-prefer-cloud") === "1"; } catch { return false; }
    })();
    if (desktopApi?.isDesktop && desktopApi?.getLocalAuth) {
      let cancelled = false;
      getDesktopStartupSession(desktopApi, existingToken, preferCloud).then((auth) => {
        if (cancelled) return;
        if (auth?.token) {
          try {
            if (auth.serverUrl) {
              setServerUrl(auth.serverUrl);
              localStorage.removeItem("nowen-prefer-cloud");
            }
            storeAuthTokens({ token: auth.token, refreshToken: auth.refreshToken ?? null });
            // 桌面端首启把 origin 当作 serverUrl 落盘，让后续同源 API 调用顺利通过
            if (!getServerUrl() && window.location.origin.startsWith("http")) {
              setServerUrl(window.location.origin);
            }
          } catch { /* ignore */ }
          saveCachedAuthUser(getAuthCacheScope(getServerUrl()), auth.token, auth.user);
          setUser(auth.user);
          setIsAuthenticated(true);
          return;
        }
        // 主进程没给 token（lite 模式 / ensureLocalAccount 失败）→ 退回原有判定
        if (isClientMode && !getServerUrl() && !isMobileLocalMode()) {
          setIsAuthenticated(false);
        } else {
          checkAuth();
        }
      }).catch(() => {
        if (cancelled) return;
        if (isClientMode && !getServerUrl() && !isMobileLocalMode()) {
          setIsAuthenticated(false);
        } else {
          checkAuth();
        }
      });
      return () => { cancelled = true; };
    }

    // 非桌面端 / 已有 token：走原有逻辑
    // 客户端模式但没有服务器地址：直接显示登录页（含服务器输入框）
    if (isClientMode && !getServerUrl() && !isMobileLocalMode()) {
      setIsAuthenticated(false);
      return;
    }
    checkAuth();
  }, [checkAuth, isClientMode]);

  useEffect(() => {
    if (!isAuthenticated || isMobileLocalMode()) return;
    let cancelled = false;
    let timer: number | undefined;
    let scheduledToken = getAccessToken();
    let receivedAt: number | null = null;
    let lastAttemptAt: number | null = null;

    const schedule = () => {
      if (cancelled) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(renew, tokenRenewalDelay(getAccessToken(), Date.now(), { receivedAt, lastAttemptAt }));
    };

    const renew = async () => {
      if (cancelled) return;
      lastAttemptAt = Date.now();
      const baseUrl = getBaseUrl();
      const renewalScope = getOfflineQueueStorageKey();
      try {
        // 拿到新令牌会派发 nowen:token-changed，由下面的监听安排下一次。
        await refreshAccessToken(baseUrl);
      } catch (error: any) {
        if (cancelled || getOfflineQueueStorageKey() !== renewalScope) return;
        if (error?.terminal) {
          if (hasMobileBoundLocalAccount() && shouldRetainNativeOfflineSession(error.code, getAccessToken())) {
            window.dispatchEvent(new Event(MOBILE_SYNC_AUTH_REQUIRED_EVENT));
            return;
          }
          await broadcastLogout("refresh_rejected");
          if (!cancelled) {
            setUser(null);
            setIsAuthenticated(false);
          }
          return;
        }
        if (!cancelled) timer = window.setTimeout(renew, 60_000);
      }
    };

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      schedule();
    };
    const onTokenChanged = (event: Event) => {
      const token = getAccessToken();
      if ((event as CustomEvent<{ authenticated?: boolean } | null>).detail?.authenticated !== true || token === scheduledToken) return;
      scheduledToken = token;
      receivedAt = Date.now();
      schedule();
    };

    schedule();
    window.addEventListener("nowen:token-changed", onTokenChanged);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("nowen:token-changed", onTokenChanged);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [isAuthenticated]);

  // L10: 多标签页登录态同步
  //
  //   同一浏览器里开了多个 tab 时，常见的诉求：
  //     1) A tab 退出登录 / 被踢下线 → B tab 要立刻跟着退出；
  //     2) A tab 登录成功（或换了账号） → B tab 应该重载进入对应账号；
  //     3) A tab 改了服务器地址 → B tab 的后续请求自然应该打到新服务器。
  //
  //   storage 事件只在"其他"tab 修改 localStorage 时触发（不会在自己这 tab 触发），
  //   所以 handler 里调 window.location.reload() 不会导致死循环。
  //   仅监听我们自己的 key：nowen-token / nowen-server-url / nowen-logout-broadcast。
  //
  //   另外单独用一个 "nowen-logout-broadcast" key 作为广播通道：
  //   当某 tab 主动登出时 setItem(..., Date.now()) 即可通知所有其他 tab。
  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key) return;
      if (ev.key === "nowen-token") {
        const oldHad = !!ev.oldValue;
        const nowHas = !!ev.newValue;
        if (oldHad && !nowHas) {
          // 其他 tab 登出了 → 把本 tab 也拉回登录页
          setIsAuthenticated(false);
          setUser(null);
        } else if (oldHad && nowHas && ev.oldValue !== ev.newValue) {
          if (ev.oldValue && ev.newValue && getDesktopTaskWidgetBridge()
            && isSameAuthSession(ev.oldValue, ev.newValue)) return;
          // token 被替换（换账号 / factory-reset 下发新 token）→ 重新验证并重载应用
          void reloadApp();
        } else if (!oldHad && nowHas) {
          // 其他 tab 刚登录成功 → 本 tab 去走一遍 verify，无感进入已登录态
          checkAuth();
        }
      } else if (ev.key === "nowen-logout-broadcast") {
        // 其他 tab 主动登出 → 本 tab 也清本地 token 并回登录页
        clearAuthTokens();
        setIsAuthenticated(false);
        setUser(null);
      } else if (ev.key === "nowen-auth-changed") {
        // 其他 tab 改密/改用户名成功 → 本 tab 也清 token 回登录页重新验证
        clearAuthTokens();
        setIsAuthenticated(false);
        setUser(null);
      } else if (ev.key === "nowen-server-url" && isClientMode) {
        // 服务器地址改了，接下来的 API 调用需要刷新页面才能命中新 base URL
        // 只有已登录（或正在展示列表）才需要 reload，未登录状态本身就在输服务器地址那一步，不用动
        if (isAuthenticated) {
          void reloadApp();
        }
      }
    };
    window.addEventListener("storage", onStorage);
    const onTokenChanged = () => {
      if (!getAccessToken()) { setUser(null); setIsAuthenticated(false); }
    };
    window.addEventListener('nowen:token-changed', onTokenChanged);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener('nowen:token-changed', onTokenChanged);
    };
  }, [checkAuth, isAuthenticated, isClientMode]);

  // Phase 7: 标记"本次登录是否刚通过密码完成"——
  //   只有密码登录的用户才会被引导启用快速登录；
  //   通过快速登录进来的用户已经启用过，不应再弹。
  const [justPasswordLogin, setJustPasswordLogin] = useState(false);
  /** 当前 token（用于引导对话框写入 secure storage） */
  const [activeToken, setActiveToken] = useState<string>("");

  // Phase B: 用户登录态确立后启动同步引擎（绑定 IDB + 全量 pull）。
  // 任何登录入口（密码 / 快速登录 / 桌面零登录）最终都会落到 setUser，
  // 这里集中接管，避免每个入口都重复挂钩。失败不阻塞 UI。
  useEffect(() => {
    if (!user?.id || isMobileLocalMode()) return;
    void syncBootstrap(user, { waitForRealtime: !isAndroidNativeRuntime() && realtime.isConnecting() }).catch((e) => {
      console.warn("[App] syncBootstrap failed:", e);
    });
  }, [user?.id]);

  // 桌面端 / 移动端把每次已确认的登录态写入安全历史。仅保存 token，绝不保存密码。
  useEffect(() => {
    if (!user?.id || isMobileLocalMode() || !isAccountLoginHistorySupported()) return;
    const token = getAccessToken() || "";
    const refreshToken = getRefreshToken() || undefined;
    const serverUrl = getServerUrl()
      || (window.location.origin.startsWith("http") ? window.location.origin : "");
    if (!token || !serverUrl) return;
    void saveAccountLoginHistory({ serverUrl, token, refreshToken, user })
      .then((result) => {
        if (!result.ok) console.warn("[App] save account login history failed:", result.error);
      })
      .catch((error) => {
        console.warn("[App] save account login history failed:", error);
      });
  }, [user]);

  // 「更新日志」首次升级自动弹窗。
  //   - 仅在已登录分支生效（enable=!!user），未登录态不打扰；
  //   - useWhatsNew 内部对比 localStorage.nowen-seen-version 与 __APP_VERSION__，
  //     不一致才返回 shouldShow=true，关闭后立即写回，下一次升级才再弹。
  const [showWhatsNew, markWhatsNewSeen] = useWhatsNew(!!user);

  const handleDisconnect = () => {
    clearServerUrl();
    // L10: 断开服务器相当于登出 + 切换服务器，通知其他 tab
    broadcastLogout("disconnect_server");
    // Phase 7: 切换服务器时 token 已经无意义，把 secure storage 镜像也清掉，
    // 避免下次开 app 又用旧 token 自动登录（会落到 verify 失败再回退，但没必要走一遭）
    void import("@/lib/quickLogin").then((m) => m.disableQuickLogin()).catch(() => {});
    // Phase B: 解绑本地缓存当前用户；缓存数据保留以便下次重登秒开
    syncTeardown();
    setIsAuthenticated(false);
    setUser(null);
  };

  const handleLogin = (token: string, userData: User) => {
    completeMobileAccountLogin();
    saveCachedAuthUser(getAuthCacheScope(getServerUrl()), token, userData);
    setUser(userData);
    setActiveToken(token);
    setIsAuthenticated(true);
    // 密码、注册、快捷登录和切换账号都已由 storeAuthTokens 通知订阅者。

    // 登录引导回跳：支持来自分享页（edit_auth 权限）的 `/login?redirect=/share/<token>`。
    //
    // 安全约束 —— 只允许相对路径回跳，绝不允许 http(s):// 或 // 开头：
    //   1. 防止开放重定向（open redirect）：恶意人造 `?redirect=https://attacker.example`
    //      把刚登录的用户带到钓鱼页；
    //   2. 防 protocol-relative URL（`//attacker.example`）和 `javascript:` 协议；
    //   3. 兼容 hash router 链路：相对 `/share/xxx` 直接 location.assign 即可命中
    //      App.tsx 顶部的 path 路由匹配（shareMatch）。
    //
    // 命中即跳；不命中保持原行为（停留在主界面）。
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = params.get("redirect");
      if (raw) {
        // 仅接受单斜杠 + 字母/数字/常见符号的相对路径
        if (/^\/[A-Za-z0-9_\-./?&=%#]*$/.test(raw) && !raw.startsWith("//")) {
          // 用 replace 而非 assign：登录页在历史栈中没意义，避免用户后退又回登录页
          window.location.replace(raw);
          return;
        }
      }
    } catch {
      // location 异常时静默：保持登录后的默认主界面渲染即可，不阻断登录流程
    }
  };

  /** 仅用于 LoginPage（密码登录路径），登录成功后下一帧弹引导对话框 */
  const handlePasswordLogin = (token: string, userData: User) => {
    setJustPasswordLogin(true);
    handleLogin(token, userData);
  };

  const handleContinueLocal = () => {
    continueMobileLocalMode();
    void reloadApp();
  };

  // 加载中
  if (isAuthenticated === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 transition-colors">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-zinc-400 dark:text-zinc-500">{t('auth.verifying')}</p>
        </div>
      </div>
    );
  }

  // 未登录 → 一体化登录页
  if (!isAuthenticated) {
    // Phase 7: 先让 QuickLoginGate 看看是否能用生物识别一键登录
    //   - 不支持 / 未启用 / 用户取消：onSettled(false) 会把 quickLoginState
    //     置为 "skipped"，下面继续渲染 LoginPage
    //   - 成功：onSettled(true, payload) 直接走 handleLogin 进主界面
    if (isClientMode && quickLoginState === "pending") {
      return (
        <QuickLoginGate
          isClientMode={isClientMode}
          onSettled={(used, payload) => {
            if (used && payload) {
              handleLogin(payload.token, payload.user);
            } else {
              setQuickLoginState("skipped");
            }
          }}
        />
      );
    }

    return (
      <LoginPage
        onLogin={handlePasswordLogin}
        onAccountLogin={handleLogin}
        isClientMode={isClientMode}
        onDisconnect={isClientMode ? handleDisconnect : undefined}
        onContinueLocal={isAndroidNativeRuntime() ? handleContinueLocal : undefined}
      />
    );
  }

  if (window.location.pathname === "/mcp-consent" && !isNativeClientRuntime()) {
    return <McpOAuthConsent key={user?.id} userId={user?.id || ""} username={user?.username || ""} />;
  }

  // 已登录
  return (
    <DesktopOfflineSyncGate key={`${getServerUrl()}:${user?.id}`}>
    <AppProvider>
      <SidebarSearchExperienceBridge />
      {user?.username === "desktop" && <ClipperPairDialog />}
      {user && <WechatClipboardBridge key={`${getServerUrl() || "local"}:${user.id}`} />}
      <TooltipProvider>
        <NovelStudioHost>
          <PluginEditorSidebarHost>
            <PhaseAPerfProfiler id="AppLayout"><AppLayout /></PhaseAPerfProfiler>
          </PluginEditorSidebarHost>
        </NovelStudioHost>
        {/* Phase 7: 客户端模式下，密码登录成功后引导启用快速登录。
            QuickLoginEnrollDialog 内部会判断"是否已问过 / 设备是否支持"，
            不需要展示时会立即调 onClose 自我隐身。 */}
        {justPasswordLogin && isClientMode && user && activeToken && (
          <QuickLoginEnrollDialog
            username={user.username}
            token={activeToken}
            onClose={() => setJustPasswordLogin(false)}
          />
        )}
        {/* 首次升级到新版本自动弹「更新日志」。
            useWhatsNew 决定是否该弹；onClose 调 markSeen 写回 localStorage，
            下一次升版前都不会再弹。 */}
        <WhatsNewModal
          open={showWhatsNew}
          onClose={markWhatsNewSeen}
          highlightVersion={__APP_VERSION__}
        />
      </TooltipProvider>
    </AppProvider>
    </DesktopOfflineSyncGate>
  );
}

function App() {
  const [webUiAllowed, setWebUiAllowed] = useState(true);
  const [webUiChecked, setWebUiChecked] = useState(() => isNativeClientRuntime());

  useEffect(() => {
    if (isNativeClientRuntime()) {
      setWebUiAllowed(true);
      setWebUiChecked(true);
      return;
    }
    let cancelled = false;
    fetchWebUiEnabled().then((enabled) => {
      if (!cancelled) setWebUiAllowed(enabled);
    }).finally(() => {
      if (!cancelled) setWebUiChecked(true);
    });
    return () => { cancelled = true; };
  }, []);

  if (webUiChecked && !webUiAllowed) {
    return <WebUiDisabledPage />;
  }

  // 检查是否是分享页面路由 /share/:token
  //
  // 字符集说明：后端 generateShareToken() 用 crypto.randomBytes(9).toString("base64url")
  // 输出 12 字符 base64url，字符集是 [A-Za-z0-9_-]（注意包含下划线和连字符）。
  //
  // 历史 BUG（必须保留下划线/连字符的支持）：
  //   早期正则写成 [A-Za-z0-9]+，碰到含 `-` / `_` 的 token 时匹配失败，
  //   App 直接落到 AuthGate 分支 → 未登录用户被导到登录页，
  //   被误诊为"可评论分享触发登录"。如果再次收紧此正则，请同步约束 token 生成。
  const path = stripServerBasePath(window.location.pathname, getServerUrl());
  const shareMatch = path.match(/^\/share\/([A-Za-z0-9_-]+)$/);
  if (shareMatch) {
    return (
      <ThemeProvider>
        <SharedNoteView shareToken={shareMatch[1]} />
        <Toaster />
      </ThemeProvider>
    );
  }

  const notebookShareMatch = path.match(/^\/notebook-share\/([A-Za-z0-9_-]+)$/);
  if (notebookShareMatch) {
    return (
      <ThemeProvider>
        <NotebookShareJoinView token={notebookShareMatch[1]} />
        <Toaster />
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <UserPreferencesProvider>
        <AuthGate />
        <Toaster />
      </UserPreferencesProvider>
    </ThemeProvider>
  );
}

export default App;
