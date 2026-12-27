import "./lib/runtimePrelude";
import "./lib/runtimeCompatibility";
import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "framer-motion";
import { Capacitor } from "@capacitor/core";
import { isAndroidNativeRuntime } from "./lib/mobileLocalMode";
import { restoreNativeActiveSession } from "./lib/nativeSessionPersistence";
import { getNativeDatabaseOpenFailure, NativeDatabaseUpgradeRequiredError } from "./lib/nativeRuntimeState";
import { bootDatabaseGate, shouldConfirmHotUpdateBundle } from "./lib/hotUpdate/bootGate";
import { initializeDesktopLocalSession } from './lib/desktopLocalSession';
import { getDesktopQuickNoteBridge, getDesktopTaskWidgetBridge } from "./lib/desktopBridge";
import "./lib/androidCompat";
import { appI18nReady } from "./i18n";
// Must run before App and its import/export/editor schemas are evaluated.
import { ThemeProvider } from "./components/ThemeProvider";
import { SiteSettingsProvider } from "./hooks/useSiteSettings";
import { ConfirmProvider } from "./components/ui/confirm";
import Toaster from "./components/Toaster";
import "./index.css";
import "./motion.css";
import "./editor-list-markers.css";
import "./code-block-wrap.css";
import "./overlay-layers.css";
import "./space-actions.css";
import "./settings-switches.css";
import "./sidebar-search-experience.css";
import "./mobile-knowledge-tree-compact.css";
import "./knowledge-tree-display-size.css";
import "./siyuan-rich-text-callout.css";
import "./knowledge-tree-markdown-drop.css";
import "./inline-comments.css";
import "./loading-experience.css";
import "./note-appearance.css";
import "./table-cell-colors.css";
import { resolveCurrentAppPathname } from "./lib/appPathNavigation";
import { observeBootSplashReadiness, reportBootStage, takeOverSystemSplash, whenBootSplashDismissed } from "./lib/bootSplash";
import { hideSplashScreen } from "./hooks/useCapacitor";
import { installGlobalClientErrorCapture } from "./lib/clientErrorLog";
import { installAttachmentLoadDiagnostics } from "./lib/attachmentLoadDiagnostics";
import { ApplicationBootErrorBoundary } from "./components/ApplicationBootErrorBoundary";

reportBootStage("runtime");
installGlobalClientErrorCapture();
installAttachmentLoadDiagnostics();

// The image transform schema patch must run before either private or public note
// surfaces evaluate their editor/import schemas, but it must not inflate the login entry.
const loadImageTransformBootstrap = () => import("./lib/imageNodeTransformBootstrap");
const App = React.lazy(async () => {
  await loadImageTransformBootstrap();
  return import("./App");
});
const PublicNotebookView = React.lazy(async () => {
  await loadImageTransformBootstrap();
  return import("./components/PublicNotebookView");
});
const GlobalBridges = React.lazy(() => import("./components/GlobalBridges"));
const HotUpdateDatabaseGuard = React.lazy(() => import("./components/HotUpdateDatabaseGuard"));
const DesktopTaskWidgetEntry = React.lazy(() => import("./components/tasks/DesktopTaskWidgetEntry"));
const DesktopQuickNoteEntry = React.lazy(() => import("./components/quickNote/DesktopQuickNoteEntry"));

function reportBootError(source: string, error: unknown, fatal: boolean): void {
  try {
    const reporter = (window as Window & { __NOWEN_REPORT_BOOT_ERROR__?: (source: string, error: unknown, fatal: boolean) => void }).__NOWEN_REPORT_BOOT_ERROR__;
    if (typeof reporter === "function") reporter(source, error, fatal);
  } catch {
    /* diagnostics must never become another startup failure */
  }
}

function installOptionalRuntime(source: string, install: () => unknown): void {
  try {
    install();
  } catch (error) {
    console.error(`[boot] optional runtime failed: ${source}`, error);
    reportBootError(source, error, false);
  }
}


/**
 * The HTML startup card stays above React while lazy modules, auth restoration and quick
 * login probing are running. Once a real route or interactive surface mounts, this observer
 * dismisses it with the minimum-visible-time guard from bootSplash.ts.
 */
function BootSplashReadinessObserver() {
  React.useEffect(() => observeBootSplashReadiness(document.getElementById("root")), []);
  return null;
}

/**
 * Suspense must stay visually silent during cold start. The HTML startup card already owns
 * that feedback; rendering another centered spinner here caused the second loading screen.
 */
