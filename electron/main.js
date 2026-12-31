const { app, BrowserWindow, shell, dialog, ipcMain, Menu, screen, session, clipboard, globalShortcut } = require("electron");
const path = require("path");
const { spawn } = require("child_process");
const fs = require("fs");
const net = require("net");
const http = require("http");
const crypto = require("crypto");
const { pathToFileURL } = require("node:url");

const { buildMenu, applyFormatState } = require("./menu");
const { createTray, updateTrayMenu, destroyTray, markQuitting, getIsQuitting } = require("./tray");
const { resolveSystemLocale, normalizeLocale, readDesktopLanguage, rememberDesktopLanguage } = require("./locale");
const { nativeLabels } = require("./native-labels");
const { initAutoUpdater, checkForUpdatesManually, setUpdaterContext } = require("./updater");
const { isMicrosoftStorePackage } = require("./storeChannel");
const { initLogger, getLogDir } = require("./logger");
const { createRendererRecoveryGate } = require("./renderer-recovery");
const { allowVoicePermissionRequest, allowVoicePermissionCheck } = require("./voice-permissions");
const { allowClipboardPermissionRequest, allowClipboardPermissionCheck } = require("./clipboard-permissions");
const { createFileWindows } = require("./fileAssoc");
const { getFileAssociationSummary } = require("./documentPreferences");
const { isDocument } = require("./externalDocument");
const { setSettingsPath, readSettings, writeSettings, shouldUseLocalRuntime } = require("./settings");
const { openSetupWindow } = require("./setupWindow");
const { chooseApplication, cleanupAttachmentCopies, openAttachmentWithApp, openLocalAttachmentWithSystem } = require("./attachment-open");
const { readWechatArticleClipboard } = require("./wechat-clipboard");
const { registerTextContextMenu } = require("./text-context-menu");
const { attachWindowStatePersistence, resolveWindowBounds } = require("./window-state");
const { createTaskWidgetWindow } = require("./task-widget-window");
const { createQuickNoteWindow } = require("./quick-note-window");
const { attachEncryptedAutoLock } = require("./encrypted-notes-auto-lock");
const { requestLocalAccountBootstrap } = require("./localAccountBootstrap");
const { bringWindowToFront, clipperLaunchMode, withoutClipperArgs } = require("./clipper-launch");
const { isPdfBufferValid, isPdfRenderReady } = require("./pdfExportGuard");
const {
  setCredentialsPath,
  registerCredentialsIpc,
  clear: clearCredentials,
} = require("./credentials");
const folderSync = require("./folder-sync");
const {
  isAllowedExternalUrl,
  isCliLoginUrl,
  isAllowedUgreenRemoteUrl,
  isAllowedMainWindowNavigation,
  isTrustedMainWindowSender,
  isTrustedSetupWindowSender,
  assertMainWindowSender,
  setTrustedMainWindowId,
  attachPluginFrameGuard,
} = require("./security");
const {
  getDefaultDataPath,
  getUserDataPathFromRoot,
  readCustomDataDir,
  shouldPromptDataDirOnFirstRun,
  writeCustomDataDir,
  validateMigrationTarget,
  insideInstallDir,
  copyDataDir,
  verifyCopiedDataDir,
} = require("./dataDir");
const { openLibraries, overlapsLibraryRoot } = require("./accountLibraries");
let accountLibraries = null;
let switchingLibrary = false;
const { buildReleaseDownloadUrl } = require("./updaterPolicy");

// 桌面热更新：由 main-bootstrap.js 里的壳加载器提供（electron/hot-update/）。
// bundle 非空时，本进程的代码、前端和后端入口都来自这个热更新包；没有加载器时为 null。
const hotUpdate = globalThis.__nowenHotUpdate || null;
// 热更新触发的重启（立即更新、新包超时退回等）和切换模式一样先停后端、托盘再退出。
hotUpdate?.setRelaunch?.(relaunchApp);

// 日志 & 崩溃上报需尽早初始化（crashReporter.start 建议在 ready 之前）
initLogger({
  // 如需接入外部崩溃上报服务（如 Sentry/Bugsnag/自建 collector），填入 URL 并设置 uploadCrashes=true
  // crashSubmitURL: process.env.NOWEN_CRASH_URL,
  // uploadCrashes: true,
});

let mainWindow = null;
let taskWidgetSurface = null;
let quickNoteDefaultApiBase = "";
let registeredQuickNoteShortcut = "";
const taskWidget = createTaskWidgetWindow({ BrowserWindow, screen, readSettings, writeSettings });
const quickNote = createQuickNoteWindow({ BrowserWindow, screen, readSettings, writeSettings });

function resolveQuickNoteApiBaseUrl(explicitUrl) {
  if (typeof explicitUrl === "string" && explicitUrl.trim()) return explicitUrl.trim();
  if (quickNoteDefaultApiBase) return quickNoteDefaultApiBase;
  const devBackend = getDevelopmentBackendUrl();
  const base = currentRuntime === "remote" && currentRemoteUrl
    ? currentRemoteUrl
    : devBackend || (backendPort ? `http://127.0.0.1:${backendPort}` : "");
  return base ? `${String(base).replace(/\/+$/, "")}/api` : "";
}

function openQuickNotePopup(explicitApiBaseUrl) {
  if (!mainWindow || mainWindow.isDestroyed() || getIsQuitting()) {
    return Promise.resolve({ ok: false, error: "QUICK_NOTE_UNAVAILABLE" });
  }
  const apiBaseUrl = resolveQuickNoteApiBaseUrl(explicitApiBaseUrl);
  const title = nativeLabels(getActiveLocale()).quickNote;
  return quickNote.open(mainWindow, taskWidgetSurface, apiBaseUrl, title);
}

function syncQuickNoteShortcut() {
  if (registeredQuickNoteShortcut) {
    try {
      globalShortcut.unregister(registeredQuickNoteShortcut);
    } catch { /* ignore */ }
    registeredQuickNoteShortcut = "";
  }
  const settings = readSettings();
  if (!settings.quickNoteEnabled || !settings.quickNoteShortcut) {
    return { registered: false, conflict: false };
  }
  try {
    const ok = globalShortcut.register(settings.quickNoteShortcut, () => {
      void openQuickNotePopup();
    });
    if (ok) {
      registeredQuickNoteShortcut = settings.quickNoteShortcut;
      return { registered: true, conflict: false };
    }
    return { registered: false, conflict: true };
  } catch (error) {
    console.warn("[quick-note] shortcut register failed:", error?.message || error);
    return { registered: false, conflict: true };
  }
}
let clipperHost = null;
let splashWindow = null;
let backendProcess = null;
let backendPort = 0;
const desktopAISession = crypto.randomBytes(32).toString("hex");
function localAITarget(url) {
  return backendProcess && backendPort && currentRuntime === "local" &&
    url.startsWith(`http://127.0.0.1:${backendPort}/api/`);
}
// 当前运行模式快照（在 ready 时读 settings.json 后赋值）
let currentMode = "full";   // "full" | "lite"
let currentRemoteUrl = "";  // lite 模式下的远端 URL
// Local-first 运行时快照（Phase 1）：桌面端的目标终态是恒为 "local"。
// 现阶段它由 settings.js 从 legacy mode 派生，因此语义与 currentMode 完全等价：
//   full → local，lite → remote（Lite 迁移完成前不得为 local）。
let currentRuntime = "local"; // "local" | "remote"
let currentHideMenuBar = false; // Windows/Linux 是否隐藏菜单栏
let currentRendererSession = null;
let currentOfflineCacheDir = "";
let ugreenWorkspaceWindow = null;
// Phase A: 桌面零登录所用的本地账号 token / user，在 startBackend 之后由
// ensureLocalAccount() 写入；renderer 通过 ipcMain "desktop:get-local-auth" 拉取。
// 仅 full 模式有意义；lite 模式（连远端）保持原有手动登录流程。
let localAuthCache = null;  // { token: string, user: object } | null
let localAuthBootstrapSucceeded = false;
let localAuthBootstrapError = null;
let hasRenamedAccount = false;
let localAccountCreationAllowed = false;

const MAIN_WINDOW_RELOAD_URL = "nowen-reload://main";
const PREFERRED_BACKEND_PORT = 57892;

// ---------- 单实例锁（防止多开损坏 SQLite） ----------
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// ---------- Windows AppUserModelID（对齐 NSIS 快捷方式 appId） ----------
// NSIS 安装版创建的开始菜单/桌面快捷方式绑定了 builder.base.config.js 的 appId；
// 若运行时不显式设置相同 AUMID，Windows 11 任务栏固定/分组/通知归属会出现异常或双图标。
// Microsoft Store (AppX/MSIX) 包由系统自动分配基于 Package Family Name 的 AUMID，不能覆盖。
const WINDOWS_APP_USER_MODEL_ID = "com.nowen.note";

function configureWindowsAppUserModelId({
  electronApp = app,
  platform = process.platform,
  windowsStore = process.windowsStore,
} = {}) {
  if (platform !== "win32") return false;
  if (isMicrosoftStorePackage({ platform, packaged: Boolean(electronApp?.isPackaged), windowsStore })) {
    return false;
  }
  if (typeof electronApp?.setAppUserModelId !== "function") return false;
  electronApp.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
  return true;
}

configureWindowsAppUserModelId();

// 浏览器剪藏的 Native Host 用 --clipper-background（只需要本地服务）或 --clipper-pair（要用户确认配对）启动本程序。
const clipperLaunch = clipperLaunchMode(process.argv);
// 后台启动时主窗口只加载不显示，直到用户或配对请求第一次把它带到前台。
let keepMainWindowHidden = clipperLaunch === "background";

/** 窗口还没创建时只取消后台启动，由 createWindow 在就绪后正常显示。 */
function showMainWindow() {
  keepMainWindowHidden = false;
  return bringWindowToFront(mainWindow, app);
}

app.on("second-instance", (_event, argv, cwd) => {
  if (handleArgv(argv, cwd)) return;
  startLibrary();
  // 本地服务随首个实例启动，后台唤起时不打断用户，也不能在同一数据库上再起一个后端
  if (clipperLaunchMode(argv) !== "background") showMainWindow();
});

// ---------- 路径工具 ----------
// NSIS removes the whole folder containing the executable, including siblings of resources.
function windowsInstallDir() {
  return process.platform === "win32" && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE
    ? path.dirname(app.getPath("exe")) : null;
}

function getUserDataRoot() {
  return app.getPath("userData");
}

function getUserDataPath() {
  return accountLibraries?.active?.data || getUserDataPathFromRoot(getUserDataRoot());
}

function getDataDirInfo() {
  const currentPath = getUserDataPath();
  const defaultPath = accountLibraries?.active?.data || getDefaultDataPath(getUserDataRoot());
  return {
    ok: true,
    currentPath,
    defaultPath,
    isCustom: !accountLibraries?.active && !!readCustomDataDir(getUserDataRoot()),
    exists: fs.existsSync(currentPath),
    mode: currentMode,
  };
}

const RENDERER_STORAGE_ENTRIES = [
  "IndexedDB",
  "Local Storage",
  "Session Storage",
  "WebStorage",
  "Service Worker",
  "CacheStorage",
  "blob_storage",
  "Cookies",
  "Cookies-journal",
  "Network Persistent State",
];

function migrateRendererStorage(sourceDir, targetDir) {
  if (!sourceDir || !targetDir || path.resolve(sourceDir) === path.resolve(targetDir)) return;
  fs.mkdirSync(targetDir, { recursive: true });
  const migratedEntries = [];
  for (const name of RENDERER_STORAGE_ENTRIES) {
    const source = path.join(sourceDir, name);
    if (!fs.existsSync(source)) continue;
    const target = path.join(targetDir, name);
    fs.cpSync(source, target, { recursive: true, force: true });
    if (!fs.existsSync(target)) throw new Error(`OFFLINE_CACHE_COPY_FAILED:${name}`);
    migratedEntries.push(source);
  }
  fs.writeFileSync(
    path.join(targetDir, ".nowen-offline-cache"),
    JSON.stringify({ migratedAt: new Date().toISOString() }, null, 2),
    "utf8"
  );
  for (const source of migratedEntries) {
    fs.rmSync(source, { recursive: true, force: true });
  }
}

function prepareRendererSession(settings) {
  if (accountLibraries?.active) {
    currentOfflineCacheDir = accountLibraries.active.browser;
    currentRendererSession = session.fromPath(currentOfflineCacheDir);
    return currentRendererSession;
  }
  const defaultPath = app.getPath("userData");
  let targetPath = settings.offlineCacheDir || defaultPath;
  const migrationSource = settings.offlineCacheMigrationSource;

  if (migrationSource && path.resolve(migrationSource) !== path.resolve(targetPath)) {
    try {
      migrateRendererStorage(migrationSource, targetPath);
      writeSettings({ offlineCacheMigrationSource: "" });
    } catch (error) {
      console.error("[offline-cache] migration failed:", error?.message || error);
      targetPath = migrationSource;
      writeSettings({
        offlineCacheDir: path.resolve(migrationSource) === path.resolve(defaultPath) ? "" : migrationSource,
        offlineCacheMigrationSource: "",
      });
    }
  }

  currentOfflineCacheDir = targetPath;
  currentRendererSession = path.resolve(targetPath) === path.resolve(defaultPath)
    ? session.defaultSession
    : session.fromPath(targetPath);
  return currentRendererSession;
}

function configureRendererSession(rendererSession) {
  // Only the application main frame can address its own embedded AI backend.
  rendererSession.webRequest.onBeforeSendHeaders({ urls: ["http://127.0.0.1/*"] }, (details, callback) => {
    const headers = details.requestHeaders;
    if (details.resourceType === "xhr" && localAITarget(details.url) && mainWindow && !mainWindow.isDestroyed()
        && details.webContentsId === mainWindow.webContents.id && details.frame === mainWindow.webContents.mainFrame
        && isTrustedMainWindowSender({ senderFrame: details.frame })) {
      headers["X-Nowen-Local-AI"] = desktopAISession;
    }
    callback({ requestHeaders: headers });
  });
  rendererSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      permission === "notifications"
      || permission === "fullscreen"
      || allowClipboardPermissionRequest(webContents, permission, details)
      || (permission === "media" && allowVoicePermissionRequest(webContents, details)),
    );
  });
  if (typeof rendererSession.setPermissionCheckHandler === "function") {
    rendererSession.setPermissionCheckHandler((webContents, permission, origin, details) => (
      permission === "notifications"
      || permission === "fullscreen"
      || allowClipboardPermissionCheck(webContents, permission, origin, details)
      || (permission === "media" && allowVoicePermissionCheck(webContents, details))
    ));
  }

  rendererSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };
    const contentType = (responseHeaders["content-type"] || responseHeaders["Content-Type"] || [""])[0] || "";
    if (contentType.includes("text/html") || contentType.includes("application/xhtml+xml")) {
      const cspRo = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' file: blob: data: http: https:",
        "connect-src 'self' http: https: ws: wss:",
        "font-src 'self' blob: data:",
        "frame-src blob: data: http: https:",
        "object-src 'none'",
        "worker-src 'self' blob:",
        "media-src 'self' blob:",
      ].join("; ");
      responseHeaders["Content-Security-Policy-Report-Only"] = [cspRo];
    }
    callback({ responseHeaders });
  });
}

// ---------- JWT 密钥：桌面版"首启自动生成并持久化" ----------
// 与 docker-entrypoint.sh 等价的策略，保证：
//   1. 不使用硬编码密钥（生产安全基线）
//   2. 桌面用户零配置启动
//   3. 每台机器独立随机密钥，且重装/升级后保持一致（存在 userData 下，卸载时默认保留）
//   4. 若用户手动设置了外部 JWT_SECRET（长度 >= 16）则完全尊重，不覆盖
function ensureJwtSecret() {
  const existing = process.env.JWT_SECRET;
  if (existing && existing.length >= 16) {
    console.log("[Electron] JWT_SECRET provided via environment, using as-is");
    return existing;
  }

  const userDataPath = getUserDataPath();
  try {
    fs.mkdirSync(userDataPath, { recursive: true });
  } catch (e) {
    console.error("[Electron] mkdir userData failed:", e?.message || e);
  }
  const secretFile = path.join(userDataPath, ".jwt_secret");

  // 读取已有密钥
  try {
    if (fs.existsSync(secretFile)) {
      const saved = fs.readFileSync(secretFile, "utf8").trim();
      if (saved.length >= 16) {
        console.log("[Electron] JWT_SECRET loaded from", secretFile);
        return saved;
      }
    }
  } catch (e) {
    console.warn("[Electron] read .jwt_secret failed, will regenerate:", e?.message || e);
  }

  // 首次启动：生成 48 字节随机值 → base64（约 64 字符）并持久化
  const secret = crypto.randomBytes(48).toString("base64");
  try {
    fs.writeFileSync(secretFile, secret, { encoding: "utf8", mode: 0o600 });
    // Windows 下 mode 0o600 被忽略，用 NTFS ACL 也足够（userData 本身就是当前用户独占）
    console.log("[Electron] JWT_SECRET auto-generated and stored at", secretFile);
  } catch (e) {
    console.error("[Electron] write .jwt_secret failed (continuing in-memory):", e?.message || e);
  }
  return secret;
}

function getBackendEntry() {
  if (hotUpdate?.bundle) return path.join(hotUpdate.bundle.root, "backend", "dist", "index.js");
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "backend", "dist", "index.js");
  }
  return path.join(__dirname, "..", "backend", "dist", "index.js");
}

/**
 * 当前是否为"Lite-only 发行版"：打包产物内不含 backend。
 *
 * 判断依据：
 *   1. 环境变量 NOWEN_LITE_ONLY=1（CI / 调试可强制声明）
 *   2. 已 packaged 但 backend/dist/index.js 不存在（lite builder.config 剥掉了 backend）
 * 开发环境下始终返回 false，避免误切。
 */
function isLiteOnlyBuild() {
  if (process.env.NOWEN_LITE_ONLY === "1") return true;
  if (!app.isPackaged) return false;
  try {
    return !fs.existsSync(getBackendEntry());
  } catch {
    return false;
  }
}

function getFrontendDist() {
  if (hotUpdate?.bundle) return path.join(hotUpdate.bundle.root, "frontend", "dist");
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "frontend", "dist");
  }
  return path.join(__dirname, "..", "frontend", "dist");
}

// 开发时可复用 `npm run dev:backend` 的后端，避免 Electron full 模式再起一份
// 临时 SQLite 数据库，导致桌面端与 localhost:5173 登录同一账号却看到不同数据。
function getDevelopmentBackendUrl() {
  if (app.isPackaged) return "";
  const raw = String(process.env.NOWEN_DEV_BACKEND_URL || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    console.warn("[Electron] Ignoring invalid NOWEN_DEV_BACKEND_URL");
    return "";
  }
}

// 查找 Node 可执行文件：开发模式和打包后回退均用 Electron 自带 node 模式，确保原生模块 ABI 一致。
function findNodeExecutable() {
  if (app.isPackaged) {
    const platformDir = {
      win32: "win32-x64",
      darwin: process.arch === "arm64" ? "darwin-arm64" : "darwin-x64",
      linux: "linux-x64",
    }[process.platform];

    const exeName = process.platform === "win32" ? "node.exe" : "node";
    const embeddedNode = path.join(
      process.resourcesPath,
      "node",
      platformDir || "",
      exeName
    );
    if (fs.existsSync(embeddedNode)) {
      console.log("[Electron] Using embedded node:", embeddedNode);
      return { cmd: embeddedNode, useElectron: false };
    }

    // 兼容旧目录结构（node 直接放 resources/node/node.exe）
    const legacyNode = path.join(process.resourcesPath, "node", exeName);
    if (fs.existsSync(legacyNode)) {
      console.log("[Electron] Using legacy embedded node:", legacyNode);
      return { cmd: legacyNode, useElectron: false };
    }

    // 兜底：用 Electron 二进制自身以 "node 模式" 运行子进程（ELECTRON_RUN_AS_NODE=1）
    // 这样即使没有打进 node.exe 也能跑，缺点是需要 better-sqlite3 的 .node ABI 与 Electron 的 node 版本一致
    console.warn(
      "[Electron] No embedded node found, fallback to Electron-as-node (set ELECTRON_RUN_AS_NODE=1)"
    );
    return { cmd: process.execPath, useElectron: true };
  }
  return { cmd: process.execPath, useElectron: true };
}

// ---------- 优先使用固定端口；冲突时动态获取空闲端口 ----------
function getFreePort() {
  return new Promise((resolve, reject) => {
    const tryListen = (port, allowFallback, checkBackendBind = false) => {
      const srv = net.createServer();
      srv.unref();
      srv.once("error", (error) => {
        if (allowFallback && (error?.code === "EADDRINUSE" || error?.code === "EACCES")) {
          // Keep the next three ports discoverable by the browser clipper.
          if (port < PREFERRED_BACKEND_PORT + 3) return tryListen(port + 1, true);
          console.warn(
            `[Electron] Preferred backend port ${PREFERRED_BACKEND_PORT} is unavailable (${error.code}); using a random free port instead.`
          );
          tryListen(0, false);
          return;
        }
        reject(error);
      });
      // macOS 允许通配地址与回环地址分别绑定同一端口。主窗口访问 127.0.0.1，
      // 内置后端用默认地址监听，两次检查都通过才能避免连到另一个实例。
      srv.listen({ port, host: checkBackendBind ? undefined : "127.0.0.1" }, () => {
        const address = srv.address();
        const selectedPort = typeof address === "object" && address ? address.port : 0;
        srv.close((error) => {
          if (error) reject(error);
          else if (!checkBackendBind) tryListen(selectedPort, allowFallback, true);
          else resolve(selectedPort);
        });
      });
    };

    tryListen(PREFERRED_BACKEND_PORT, true);
  });
}

// ---------- 健康探测（轮询 /api/health） ----------
// 大库（如 >=100MB / >=500MB）冷启动、WAL 恢复或 Windows Defender 扫描可能超过 30s，
// 按数据库体积弹性放宽启动超时；若后端进程异常退出，stoppedBeforeReady 会立即失败而不会白等。
function resolveBackendStartupTimeoutMs(dbPath) {
  const baseMs = 90000;
  try {
    if (dbPath && fs.existsSync(dbPath)) {
      const sizeBytes = fs.statSync(dbPath).size;
      if (sizeBytes >= 500 * 1024 * 1024) return 180000;
      if (sizeBytes >= 100 * 1024 * 1024) return 120000;
    }
  } catch { /* ignore */ }
  return baseMs;
}

function waitForBackendReady(port, timeoutMs = 90000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(
        { host: "127.0.0.1", port, path: "/api/health", timeout: 1000 },
        (res) => {
          if (res.statusCode === 200) {
            res.resume();
            return resolve();
          }
          res.resume();
          retry();
        }
      );
      req.on("error", retry);
      req.on("timeout", () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`后端启动超时（${timeoutMs}ms）`));
      }
      setTimeout(tick, 300);
    };
    tick();
  });
}

// ---------- Lite 模式：远端可达性探测 ----------
//
// 与 waitForBackendReady 不同：
//   - 远端可能是 https 自签证书，要走 https 模块；
//   - 标准 /api/health 失败后尝试两种常见 /public 改写；
//   - 失败时不立刻 retry，而是给较长间隔（1s），避免在网络中断时狂打目标服务器。
function waitForRemoteReady(remoteUrl, timeoutMs = 15000) {
  if (!remoteUrl) {
    return Promise.reject(new Error("远端 URL 为空（请在'选择服务器'里设置）"));
  }
  let parsed;
  try {
    parsed = new URL(remoteUrl);
  } catch (e) {
    return Promise.reject(new Error(`远端 URL 无效：${remoteUrl}`));
  }

  // 在浏览器端通常用 fetch；Node 主进程这边用 http/https 即可
  const lib = parsed.protocol === "https:" ? require("https") : require("http");
  const baseOpts = {
    host: parsed.hostname,
    port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
    timeout: 3000,
    rejectUnauthorized: false, // 容忍自签
  };
  const pathPrefix = parsed.pathname.replace(/\/+$/, "");
  const healthPaths = [
    `${pathPrefix}/api/health`,
    `${pathPrefix}/public/api/health`,
    `${pathPrefix}/publicapi/health`,
  ];

  const start = Date.now();
  return new Promise((resolve, reject) => {
    let lastErr = null;
    const tryPath = (index) => {
      let settled = false;
      const next = () => {
        if (settled) return;
        settled = true;
        if (index + 1 < healthPaths.length) tryPath(index + 1);
        else retry();
      };
      const req = lib.get({ ...baseOpts, path: healthPaths[index] }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { if (body.length < 4096) body += chunk; });
        res.on("end", () => {
          if (settled) return;
          let payload = null;
          try { payload = JSON.parse(body); } catch { /* 门户 HTML / 反代错误 */ }
          const isNowenPayload = payload?.service === "nowen-note" || typeof payload?.version === "string";
          if (
            res.statusCode >= 200
            && res.statusCode < 300
            && payload?.status === "ok"
            && isNowenPayload
          ) {
            settled = true;
            return resolve();
          }
          lastErr = new Error(
            `HTTP ${res.statusCode}，未检测到 Nowen Note API（可能仍是 NAS 门户或反代路径不正确）`,
          );
          next();
        });
      });
      req.on("error", (e) => {
        lastErr = e;
        next();
      });
      req.on("timeout", () => {
        req.destroy();
        lastErr = new Error("连接超时");
        next();
      });
    };
    const tick = () => tryPath(0);
    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(
          new Error(
            `远端服务无法连接：${remoteUrl}` +
              (lastErr ? `（${lastErr.message}）` : "")
          )
        );
      }
      setTimeout(tick, 1000);
    };
    tick();
  });
}

// 把任意 URL 截成 "host:port" 用于展示（splash / 错误弹窗），失败兜底原串
function safeHost(url) {
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return url || "(未配置)";
  }
}

// Lite 启动失败后的恢复路径：让用户选择"换服务器 / 回到本地模式 / 退出"
async function offerLiteRecovery() {
  const liteOnly = isLiteOnlyBuild();
  const buttons = liteOnly
    ? ["更换服务器…", "退出"]
    : ["更换服务器…", "回到本地模式", "退出"];
  const r = await dialog.showMessageBox({
    type: "warning",
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    title: "无法连接到远端服务",
    message: `远端服务 ${safeHost(currentRemoteUrl)} 当前不可达。`,
    detail: liteOnly
      ? "当前是轻量发行版，只能连接远端服务。你可以更换服务器或退出稍后再试。"
      : "你可以更换服务器、切回内置本地模式，或者退出应用稍后再试。",
  });
  if (r.response === 0) {
    const sel = await openSetupWindow({ initialUrl: currentRemoteUrl });
    if (sel.ok) {
      writeSettings({ mode: "lite", remoteUrl: sel.url });
      await clearWebStorage();
      relaunchApp();
    } else {
      app.quit();
    }
  } else if (!liteOnly && r.response === 1) {
    writeSettings({ mode: "full", remoteUrl: "" });
    await clearWebStorage();
    relaunchApp();
  } else {
    app.quit();
  }
}

// ---------- 启动后端 ----------
// 子进程是否还活着：spawn 失败时没有 pid，退出后 exitCode / signalCode 非空。
function isBackendProcessAlive() {
  const proc = backendProcess;
  return !!proc && proc.pid !== undefined && proc.exitCode === null && proc.signalCode === null;
}

async function startBackend() {
  try {
    await launchBackend();
  } catch (e) {
    // 端口在启动前就已分配，而调用方都用 `!backendPort` 判断"后端还没启动"。
    // 启动失败且子进程已不存在时必须清零，否则之后的重试会跳过启动，
    // 只得到连接失败（BACKEND_UNAVAILABLE），真实原因被掩盖，后端也永远不会再被拉起。
    // 子进程仍活着（只是超过探测时限还没就绪）则保留端口：后续请求会等到它启动完成，
    // 不能在同一个数据库上再起第二个后端。
    if (!isBackendProcessAlive()) {
      backendPort = 0;
      backendProcess = null;
    }
    throw e;
  }
}

async function launchBackend() {
  backendPort = await getFreePort();
  const backendEntry = getBackendEntry();
  const userDataPath = getUserDataPath();
  const dbPath = path.join(userDataPath, "nowen-note.db");
  localAccountCreationAllowed = !fs.existsSync(dbPath);
  const backendCwd = app.isPackaged
    ? path.join(process.resourcesPath)
    : path.join(__dirname, "..");

  // 确保 userData 目录存在（第一次运行时 db 文件所在目录可能不存在）
  try {
    fs.mkdirSync(userDataPath, { recursive: true });
  } catch (e) {
    console.error("[Electron] mkdir userData failed:", e?.message || e);
  }

  // 后端入口文件是否存在？不存在直接抛，避免 30s 超时误导
  if (!fs.existsSync(backendEntry)) {
    throw new Error(`后端入口文件不存在：${backendEntry}`);
  }

  const { cmd: nodeExe, useElectron } = findNodeExecutable();
  console.log("[Electron] Node cmd:", nodeExe, "(useElectron=" + useElectron + ")");
  console.log("[Electron] Backend entry:", backendEntry);
  console.log("[Electron] Backend cwd:", backendCwd);
  console.log("[Electron] Backend port:", backendPort);
  console.log("[Electron] DB path:", dbPath);

  const localAccountSecret = getLocalAccountSecret();
  const spawnEnv = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(backendPort),
    DB_PATH: dbPath,
    NOWEN_DESKTOP_LIBRARY_ID: typeof accountLibraries !== "undefined" && accountLibraries?.active?.id || "",
    ELECTRON_USER_DATA: userDataPath,
    ELECTRON_LOCAL_ACCOUNT_SECRET: localAccountSecret,
    NOWEN_DESKTOP_AI_SESSION: typeof desktopAISession === "string" ? desktopAISession : "",
    FRONTEND_DIST: getFrontendDist(),
    JWT_SECRET: ensureJwtSecret(),
  };
  // 关键：用 Electron 自身跑 node 模式时必须设置这个环境变量
  if (useElectron) spawnEnv.ELECTRON_RUN_AS_NODE = "1";
  // 热更新包里的后端：原生依赖经包内 backend/node_modules 链接从安装目录解析（hot-update/runtime.js）；
  // 安装目录里的 backend/package.json 是旧版本号，用覆盖变量报告实际运行的版本。
  // 这里直接读 globalThis：后端启动这段代码会被单测单独截取运行。
  const runningHotUpdate = globalThis.__nowenHotUpdate;
  if (runningHotUpdate?.bundle) spawnEnv.NOWEN_APP_VERSION_OVERRIDE = runningHotUpdate.bundle.version;

  try {
    backendProcess = spawn(nodeExe, [backendEntry], {
      cwd: backendCwd,
      env: spawnEnv,
      // ipc：关停请求走这条通道（见 shutdownBackendProcess）。
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
  } catch (e) {
    throw new Error(`后端进程 spawn 失败：${e?.message || e}`);
  }

  // spawn 本身异步失败（ENOENT 等）会走 error 事件，必须监听，否则静默
  let spawnErr = null;
  backendProcess.on("error", (err) => {
    spawnErr = err;
    console.error("[Backend] spawn error:", err?.message || err);
  });

  const owner = backendProcess;
  owner.on("message", async (message) => {
    if (owner !== backendProcess || message?.type !== "local-cli-login" || typeof message.id !== "string") return;
    let ok = false;
    if (currentRuntime === "local" && isCliLoginUrl(message.url)) {
      try {
        await shell.openExternal(message.url);
        ok = true;
      } catch { /* Never log authorization URLs. */ }
    }
    if (owner.connected) owner.send({ type: "local-cli-login-result", id: message.id, ok }, () => {});
  });
  backendProcess.stdout.on("data", (d) =>
    console.log("[Backend]", d.toString().trimEnd())
  );
  let databaseUpgrade = null;
  let stderrTail = "";
  backendProcess.stderr.on("data", (d) => {
    const text = d.toString();
    // 数据库比代码新时，后端在初始化数据库前抛出 DatabaseUpgradeRequiredError 并打印这句后退出（退出码 1；
    // Docker 的 startup-check.js 则以 78 退出）。留一段尾巴再匹配，防止这句被拆进两个数据块。
    stderrTail = (stderrTail + text).slice(-4096);
    const match = /数据库版本 (\d+) 高于当前程序支持的 (\d+)/.exec(stderrTail);
    if (match) databaseUpgrade = { databaseVersion: Number(match[1]), supportedVersion: Number(match[2]) };
    console.error("[Backend Error]", text.trimEnd());
  });
  backendProcess.on("exit", (code, signal) => {
    console.error(
      `[Backend] Exited code=${code} signal=${signal || ""}${spawnErr ? " err=" + spawnErr.message : ""}`
    );
    backendProcess = null;
  });

  // Clipper Native Host 需要知道本次 Backend 的端口。
  // 首选端口被占用时会动态回退，因此仍须落盘实际端口；未配对时 token 为空。
  try {
    // 只有完整版带 asar 外的 Native Messaging 资源，启动本地后端时才加载。
    clipperHost ??= require(app.isPackaged
      ? path.join(process.resourcesPath, "clipper", "clipper-host.js")
      : "./clipper-host");
    clipperHost.setRuntimeDir(userDataPath);
    clipperHost.publishRuntime({ port: backendPort, token: "" });
  } catch (e) {
    console.warn("[Electron] publish clipper runtime failed:", e?.message || e);
  }

  // 注册 Native Messaging 清单，让浏览器扩展能发现并唤起本机 Desktop。
  //
  // 每次启动都注册而不是只在安装时做一次：便携版与 AppImage 的可执行
  // 路径会随目录移动而变化，清单里的旧路径会让浏览器拉起不存在的程序。
  //
  // 失败只降级剪藏（用户需先手动打开 Desktop），绝不影响应用启动。
  if (clipperHost) {
    try {
      registerClipperNativeHost();
    } catch (e) {
      console.warn("[Electron] register clipper native host failed:", e?.message || e);
    }
  }

  // 轮询健康端点，确认服务真正就绪。
  // 子进程在探测通过前退出（原生模块加载失败等）或根本没能 spawn 时立即失败：
  // 探测本身只会等满 30 秒并报"启动超时"，每次重试都白等，真实原因也被盖住。
  const child = backendProcess;
  const stoppedBeforeReady = new Promise((_, reject) => {
    child.once("exit", (code, signal) => {
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        const error = new Error(`后端进程已退出（code=${code} signal=${signal || ""}）`);
        if (code === 78 || databaseUpgrade) Object.assign(error, { code: "DATABASE_UPGRADE_REQUIRED", databaseUpgrade });
        reject(error);
      };
      // exit 事件可能早于最后一段 stderr：读完（最多等 1 秒）再判断是不是数据库比代码新。
      const stderr = child.stderr;
      if (!stderr || stderr.readableEnded || stderr.destroyed) return settle();
      const timer = setTimeout(settle, 1000);
      const drained = () => {
        clearTimeout(timer);
        settle();
      };
      stderr.once("end", drained);
      stderr.once("close", drained);
    });
    child.once("error", () => reject(new Error("后端进程未能启动")));
  });
  try {
    await Promise.race([waitForBackendReady(backendPort, resolveBackendStartupTimeoutMs(dbPath)), stoppedBeforeReady]);
  } catch (e) {
    // 附带 spawn 错误信息一起抛给 UI 弹窗
    if (spawnErr) {
      throw new Error(`${e.message}；子进程启动错误：${spawnErr.message}`);
    }
    throw e;
  }
}