function MainRouteFallback() {
  return null;
}


const THEME_KEY = "nowen-note-theme";
try {
  if (typeof localStorage !== "undefined" && !localStorage.getItem(THEME_KEY)) {
    localStorage.setItem(THEME_KEY, "light");
  }
} catch (error) {
  reportBootError("theme-storage", error, false);
}

try {
  const desk: any = (window as any).nowenDesktop;
  if (desk && desk.isDesktop && typeof desk.platform === "string") {
    document.documentElement.setAttribute("data-electron", desk.platform);
  }
} catch {
  /* 纯 Web 环境：静默 */
}

function resolvePublicNotebookRoute(): { matched: boolean; token?: string } {
  const match = resolveCurrentAppPathname().match(/^\/public(?:\/([^/]+))?\/?$/);
  if (!match) return { matched: false };
  if (!match[1]) return { matched: true };
  try {
    return { matched: true, token: decodeURIComponent(match[1]) };
  } catch {
    return { matched: true, token: match[1] };
  }
}

const publicRoute = resolvePublicNotebookRoute();
const taskWidgetBridge = getDesktopTaskWidgetBridge();
const desktopTaskWidgetRoute = taskWidgetBridge && "getState" in taskWidgetBridge
  && new URLSearchParams(window.location.search).get("nowenWindow") === "tasks";
const quickNoteBridge = getDesktopQuickNoteBridge();
const desktopQuickNoteRoute = quickNoteBridge && "getState" in quickNoteBridge
  && new URLSearchParams(window.location.search).get("nowenWindow") === "quick-note";

let applicationRendered = false;

function renderApplication() {
  if (applicationRendered) return;
  reportBootStage("rendering");
  applicationRendered = true;
  try {
    const root = document.getElementById("root");
    if (!root) throw new Error("Missing #root mount element");
    ReactDOM.createRoot(root).render(
      <ApplicationBootErrorBoundary>
      <React.StrictMode>
    {/* framer-motion 默认不响应系统“减少动态效果”；这里统一关闭位移/缩放/布局动画，保留透明度过渡。 */}
    <MotionConfig reducedMotion="user">
    {desktopTaskWidgetRoute ? (
      <ThemeProvider>
        <BootSplashReadinessObserver />
        <React.Suspense fallback={null}>
          <DesktopTaskWidgetEntry />
        </React.Suspense>
      </ThemeProvider>
    ) : desktopQuickNoteRoute ? (
      <ThemeProvider>
        <BootSplashReadinessObserver />
        <React.Suspense fallback={null}>
          <DesktopQuickNoteEntry />
        </React.Suspense>
      </ThemeProvider>
    ) : (
    <SiteSettingsProvider>
      <ConfirmProvider>
        <BootSplashReadinessObserver />
        {publicRoute.matched ? (
          <ThemeProvider>
            <React.Suspense fallback={<MainRouteFallback />}>
              <PublicNotebookView token={publicRoute.token} />
            </React.Suspense>
            <Toaster />
          </ThemeProvider>
        ) : (
          <>
            <React.Suspense fallback={null}>
              <GlobalBridges />
            </React.Suspense>
            <React.Suspense fallback={<MainRouteFallback />}>
              <App />
            </React.Suspense>
          </>
        )}
      </ConfirmProvider>
    </SiteSettingsProvider>
    )}
    </MotionConfig>
      </React.StrictMode>
      </ApplicationBootErrorBoundary>,
    );
  } catch (error) {
    applicationRendered = false;
    reportBootError("react-root", error, true);
  }
}

/**
 * 本地库版本比这份代码新（多半是热更新包升级过数据库后又被回退）：只显示保护页，
 * 旧代码绝不读写这个库（DCC-013）。
 */
function renderDatabaseGuard(failure: NativeDatabaseUpgradeRequiredError) {
  if (applicationRendered) return;
  reportBootStage("rendering");
  applicationRendered = true;
  try {
    const root = document.getElementById("root");
    if (!root) throw new Error("Missing #root mount element");
    ReactDOM.createRoot(root).render(
      <ApplicationBootErrorBoundary>
        <BootSplashReadinessObserver />
        <React.Suspense fallback={null}>
          <HotUpdateDatabaseGuard databaseVersion={failure.databaseVersion} supportedVersion={failure.supportedVersion} />
        </React.Suspense>
      </ApplicationBootErrorBoundary>,
    );
  } catch (error) {
    applicationRendered = false;
    reportBootError("database-guard", error, true);
  }
}