/**
 * 注册 Clipper Native Messaging 宿主。
 *
 * 浏览器按清单里的 path 拉起宿主进程，所以 path 必须指向一个
 * **不依赖 Electron API** 的可执行入口。
 *
 * 打包后：应用自带的 Electron 可执行文件 + ELECTRON_RUN_AS_NODE 环境变量
 * 无法通过清单传递，因此改为让清单直接指向宿主脚本，
 * 由系统 node 或随包分发的 node 执行。
 *
 * 开发态：直接用当前 node 可执行 + 脚本路径，方便本地联调。
 *
 * allowedExtensionIds 从环境变量读取，未配置时留空 ——
 * 空列表意味着暂无扩展获得授权，比写死一个错误 ID 更安全。
 */
function registerClipperNativeHost() {
  // 打包态必须用 asar 外的副本：浏览器 spawn 的是真实文件路径，
  // 而 asar 是虚拟归档，外部进程无法从中执行脚本。
  // 这两份由 builder.base.config.js 的 extraResources 复制到 resources/clipper/。
  const hostScript = app.isPackaged
    ? path.join(process.resourcesPath, "clipper", "clipper-native-host.js")
    : path.join(__dirname, "clipper-native-host.js");

  // 清单的 path 必须指向可直接执行的文件。.js 本身不可执行，
  // 因此生成一个平台启动器（Windows 用 .cmd，其他平台用 sh 脚本），
  // 由它带上 Electron 自带的 node 运行时去跑宿主脚本 ——
  // 这样用户机器上没装 Node 也能剪藏。
  const executablePath = clipperHost.ensureHostLauncher({
    dir: getUserDataPath(),
    hostScript,
    nodeExecutable: process.execPath,
    // ELECTRON_RUN_AS_NODE 让 Electron 可执行退化为纯 node，
    // 避免宿主进程意外拉起一个 GUI 窗口。
    runAsNode: true,
    // Desktop 未运行时宿主要能把它拉起来。
    // 打包态与开发态 process.execPath 都指向可启动应用的可执行文件，
    // 因此无需分支。
    desktopExecutable: process.execPath,
  });

  const ids = (process.env.NOWEN_CLIPPER_EXTENSION_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  const result = clipperHost.ensureNativeHostRegistered({
    executablePath,
    allowedExtensionIds: ids,
  });
  console.log(
    `[Electron] clipper native host: installed=${result.installed.length}` +
      ` failed=${result.failed.length}`
  );
  return result;
}

// 后端自己最多用 3 秒关停（Yjs 落盘、插件 dispose、WAL checkpoint），这里多留一点余量。
const BACKEND_GRACEFUL_EXIT_MS = 5000;
// 正在关停的后端；before-quit 等它退出后才让应用退出。
let backendExit = null;

/**
 * Windows 上 kill() 会直接结束进程，后端收不到 SIGTERM，来不及落盘。
 * 所以先经 IPC 请求后端自行关停，超时仍未退出再强制结束。
 */
function shutdownBackendProcess(proc, timeoutMs = BACKEND_GRACEFUL_EXIT_MS) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
    let timer = null;
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    proc.once("exit", finish);
    proc.once("error", finish);
    let asked = false;
    try {
      if (proc.connected) {
        proc.send({ type: "nowen:shutdown" });
        asked = true;
      }
    } catch {
      /* 通道已断开，直接结束 */
    }
    if (!asked) {
      try { proc.kill(); } catch { /* ignore */ }
    }
    timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      finish();
    }, timeoutMs);
  });
}

function stopBackend() {
  // 先清理 Clipper 运行时文件：否则扩展会连到已失效的端口并长时间等待。
  try { clipperHost?.clearRuntime(); } catch { /* ignore */ }
  if (backendProcess) {
    const proc = backendProcess;
    backendProcess = null;
    const exited = shutdownBackendProcess(proc).finally(() => {
      if (backendExit === exited) backendExit = null;
    });
    backendExit = exited;
  }
  return backendExit || Promise.resolve();
}

function stopBackendForMigration() {
  const proc = backendProcess;
  if (!proc) return Promise.resolve();
  backendProcess = null;
  return shutdownBackendProcess(proc);
}

// ---------- Phase A: 桌面零登录的本地账号自动准备 ----------
//
// 设计：
//   - full 模式下，backend 起来后向自身 localhost:port 走受保护的 bootstrap；
//     用户名固定为 "desktop"，密码用 userData/.local_account_secret 持久化的 32B base64。
//   - 首次启动仅创建缺失的 desktop 管理员账号；已存在账号绝不在启动时改密或提权。
//   - 拿到 token 后缓存在主进程，preload 通过 ipcMain "desktop:get-local-auth" 暴露给前端。
//   - 失败不抛：renderer 拿不到 localAuth 就走原本的登录页，相当于"零登录"功能未生效。
//
// 安全性说明：
//   - 这个账号只在 127.0.0.1 上可用（backend 默认 listen 127.0.0.1），不暴露公网；
//   - 密码秘密存在 userData 下，权限 0600；用户磁盘被人物理拿到时本就不再是 trust boundary。
//   - 用户随时可以从 App 内"账号设置 → 切换账号"绕回手动登录路径。
function getLocalAccountSecret() {
  const userDataPath = getUserDataPath();
  const f = path.join(userDataPath, ".local_account_secret");
  try {
    if (fs.existsSync(f)) {
      const v = fs.readFileSync(f, "utf8").trim();
      if (v.length >= 16) return v;
    }
  } catch (e) {
    console.warn("[Electron] read .local_account_secret failed:", e?.message || e);
  }
  const secret = crypto.randomBytes(32).toString("base64");
  try {
    fs.mkdirSync(userDataPath, { recursive: true });
    fs.writeFileSync(f, secret, { encoding: "utf8", mode: 0o600 });
  } catch (e) {
    console.error("[Electron] write .local_account_secret failed:", e?.message || e);
  }
  return secret;
}

function getLocalLoginServerUrl() {
  return backendPort > 0 ? `http://127.0.0.1:${backendPort}` : "";
}

// 简易 JSON POST：只在 127.0.0.1:backendPort 上用，5s 超时
function localApiRequest(pathname, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const data = body == null ? "" : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: backendPort,
        path: `/api${pathname}`,
        method: "POST",
        timeout: 5000,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
          ...extraHeaders,
        },
      },
      (res) => {
        let chunks = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (chunks += c));
        res.on("end", () => {
          let parsed = null;
          try { parsed = chunks ? JSON.parse(chunks) : null; } catch { /* ignore */ }
          resolve({ status: res.statusCode || 0, data: parsed });
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(new Error("timeout")); });
    if (data) req.write(data);
    req.end();
  });
}

async function provisionLocalAdminAccount(username, password) {
  const response = await localApiRequest(
    "/auth/desktop/reset-local",
    { username, password },
    { "X-Nowen-Desktop-Secret": password },
  );
  if (response.status !== 200 || !response.data?.token || response.data?.user?.role !== "admin") {
    return null;
  }
  return {
    token: response.data.token,
    refreshToken: response.data.refreshToken,
    user: response.data.user,
  };
}

async function ensureLocalAccount() {
  localAuthBootstrapSucceeded = false;
  localAuthBootstrapError = null;
  if (isLiteOnlyBuild()) return null;
  if (!backendPort) return null;

  const password = getLocalAccountSecret();
  // 密码不匹配、锁定、限流或网络错误都不会触发 reset-local。
  const result = await requestLocalAccountBootstrap(localApiRequest, password, localAccountCreationAllowed);
  hasRenamedAccount = result.hasRenamedAccount === true;
  localAuthBootstrapError = result.reason;
  if (result.account) {
    localAuthBootstrapSucceeded = true;
    console.log("[Electron] local desktop admin login OK");
    return result.account;
  }
  console.warn("[Electron] local desktop auto-login unavailable:", result.reason);
  return null;
}

async function resetLocalAccountAuth() {
  if (isLiteOnlyBuild()) return { ok: false, error: "not-full-build" };
  if (!backendPort) return { ok: false, error: "backend-not-ready" };
  const password = getLocalAccountSecret();
  try {
    const account = await provisionLocalAdminAccount("desktop", password);
    if (account) {
      localAuthCache = account;
      localAuthBootstrapSucceeded = true;
      localAuthBootstrapError = null;
      return { ok: true, ...account };
    }
    return { ok: false, error: "local-admin-provisioning-failed" };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

// ---------- 启动闪屏 ----------
function createSplash(message) {
  const hint = message || "正在启动本地服务";
  splashWindow = new BrowserWindow({
    width: 420,
    height: 260,
    frame: false,
    resizable: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: "#0D1117",
    // SEC-ELECTRON-01-B: 显式安全参数
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  // SEC-ELECTRON-01-C-B2-B3: 禁止 data URL 窗口打开新窗口
  splashWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const html = `
    <html><head><style>
      html,body{margin:0;height:100%;background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;
        display:flex;align-items:center;justify-content:center;border-radius:12px;overflow:hidden;}
      .box{text-align:center}
      .title{font-size:22px;font-weight:600;margin-bottom:10px;letter-spacing:1px}
      .hint{font-size:13px;color:#7d8590}
      .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#58a6ff;margin:0 3px;
        animation:b 1.2s infinite ease-in-out both}
      .dot:nth-child(2){animation-delay:.15s}.dot:nth-child(3){animation-delay:.3s}
      @keyframes b{0%,80%,100%{transform:scale(.5);opacity:.4}40%{transform:scale(1);opacity:1}}
    </style></head><body><div class="box">
      <div class="title">Nowen Note</div>
      <div class="hint">${hint} <span class="dot"></span><span class="dot"></span><span class="dot"></span></div>
    </div></body></html>`;
  splashWindow.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
}

function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.close();
  }
  splashWindow = null;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildMainWindowErrorHtml({ title, message, details = [] }) {
  const rows = details
    .filter((row) => row && row.value !== undefined && row.value !== null && row.value !== "")
    .map(
      (row) => `
        <div class="row">
          <div class="key">${escapeHtml(row.label)}</div>
          <div class="value">${escapeHtml(row.value)}</div>
        </div>`
    )
    .join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    html,body{margin:0;min-height:100vh;background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif}
    body{display:flex;align-items:center;justify-content:center;padding:28px;box-sizing:border-box}
    .box{width:min(760px,100%);border:1px solid #30363d;border-radius:8px;background:#161b22;padding:24px;box-sizing:border-box}
    .title{font-size:20px;font-weight:600;margin-bottom:10px}
    .message{font-size:14px;color:#c9d1d9;line-height:1.6;margin-bottom:18px}
    .row{display:grid;grid-template-columns:150px minmax(0,1fr);gap:12px;border-top:1px solid #30363d;padding:10px 0}
    .key{font-size:12px;color:#8b949e}
    .value{font-size:12px;color:#E6EDF3;word-break:break-word;white-space:pre-wrap}
    button{margin-top:18px;padding:8px 18px;border-radius:6px;border:1px solid #30363d;background:#21262d;color:#E6EDF3;cursor:pointer;font-size:13px}
    button:hover{background:#30363d}
  </style></head><body><div class="box">
    <div class="title">${escapeHtml(title)}</div>
    <div class="message">${escapeHtml(message)}</div>
    ${rows}
    <button onclick="window.location.href='${MAIN_WINDOW_RELOAD_URL}'">重新加载应用</button>
  </div></body></html>`;
}

function loadMainWindowErrorPage(win, payload) {
  if (!win || win.isDestroyed()) return;
  const html = buildMainWindowErrorHtml(payload);
  win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch((e) => {
    console.error("[main-window] failed to load local error page:", e?.message || e);
  });
}

// ---------- 关于窗口 ----------
function openAboutWindow() {
  const about = new BrowserWindow({
    width: 360,
    height: 240,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow || undefined,
    modal: true,
    title: "关于 Nowen Note",
    backgroundColor: "#0D1117",
    // SEC-ELECTRON-01-B: 显式安全参数
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  // SEC-ELECTRON-01-C-B2-B3: 禁止 data URL 窗口打开新窗口
  about.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const html = `
    <html><head><style>
      html,body{margin:0;height:100%;background:#0D1117;color:#E6EDF3;
        font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;}
      .box{text-align:center;padding:20px}
      .title{font-size:20px;font-weight:600;margin-bottom:6px}
      .ver{font-size:13px;color:#7d8590;margin-bottom:16px}
      .desc{font-size:12px;color:#8b949e;line-height:1.6}
    </style></head><body><div class="box">
      <div class="title">Nowen Note</div>
      <div class="ver">v${app.getVersion()}</div>
      <div class="desc">一款现代化的笔记应用<br/>© Nowen</div>
    </div></body></html>`;
  about.setMenuBarVisibility(false);
  about.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
}

// ---------- 主窗口 ----------
function applyMenuBarPreference() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (process.platform === "darwin") return;
  const hide = !!currentHideMenuBar;
  try {
    mainWindow.setAutoHideMenuBar(hide);
    mainWindow.setMenuBarVisibility(!hide);
  } catch (e) {
    console.warn("[menu] apply menu bar preference failed:", e?.message || e);
  }
}

function createWindow() {
  const isMac = process.platform === "darwin";
  const hideMenuBar = !isMac && !!currentHideMenuBar;
  const preloadPath = path.join(__dirname, "preload.js");
  const restoredWindowState = resolveWindowBounds(
    readSettings().windowState,
    screen.getAllDisplays().map((display) => display.workArea),
    screen.getPrimaryDisplay().workArea,
  );

  // macOS 原生观感：
  //   - hiddenInset 把 Traffic Light 嵌入工具栏，不占独立标题栏；
  //   - vibrancy: 'sidebar' 启用系统级毛玻璃（配合前端 macOS 皮肤效果最佳）；
  //   - visualEffectState: 'active' 避免窗口失焦后毛玻璃褪色导致"发灰"。
  //   - trafficLightPosition: { x: 14, y: 16 } 让红黄绿三灯垂直居中于 44px 顶栏区域。
  // 注：仅 macOS 生效；Windows/Linux 保持原有无边框策略（默认），避免踩 Mica/Acrylic 的坑。
  const macWindowOpts = isMac
    ? {
        titleBarStyle: "hiddenInset",
        trafficLightPosition: { x: 14, y: 16 },
        vibrancy: "sidebar",
        visualEffectState: "active",
        transparent: false, // 开启 vibrancy 时 backgroundColor 可设半透明或不设
      }
    : {};

  mainWindow = new BrowserWindow({
    ...restoredWindowState.bounds,
    minWidth: 900,
    minHeight: 600,
    title: "Nowen Note",
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: isMac ? "#00000000" : "#0D1117",
    show: false,
    autoHideMenuBar: hideMenuBar,
    ...macWindowOpts,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      session: currentRendererSession || session.defaultSession,
      nodeIntegrationInSubFrames: false,
      // sandbox 不能开：preload 使用 require("electron")，sandbox 下 require 不可用
      preload: preloadPath,
      additionalArguments: isLiteOnlyBuild() ? ["--nowen-lite-only"] : [],
    },
  });

  // SEC-ELECTRON-01-B-RV1: 注册主窗口 webContents.id 用于 IPC sender 校验
  setTrustedMainWindowId(mainWindow.webContents.id);
  attachEncryptedAutoLock(mainWindow);
  registerTextContextMenu(mainWindow, Menu, {
    getLocale: getActiveLocale,
  });
  const restoreWindowState = () => {
    if (restoredWindowState.maximized) mainWindow.maximize();
    attachWindowStatePersistence(mainWindow, (windowState) => {
      try {
        writeSettings({ windowState });
      } catch (error) {
        console.warn("[window-state] persist failed:", error?.message || error);
      }
    });
  };
  let hasShownMainWindow = false;
  if (keepMainWindowHidden) {
    // maximize() 会让隐藏的窗口直接显示出来，推迟到托盘、Dock 或配对请求首次显示窗口时再恢复
    mainWindow.once("show", () => {
      keepMainWindowHidden = false;
      hasShownMainWindow = true;
      restoreWindowState();
    });
  } else {
    restoreWindowState();
  }
  let loadingErrorPage = false;
  let recoveringRenderer = false;
  const rendererRecoveryGate = createRendererRecoveryGate({
    maxAttempts: 2,
    windowMs: 60_000,
  });
  const revealMainWindow = (reason) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (hasShownMainWindow || keepMainWindowHidden) return;
    hasShownMainWindow = true;
    closeSplash();
    if (clipperLaunch) {
      // 由浏览器拉起的进程不在前台，普通的 show/focus 带不到最前面
      bringWindowToFront(mainWindow, app);
    } else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    console.log(
      `[main-window] reveal reason=${reason} url=${mainWindow.webContents.getURL()}`
    );
  };
  const startupRevealTimer = setTimeout(() => {
    console.warn(
      `[main-window] startup-timeout url=${mainWindow?.webContents?.getURL?.() || ""}`
    );
    revealMainWindow("startup-timeout");
  }, 10000);
  startupRevealTimer.unref?.();

  // 根据当前运行时决定 API 目标：
  //   runtime=local  → 本机后端 http://127.0.0.1:{backendPort}
  //   runtime=remote → 用户在 setup 窗里选择并写入 settings.json 的 remoteUrl
  //
  // Phase 1 起改用 runtime 而非 mode 判定。当前 runtime 由 legacy mode 派生
  // （full→local，lite→remote），因此本次改造行为完全等价；等 Lite 迁移能力
  // 就绪后，Lite 用户迁移完成即自然走 localhost，无需再改这里。
  //
  // 重要：桌面客户端永远加载本地 frontend/dist，而不是远端服务器页面。
  // 这样服务端即使开启「API-only / 关闭网页端」也不会影响 PC 客户端。
  const developmentBackendUrl = getDevelopmentBackendUrl();
  const useRemoteRuntime = currentRuntime === "remote" && currentRemoteUrl;
  const targetUrl = useRemoteRuntime
    ? currentRemoteUrl
    : developmentBackendUrl || `http://127.0.0.1:${backendPort}`;
  const frontendIndex = path.join(getFrontendDist(), "index.html");
  const frontendIndexExists = fs.existsSync(frontendIndex);
  if (frontendIndexExists) {
    taskWidgetSurface = pathToFileURL(frontendIndex);
    taskWidgetSurface.searchParams.set("serverUrl", targetUrl);
  } else if (!app.isPackaged && currentMode !== "lite") {
    taskWidgetSurface = targetUrl;
  }
  quickNoteDefaultApiBase = `${String(targetUrl).replace(/\/+$/, "")}/api`;
  const preloadExists = fs.existsSync(preloadPath);
  console.log(
    `[main-window] resourcesPath=${process.resourcesPath || ""} ` +
      `frontendIndex=${frontendIndex} exists=${frontendIndexExists} ` +
      `preload=${preloadPath} exists=${preloadExists} ` +
      `targetUrl=${targetUrl} mode=${currentMode} runtime=${currentRuntime} packaged=${app.isPackaged}` +
      (developmentBackendUrl ? " devBackend=external" : "")
  );
  const loadApplicationSurface = () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return Promise.reject(new Error("MAIN_WINDOW_DESTROYED"));
    }
    if (frontendIndexExists) {
      return mainWindow.loadFile(frontendIndex, { query: { serverUrl: targetUrl } });
    }
    if (!app.isPackaged && currentMode !== "lite") {
      return mainWindow.loadURL(targetUrl);
    }
    return Promise.reject(new Error("MAIN_WINDOW_FRONTEND_MISSING"));
  };
  const handleInitialLoadError = (err) => {
    console.error("[main-window] initial load failed:", err?.stack || err?.message || err);
    if (!loadingErrorPage) {
      loadingErrorPage = true;
      loadMainWindowErrorPage(mainWindow, {
        title: "Nowen Note 窗口加载失败",
        message: "主窗口初始资源加载失败。应用已打开诊断页，避免只剩后台进程。",
        details: [
          { label: "error", value: err?.stack || err?.message || err },
          { label: "currentURL", value: mainWindow.webContents.getURL() },
          { label: "frontendIndex", value: frontendIndex },
          { label: "frontendIndex exists", value: String(fs.existsSync(frontendIndex)) },
          { label: "preload", value: preloadPath },
          { label: "preload exists", value: String(fs.existsSync(preloadPath)) },
          { label: "targetUrl", value: targetUrl },
          { label: "logs", value: getLogDir() },
          { label: "data", value: getUserDataPath() },
        ],
      });
    }
    revealMainWindow("initial-load-error");
  };
  const reloadMainApplication = (reason) => {
    if (!mainWindow || mainWindow.isDestroyed() || recoveringRenderer) return;
    recoveringRenderer = true;
    loadingErrorPage = false;
    console.warn(`[main-window] renderer recovery start reason=${reason}`);
    loadApplicationSurface()
      .then(() => {
        console.log(`[main-window] renderer recovery succeeded reason=${reason}`);
      })
      .catch((error) => {
        console.error(
          `[main-window] renderer recovery failed reason=${reason}:`,
          error?.stack || error?.message || error
        );
        handleInitialLoadError(error);
      })
      .finally(() => {
        recoveringRenderer = false;
      });
  };
  if (frontendIndexExists) {
    // 桌面客户端始终加载本地 UI，远程地址作为 API base 通过 query 参数传入
    mainWindow
      .loadFile(frontendIndex, { query: { serverUrl: targetUrl } })
      .catch(handleInitialLoadError);
  } else if (app.isPackaged || currentMode === "lite") {
    // packaged / lite 包缺前端时直接展示本地错误页，不要静默落到远端或隐藏窗口。
    loadingErrorPage = true;
    loadMainWindowErrorPage(mainWindow, {
      title: "Nowen Note 客户端资源缺失",
      message: "本地前端文件未找到。请重新安装 Nowen Note，或检查安装包是否完整。",
      details: [
        { label: "frontendIndex", value: frontendIndex },
        { label: "frontendIndex exists", value: String(frontendIndexExists) },
        { label: "preload", value: preloadPath },
        { label: "preload exists", value: String(preloadExists) },
        { label: "targetUrl", value: targetUrl },
        { label: "mode", value: currentMode },
        { label: "resourcesPath", value: process.resourcesPath || "" },
        { label: "logs", value: getLogDir() },
        { label: "data", value: getUserDataPath() },
      ],
    });
    revealMainWindow("frontend-missing");
  } else {
    // full 模式 dev 环境：加载本地 dev server
    mainWindow.loadURL(targetUrl).catch(handleInitialLoadError);
  }
  applyMenuBarPreference();

  // ---------- macOS：全屏进出时通知 renderer 调整 Traffic Light 让位 ----------
  // 全屏模式下 Traffic Light 自动隐藏，顶部 72px 左 padding 应回收；离开全屏再恢复。
  // 通过 dom.document.documentElement[data-fullscreen] 驱动 CSS 分支，避免轮询。
  if (isMac) {
    const notifyFullscreen = (value) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents
          .executeJavaScript(
            `document.documentElement.setAttribute("data-fullscreen", "${value ? "1" : "0"}")`
          )
          .catch(() => { /* 页面可能还未就绪，忽略 */ });
      }
    };
    mainWindow.on("enter-full-screen", () => notifyFullscreen(true));
    mainWindow.on("leave-full-screen", () => notifyFullscreen(false));
    mainWindow.webContents.on("did-finish-load", () => {
      notifyFullscreen(mainWindow.isFullScreen());
    });
  }

  mainWindow.once("ready-to-show", () => {
    revealMainWindow("ready-to-show");
  });

  mainWindow.webContents.on("did-finish-load", () => {
    revealMainWindow("did-finish-load");
  });

  mainWindow.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) {
      taskWidget.close();
      quickNote.close();
    }
  });

  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      console.error(
        `[main-window] did-fail-load code=${errorCode} desc=${errorDescription} ` +
          `url=${validatedURL} isMainFrame=${isMainFrame}`
      );
      if (recoveringRenderer) {
        console.warn(
          `[main-window] did-fail-load during renderer recovery code=${errorCode} ` +
            `desc=${errorDescription} url=${validatedURL}`
        );
        return;
      }
      if (!isMainFrame || loadingErrorPage) {
        revealMainWindow("did-fail-load");
        return;
      }
      loadingErrorPage = true;
      loadMainWindowErrorPage(mainWindow, {
        title: "Nowen Note 窗口加载失败",
        message: "主窗口资源加载失败。应用已打开诊断页，方便定位安装包资源、前端或本地服务问题。",
        details: [
          { label: "errorCode", value: String(errorCode) },
          { label: "errorDescription", value: errorDescription },
          { label: "validatedURL", value: validatedURL },
          { label: "currentURL", value: mainWindow.webContents.getURL() },
          { label: "frontendIndex", value: frontendIndex },
          { label: "frontendIndex exists", value: String(fs.existsSync(frontendIndex)) },
          { label: "preload", value: preloadPath },
          { label: "preload exists", value: String(fs.existsSync(preloadPath)) },
          { label: "targetUrl", value: targetUrl },
          { label: "logs", value: getLogDir() },
          { label: "data", value: getUserDataPath() },
        ],
      });
      revealMainWindow("did-fail-load");
    }
  );

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    const currentURL = mainWindow?.webContents?.getURL?.() || "";
    console.error("[main-window] render-process-gone:", details);
    if (recoveringRenderer || getIsQuitting()) {
      console.warn(
        `[main-window] ignore render-process-gone during ` +
          `${getIsQuitting() ? "shutdown" : "active-recovery"}`
      );
      return;
    }
    const recovery = loadingErrorPage
      ? { recover: false, reason: "error-page-active", attempt: 0 }
      : rendererRecoveryGate.consume(details);

    if (recovery.recover) {
      console.warn(
        `[main-window] auto-recover renderer attempt=${recovery.attempt} ` +
          `reason=${details?.reason || "unknown"} exitCode=${details?.exitCode ?? ""}`
      );
      reloadMainApplication(`render-process-gone:${details?.reason || "unknown"}`);
      revealMainWindow("render-process-recovery");
      return;
    }

    if (!loadingErrorPage) {
      loadingErrorPage = true;
      loadMainWindowErrorPage(mainWindow, {
        title: "Nowen Note 渲染进程异常",
        message: "主窗口渲染进程连续退出或无法安全恢复。请点击“重新加载应用”；若仍失败，请重启客户端并提供日志。",
        details: [
          { label: "reason", value: details?.reason },
          { label: "exitCode", value: details?.exitCode },
          { label: "recovery", value: recovery.reason },
          { label: "currentURL", value: currentURL },
          { label: "logs", value: getLogDir() },
          { label: "data", value: getUserDataPath() },
        ],
      });
    }
    revealMainWindow("render-process-gone");
  });

  mainWindow.webContents.on("unresponsive", () => {
    console.warn("[main-window] unresponsive url=" + mainWindow.webContents.getURL());
    revealMainWindow("unresponsive");
  });
  mainWindow.webContents.on("responsive", () => {
    console.log("[main-window] responsive url=" + mainWindow.webContents.getURL());
  });
  mainWindow.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    console.log(
      `[main-window] console-message level=${level} source=${sourceId}:${line} ${message}`
    );
  });
  mainWindow.webContents.on("preload-error", (_event, failedPreloadPath, error) => {
    console.error(
      `[main-window] preload-error path=${failedPreloadPath} error=${error?.stack || error?.message || error}`
    );
    if (!loadingErrorPage) {
      loadingErrorPage = true;
      loadMainWindowErrorPage(mainWindow, {
        title: "Nowen Note Preload 加载失败",
        message: "主窗口 preload 脚本加载失败。桌面端桥接能力不可用，请根据下面路径和日志排查安装包。",
        details: [
          { label: "preload", value: failedPreloadPath || preloadPath },
          { label: "preload exists", value: String(fs.existsSync(preloadPath)) },
          { label: "error", value: error?.stack || error?.message || error },
          { label: "currentURL", value: mainWindow.webContents.getURL() },
          { label: "logs", value: getLogDir() },
          { label: "data", value: getUserDataPath() },
        ],
      });
    }
    revealMainWindow("preload-error");
  });

  // SEC-ELECTRON-01-C-B1: 主窗口 navigation 拦截
  // 防止 renderer 通过 window.location、恶意链接、脚本跳转等方式把主窗口导航到非应用页面
  mainWindow.webContents.on("will-navigate", (event, navigationUrl) => {
    if (navigationUrl === MAIN_WINDOW_RELOAD_URL && loadingErrorPage) {
      event.preventDefault();
      reloadMainApplication("diagnostic-page-button");
      return;
    }
    const currentUrl = mainWindow.webContents.getURL();
    if (isAllowedMainWindowNavigation(navigationUrl, currentUrl)) {
      return; // 允许内部导航
    }

    // 阻止主窗口跳转
    event.preventDefault();

    // 外部 http/https/mailto 走安全外链打开
    if (isAllowedExternalUrl(navigationUrl)) {
      shell.openExternal(navigationUrl);
    } else {
      console.warn("[main] blocked main window navigation to unsafe URL:", navigationUrl);
    }
  });

  // 插件界面 iframe 不能自行跳转到别的地址（见 security.js）。
  attachPluginFrameGuard(mainWindow.webContents, () => console.warn("[main] blocked plugin frame navigation"));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // SEC-ELECTRON-01-B1: 使用 URL parser 验证协议，只允许安全协议
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url);
    } else {
      // SEC-ELECTRON-01-B-RV1: 日志脱敏，不输出完整 URL
      try {
        console.warn("[main] blocked external URL protocol:", new URL(url).protocol);
      } catch {
        console.warn("[main] blocked external URL with invalid format");
      }
    }
    return { action: "deny" };
  });

  // 关闭按钮：最小化到托盘，而不是直接退出
  mainWindow.on("close", (e) => {
    if (!getIsQuitting()) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on("closed", () => {
    clearTimeout(startupRevealTimer);
    taskWidget.close();
    quickNote.close();
    taskWidgetSurface = null;
    mainWindow = null;
  });
}

// ---------- 启动失败弹窗 ----------
function tailLogFile(lines = 20) {
  try {
    const dir = getLogDir();
    if (!dir || !fs.existsSync(dir)) return "";
    const files = fs
      .readdirSync(dir)
      .filter((n) => n.startsWith("main-") && n.endsWith(".log"))
      .sort();
    if (files.length === 0) return "";
    const latest = path.join(dir, files[files.length - 1]);
    const content = fs.readFileSync(latest, "utf8");
    const arr = content.split(/\r?\n/).filter(Boolean);
    return arr.slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/**
 * 本地数据库比当前代码新（多半是热更新包升级过数据库后又被退回）：只给出安全的出口，
 * 不启动后端、不打开主界面，数据原样保留（DCC-013）。
 */
async function showDatabaseUpgradeGuard(err) {
  closeSplash();
  hotUpdate?.reportEnvironmentFailure("database-upgrade-required");
  const info = err?.databaseUpgrade || null;
  const detail =
    "这台电脑上的笔记数据已被更新的版本升级过" +
    (info ? `（数据版本 ${info.databaseVersion}，当前版本最高支持 ${info.supportedVersion}）` : "") +
    "。为了不损坏数据，当前版本不会读写它。你的数据仍然完整地保存在本机：\n" +
    getUserDataPath();
  const canRetry = Boolean(hotUpdate?.getStatus().enabled);
  for (;;) {
    const buttons = [...(canRetry ? ["获取最新版本"] : []), "下载最新安装包", "退出"];
    const { response } = await dialog.showMessageBox({
      type: "warning",
      title: "Nowen Note",
      message: "需要更新后才能打开本机数据",
      detail,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    });
    const choice = buttons[response];
    if (choice === "获取最新版本") {
      // 新包可能曾被回退屏蔽，但它可能是唯一能打开这份数据的版本，允许用户主动再试。
      const status = await hotUpdate.check({ manual: true, retryBlocked: true });
      if (status.phase === "ready" && hotUpdate.apply()) return;
      await dialog.showMessageBox({
        type: "info",
        title: "Nowen Note",
        message: status.message || "暂时没有可用的新版本",
        detail: "可以下载最新安装包，安装后重新打开。",
        buttons: ["好"],
      });
    } else if (choice === "下载最新安装包") {
      await shell.openExternal(buildReleaseDownloadUrl()).catch(() => undefined);
    } else {
      app.quit();
      return;
    }
  }
}

function showStartupError(err) {
  closeSplash();
  const logDir = getLogDir();
  const tail = tailLogFile(20);
  const isLite = currentMode === "lite";
  const detail =
    (isLite
      ? `连接远端服务失败：${currentRemoteUrl}\n\n`
      : `本地服务未能正常启动。\n\n`) +
    `${err?.message || err}\n\n` +
    (tail ? `— 最近日志（尾 20 行）—\n${tail}\n\n` : "") +
    `日志目录：\n${logDir}\n\n` +
    `数据目录：\n${getUserDataPath()}`;
  dialog.showErrorBox(
    isLite ? "Nowen Note 连接失败" : "Nowen Note 启动失败",
    detail
  );
}

// ---------- 模式切换 ----------
//
// 设计：
//   - 切换 = 写 settings.json + relaunch + exit。
//     不在运行时"热切换"，因为：
//       1) full → lite 时要杀 backend、关 SQLite，重新初始化窗口/IPC，复杂度高；
//       2) lite → full 时要重新跑 startBackend()，且 renderer 已经登录到远端，
//          各种缓存（cookie/localStorage/IndexedDB）会和本地后端冲突。
//     重启是最干净也最快的方式（< 2s）。
//   - 切换前清登录态：调用方决定（switchToLite 接受 url 后清，switchToFull 也清）
//     —— 用户的需求是"切换服务器 = 清空登录态"。
/**
 * 只清远端会话凭据，**不动任何权威数据**（阶段 F）。
 *
 * Local-first 之后"切换同步服务器"与"切换数据源"是两件完全不同的事：
 *   - 数据源永远是本机 Embedded Backend + SQLite，切服务器不改变它；
 *   - 需要失效的只有远端登录态。
 *
 * 因此这里刻意**不清** localstorage / indexdb / cachestorage：
 * 它们承载 renderer 的离线缓存与草稿，清掉会让用户看到"内容突然消失"
 * （即便 SQLite 里数据完好，UI 也要重新加载一遍，未提交的编辑器状态会丢）。
 *
 * 真正的凭据在 cookies 与本机 credentials 文件里，清这两处就够了。
 *
 * 旧的 clearWebStorage 只保留给 Legacy Full/Lite 模式切换 ——
 * 那条路径确实要切换 renderer 的数据源，必须清干净。
 */
async function clearRemoteSessionOnly() {
  try {
    const rendererSession = currentRendererSession || session.defaultSession;
    await rendererSession.clearStorageData({ storages: ["cookies"] });
    console.log("[sync-switch] remote session cleared (local data untouched)");
  } catch (e) {
    console.warn("[sync-switch] clear remote session failed:", e?.message || e);
  }
  try { clearCredentials(); } catch { /* ignore */ }
}

/**
 * 清空 renderer 存储。
 *
 * **仅供 Legacy Full/Lite 模式切换使用** —— 那条路径会改变 renderer 的
 * API baseUrl，旧缓存属于另一个数据源，必须清掉。
 *
 * Local-first 的同步服务器切换请用 clearRemoteSessionOnly()：
 * 切服务器不改变数据源，清本地缓存只会让用户以为数据丢了。
 */
async function clearWebStorage() {
  taskWidget.close();
  // 清掉默认 session 的 cookie / localStorage / IndexedDB / cache，
  // 这样切到新服务器后是全新登录态。
  // 不动 partition，因为本期只支持单一服务器。
  try {
    const rendererSession = currentRendererSession || session.defaultSession;
    await rendererSession.clearStorageData({
      storages: [
        "cookies",
        "localstorage",
        "indexdb",
        "websql",
        "shadercache",
        "serviceworkers",
        "cachestorage",
      ],
    });
    await rendererSession.clearCache();
    console.log("[mode-switch] storage cleared");
  } catch (e) {
    console.warn("[mode-switch] clearStorageData failed:", e?.message || e);
  }
  // 切服务器 / 切模式 = 旧凭据已无效，连同"记住密码"一起清掉，
  // 否则下次自动登录会打到旧服务器。
  try { clearCredentials(); } catch { /* ignore */ }
}

async function relaunchApp() {
  const closed = fileWindows.closeAllAsync ? await fileWindows.closeAllAsync() : fileWindows.closeAll();
  if (!closed) return;
  // 标记退出意图，避免 close → hide 拦截
  markQuitting();
  taskWidget.close();
  // 先停掉 backend（如果有）并等它落盘退出，关闭托盘；app.exit 不经过 before-quit
  try { await stopBackend(); } catch { /* ignore */ }
  try { destroyTray(); } catch { /* ignore */ }

  // 重启由用户在界面里触发，不能沿用剪藏启动参数，否则新进程会一直停在后台
  if (clipperLaunch || process.argv.some(isDocument)) {
    app.relaunch({ args: withoutClipperArgs(process.argv.slice(1)).filter(arg => !isDocument(arg)) });
  } else app.relaunch();
  app.exit(0);
}

async function restartBackendAfterMigrationFailure() {
  if (currentMode !== "full" || isLiteOnlyBuild()) return;
  if (backendProcess) return;
  await startBackend();
  localAuthCache = await ensureLocalAccount();
}

async function migrateDataDir(targetPath) {
  if (accountLibraries?.active || overlapsLibraryRoot(getUserDataRoot(), targetPath)) {
    return { ok: false, error: "RESERVED_LIBRARY_DIRECTORY" };
  }
  if (currentMode === "lite") {
    return { ok: false, error: "LITE_MODE" };
  }

  const currentDir = getUserDataPath();
  const validation = validateMigrationTarget(targetPath, {
    currentDir,
    installDir: windowsInstallDir(),
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
  });
  if (!validation.ok) return validation;

  const targetDir = validation.resolved;
  try {
    fs.mkdirSync(targetDir, { recursive: true });
  } catch (err) {
    return { ok: false, error: "CREATE_TARGET_FAILED", detail: err?.message || String(err) };
  }

  try {
    await stopBackendForMigration();
    copyDataDir(currentDir, targetDir);

    const verification = verifyCopiedDataDir(currentDir, targetDir);
    if (!verification.ok) {
      throw new Error(verification.error);
    }

    writeCustomDataDir(getUserDataRoot(), targetDir);

    await dialog.showMessageBox(mainWindow || undefined, {
      type: "info",
      buttons: ["重启应用"],
      defaultId: 0,
      title: "本地数据目录已迁移",
      message: "数据已迁移到新目录，应用将重启以使用新的存储位置。",
      detail: `新目录：\n${targetDir}\n\n旧目录不会自动删除，请确认数据无误后再手动清理。`,
    });
    relaunchApp();
    return { ok: true, path: targetDir };
  } catch (err) {
    const message = err?.message || String(err);
    console.error("[dataDir] migration failed:", message);
    try {
      await restartBackendAfterMigrationFailure();
    } catch (restartErr) {
      console.error("[dataDir] backend restart after migration failure failed:", restartErr?.message || restartErr);
      return {
        ok: false,
        error: message,
        restartError: restartErr?.message || String(restartErr),
      };
    }
    return { ok: false, error: message };
  }
}

function formatDataDirError(error) {
  const messages = {
    INVALID_PATH: "请选择有效的绝对路径。",
    TARGET_IS_CURRENT: "该目录就是默认数据目录，无需额外选择。",
    TARGET_INSIDE_CURRENT: "新目录不能放在默认数据目录内部。",
    TARGET_IS_ROOT: "不能选择磁盘根目录。",
    TARGET_INSIDE_SYSTEM: "不能选择 Program Files 等系统安装目录。",
    TARGET_INSIDE_APP: "不能选择应用安装目录或资源目录。",
    TARGET_NOT_DIRECTORY: "目标路径不是文件夹。",
    TARGET_NOT_EMPTY: "目标目录非空，请选择空目录或已有 nowen-note 数据目录。",
    CREATE_TARGET_FAILED: "创建目标目录失败。",
    WRITE_POINTER_FAILED: "保存数据目录设置失败。",
  };
  return messages[error] || error || "未知错误。";
}

async function promptDataDirOnFirstRunIfNeeded() {
  const userDataRoot = getUserDataRoot();
  if (!shouldPromptDataDirOnFirstRun(userDataRoot, { mode: currentMode, liteOnly: isLiteOnlyBuild() })) {
    return;
  }

  const intro = await dialog.showMessageBox({
    type: "question",
    buttons: ["选择其它位置…", "使用默认位置"],
    defaultId: 0,
    cancelId: 1,
    title: "选择本地数据存储位置",
    message: "选择本地数据存储位置",
    detail: windowsInstallDir()
      ? "此目录保存数据库、附件和备份。请选择默认位置或独立目录（如 D:\\NowenData）。请勿放在软件安装目录内，升级或卸载时该目录会被清理。"
      : "此目录保存数据库、附件和备份。请选择默认位置或独立目录。",
  });
  if (intro.response !== 0) return;

  const defaultDataDir = getDefaultDataPath(userDataRoot);
  while (true) {
    const result = await dialog.showOpenDialog({
      title: "选择 Nowen Note 本地数据目录",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths?.[0]) return;

    const targetPath = result.filePaths[0];
    const validation = validateMigrationTarget(targetPath, {
      currentDir: defaultDataDir,
      installDir: windowsInstallDir(),
      allowExistingLibrary: true,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
    });

    let error = validation.ok ? null : validation.error;
    if (!error && overlapsLibraryRoot(userDataRoot, targetPath)) error = "INVALID_PATH";
    if (!error) {
      try {
        fs.mkdirSync(validation.resolved, { recursive: true });
        writeCustomDataDir(userDataRoot, validation.resolved);
        return;
      } catch (err) {
        error = err?.message === "INVALID_PATH" ? "INVALID_PATH" : "WRITE_POINTER_FAILED";
        console.error("[dataDir] first-run pointer write failed:", err?.message || err);
      }
    }

    const retry = await dialog.showMessageBox({
      type: "warning",
      buttons: ["重新选择", "使用默认位置"],
      defaultId: 0,
      cancelId: 1,
      title: "无法使用该数据目录",
      message: "无法使用该数据目录",
      detail: formatDataDirError(error),
    });
    if (retry.response !== 0) return;
  }
}

/**
 * 切换到 Lite 模式。会弹出 setup 窗，让用户选远端 URL。
 * @param {Electron.BrowserWindow | null} parentWin 父窗口（可空）
 */
async function switchToLite(parentWin) {
  const r = await openSetupWindow({
    parent: parentWin || null,
    initialUrl: currentRemoteUrl || "",
  });
  if (!r.ok) return; // 用户取消
  writeSettings({
    mode: "lite",
    remoteUrl: r.url,
    directRemote: true,
    liteMigrationStatus: "none",
    runtime: "remote",
    activeSyncProfileId: null,
  });
  await clearWebStorage();
  relaunchApp();
}

/**
 * 切换到 Full（本地）模式。
 */
async function switchToFull() {
  if (isLiteOnlyBuild()) {
    dialog.showMessageBox(mainWindow || undefined, {
      type: "info",
      buttons: ["知道了"],
      title: "轻量端不支持切换",
      message: "当前是\"轻量发行版\"，不包含本地后端。",
      detail: "如需使用本地后端，请下载完整版安装包。",
    });
    return;
  }
  const choice = await dialog.showMessageBox(mainWindow || undefined, {
    type: "question",
    buttons: ["切换", "取消"],
    defaultId: 0,
    cancelId: 1,
    title: "切换到本地模式",
    message: "切换到本地模式将启动内置后端并使用本机数据库。",
    detail: "当前的远端登录态会被清除（重新打开时需要登录本地账号）。",
  });
  if (choice.response !== 0) return;
  writeSettings({ mode: "full", remoteUrl: "", directRemote: false });
  await clearWebStorage();
  relaunchApp();
}

/**
 * 仅更换 lite 模式下的服务器地址（不退出 lite 模式）。
 */
async function changeRemoteServer() {
  const r = await openSetupWindow({
    parent: mainWindow || null,
    initialUrl: currentRemoteUrl || "",
  });
  if (!r.ok) return;
  writeSettings({ mode: "lite", remoteUrl: r.url });
  await clearWebStorage();
  relaunchApp();
}

// ---------- IPC：app 信息 ----------
/** 桌面热更新的 IPC：界面只能查询状态、触发检查、确认就绪、请求重启，不能指定任何地址或路径。 */
function registerHotUpdateIpc() {
  const guarded = (handler) => (event, ...args) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    return handler(...args);
  };
  for (const channel of ["hot-update:status", "hot-update:check", "hot-update:apply", "hot-update:ready", "hot-update:set-auto-download"]) {
    ipcMain.removeHandler(channel);
  }
  ipcMain.handle("hot-update:status", guarded(() => hotUpdate?.getStatus() ?? null));
  ipcMain.handle("hot-update:check", guarded(() => (hotUpdate ? hotUpdate.check({ manual: true }) : null)));
  ipcMain.handle("hot-update:apply", guarded(() => hotUpdate?.apply() ?? false));
  ipcMain.handle("hot-update:ready", guarded(() => hotUpdate?.markReady() ?? null));
  ipcMain.handle("hot-update:set-auto-download", guarded((enabled) => hotUpdate?.setAutoDownload(enabled === true) ?? null));
  hotUpdate?.onStatus((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send("hot-update:status", status);
    }
  });
  if (hotUpdate) {
    // 日志里写清三个版本，与「设置 → 关于」对得上；加载器的启动日志早于日志文件，退回原因在这里补记。
    const status = hotUpdate.getStatus();
    const notes = [
      `安装包 v${status.shellVersion}`,
      `壳版本号 ${status.runtimeVersion || "无"}`,
      ...(status.enabled ? [] : [`热更新未启用（${status.disabledReason}）`]),
      ...(status.lastRollback ? [`上次退回 v${status.lastRollback.version}（${status.lastRollback.reason}）`] : []),
    ];
    console.log(`[hot-update] 正在运行 v${status.effectiveVersion}（${status.bundleId ? `热更新包 ${status.bundleId}` : "安装包自带"}），${notes.join("，")}`);
  }
}

let currentLocale = null;

function getSystemLocale() {
  let appLocale = "";
  try {
    appLocale = typeof app.getLocale === "function" ? app.getLocale() : "";
  } catch {
    appLocale = "";
  }
  return resolveSystemLocale({ env: process.env, appLocale });
}

function getActiveLocale() {
  return currentLocale || getSystemLocale();
}

function applyDockMenu(locale) {
  if (process.platform !== "darwin" || !app.dock) return;
  const focusAndSend = (channel) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      if (mainWindow.webContents.isLoading()) {
        mainWindow.webContents.once("did-finish-load", () => {
          mainWindow.webContents.send(channel);
        });
      } else {
        mainWindow.webContents.send(channel);
      }
    }
  };
  const labels = nativeLabels(locale);
  const dockMenu = Menu.buildFromTemplate([
    {
      label: labels.newNote,
      click: () => focusAndSend("dock:new-note"),
    },
    {
      label: labels.searchNotes,
      click: () => focusAndSend("dock:search"),
    },
  ]);
  app.dock.setMenu(dockMenu);
}