/**
 * 安卓热更新：界面真正出现后才向插件确认这个包可用；否则插件会退回安装包自带的版本并屏蔽这个包。
 * 本地库因为这份代码打不开时不确认；版本过新显示保护页是正常状态，照常确认。
 */
function confirmHotUpdateWhenReady() {
  const desktopHotUpdate = (window as Window & { nowenDesktop?: { hotUpdate?: { ready?: () => Promise<unknown> } } }).nowenDesktop?.hotUpdate;
  if (desktopHotUpdate?.ready) {
    // 桌面：本地后端在开窗前已通过健康检查，界面出现即可确认（主进程据此结束新包的试运行）。
    void whenBootSplashDismissed()
      .then(() => desktopHotUpdate.ready?.())
      .catch((error) => reportBootError("hot-update-ready", error, false));
    return;
  }
  const capacitor = (window as Window & { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  if (capacitor?.getPlatform?.() !== "android") return;
  void whenBootSplashDismissed()
    .then(async () => {
      if (!shouldConfirmHotUpdateBundle(getNativeDatabaseOpenFailure())) return;
      const { getHotUpdateController } = await import("./lib/hotUpdate");
      await getHotUpdateController().confirmReady();
    })
    .catch((error) => reportBootError("hot-update-ready", error, false));
}

function renderEntry() {
  const failure = getNativeDatabaseOpenFailure();
  if (bootDatabaseGate(failure) === "database-guard") renderDatabaseGuard(failure as NativeDatabaseUpgradeRequiredError);
  else {
    if (isAndroidNativeRuntime()) {
      void import("./lib/mobileTaskWidget").then(({ installMobileTaskWidget }) => installMobileTaskWidget())
        .catch((error) => reportBootError("mobile-task-widget", error, false));
    }
    renderApplication();
  }
  confirmHotUpdateWhenReady();
}

function startMainApplication() {
  if (isAndroidNativeRuntime()) takeOverSystemSplash(hideSplashScreen);
  let coreRuntimeInstalled = false;
  // Preload the image transform schema patch in parallel with core runtime guards and i18n
  // so React.lazy(<App />) does not wait for a second serial roundtrip on slow CPUs.
  if (!desktopTaskWidgetRoute && !desktopQuickNoteRoute) {
    void loadImageTransformBootstrap().catch(() => {});
  }
  // Only listens to DOM events, and App imports it anyway: no need to block the first React mount.
  void import("./lib/workspaceRefreshBridge").catch((error) => reportBootError("workspace-refresh-bridge", error, false));
  void Promise.all([
    appI18nReady,
    import("./lib/coreRuntimeInstallers"),
    // Rewrites note creation beside root documents, so it has to be in place before anyone can create one.
    import("./lib/noteTransferRefreshBridge"),
  ])
    .then(([, { installCoreRuntime }]) => {
      installCoreRuntime(installOptionalRuntime, reportBootError);
      coreRuntimeInstalled = true;
    })
    .then(() => initializeDesktopLocalSession().catch(error => reportBootError('desktop-local-session',error,false)))
    .then(() => restoreNativeActiveSession().catch(error => reportBootError('native-session-restore',error,false)))
    .then(async () => {
      // 本机库和手机同步引擎只有 App 用得到，网页和桌面不下载这部分代码。
      if (!Capacitor.isNativePlatform()) return;
      const { initializeMobileLocalFirstRuntime } = await import("./lib/mobileLocalFirstRuntime");
      await initializeMobileLocalFirstRuntime();
    })
    .then(
      () => renderEntry(),
      (error) => {
        // Native local-first initialization is an enhancement. A rejected or unsupported
        // native bridge must never prevent Web/WKWebView users from reaching login/workspace.
        if (!coreRuntimeInstalled) {
          // Required network and persistence guards were not installed; never
          // expose an editor that might write without those protections.
          reportBootError("core-runtime-install", error, true);
          return;
        }
        reportBootError("mobile-local-first", error, false);
        renderEntry();
      },
    );
}

// 小窗没有别的启动步骤，但也要等文案：先画出来的是一屏键名，文案到了也不会重画。加载失败由 entry.ts 报告。
if (desktopTaskWidgetRoute) void appI18nReady.then(renderApplication, () => {});
else startMainApplication();