function refreshNativeMenus() {
  const locale = getActiveLocale();
  buildMenu({
    onCheckForUpdates: () => checkForUpdatesManually(),
    openAboutWindow,
    mode: currentMode,
    liteOnly: isLiteOnlyBuild(),
    locale,
    onSwitchToLite: () => switchToLite(mainWindow),
    onSwitchToFull: () => switchToFull(),
    onChangeServer: () => changeRemoteServer(),
  });
  applyMenuBarPreference();
  applyDockMenu(locale);
  updateTrayMenu({ locale });
}

// Register before any BrowserWindow loads preload.js so renderer can read systemLocale synchronously.
ipcMain.on("app:system-locale", (event) => {
  event.returnValue = getSystemLocale();
});

function registerAppIpc() {
  ipcMain.handle("task-widget:open", (event, apiBaseUrl) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (event.senderFrame !== event.sender.mainFrame || !mainWindow || getIsQuitting()) {
      return { ok: false, error: "TASK_WIDGET_UNAVAILABLE" };
    }
    return taskWidget.open(mainWindow, taskWidgetSurface, apiBaseUrl, nativeLabels(getActiveLocale()).desktopTasks);
  });
  ipcMain.handle("task-widget:state", (event) => taskWidget.getState(event));
  ipcMain.handle("task-widget:set-always-on-top", (event, enabled) => taskWidget.setAlwaysOnTop(event, enabled));
  ipcMain.handle("task-widget:close", (event) => taskWidget.closeFromRenderer(event));

  ipcMain.handle("quick-note:open", (event, apiBaseUrl) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (event.senderFrame !== event.sender.mainFrame || !mainWindow || getIsQuitting()) {
      return { ok: false, error: "QUICK_NOTE_UNAVAILABLE" };
    }
    if (typeof apiBaseUrl === "string" && apiBaseUrl.trim()) {
      quickNoteDefaultApiBase = apiBaseUrl.trim();
    }
    return openQuickNotePopup(apiBaseUrl);
  });
  ipcMain.handle("quick-note:get-settings", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const s = readSettings();
    return {
      ok: true,
      enabled: s.quickNoteEnabled,
      shortcut: s.quickNoteShortcut,
      defaultNotebookId: s.quickNoteDefaultNotebookId,
      alwaysOnTop: s.quickNoteAlwaysOnTop,
      showModeInTray: s.showModeInTray,
      shortcutRegistered: Boolean(registeredQuickNoteShortcut),
    };
  });
  ipcMain.handle("quick-note:update-settings", (event, patch = {}) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const nextPatch = {};
    if (typeof patch.enabled === "boolean") nextPatch.quickNoteEnabled = patch.enabled;
    if (typeof patch.shortcut === "string") nextPatch.quickNoteShortcut = patch.shortcut.trim();
    if (typeof patch.defaultNotebookId === "string") nextPatch.quickNoteDefaultNotebookId = patch.defaultNotebookId.trim();
    if (typeof patch.showModeInTray === "boolean") nextPatch.showModeInTray = patch.showModeInTray;
    const saved = writeSettings(nextPatch);
    const shortcutResult = syncQuickNoteShortcut();
    updateTrayMenu({
      quickNoteEnabled: saved.quickNoteEnabled,
      showModeInTray: saved.showModeInTray,
    });
    if (!saved.quickNoteEnabled) quickNote.close();
    return {
      ok: true,
      enabled: saved.quickNoteEnabled,
      shortcut: saved.quickNoteShortcut,
      defaultNotebookId: saved.quickNoteDefaultNotebookId,
      alwaysOnTop: saved.quickNoteAlwaysOnTop,
      showModeInTray: saved.showModeInTray,
      shortcutRegistered: shortcutResult.registered,
      shortcutConflict: shortcutResult.conflict,
    };
  });
  ipcMain.handle("quick-note:state", (event) => quickNote.getState(event));
  ipcMain.handle("quick-note:set-always-on-top", (event, enabled) => quickNote.setAlwaysOnTop(event, enabled));
  ipcMain.handle("quick-note:close", (event) => quickNote.closeFromRenderer(event));
  ipcMain.handle("quick-note:notify-saved", (event, payload = {}) => {
    if (!quickNote.isSender(event)) return { ok: false, error: "UNTRUSTED_SENDER" };
    const noteId = typeof payload?.noteId === "string" ? payload.noteId.slice(0, 128) : "";
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("quick-note:saved", { noteId });
    }
    return { ok: true };
  });
  ipcMain.handle("quick-note:open-in-main", (event, noteId) => {
    if (!quickNote.isSender(event)) return { ok: false, error: "UNTRUSTED_SENDER" };
    const safeId = typeof noteId === "string" ? noteId.slice(0, 128) : "";
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      if (safeId) mainWindow.webContents.send("quick-note:open-note", { noteId: safeId });
    }
    quickNote.close();
    return { ok: true };
  });

  ipcMain.handle("document-viewer:get-settings", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const prefs = fileWindows.preferences.readPreferences();
    const drafts = await fileWindows.recovery.listDraftSummaries();
    const associations = getFileAssociationSummary({
      platform: process.platform,
      isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
      isWindowsStore: Boolean(process.windowsStore),
    });
    return {
      ok: true,
      preferences: prefs,
      associations,
      recoveryCount: drafts.length,
      recoveryDrafts: drafts,
      readingPositionCount: fileWindows.preferences.countReadingPositions(),
      recentFiles: fileWindows.preferences.listRecentFiles(),
    };
  });

  ipcMain.handle("document-viewer:update-settings", async (event, patch = {}) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const next = fileWindows.preferences.updatePreferences(patch);
    const drafts = await fileWindows.recovery.listDraftSummaries();
    return {
      ok: true,
      preferences: next,
      recoveryCount: drafts.length,
      readingPositionCount: fileWindows.preferences.countReadingPositions(),
      recentFiles: fileWindows.preferences.listRecentFiles(),
    };
  });

  ipcMain.handle("document-viewer:clear-history", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    fileWindows.preferences.clearReadingPositions();
    fileWindows.preferences.clearRecentFiles();
    return { ok: true };
  });

  ipcMain.handle("document-viewer:clear-recovery", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const res = await fileWindows.recovery.clearAll();
    return { ok: true, removedCount: res.removedCount };
  });

  ipcMain.handle("document-viewer:open-default-apps", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (process.platform === "win32" && !process.env.PORTABLE_EXECUTABLE_FILE) {
      try {
        await shell.openExternal("ms-settings:defaultapps");
        return { ok: true };
      } catch {
        return { ok: false, reason: "open-failed" };
      }
    }
    return { ok: false, reason: "manual-system-settings" };
  });

  ipcMain.handle("document-viewer:open-local-file", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const copy = require("./native-labels").nativeLabels(getActiveLocale());
    const result = await dialog.showOpenDialog(mainWindow, {
      title: copy.openDocumentTitle,
      properties: ["openFile", "multiSelections"],
      filters: fileWindows.getOpenDialogFilters(),
    });
    if (result.canceled || !result.filePaths?.length) return { ok: true, opened: 0, canceled: true };
    let opened = 0;
    for (const p of result.filePaths) {
      if (await fileWindows.openFile(p)) opened += 1;
    }
    return { ok: true, opened };
  });

  ipcMain.handle("document-viewer:open-recent", async (event, documentKey) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (typeof documentKey !== "string" || !documentKey) return { ok: false, reason: "INVALID_ID" };
    return fileWindows.openRecent(documentKey);
  });

  ipcMain.handle("document-viewer:remove-recent", (event, documentKey) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (typeof documentKey !== "string" || !documentKey) return { ok: false };
    fileWindows.removeRecent(documentKey);
    return { ok: true, recentFiles: fileWindows.preferences.listRecentFiles() };
  });

  ipcMain.removeHandler("client:http-json");
  ipcMain.handle("client:http-json", async (event, payload = {}) => {
    const fromTaskWidget = taskWidget.isSender(event);
    const fromQuickNote = quickNote.isSender(event);
    if (!fromTaskWidget && !fromQuickNote) {
      const reject = assertMainWindowSender(event);
      if (reject) return reject;
    }

    const rawUrl = typeof payload.url === "string" ? payload.url.slice(0, 4096) : "";
    let target;
    try {
      target = new URL(rawUrl);
    } catch {
      return { ok: false, error: "INVALID_URL" };
    }
    if (!/^https?:$/.test(target.protocol) || !/(?:^|\/)api(?:\/|$)/.test(target.pathname)) {
      return { ok: false, error: "INVALID_API_URL" };
    }

    const method = typeof payload.method === "string" ? payload.method.toUpperCase() : "GET";
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return { ok: false, error: "INVALID_METHOD" };
    }
    const body = typeof payload.body === "string" ? payload.body : undefined;
    if (fromTaskWidget && !taskWidget.allowsApiRequest(target, method, body)) {
      return { ok: false, error: "TASK_WIDGET_API_NOT_ALLOWED" };
    }
    if (fromQuickNote && !quickNote.allowsApiRequest(target, method)) {
      return { ok: false, error: "QUICK_NOTE_API_NOT_ALLOWED" };
    }

    const headers = {};
    if (payload.headers && typeof payload.headers === "object" && !Array.isArray(payload.headers)) {
      for (const [rawName, rawValue] of Object.entries(payload.headers)) {
        const name = String(rawName).toLowerCase();
        if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) continue;
        if (["host", "origin", "cookie", "content-length", "connection"].includes(name) || name.startsWith("sec-")) continue;
        if (typeof rawValue !== "string") continue;
        headers[name] = rawValue.slice(0, 16_384);
      }
    }

    if (body && Buffer.byteLength(body, "utf8") > 32 * 1024 * 1024) {
      return { ok: false, error: "REQUEST_TOO_LARGE" };
    }

    const controller = new AbortController();
    const localAI = !fromQuickNote && !fromTaskWidget && localAITarget(target.toString());
    if (localAI) headers["x-nowen-local-ai"] = desktopAISession;
    const isLongRunningApi = /(?:^|\/)api\/(?:sync\/local\/(?:bootstrap|lite-migration|sync-now|knowledge-tree\/repair(?:\/|$))|backups(?:\/|$)|migration(?:\/|$))/.test(target.pathname);
    const timeoutId = setTimeout(() => controller.abort(), isLongRunningApi ? 300_000 : 30_000);
    try {
      const response = await (currentRendererSession || session.defaultSession).fetch(target.toString(), {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : body,
        credentials: "include",
        redirect: fromTaskWidget || localAI ? "error" : "follow",
        signal: controller.signal,
      });
      const responseHeaders = {};
      response.headers.forEach((value, name) => {
        if (name.toLowerCase() !== "set-cookie") responseHeaders[name] = value;
      });
      return {
        ok: true,
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        body: method === "HEAD" ? "" : await response.text(),
        url: response.url || target.toString(),
      };
    } catch (error) {
      return { ok: false, error: error?.message || "NETWORK_ERROR" };
    } finally {
      clearTimeout(timeoutId);
    }
  });

  ipcMain.removeHandler("app:open-ugreen-remote-workspace");
  ipcMain.handle("app:open-ugreen-remote-workspace", async (event, payload = {}) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;

    const url = typeof payload.url === "string" ? payload.url.slice(0, 4096) : "";
    if (!isAllowedUgreenRemoteUrl(url)) {
      return { ok: false, error: "INVALID_UGREEN_URL" };
    }
    const target = new URL(url);
    const healthUrl = `${target.origin}${target.pathname.replace(/\/+$/, "")}/api/health`;

    if (ugreenWorkspaceWindow && !ugreenWorkspaceWindow.isDestroyed()) {
      if (ugreenWorkspaceWindow.webContents.getURL() !== healthUrl) {
        await ugreenWorkspaceWindow.loadURL(healthUrl);
      }
      if (ugreenWorkspaceWindow.isMinimized()) ugreenWorkspaceWindow.restore();
      ugreenWorkspaceWindow.show();
      ugreenWorkspaceWindow.focus();
      return { ok: true };
    }

    ugreenWorkspaceWindow = new BrowserWindow({
      width: 1120,
      height: 780,
      minWidth: 760,
      minHeight: 560,
      parent: mainWindow || undefined,
      title: "绿联认证",
      show: false,
      autoHideMenuBar: true,
      backgroundColor: "#ffffff",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        session: currentRendererSession || session.defaultSession,
      },
    });
    ugreenWorkspaceWindow.setMenuBarVisibility(false);
    ugreenWorkspaceWindow.once("ready-to-show", () => {
      if (!ugreenWorkspaceWindow || ugreenWorkspaceWindow.isDestroyed()) return;
      ugreenWorkspaceWindow.show();
      ugreenWorkspaceWindow.focus();
    });
    let gatewayReady = false;
    ugreenWorkspaceWindow.on("closed", () => {
      if (!gatewayReady && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ugreen:auth-cancelled", { serverUrl: url });
      }
      ugreenWorkspaceWindow = null;
    });
    ugreenWorkspaceWindow.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
      try {
        if (new URL(popupUrl).protocol === "https:") {
          return {
            action: "allow",
            overrideBrowserWindowOptions: {
              parent: ugreenWorkspaceWindow || undefined,
              autoHideMenuBar: true,
              webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                webSecurity: true,
                allowRunningInsecureContent: false,
                session: currentRendererSession || session.defaultSession,
              },
            },
          };
        }
      } catch {}
      return { action: "deny" };
    });

    const remoteSession = currentRendererSession || session.defaultSession;
    let healthCheckRunning = false;
    const authPollTimer = setInterval(async () => {
      if (gatewayReady || healthCheckRunning || !ugreenWorkspaceWindow || ugreenWorkspaceWindow.isDestroyed()) return;
      healthCheckRunning = true;
      try {
        const response = await remoteSession.fetch(healthUrl, {
          method: "GET",
          redirect: "manual",
          credentials: "include",
          headers: { Accept: "application/json" },
        });
        if (response.status !== 200) return;
        const contentType = response.headers.get("content-type") || "";
        if (!contentType.toLowerCase().includes("application/json")) return;
        const body = await response.json().catch(() => null);
        if (!body || body.status !== "ok") return;

        gatewayReady = true;
        clearInterval(authPollTimer);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("ugreen:gateway-ready", { serverUrl: url });
          mainWindow.show();
          mainWindow.focus();
        }
        if (ugreenWorkspaceWindow && !ugreenWorkspaceWindow.isDestroyed()) {
          ugreenWorkspaceWindow.close();
        }
      } catch {
        // 绿联尚未完成认证；下一轮继续检查。
      } finally {
        healthCheckRunning = false;
      }
    }, 800);
    authPollTimer.unref?.();
    ugreenWorkspaceWindow.once("closed", () => clearInterval(authPollTimer));

    try {
      await ugreenWorkspaceWindow.loadURL(healthUrl);
      return { ok: true };
    } catch (error) {
      if (ugreenWorkspaceWindow && !ugreenWorkspaceWindow.isDestroyed()) {
        ugreenWorkspaceWindow.destroy();
      }
      ugreenWorkspaceWindow = null;
      return { ok: false, error: error?.message || "LOAD_FAILED" };
    }
  });

  ipcMain.removeHandler("clipboard:wechat-articles");
  ipcMain.handle("clipboard:wechat-articles", (event) => {
    if (assertMainWindowSender(event) || !mainWindow?.isFocused()) return "";
    return readWechatArticleClipboard(clipboard);
  });

  ipcMain.removeAllListeners("app:set-language");
  ipcMain.on("app:set-language", (event, language) => {
    if (assertMainWindowSender(event)) return;
    const next = normalizeLocale(language);
    if (!next || next === currentLocale) return;
    currentLocale = next;
    rememberDesktopLanguage(getUserDataRoot(), next);
    fileWindows.updateLanguage();
    refreshNativeMenus();
  });

  // SEC-ELECTRON-01-C: app:info 只返回安全字段
  ipcMain.removeHandler("app:info");
  ipcMain.handle("app:info", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    return {
      version: app.getVersion(),
      name: app.getName(),
      distribution: isMicrosoftStorePackage({ packaged: app.isPackaged }) ? "microsoft-store" : "direct",
      platform: process.platform,
      arch: process.arch,
      mode: currentMode,
      runtime: currentRuntime,
      directRemote: Boolean(readSettings().directRemote),
      // 外置开发后端没有本机托管的 desktop 账号，内置后端未启动时不能提供本地入口
      localRuntimeAvailable: !isLiteOnlyBuild() && !(getDevelopmentBackendUrl() && !backendPort),
      hasRenamedAccount: currentRuntime === "local" && hasRenamedAccount,
      localMigrationComplete: readSettings().liteMigrationStatus === "complete",
      localServerUrl: currentRuntime === "local" ? (getDevelopmentBackendUrl() || (backendPort ? `http://127.0.0.1:${backendPort}` : null)) : null,
      hideMenuBar: currentHideMenuBar,
    };
  });

  // SEC-ELECTRON-01-C: 诊断信息接口（敏感路径等，仅在需要时调用）
  ipcMain.removeHandler("app:diagnostics-info");
  ipcMain.handle("app:diagnostics-info", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    return {
      userData: getUserDataPath(),
      logDir: getLogDir(),
      backendPort,
      remoteUrl: currentRemoteUrl,
    };
  });

  ipcMain.removeHandler("app:editor-performance-metrics");
  ipcMain.handle("app:editor-performance-metrics", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const rendererPid = event.sender.getOSProcessId();
    const metric = app.getAppMetrics().find((item) => item.pid === rendererPid);
    const memoryKilobytes = metric?.memory.privateBytes ?? metric?.memory.workingSetSize;
    if (!Number.isFinite(memoryKilobytes) || Number(memoryKilobytes) <= 0) {
      throw new Error("EDITOR_PERFORMANCE_MEMORY_UNAVAILABLE");
    }
    return { heapBytes: Number(memoryKilobytes) * 1024 };
  });

  ipcMain.removeHandler("app:open-log-dir");
  ipcMain.handle("app:open-log-dir", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const dir = getLogDir();
    await shell.openPath(dir);
    return { ok: true, path: dir };
  });

  ipcMain.removeHandler("app:open-data-dir");
  ipcMain.handle("app:open-data-dir", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const dir = getUserDataPath();
    await shell.openPath(dir);
    return { ok: true, path: dir };
  });

  // 登出或切换服务器时，阻止旧会话中尚在下载的副本交给外部应用。
  let attachmentSession = new AbortController();
  ipcMain.on("attachment:cancel-pending", (event) => {
    if (assertMainWindowSender(event) || event.senderFrame !== event.sender.mainFrame) return;
    attachmentSession.abort();
    attachmentSession = new AbortController();
  });
  ipcMain.removeHandler("attachment:open-with-app");
  ipcMain.handle("attachment:open-with-app", async (event, payload) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const owner = mainWindow;
    const frame = event.senderFrame;
    if (!owner || frame !== owner.webContents.mainFrame) return { ok: false, error: "UNTRUSTED_SENDER" };
    const { signal } = attachmentSession;
    return openAttachmentWithApp({
      serverUrl: currentRuntime === "remote" ? currentRemoteUrl : getDevelopmentBackendUrl() || getLocalLoginServerUrl(),
      payload,
      signal,
      fetchFile: (url, options) => event.sender.session.fetch(url, options),
      choose: (filePath) => {
        if (owner.isDestroyed() || owner.webContents.mainFrame !== frame) return false;
        return chooseApplication(filePath, options => dialog.showOpenDialog(owner, options), getActiveLocale(), signal);
      },
    });
  });

  ipcMain.removeHandler("attachment:open-with-system");
  ipcMain.handle("attachment:open-with-system", async (event, payload = {}) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const attachmentId = typeof payload.attachmentId === "string" ? payload.attachmentId : "";
    return openLocalAttachmentWithSystem({
      attachmentId,
      mode: currentMode,
      attachmentsRoot: path.join(getUserDataPath(), "attachments"),
      loadMetadata: async (id) => {
        if (!backendPort) return { ok: false, error: "BACKEND_NOT_READY" };
        const response = await localApiRequest(
          "/auth/desktop/attachment-open-metadata",
          { attachmentId: id },
          { "X-Nowen-Desktop-Secret": getLocalAccountSecret() },
        );
        if (response.status !== 200 || !response.data?.ok) {
          return {
            ok: false,
            error: response.data?.code || "ATTACHMENT_METADATA_FAILED",
            message: response.data?.error,
          };
        }
        return response.data;
      },
      openPath: (filePath) => shell.openPath(filePath),
    });
  });

  ipcMain.removeHandler("app:get-offline-storage-info");
  ipcMain.handle("app:get-offline-storage-info", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const dir = currentOfflineCacheDir || app.getPath("userData");
    return {
      ok: true,
      path: dir,
      exists: fs.existsSync(dir),
      isCustom: path.resolve(dir) !== path.resolve(app.getPath("userData")),
    };
  });

  ipcMain.removeHandler("app:open-offline-storage-dir");
  ipcMain.handle("app:open-offline-storage-dir", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const dir = currentOfflineCacheDir || app.getPath("userData");
    const error = await shell.openPath(dir);
    return error ? { ok: false, path: dir, error } : { ok: true, path: dir };
  });

  ipcMain.removeHandler("app:choose-offline-storage-dir");
  ipcMain.handle("app:choose-offline-storage-dir", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: "选择离线缓存保存位置",
      buttonLabel: "使用此位置",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };

    const targetPath = path.join(result.filePaths[0], "Nowen Note Offline Cache");
    if (insideInstallDir(targetPath, windowsInstallDir())) return { ok: false, error: "TARGET_INSIDE_APP" };
    if (accountLibraries?.active || overlapsLibraryRoot(getUserDataRoot(), targetPath)) {
      return { ok: false, error: "RESERVED_LIBRARY_DIRECTORY" };
    }
    const sourcePath = currentOfflineCacheDir || app.getPath("userData");
    if (path.resolve(targetPath) === path.resolve(sourcePath)) {
      return { ok: true, path: targetPath, unchanged: true };
    }
    if (path.resolve(targetPath).startsWith(`${path.resolve(sourcePath)}${path.sep}`)) {
      return { ok: false, error: "TARGET_INSIDE_CURRENT_CACHE" };
    }

    writeSettings({
      offlineCacheDir: targetPath,
      offlineCacheMigrationSource: sourcePath,
    });
    setTimeout(() => relaunchApp(), 150);
    return { ok: true, path: targetPath, restarting: true };
  });

  // ---- Lite → Local 迁移（阶段 E）----
  //
  // renderer 侧持有远端 token（Lite 模式下它就是用这个 token 直连服务器的），
  // 迁移必须把 token 交给 Embedded Backend 才能下载数据。
  //
  // 走 IPC 而不是让 renderer 直接 fetch 本地后端：迁移过程中
  // renderer 的 API baseUrl 还指向远端，直接 fetch localhost 会被
  // 它自己的请求封装改写掉 baseUrl。
  ipcMain.removeHandler("sync:start-lite-migration");
  ipcMain.handle("sync:start-lite-migration", async (event, payload) => {
    // SEC-ELECTRON-01-B：高权限 IPC 来源校验（与既有敏感 IPC 一致）。
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (isLiteOnlyBuild()) return { ok: false, error: "请安装完整版客户端后下载到本机。" };
    const serverUrl = String(payload?.serverUrl || "").trim().slice(0, 2048).replace(/\/+$/, "");
    const token = String(payload?.token || "").slice(0, 8192);
    const refreshToken = typeof payload?.refreshToken === "string" ? payload.refreshToken.trim().slice(0, 8192) : "";
    if (!/^https?:\/\//i.test(serverUrl) || !token) {
      return { ok: false, error: "invalid-params" };
    }

    // Lite 模式下 Backend 可能还没启动（lite 不启后端），先确保它在跑。
    if (!backendPort) {
      try {
        await startBackend();
      } catch (e) {
        return { ok: false, error: `backend-start-failed: ${e?.message || e}` };
      }
    }

    // Lite 用户此前从未有过本地账号（数据都在远端），
    // 迁移目标用户就是这个本机账号，必须先建立它。
    if (!localAuthCache) {
      try {
        localAuthCache = await ensureLocalAccount();
      } catch (e) {
        return { ok: false, error: `local-account-failed: ${e?.message || e}` };
      }
    }
    if (!localAuthCache?.token) {
      return { ok: false, error: localAuthBootstrapError || "local-account-unavailable" };
    }

    const previousSettings = readSettings();
    try {
      if (previousSettings.liteMigrationStatus !== "complete") {
        writeSettings({ liteMigrationStatus: "running", remoteUrl: serverUrl });
      }
      const res = await fetch(
        `http://127.0.0.1:${backendPort}/api/sync/local/lite-migration`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${localAuthCache.token}`,
          },
          body: JSON.stringify(refreshToken ? { serverUrl, token, refreshToken } : { serverUrl, token }),
        },
      );
      const data = await res.json().catch(() => ({}));

      // 只有迁移真正完成才写 settings ——
      // 提前写会让下次启动切到一个不完整的本地库，那正是最要避免的事故。
      const completed = res.ok && data?.stage === "complete"
        && typeof data.profileId === "string" && !!data.profileId
        && typeof data.remoteUrl === "string" && data.remoteUrl.replace(/\/+$/, "") === serverUrl;
      if (completed) {
        const next = writeSettings({ liteMigrationStatus: "complete", runtime: "local", remoteUrl: serverUrl, activeSyncProfileId: data.profileId });
        taskWidget.close();
        currentRuntime = "local";
        console.log("[lite-migration] complete, runtime =", next.runtime);
      } else if (previousSettings.liteMigrationStatus !== "complete") {
        // 记录中间状态供 UI 显示；非 complete 时 deriveRuntimeFields
        // 会继续强制 runtime=remote，用户照旧用 Lite。
        // 409 MIGRATION_BUSY 说明后台正在正常下载，绝不能写成 failed 导致界面误判闪烁。
        const isBusy = res.status === 409 && (data?.code === "MIGRATION_BUSY" || data?.errorCode === "MIGRATION_BUSY");
        writeSettings({
          liteMigrationStatus: isBusy
            ? "running"
            : (!res.ok || ["failed", "complete"].includes(data?.stage) ? "failed" : "running"),
        });
      }
      return { ok: res.ok && (data?.stage !== "complete" || completed), status: res.status, progress: data,
        error: data?.stage === "complete" && !completed ? (data.error || "服务器来源未通过核验，原本地副本已保留") : undefined };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.removeHandler("sync:lite-migration-progress");
  ipcMain.handle("sync:lite-migration-progress", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!backendPort) return { ok: true, progress: { stage: "pending" } };
    if (!localAuthCache?.token) return { ok: true, progress: { stage: "pending" } };
    try {
      const res = await fetch(
        `http://127.0.0.1:${backendPort}/api/sync/local/lite-migration`,
        { headers: { Authorization: `Bearer ${localAuthCache.token}` } },
      );
      return { ok: res.ok, progress: await res.json().catch(() => ({})) };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  const libraryAccess = (event) => accountLibraries && currentRuntime === "local"
    && !assertMainWindowSender(event) && event.senderFrame === event.sender.mainFrame;
  ipcMain.removeHandler("app:list-libraries");
  ipcMain.handle("app:list-libraries", event => libraryAccess(event) ? accountLibraries.list() : null);
  ipcMain.removeHandler("app:switch-library");
  ipcMain.handle("app:switch-library", async (event, target) => {
    if (!libraryAccess(event) || switchingLibrary) return { ok: false };
    switchingLibrary = true;
    let committed = false;
    try {
      const item = accountLibraries.resolve(target);
      if (item.id === accountLibraries.list().activeId) return { ok: false, current: true };
      const name = item.id === "default" ? "默认本地库" : "@" + item.username + " · " + item.serverUrl;
      const answer = await dialog.showMessageBox(mainWindow, {
        type: "question", message: "切换本地库并重启？",
        detail: name + "\n当前库的数据和待传记录会保留，切回后可继续同步。首次使用新库需重新登录同步账号。",
        buttons: ["取消", "切换并重启"], defaultId: 0, cancelId: 0,
      });
      if (answer.response !== 1 || !libraryAccess(event)) return { ok: false, canceled: true };
      currentRendererSession?.flushStorageData();
      accountLibraries.select(target);
      committed = true;
      setTimeout(() => relaunchApp(), 150);
      return { ok: true };
    } finally {
      // A committed selection is immutable until restart.
      if (!committed) switchingLibrary = false;
    }
  });

  ipcMain.removeHandler("app:get-data-dir-info");
  ipcMain.handle("app:get-data-dir-info", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    return getDataDirInfo();
  });

  ipcMain.removeHandler("app:choose-data-dir");
  ipcMain.handle("app:choose-data-dir", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: "选择本地数据存储目录",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths?.[0]) {
      return { ok: false, canceled: true };
    }
    return { ok: true, path: result.filePaths[0] };
  });

  ipcMain.removeHandler("app:migrate-data-dir");
  ipcMain.handle("app:migrate-data-dir", async (event, payload = {}) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const targetPath = typeof payload?.targetPath === "string" ? payload.targetPath : "";
    return migrateDataDir(targetPath);
  });

  
// Task reminder notification
ipcMain.removeHandler("task:notify");
ipcMain.handle("task:notify", async (event, { title, body } = {}) => {
  // SEC-ELECTRON-01-C-RV1: sender 校验 + 参数类型/长度校验
  const reject = assertMainWindowSender(event);
  if (reject) return reject;
  try {
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return { success: false, reason: "not-supported" };
    const safeTitle = typeof title === "string" ? title.slice(0, 200) : "";
    const safeBody = typeof body === "string" ? body.slice(0, 1000) : "";
    const notif = new Notification({ title: safeTitle, body: safeBody });
    notif.show();
    return { success: true };
  } catch (e) {
    return { success: false, reason: String(e) };
  }
});

ipcMain.removeHandler("task:notify-permission");
ipcMain.handle("task:notify-permission", () => {
  return { supported: require("electron").Notification.isSupported() };
});
  ipcMain.removeHandler("app:set-hide-menu-bar");
  ipcMain.handle("app:set-hide-menu-bar", async (_event, next) => {
    currentHideMenuBar = !!next;
    writeSettings({ hideMenuBar: currentHideMenuBar });
    applyMenuBarPreference();
    return { ok: true, hideMenuBar: currentHideMenuBar };
  });

  // Phase A: 桌面零登录 —— renderer 启动时拉取本地账号 token，跳过登录页。
  // 仅 full 模式返回非 null；lite 模式或 ensureLocalAccount 失败时返回 null。
  ipcMain.removeHandler("desktop:get-local-auth");
  ipcMain.handle("desktop:get-local-auth", (event) => {
    // SEC-ELECTRON-01-B: 高权限 IPC 来源校验
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (currentRuntime !== "local") return null;
    if (localAuthCache && !readSettings().localLoginHintDismissed) {
      writeSettings({ localLoginHintDismissed: true });
    }
    return localAuthCache;
  });

  // Full 本地模式首次手动登录提示。密码只在尚未成功登录时返回给受信任主窗口；
  // renderer 确认本地 desktop 账号登录成功后，settings.json 会永久关闭提示。
  ipcMain.removeHandler("desktop:get-local-login-hint");
  ipcMain.handle("desktop:get-local-login-hint", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const serverUrl = getLocalLoginServerUrl();
    if (currentMode !== "full" || currentRuntime !== "local" || !serverUrl || !localAuthBootstrapSucceeded) return null;
    if (readSettings().localLoginHintDismissed) return null;
    return {
      serverUrl,
      username: "desktop",
      password: getLocalAccountSecret(),
      role: "admin",
    };
  });

  ipcMain.removeHandler("desktop:complete-local-login-hint");
  ipcMain.handle("desktop:complete-local-login-hint", (event, payload) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const expectedServerUrl = getLocalLoginServerUrl();
    const serverUrl = String(payload?.serverUrl || "").replace(/\/+$/, "").toLowerCase();
    const username = String(payload?.username || "").trim();
    if (
      currentMode !== "full"
      || currentRuntime !== "local"
      || !expectedServerUrl
      || serverUrl !== expectedServerUrl.toLowerCase()
      || username !== "desktop"
    ) {
      return { ok: false, reason: "not-local-desktop-login" };
    }
    writeSettings({ localLoginHintDismissed: true });
    return { ok: true };
  });

  // Phase A: 切换到云账号时 renderer 调这个清掉本地缓存，避免下次启动又被自动登录。
  // 注意只清主进程内存里的缓存；userData 下的 secret 文件保留（用户随时可以切回本地账号）。
  ipcMain.removeHandler("desktop:clear-local-auth");
  ipcMain.handle("desktop:clear-local-auth", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    taskWidget.close();
    localAuthCache = null;
    return { ok: true };
  });

  // 收到浏览器剪藏的配对请求时由页面调用：窗口可能在托盘、最小化或被浏览器挡住，用户看不到确认弹窗。
  ipcMain.removeHandler("desktop:bring-to-front-for-pairing");
  ipcMain.handle("desktop:bring-to-front-for-pairing", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const raised = event.senderFrame === event.sender.mainFrame && !getIsQuitting() && showMainWindow();
    return raised ? { ok: true } : { ok: false, error: "MAIN_WINDOW_UNAVAILABLE" };
  });

  // Explicit return after logout. Never create, unlock or reset an account here.
  // 失败时返回错误码，登录页据此说明原因，并决定是否提供「恢复本机账号」。
  ipcMain.removeHandler("desktop:resume-local-auth");
  ipcMain.handle("desktop:resume-local-auth", async (event, target) => {
    const renamed = target === "renamed";
    const serverUrl = getLocalLoginServerUrl();
    // 等待确认和请求期间，窗口、运行时或端口都可能已经变化，每一步之后都要重新检查
    const refuse = () => {
      const reject = assertMainWindowSender(event);
      if (reject) return reject;
      if (isLiteOnlyBuild() || currentRuntime !== "local") return { ok: false, error: "LOCAL_RUNTIME_UNAVAILABLE" };
      if (!serverUrl || getLocalLoginServerUrl() !== serverUrl) return { ok: false, error: "BACKEND_UNAVAILABLE" };
      return null;
    };
    let refused = refuse();
    if (refused) return refused;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "question", title: "直接在本机使用",
      message: renamed ? "使用本机凭据登录旧版改过名的账号？此操作不会合并或迁移数据。" : "使用本机托管的 desktop 账号进入本地空间？",
      buttons: ["取消", "进入本地空间"], defaultId: 0, cancelId: 0,
    });
    if (response !== 1) return { cancelled: true };
    refused = refuse();
    if (refused) return refused;
    const { account, reason } = await requestLocalAccountBootstrap(localApiRequest, getLocalAccountSecret(), false, renamed);
    refused = refuse();
    if (refused) return refused;
    if (!account) return { ok: false, error: reason };
    // 旧账号只交给本次登录，不写入 NAS 首次下载使用的托管账号缓存。
    if (renamed && account.user.id && account.user.username && account.user.username !== "desktop") {
      return { ...account, serverUrl, renamed: true };
    }
    if (renamed || account.user.username !== "desktop") return { ok: false, error: "LOCAL_ACCOUNT_UNAVAILABLE" };
    localAuthCache = account;
    localAuthBootstrapSucceeded = true;
    localAuthBootstrapError = null;
    writeSettings({ localLoginHintDismissed: true });
    return { ...account, serverUrl };
  });

  ipcMain.removeHandler("desktop:reset-local-auth");
  ipcMain.handle("desktop:reset-local-auth", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;

    // SEC-ELECTRON-01-B2-B1: 主进程级别用户确认，防止 XSS 或误触重置本地账号
    const parentWin = BrowserWindow.getFocusedWindow() || mainWindow;
    const { response } = await dialog.showMessageBox(parentWin || null, {
      type: "warning",
      title: "重置本地账号？",
      message: "此操作会把当前数据目录的 desktop 账号密码重置为本机托管凭据，并使该账号的旧登录会话失效；不会删除笔记或附件。请先确认本地数据位置及备份。是否继续？",
      detail: `本地数据位置：${getUserDataPath()}`,
      buttons: ["取消", "重置"],
      defaultId: 0,  // 默认按钮是取消
      cancelId: 0,   // Esc / 关闭弹窗视为取消
    });

    // 用户点击"取消"或关闭弹窗
    if (response !== 1) {
      return { ok: false, cancelled: true };
    }

    // 用户点击"重置"
    return resetLocalAccountAuth();
  });

  /**
   * renderer → main：上报格式状态，同步系统菜单栏 checked 标记。
   *
   * 为什么是 ipcMain.on 而不是 handle：
   *   - renderer 调用 ipcRenderer.send 是"火后不管"的单向通道，没有返回值预期；
   *   - 避免 renderer 在高频场景下 awaiting invoke 带来的微任务栈压力。
   *
   * 节流由 renderer 负责（100ms + 浅比较）——main 侧不再二次节流，
   * 收到即应用；Electron 的 MenuItem.checked 设置本身是轻量同步操作。
   */
  ipcMain.removeAllListeners("menu:format-state");
  ipcMain.on("menu:format-state", (_event, state) => {
    try {
      applyFormatState(state);
    } catch (err) {
      console.warn("[main] applyFormatState failed:", err);
    }
  });

  // ---------- 模式切换：renderer 主动触发 ----------
  // 前端"设置 / 关于"页可以放一个按钮调用这些接口，等价于走系统菜单。
  ipcMain.removeHandler("mode:switch-to-lite");
  ipcMain.handle("mode:switch-to-lite", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    await switchToLite(mainWindow);
    return { ok: true };
  });

  ipcMain.removeHandler("mode:switch-to-full");
  ipcMain.handle("mode:switch-to-full", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    await switchToFull();
    return { ok: true };
  });

  ipcMain.removeHandler("mode:change-server");
  ipcMain.handle("mode:change-server", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    await changeRemoteServer();
    return { ok: true };
  });

  // ---------- 导出 PDF（renderer 传入完整 HTML，主进程静默生成 PDF 并弹保存对话框） ----------
  //
  // 设计要点：
  //   1. 用一个**离屏 BrowserWindow**（show:false）加载 data: URL 来承载 HTML，
  //      这样能拿到完整 DOM + 完整样式渲染 → webContents.printToPDF 出矢量 PDF，
  //      文字可选、中文不失真，零额外依赖。
  //   2. 等 did-finish-load + 图片全部 decode 后再 printToPDF，避免缺图。
  //   3. 保存路径通过 dialog.showSaveDialog 让用户确认文件名/位置，默认在"文档"目录。
  //   4. 函数签名与 renderer 约定：
  //        invoke("export:note-to-pdf", { html, suggestedName })
  //          → { ok, path?, canceled?, error? }
  ipcMain.removeHandler("export:note-to-pdf");
  ipcMain.handle("export:note-to-pdf", async (event, payload) => {
    // SEC-ELECTRON-01-B: 来源校验
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const { html, suggestedName } = payload || {};
    if (typeof html !== "string" || !html) {
      return { ok: false, error: "EMPTY_HTML" };
    }

    // 先弹保存对话框（在正式渲染之前，用户取消就不用浪费渲染资源）
    const safeName = String(suggestedName || "note").replace(/[\\/:*?"<>|]/g, "_");
    const defaultPath = path.join(app.getPath("documents"), `${safeName}.pdf`);
    const parentWin = BrowserWindow.getFocusedWindow() || mainWindow;
    const saveRes = await dialog.showSaveDialog(parentWin || null, {
      title: "保存 PDF",
      defaultPath,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, canceled: true };
    }
    const outPath = saveRes.filePath;

    // 离屏窗口承载 HTML
    const offscreen = new BrowserWindow({
      show: false,
      width: 900,
      height: 1100,
      webPreferences: {
        offscreen: false,
        sandbox: true,
        contextIsolation: true,
        // 不需要 node 集成，纯展示
        nodeIntegration: false,
        // 禁用外部导航，安全兜底
        webSecurity: true,
      },
    });
    // SEC-ELECTRON-01-C-B2-B3: 禁止 data URL 窗口打开新窗口
    offscreen.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    try {
      // 用 data: URL 加载 HTML；base64 编码避免 URL 中特殊字符截断
      const dataUrl =
        "data:text/html;charset=utf-8;base64," +
        Buffer.from(html, "utf-8").toString("base64");

      await offscreen.loadURL(dataUrl);

      // 等图片全部解码完成（HTML 里可能有 data: 图或 localhost 后端图）
      const renderState = await offscreen.webContents.executeJavaScript(`
        (async () => {
          const imgs = Array.from(document.images || []);
          await Promise.all(imgs.map(img => {
            if (img.complete && img.naturalWidth > 0) return Promise.resolve();
            return new Promise(res => {
              img.addEventListener('load', res, { once: true });
              img.addEventListener('error', res, { once: true });
              setTimeout(res, 3000); // 兜底 3s
            });
          }));
          await document.fonts.ready;
          // 再给布局一点时间
          await new Promise(r => setTimeout(r, 100));
          const title = document.querySelector('.title');
          const content = document.querySelector('.content');
          const titleRect = title && title.getBoundingClientRect();
          return {
            width: document.documentElement.scrollWidth,
            height: document.documentElement.scrollHeight,
            titleWidth: titleRect && titleRect.width,
            titleHeight: titleRect && titleRect.height,
            hasContentContainer: !!content,
          };
        })()
      `, true);
      if (!isPdfRenderReady(renderState)) {
        throw new Error('PDF_RENDER_EMPTY');
      }

      const pdfBuffer = await offscreen.webContents.printToPDF({
        printBackground: true,
        pageSize: "A4",
        margins: { marginType: "default" },
        preferCSSPageSize: true,
      });
      if (!isPdfBufferValid(pdfBuffer)) {
        throw new Error('PDF_OUTPUT_EMPTY');
      }
      fs.writeFileSync(outPath, pdfBuffer);
      return { ok: true, path: outPath };
    } catch (err) {
      console.error("[export:note-to-pdf] failed:", err);
      return { ok: false, error: String(err && err.message || err) };
    } finally {
      try { offscreen.destroy(); } catch { /* noop */ }
    }
  });
}

// ---------- 生命周期 ----------
// macOS 双击 .md 的 open-file 事件需要在 ready 之前监听
const fileWindows = createFileWindows({
  getFrontendDist, getLocale: getActiveLocale, getMainWindow: () => mainWindow, getUserDataRoot,
  openLibrary() { startLibrary(); showMainWindow(); },
});
const { handleArgv } = fileWindows;
let libraryStarted = false;
function startLibrary() {
  if (libraryStarted) return;
  libraryStarted = true;
  app.whenReady().then(initializeLibrary);
}

async function initializeDesktopDataRuntime() {
  if (currentRuntime === "remote") {
    await waitForRemoteReady(currentRemoteUrl, 15000);
  } else if (getDevelopmentBackendUrl()) {
    await waitForRemoteReady(getDevelopmentBackendUrl(), 15000);
  } else {
    if (!backendPort) await startBackend();
    try {
      localAuthCache = await ensureLocalAccount();
    } catch (e) {
      console.warn("[Electron] ensureLocalAccount failed:", e?.message || e);
      localAuthCache = null;
    }
  }
}

async function recoverCompletedLocalMigration() {
  if (isLiteOnlyBuild() || !["running", "failed"].includes(readSettings().liteMigrationStatus)) return;
  try {
    if (!backendPort) await startBackend();
    localAuthCache = await ensureLocalAccount();
    if (!localAuthCache?.token) return;
    const res = await fetch(`http://127.0.0.1:${backendPort}/api/sync/local/lite-migration`, {
      headers: { Authorization: `Bearer ${localAuthCache.token}` },
    });
    const progress = await res.json();
    if (res.ok && progress.stage === "complete" && progress.remoteUrl === currentRemoteUrl) {
      writeSettings({ liteMigrationStatus: "complete", runtime: "local", activeSyncProfileId: progress.profileId });
      currentRuntime = "local";
    }
  } catch (error) {
    console.warn("[lite-migration] recovery deferred:", error?.code || "LOCAL_RECOVERY_UNAVAILABLE");
  }
}

// 单独双击本地文件时不启动数据库、登录、网络连接或首启设置。
app.whenReady().then(() => {
  currentLocale = readDesktopLanguage(getUserDataRoot());
  if (!fileWindows.start() || clipperLaunch) {
    startLibrary();
  } else if (hotUpdate?.getStatus().trial) {
    // 文件窗口不经过主应用的就绪确认，不能把单独编辑文件记成一次热更新启动失败。
    hotUpdate.reportEnvironmentFailure("document-only");
  }
});

async function initializeLibrary() {
  const liteOnly = isLiteOnlyBuild();

  try {
    if (!liteOnly && !getDevelopmentBackendUrl()) {
      accountLibraries = openLibraries(getUserDataRoot());
      if (overlapsLibraryRoot(getUserDataRoot(), getUserDataPathFromRoot(getUserDataRoot()))) {
        throw new Error("RESERVED_LIBRARY_DIRECTORY");
      }
    }
    setSettingsPath(getUserDataPath());
  } catch (err) {
    const hint = err.code === "DATA_DIR_UNAVAILABLE" || err.code === "DATA_DIR_INVALID"
      ? "无法读取原数据目录。请检查磁盘连接、目录权限和 nowen-data-location.json 后重新启动。未切换到空库。"
      : "请检查本地库目录和 libraries.json，原文件已保留。";
    dialog.showErrorBox("无法安全打开本地库", hint + "\n" + err.message);
    app.quit();
    return;
  }

  let settings = readSettings();
  currentMode = settings.mode;
  currentRemoteUrl = settings.remoteUrl;
  currentRuntime = shouldUseLocalRuntime(settings) ? "local" : "remote";
  currentHideMenuBar = !!settings.hideMenuBar;

  if (!accountLibraries?.active) await promptDataDirOnFirstRunIfNeeded();

  // 目录选择完成后，再把所有依赖数据目录的模块指向最终路径。
  setSettingsPath(getUserDataPath());
  setCredentialsPath(getUserDataPath());
  folderSync.setDataDir(getUserDataPath());
  settings = readSettings();
  currentMode = settings.mode;
  currentRemoteUrl = settings.remoteUrl;
  currentRuntime = shouldUseLocalRuntime(settings) ? "local" : "remote";
  currentHideMenuBar = !!settings.hideMenuBar;

  // 主窗口可使用用户指定的持久化会话目录；离线 IndexedDB 与必要的
  // renderer 登录态会在重启阶段一并迁移，避免更换位置后被迫重新登录。
  const rendererSession = prepareRendererSession(settings);
  configureRendererSession(rendererSession);
  console.log("[Electron] CSP Report-Only injected via webRequest.onHeadersReceived");

  // Lite-only 包强制使用 lite 模式：哪怕用户手改 settings.json 为 full 也纠正回来
  if (liteOnly && currentMode !== "lite") {
    console.log("[Electron] lite-only build detected, forcing mode=lite");
    currentMode = "lite";
    currentRuntime = shouldUseLocalRuntime(writeSettings({ mode: "lite", remoteUrl: currentRemoteUrl }))
      ? "local"
      : "remote";
  }
  // A Lite package has no embedded backend, even if settings were copied from Full.
  if (liteOnly) currentRuntime = "remote";

  // Lite-only 首启没有服务器地址：立刻弹 setup 窗口
  if (liteOnly && currentMode === "lite" && !currentRemoteUrl) {
    console.log("[Electron] lite-only first launch, opening setup window");
    const r = await openSetupWindow({ initialUrl: "" });
    if (!r.ok) {
      // 用户取消 → 直接退出
      app.quit();
      return;
    }
    currentRemoteUrl = r.url;
    currentRuntime = shouldUseLocalRuntime(writeSettings({ mode: "lite", remoteUrl: r.url }))
      ? "local"
      : "remote";
  }

  console.log(
    `[Electron] mode=${currentMode} runtime=${currentRuntime}${liteOnly ? " (lite-only build)" : ""}` +
      (currentMode === "lite" ? ` remoteUrl=${currentRemoteUrl}` : "")
  );

  // 后台启动不弹闪屏，避免打断用户正在用的窗口
  if (!keepMainWindowHidden) createSplash(
    currentRuntime === "remote"
      ? `正在连接 ${safeHost(currentRemoteUrl)}`
      : getDevelopmentBackendUrl()
        ? `正在连接开发服务 ${safeHost(getDevelopmentBackendUrl())}`
      : "正在启动本地服务"
  );

  try {
    await recoverCompletedLocalMigration();
    await initializeDesktopDataRuntime();
    createWindow();
  } catch (err) {
    console.error("[Electron] Startup failed:", err);
    if (err?.code === "DATABASE_UPGRADE_REQUIRED") {
      stopBackend();
      await showDatabaseUpgradeGuard(err);
      return;
    }
    // 远端服务连不上与热更新包无关，不计入新包的试运行次数。
    if (currentRuntime === "remote") hotUpdate?.reportEnvironmentFailure("remote-unreachable");
    showStartupError(err);
    stopBackend();
    // Lite 启动失败时给用户机会改服务器或回退到本地
    if (currentMode === "lite") {
      await offerLiteRecovery();
    } else {
      app.quit();
    }
    return;
  }

  // 原生菜单（accelerator 同时担当全局快捷键）
  const initialLocale = getActiveLocale();
  buildMenu({
    onCheckForUpdates: () => checkForUpdatesManually(),
    openAboutWindow,
    mode: currentMode,
    liteOnly: isLiteOnlyBuild(),
    locale: initialLocale,
    onSwitchToLite: () => switchToLite(mainWindow),
    onSwitchToFull: () => switchToFull(),
    onChangeServer: () => changeRemoteServer(),
  });
  applyMenuBarPreference();

  // ---------- macOS Dock Quick Action（HIG：Dock 右键菜单） ----------
  // 用户未启动窗口时右键 Dock 即可快速进入关键操作。app.dock 仅存在于 darwin，
  // 其它平台跳过；点击会先确保主窗口可见并聚焦，再向 renderer 发送业务事件。
  applyDockMenu(initialLocale);

  // 托盘
  const initialDesktopSettings = readSettings();
  createTray({
    getMainWindow: () => mainWindow,
    onNewNote: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("menu:new-note");
      }
    },
    onQuickNote: () => {
      void openQuickNotePopup();
    },
    quickNoteEnabled: initialDesktopSettings.quickNoteEnabled,
    showModeInTray: initialDesktopSettings.showModeInTray,
    mode: currentMode,
    liteOnly: isLiteOnlyBuild(),
    locale: initialLocale,
    onSwitchToLite: () => switchToLite(mainWindow),
    onSwitchToFull: () => switchToFull(),
    onChangeServer: () => changeRemoteServer(),
  });
  syncQuickNoteShortcut();

  // IPC
  registerAppIpc();
  registerHotUpdateIpc();
  registerCredentialsIpc();

  // 文件夹同步 IPC（SEC-ELECTRON-01-B: 全部加 sender 校验）
  ipcMain.handle("folder-sync:select-folder", async (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths.length) {
      return { cancelled: true };
    }
    return { cancelled: false, path: result.filePaths[0] };
  });

  // 桌面端本地文件夹零拷贝直导 IPC：由主进程原生弹窗选目录并附带桌面密钥调用本地后端，
  // renderer 无法伪造任意路径，也不经过浏览器打包和 HTTP 上传。
  ipcMain.handle("migration:import-local-folder", async (event, payload) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!backendPort || currentRuntime !== "local") {
      return { ok: false, code: "MIGRATION_LOCAL_DIR_UNAVAILABLE", error: "仅桌面端本地模式支持直接导入本地文件夹" };
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths.length) {
      return { ok: true, cancelled: true };
    }
    const token = (typeof payload?.token === "string" && payload.token.trim())
      ? payload.token.trim().slice(0, 8192)
      : (localAuthCache?.token || "");
    if (!token) {
      return { ok: false, code: "UNAUTHENTICATED", error: "请先登录" };
    }
    const body = { directoryPath: result.filePaths[0] };
    if (typeof payload?.workspaceId === "string" && payload.workspaceId.trim()) {
      body.workspaceId = payload.workspaceId.trim().slice(0, 128);
    }
    if (typeof payload?.targetNotebookId === "string" && payload.targetNotebookId.trim()) {
      body.targetNotebookId = payload.targetNotebookId.trim().slice(0, 128);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${backendPort}/api/migrations/local-directory`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Nowen-Desktop-Secret": getLocalAccountSecret(),
        },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, status: res.status, code: data?.code || "MIGRATION_REQUEST_FAILED", error: data?.error || "导入本地文件夹失败" };
      }
      return { ok: true, cancelled: false, job: data };
    } catch (err) {
      return { ok: false, code: "MIGRATION_LOCAL_DIR_FAILED", error: err?.message || String(err) };
    }
  });
  ipcMain.handle("folder-sync:get-configs", (event) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    return folderSync.readConfigs();
  });
  ipcMain.handle("folder-sync:save-config", (event, config) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!config || typeof config !== "object") return { ok: false, error: "INVALID_CONFIG" };
    // SEC-ELECTRON-01-C-RV1: 主进程侧字段白名单（双层防御，与 preload 对齐）
    const safe = {};
    if (typeof config.folderId === "string") safe.folderId = config.folderId.slice(0, 128);
    if (typeof config.folderPath === "string") safe.folderPath = config.folderPath.slice(0, 4096);
    if (typeof config.targetNotebookId === "string" || config.targetNotebookId === null) {
      safe.targetNotebookId = config.targetNotebookId;
    }
    if (typeof config.includeSubfolders === "boolean") safe.includeSubfolders = config.includeSubfolders;
    if (Array.isArray(config.fileTypes)) {
      const allowedExts = [".md", ".markdown", ".txt", ".html", ".htm", ".pdf", ".docx"];
      safe.fileTypes = config.fileTypes.filter(e => typeof e === "string" && allowedExts.includes(e.toLowerCase()));
    }
    if (typeof config.intervalMinutes === "number" && config.intervalMinutes >= 5 && config.intervalMinutes <= 1440) {
      safe.intervalMinutes = config.intervalMinutes;
    } else if (config.intervalMinutes === null) {
      safe.intervalMinutes = null;
    }
    if (typeof config.enabled === "boolean") safe.enabled = config.enabled;
    return folderSync.saveConfig(safe);
  });

  // SEC-ELECTRON-01-C: folder-sync 参数校验辅助函数
  function validateFolderId(folderId) {
    return typeof folderId === "string" && folderId.length > 0 && folderId.length <= 128
      && !folderId.includes("..") && !folderId.includes("/") && !folderId.includes("\\");
  }
  function validateRelativePath(p) {
    return typeof p === "string" && p.length > 0 && p.length <= 4096
      && !p.includes("..") && !/^[A-Za-z]:/.test(p) && !p.startsWith("/");
  }

  ipcMain.handle("folder-sync:remove-config", (event, folderId) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    return folderSync.removeConfig(folderId);
  });
  ipcMain.handle("folder-sync:get-logs", (event, folderId) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    return folderSync.getLogs(folderId);
  });
  ipcMain.handle("folder-sync:run-now", (event, folderId) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    return folderSync.runNow(folderId);
  });
  ipcMain.handle("folder-sync:get-index", (event, folderId) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    return folderSync.getIndex(folderId);
  });
  ipcMain.handle("folder-sync:get-pending-uploads", (event, folderId) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    return folderSync.getPendingUploads(folderId);
  });
  ipcMain.handle("folder-sync:mark-upload-result", (event, folderId, relativePath, result) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    if (!validateRelativePath(relativePath)) return { ok: false, error: "INVALID_PATH" };
    if (!result || typeof result !== "object") return { ok: false, error: "INVALID_RESULT" };
    return folderSync.markUploadResult(folderId, relativePath, result);
  });
  ipcMain.handle("folder-sync:append-log", (event, folderId, type, message, detail) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    // SEC-ELECTRON-01-C-RV1: 主进程侧 type/message/detail 校验（双层防御）
    const allowedTypes = ["info", "warn", "error", "sync", "upload"];
    const safeType = allowedTypes.includes(type) ? type : "info";
    const safeMsg = typeof message === "string" ? message.slice(0, 1000) : "";
    const safeDetail = typeof detail === "string" ? detail.slice(0, 2000) : "";
    folderSync.appendLog(folderId, safeType, safeMsg, safeDetail);
    return { ok: true };
  });
  ipcMain.handle("folder-sync:get-upload-file", (event, folderId, relativePath) => {
    const reject = assertMainWindowSender(event);
    if (reject) return reject;
    if (!validateFolderId(folderId)) return { ok: false, error: "INVALID_FOLDER_ID" };
    if (!validateRelativePath(relativePath)) return { ok: false, error: "INVALID_PATH" };
    return folderSync.getUploadFile(folderId, relativePath);
  });

  // 局域网服务发现的 IPC 已在更早处注册（setup 窗口依赖它）；这里不重复注册

  // 自动更新（生产环境生效）
  initAutoUpdater({
    onBeforeQuit: () => (fileWindows.closeAllAsync ? fileWindows.closeAllAsync() : fileWindows.closeAll()),
    onQuitRequested: () => markQuitting(),
  });
  // 把 userData 路径注入 updater，升级前 DB 备份需要从这里取
  setUpdaterContext({
    getUserDataPath,
    getLibraryDataDirs: () => [getUserDataPathFromRoot(getUserDataRoot()), ...(accountLibraries?.dataDirectories() || [])],
  });

  app.on("activate", () => {
    // macOS 打开文件后可能补发 activate，不能抢走文档焦点或启动登录。
    if (fileWindows.isFocused()) return;
    if (mainWindow) showMainWindow();
    else if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on("window-all-closed", () => {
  if (!libraryStarted) {
    app.quit();
    return;
  }
  // 有托盘时不退出；仅 macOS 保持默认行为（本来就不退出）
  // 实际上开启了托盘 + close 拦截后，这里几乎不会走到
  if (process.platform !== "darwin" && getIsQuitting()) {
    stopBackend();
    destroyTray();
    app.quit();
  }
});

app.on("will-quit", () => {
  if (registeredQuickNoteShortcut) {
    try { globalShortcut.unregister(registeredQuickNoteShortcut); } catch { /* ignore */ }
    registeredQuickNoteShortcut = "";
  }
  cleanupAttachmentCopies();
});
app.on("before-quit", (event) => {
  if (!fileWindows.closeAll()) {
    event.preventDefault();
    return;
  }
  markQuitting();
  taskWidget.close();
  quickNote.close();
  stopBackend();
  destroyTray();
  // 后端还在落盘：先等它退出再真正退出应用（再次触发时 backendExit 已清空）。
  if (backendExit) {
    event.preventDefault();
    backendExit.finally(() => app.quit());
  }
});
