import type { SupportedAppLanguage } from "@/i18n/locale";
/**
 * Electron Desktop Bridge
 * -------------------------------------------------------------
 * 通过 preload 注入的 window.nowenDesktop 与主进程通信。
 * Web 端不会有 window.nowenDesktop，这里做了兜底，安全用在 SSR/浏览器环境。
 *
 * 约定的菜单事件：
 *   menu:new-note         新建笔记（Electron：Ctrl/Cmd+N）
 *   menu:search           搜索笔记（Ctrl/Cmd+F）
 *   menu:open-settings    打开设置（Ctrl/Cmd+,）
 *   menu:open-shortcuts   打开键盘快捷键帮助（Ctrl/Cmd+Shift+/）
 *   menu:toggle-sidebar   切换笔记列表（Ctrl/Cmd+Shift+B）
 *   menu:focus-note-list  聚焦笔记列表（无快捷键：Ctrl/Cmd+L 留给编辑器左对齐）
 *   menu:zoom-in/out/reset 视图缩放
 *
 * 自动更新事件：
 *   updater:status { status, version?, percent?, message? }
 *     status: "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error"
 */

export type DesktopMenuChannel =
  | "menu:new-note"
  | "menu:search"
  | "menu:open-settings"
  | "menu:open-shortcuts"
  | "menu:toggle-sidebar"
  | "menu:focus-note-list"
  | "menu:zoom-in"
  | "menu:zoom-out"
  | "menu:zoom-reset"
  | "menu:format"
  | "dock:new-note"
  | "dock:search"
  | "ugreen:gateway-ready"
  | "ugreen:auth-cancelled";

/** 格式菜单事件负载（menu:format） */
export interface FormatMenuPayload {
  mark?: "bold" | "italic" | "underline" | "strike" | "code";
  node?: "heading" | "paragraph";
  level?: number;
  /** 段落对齐（富文本快捷键 Ctrl/Cmd+L、Ctrl/Cmd+E）；Markdown 编辑器没有对齐，忽略此项。 */
  align?: "left" | "center";
  /** 文字颜色 / 背景高亮快捷键（富文本编辑器专属）。 */
  color?: "text" | "highlight";
}

/**
 * 编辑器"格式状态"快照（renderer → main，同步系统菜单栏 checked 标记）。
 * null 表示"无可用编辑器"（切到 MD 模式 / 失焦 / 销毁），主进程应清空 checked。
 */
export interface FormatStateSnapshot {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  heading1?: boolean;
  heading2?: boolean;
  heading3?: boolean;
  heading4?: boolean;
  heading5?: boolean;
  heading6?: boolean;
  paragraph?: boolean;
}

export type UpdaterStatus =
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface UpdaterPayload {
  status: UpdaterStatus;
  version?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  message?: string;
}

export interface AppInfo {
  version: string;
  name: string;
  distribution?: "direct" | "microsoft-store";
  platform: string;
  arch: string;
  mode?: "full" | "lite";
  runtime?: "local" | "remote";
  directRemote?: boolean;
  localRuntimeAvailable?: boolean;
  localMigrationComplete?: boolean;
  hasRenamedAccount?: boolean;
  localServerUrl?: string | null;
  hideMenuBar?: boolean;
  // SEC-ELECTRON-01-C: 敏感字段可选，由 getDiagnosticsInfo 获取
  userData?: string;
  logDir?: string;
  backendPort?: number;
  remoteUrl?: string;
}

export interface LiteMigrationProgress {
  stage: "pending" | "auth_required" | "preparing" | "downloading" | "applying" | "attachments" | "verifying" | "switching" | "complete" | "failed";
  remoteUrl?: string | null;
  downloaded?: number;
  applied?: number;
  attachmentsDone?: number;
  attachmentsPending?: number;
  error?: string | null;
  /** 失败分类（后端 SyncErrorCode），例如 DATA_STRUCTURE。 */
  errorCode?: string | null;
  /** false 表示同一份数据再试必然得到同样的结果，应停止自动重试。旧版后端不返回，按可重试处理。 */
  retryable?: boolean | null;
  /** 脱敏诊断：阶段、步骤、原因标记、SQLite 错误码、父目录状态与脱敏后的实体标识，不含任何内容。 */
  diagnostic?: LiteMigrationDiagnostic | null;
}

export interface LiteMigrationDiagnostic {
  stage?: string;
  step?: string;
  reason?: string;
  sqliteCode?: string;
  entityType?: string;
  entityId?: string;
  parentId?: string;
  parentState?: string;
}

export interface LiteMigrationResult {
  ok: boolean;
  status?: number;
  progress?: LiteMigrationProgress;
  error?: string;
}

/** SEC-ELECTRON-01-C: 诊断信息（敏感字段，仅在需要时获取） */
export interface DiagnosticsInfo {
  userData: string;
  logDir: string;
  backendPort: number;
  remoteUrl: string;
}

export interface DataDirInfo {
  ok: boolean;
  currentPath: string;
  defaultPath: string;
  isCustom: boolean;
  exists: boolean;
  mode?: "full" | "lite";
}

export interface OfflineStorageInfo {
  ok: boolean;
  path: string;
  exists: boolean;
  isCustom: boolean;
}

export interface OfflineStorageChooseResult {
  ok: boolean;
  path?: string;
  canceled?: boolean;
  unchanged?: boolean;
  restarting?: boolean;
  error?: string;
}

export interface DataDirChooseResult {
  ok: boolean;
  path?: string;
  canceled?: boolean;
  error?: string;
}

export interface DataDirMigrationResult {
  ok: boolean;
  path?: string;
  error?: string;
  detail?: string;
  restartError?: string;
}

export type OpenFilePayload =
  | {
      id?: string;
      sourceKey?: string;
      contentHash?: string;
      name: string;
      content: string;
      mode?: "auto" | "note" | "markdown" | "insert" | "attachment";
      notebookId?: string;
      title?: string;
      location?: string;
      excerpt?: boolean;
    }
  | {
      id?: string;
      sourceKey?: string;
      contentHash?: string;
      name: string;
      bytes: ArrayBuffer;
      mode?: "auto" | "note" | "markdown" | "insert" | "attachment";
      notebookId?: string;
      title?: string;
      location?: string;
      excerpt?: boolean;
    };

export interface DesktopLibraryContextPayload {
  ok: boolean;
  reason?: string;
  notebooks?: Array<{ id: string; name: string }>;
  selectedNotebookId?: string | null;
  activeNote?: { id: string; title: string; locked?: boolean } | null;
  ai?: { configured: boolean; provider?: string; model?: string };
}

export interface DesktopDocAiAskPayload {
  id: string;
  fileName: string;
  kind: string;
  scope: "selection" | "page" | "full";
  location?: string;
  prompt: string;
  content: string;
}

export interface DesktopDocAiResult {
  ok: boolean;
  reason?: string;
  answer?: string;
  provider?: string;
  model?: string;
  error?: string;
}

/** 文件夹同步配置 */
export interface FolderSyncConfig {
  folderId: string;
  folderPath: string;
  targetNotebookId: string | null;
  includeSubfolders: boolean;
  fileTypes: string[];
  enabled: boolean;
  intervalMinutes: number | null;
  lastSyncedAt: string | null;
  lastScanAt?: string | null;
  lastScanStats?: FolderSyncScanStats | null;
  createdAt: string;
  updatedAt: string;
}

export interface FolderSyncScanStats {
  total: number;
  added: number;
  changed: number;
  unchanged: number;
  deleted: number;
  skipped: number;
  errors: number;
  durationMs?: number;
}

export interface FolderSyncScanResult extends FolderSyncScanStats {
  ok: boolean;
  folderId: string;
  scannedAt: string;
  code?: string;
  message?: string;
}

export interface FolderSyncIndexItem {
  relativePath: string;
  size: number;
  mtimeMs: number;
  sha256: string;
  status: "new" | "unchanged" | "changed" | "deleted" | "skipped" | "error" | "synced";
  lastScannedAt: string;
  lastSyncedAt: string | null;
  noteId?: string | null;
  attachmentId?: string | null;
  error?: string;
}

export interface FolderSyncLogItem {
  id: string;
  folderId: string;
  type: string;
  message: string;
  createdAt: string;
  detail?: unknown;
}

export interface FolderSyncUploadCandidate {
  relativePath: string;
  filename: string;
  sha256: string;
  sourcePathHash: string;
  size: number;
  mtimeMs: number;
  ext: string;
  contentText: string | null;
  existingNoteId: string | null;
  skipReason: string | null;
  action?: "upsert" | "delete" | "organize";
}

export interface FolderSyncPendingUploads {
  ok: boolean;
  folderId: string;
  config: { targetNotebookId: string | null };
  pending: FolderSyncUploadCandidate[];
  error?: string;
}

export interface FolderSyncUploadFileResult {
  ok: boolean;
  code?: string;
  message?: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  buffer?: string; // base64
}

export interface FolderSyncAPI {
  selectFolder(): Promise<{ cancelled: boolean; path?: string }>;
  getConfigs(): Promise<FolderSyncConfig[]>;
  saveConfig(config: Partial<FolderSyncConfig>): Promise<{ ok: boolean; config: FolderSyncConfig; error?: string }>;
  removeConfig(folderId: string): Promise<{ ok: boolean }>;
  getLogs(folderId: string): Promise<FolderSyncLogItem[]>;
  runNow(folderId: string): Promise<FolderSyncScanResult>;
  getIndex(folderId: string): Promise<FolderSyncIndexItem[]>;
  getPendingUploads(folderId: string): Promise<FolderSyncPendingUploads>;
  markUploadResult(folderId: string, relativePath: string, result: { success: boolean; noteId?: string; attachmentId?: string; skipped?: boolean; error?: string; hierarchyTarget?: string }): Promise<{ ok: boolean }>;
  getUploadFile(folderId: string, relativePath: string): Promise<FolderSyncUploadFileResult>;
  appendLog(folderId: string, type: string, message: string, detail?: unknown): Promise<{ ok: boolean }>;
}

export interface DesktopAccountHistoryItem {
  id: string;
  serverUrl: string;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  lastUsedAt: number;
  requiresReauth: boolean;
}

export interface DesktopAccountHistoryAPI {
  list(): Promise<DesktopAccountHistoryItem[]>;
  save(payload: {
    serverUrl: string;
    userId: string;
    username: string;
    displayName?: string;
    avatarUrl?: string;
    token: string;
    lastUsedAt?: number;
  }): Promise<{ ok: boolean; id?: string; error?: string }>;
  loadToken(id: string): Promise<{ ok: boolean; token?: string; error?: string }>;
  markRequiresReauth(id: string): Promise<{ ok: boolean; error?: string }>;
  remove(id: string): Promise<{ ok: boolean; error?: string }>;
}

export type DesktopAttachmentKind = "attachments" | "task-attachments" | "diary/attachments";

export interface DesktopAttachmentOpenResult {
  ok: boolean;
  error?: string;
  message?: string;
}

export interface DesktopHttpAPI {
  requestJson(payload: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }): Promise<{
    ok: boolean;
    status?: number;
    statusText?: string;
    headers?: Record<string, string>;
    body?: string;
    url?: string;
    error?: string;
  }>;
}

/** 桌面热更新状态，由主进程的壳加载器（electron/hot-update/runtime.js）给出。 */
export interface DesktopHotUpdateStatus {
  enabled: boolean;
  disabledReason: string | null;
  shellVersion: string;
  runtimeVersion: string | null;
  effectiveVersion: string;
  bundleId: string | null;
  trial: boolean;
  pending: { bundleId: string; version: string } | null;
  restartRequired: boolean;
  phase: "disabled" | "idle" | "checking" | "downloading" | "ready" | "up-to-date" | "error";
  message: string;
  lastCheckAt: number | null;
  autoDownload: boolean;
  lastRollback: { bundleId: string; version: string; reason: string; at: number } | null;
}

/** 界面只能查询、触发检查、确认就绪、请求重启；地址和公钥都由主进程固定。 */
export interface DesktopHotUpdateAPI {
  status: () => Promise<DesktopHotUpdateStatus | null>;
  check: () => Promise<DesktopHotUpdateStatus | null>;
  apply: () => Promise<boolean>;
  ready: () => Promise<DesktopHotUpdateStatus | null>;
  setAutoDownload: (enabled: boolean) => Promise<DesktopHotUpdateStatus | null>;
}

export interface NowenDesktopAPI {
  onFileImport?: (handler: ((file: OpenFilePayload) => Promise<boolean>) | null) => () => void;
  onLibraryContext?: (handler: (() => Promise<DesktopLibraryContextPayload>) | null) => () => void;
  onDocAiAsk?: (
    handler: ((payload: DesktopDocAiAskPayload) => Promise<DesktopDocAiResult>) | null,
    cancelHandler?: ((requestId: string) => void) | null,
  ) => () => void;
  on: (channel: string, listener: (payload: unknown) => void) => () => void;
  checkForUpdates: () => Promise<{ ok: boolean; reason?: string; version?: string }>;
  openMicrosoftStoreUpdates?: () => Promise<{ ok: boolean; reason?: string }>;
  quitAndInstall: () => Promise<{ ok: boolean }>;
  getAppInfo: () => Promise<AppInfo>;
  getDiagnosticsInfo?: () => Promise<DiagnosticsInfo>;
  /** 编辑器性能签收专用的 renderer 进程内存采样。 */
  getEditorPerformanceMetrics?: () => Promise<{ heapBytes: number }>;
  openLogDir: () => Promise<{ ok: boolean; path: string }>;
  openDataDir?: () => Promise<{ ok: boolean; path: string }>;
  attachments?: {
    openWithApp?: (request: {
      attachmentId: string;
      apiBase: string;
      kind: DesktopAttachmentKind;
      signature?: Record<string, string>;
    }) => Promise<DesktopAttachmentOpenResult>;
    openWithSystem?: (attachmentId: string) => Promise<DesktopAttachmentOpenResult>;
  };
  openUgreenRemoteWorkspace?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  getOfflineStorageInfo?: () => Promise<OfflineStorageInfo>;
  openOfflineStorageDir?: () => Promise<{ ok: boolean; path: string; error?: string }>;
  chooseOfflineStorageDir?: () => Promise<OfflineStorageChooseResult>;
  setHideMenuBar?: (next: boolean) => Promise<{ ok: boolean; hideMenuBar: boolean }>;
  /** 上报格式状态（同步菜单 checked）。preload 中已白名单化，仅 send，无 ack。 */
  sendFormatState?: (state: FormatStateSnapshot | null) => void;
  /** 桌面端模式切换 IPC。旧版本 preload 可能没有，调用方需做兜底。 */
  mode?: {
    switchToLite?: () => Promise<{ ok: boolean }>;
    switchToFull?: () => Promise<{ ok: boolean }>;
    changeServer?: () => Promise<{ ok: boolean }>;
  };
  accountLibraries?: {
    list(): Promise<LibraryCatalog | null>;
    switchTo(target: string | import("./syncLocalApi").AccountLibrary): Promise<{ ok: boolean; canceled?: boolean; current?: boolean }>;
  };
  dataDir?: {
    getInfo?: () => Promise<DataDirInfo>;
    choose?: () => Promise<DataDirChooseResult>;
    migrate?: (targetPath: string) => Promise<DataDirMigrationResult>;
  };
  getLocalAuth?: () => Promise<{ token: string; refreshToken?: string; user: unknown } | null>;
  getLocalLoginHint?: () => Promise<DesktopLocalLoginHint | null>;
  completeLocalLoginHint?: (payload: { serverUrl: string; username: string }) => Promise<{ ok: boolean; reason?: string }>;
  /** 失败时返回错误码，例如 LOCAL_ACCOUNT_REQUIRES_MANUAL_LOGIN、BACKEND_UNAVAILABLE；旧版本主进程只返回 null。 */
  resumeLocalAuth?: (target?: "renamed") => Promise<
    | { serverUrl: string; token: string; refreshToken?: string; user: import("@/types").User; renamed?: boolean }
    | { cancelled: true }
    | { ok: false; error: string }
    | null
  >;
  /** 收到浏览器剪藏的配对请求时，把主窗口带到前台。旧版本 preload 没有此方法。 */
  bringToFrontForPairing?: () => Promise<{ ok: boolean; error?: string }>;
  clearLocalAuth?: () => Promise<{ ok: boolean }>;
  resetLocalAuth?: () => Promise<{ ok: boolean; cancelled?: boolean; token?: string; refreshToken?: string; user?: unknown; error?: string }>;
  startLiteMigration?: (serverUrl: string, token: string, refreshToken?: string | null) => Promise<LiteMigrationResult>;
  getLiteMigrationProgress?: () => Promise<LiteMigrationResult>;
  isDesktop: true;
  platform: string;
  /** 主进程按 LC_ALL / LC_MESSAGES / LANG / app.getLocale() 解析出的系统语言（"zh-CN" | "en"）。 */
  systemLocale?: string;
  /** 通知主进程重建原生菜单/托盘语言。 */
  setLanguage?: (language: SupportedAppLanguage) => void;
  /**
   * 发布渠道（"lite" | "latest"）。由 preload 根据启动参数判定，
   * 与 electron-builder publish.channel 对齐；旧版本 preload 不暴露此字段 → undefined。
   */
  releaseChannel?: "lite" | "latest";
  /** Lite-only 发行版标识（旧版本 preload 可能没有，按 undefined 处理）。 */
  isLiteOnly?: boolean;
  /**
   * 是否 portable / 免安装版（Windows portable target）。
   * portable 包不支持 electron-updater 自更新，UI 应隐藏"检查更新"按钮，
   * 改为引导用户去 GitHub Release 页人工下载新版。
   * 旧版本 preload 不暴露此字段 → undefined（按 false 处理）。
   */
  isPortable?: boolean;
  /** 文件夹同步（Phase B：配置 CRUD；后续扩展扫描/导入）。旧版本 preload 无此字段。 */
  folderSync?: FolderSyncAPI;
  /** 桌面端本地文件夹零拷贝直导（旧版本 preload 无此字段）。 */
  migration?: {
    importLocalFolder?: (options?: {
      workspaceId?: string;
      targetNotebookId?: string;
      token?: string;
    }) => Promise<{
      ok: boolean;
      cancelled?: boolean;
      status?: number;
      code?: string;
      error?: string;
      job?: unknown;
    }>;
  };
  /** 桌面端多账号登录历史；令牌由主进程 safeStorage 加密。 */
  accountHistory?: DesktopAccountHistoryAPI;
  /** 桌面端 JSON API 原生请求通道；避免 file:// renderer 依赖 CORS 预检。 */
  http?: DesktopHttpAPI;
  /** 桌面热更新。旧版本 preload 没有此字段。 */
  hotUpdate?: DesktopHotUpdateAPI;
  taskWidget?: DesktopTaskWidgetAPI;
  quickNote?: DesktopQuickNoteAPI;
  documentViewer?: DesktopDocumentViewerAPI;
}

export interface DesktopDocumentViewerPreferences {
  defaultMarkdownMode: "live" | "source" | "split";
  defaultZoom: number;
  rememberReadingPosition: boolean;
  crashRecoveryEnabled: boolean;
  recoveryRetentionDays: number;
  recentFilesEnabled: boolean;
  legacyLibreOfficeConvertEnabled?: boolean;
  theme: "system" | "light" | "dark";
}

export interface DesktopDocumentViewerFormatSummary {
  ext: string;
  kind: "text" | "office" | "pdf" | "preview";
  role: "editor" | "open-with-candidate" | "in-app-open-only";
  editMode: "in-place" | "copy-only" | "read-only";
  maxMb: number;
  mimeType?: string;
}

export interface DesktopDocumentViewerRecentFile {
  documentKey: string;
  fileName: string;
  kind: string;
  openedAt: number;
  available?: boolean;
}

export interface DesktopDocumentViewerSettingsResponse {
  ok: true;
  preferences: DesktopDocumentViewerPreferences;
  associations: {
    platform: string;
    isPortable: boolean;
    isWindowsStore: boolean;
    defaultHandlerStatus: "check-in-system-settings";
    canOpenSystemDefaultApps: boolean;
    libreOfficeAvailable?: boolean;
    formats: DesktopDocumentViewerFormatSummary[];
    extendedFormats?: DesktopDocumentViewerFormatSummary[];
  };
  recoveryCount: number;
  readingPositionCount: number;
  recentFiles: DesktopDocumentViewerRecentFile[];
}

export interface DesktopDocumentViewerAPI {
  getSettings(): Promise<DesktopDocumentViewerSettingsResponse | { ok: false; error?: string }>;
  updateSettings(patch: Partial<DesktopDocumentViewerPreferences>): Promise<{ ok: true; preferences: DesktopDocumentViewerPreferences; recoveryCount: number; readingPositionCount: number; recentFiles?: DesktopDocumentViewerRecentFile[] } | { ok: false; error?: string }>;
  clearHistory(): Promise<{ ok: boolean }>;
  clearRecovery(): Promise<{ ok: boolean; removedCount?: number }>;
  openDefaultApps(): Promise<{ ok: boolean; reason?: string }>;
  openLocalFileDialog(): Promise<{ ok: boolean; opened?: number; canceled?: boolean }>;
  openRecent?(documentKey: string): Promise<{ ok: boolean; reason?: string | null }>;
  removeRecent?(documentKey: string): Promise<{ ok: boolean; recentFiles?: DesktopDocumentViewerRecentFile[] }>;
}

export interface DesktopQuickNoteSettings {
  ok: true;
  enabled: boolean;
  shortcut: string;
  defaultNotebookId: string;
  alwaysOnTop: boolean;
  showModeInTray: boolean;
  shortcutRegistered?: boolean;
  shortcutConflict?: boolean;
}

export type DesktopQuickNoteMainAPI = {
  open(apiBaseUrl?: string): Promise<DesktopTaskWidgetState>;
  getSettings(): Promise<DesktopQuickNoteSettings | { ok: false; error?: string }>;
  updateSettings(patch: Partial<{
    enabled: boolean;
    shortcut: string;
    defaultNotebookId: string;
    showModeInTray: boolean;
  }>): Promise<DesktopQuickNoteSettings | { ok: false; error?: string }>;
  onSaved(callback: (payload: { noteId?: string }) => void): () => void;
  onOpenNoteInMain(callback: (payload: { noteId?: string }) => void): () => void;
};

export type DesktopQuickNoteWindowAPI = {
  getState(): Promise<{ ok: true; alwaysOnTop: boolean; apiBaseUrl: string; defaultNotebookId: string } | { ok: false }>;
  setAlwaysOnTop(enabled: boolean): Promise<DesktopTaskWidgetState>;
  openInMain(noteId?: string): Promise<{ ok: boolean }>;
  notifySaved(noteId?: string): Promise<{ ok: boolean }>;
  close(): Promise<{ ok: boolean }>;
  onFocus(callback: () => void): () => void;
};

export type DesktopQuickNoteAPI = DesktopQuickNoteMainAPI | DesktopQuickNoteWindowAPI;

type DesktopTaskWidgetAPI =
  | { open(apiBaseUrl: string): Promise<DesktopTaskWidgetState> }
  | {
      getState(): Promise<{ ok: true; alwaysOnTop: boolean; apiBaseUrl: string } | { ok: false }>;
      setAlwaysOnTop(enabled: boolean): Promise<DesktopTaskWidgetState>;
      close(): Promise<{ ok: boolean }>;
    };

type DesktopTaskWidgetState = { ok: true; alwaysOnTop: boolean } | { ok: false };

function getBridge(): NowenDesktopAPI | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { nowenDesktop?: NowenDesktopAPI }).nowenDesktop ?? null;
}

export interface LibraryCatalog {
  activeId: string;
  libraries: import("./syncLocalApi").AccountLibrary[];
}

export const getAccountLibraries = () => getBridge()?.accountLibraries;

export const isDesktop = (): boolean => !!getBridge();

export function getDesktopTaskWidgetBridge(): DesktopTaskWidgetAPI | null {
  return getBridge()?.taskWidget ?? null;
}

export function getDesktopQuickNoteBridge(): DesktopQuickNoteAPI | null {
  return getBridge()?.quickNote ?? null;
}

export function getDesktopDocumentViewerBridge(): DesktopDocumentViewerAPI | null {
  return getBridge()?.documentViewer ?? null;
}

/** 检查文件夹同步是否可用 */
export function isFolderSyncAvailable(): boolean {
  return !!(window as any).nowenDesktop?.folderSync;
}

/** 获取文件夹同步桥接 API */
export function getFolderSyncBridge(): FolderSyncAPI | null {
  return (window as any).nowenDesktop?.folderSync ?? null;
}

/** 获取桌面端本地迁移直导桥接 API */
export function getDesktopMigrationBridge() {
  return getBridge()?.migration ?? null;
}

/**
 * 获取桌面端发布渠道标识：
 *   - "lite"    lite-only 发行版（electron-updater 仅从 latest-lite*.yml 拉取）
 *   - "latest"  默认 full 版
 *   - null      非 Electron 环境 / 旧版本 preload 未暴露 releaseChannel
 *
 * 兜底：若 preload 没注入 releaseChannel，但仍暴露了 isLiteOnly（过渡版本），
 * 从 isLiteOnly 推导一下；否则返回 null。
 */
export function getReleaseChannel(): "lite" | "latest" | null {
  const bridge = getBridge();
  if (!bridge) return null;
  if (bridge.releaseChannel === "lite" || bridge.releaseChannel === "latest") {
    return bridge.releaseChannel;
  }
  if (typeof bridge.isLiteOnly === "boolean") {
    return bridge.isLiteOnly ? "lite" : "latest";
  }
  return null;
}

/**
 * 是否 portable / 免安装版桌面端（Windows portable target）。
 *
 * portable 包**不支持** electron-updater 自更新——autoUpdater.checkForUpdates()
 * 会抛 error。AboutPanel 里据此把"检查桌面端更新"按钮替换成"前往下载页"，
 * 给用户一个明确的人工升级路径，避免静默失败。
 *
 * 旧版本 preload（没注入 isPortable 字段）按 false 处理，行为不变。
 */
export function isPortableDesktop(): boolean {
  const bridge = getBridge();
  return bridge?.isPortable === true;
}

/** 订阅菜单事件，返回反注册函数。非 Electron 环境返回 no-op。 */
export function onMenuAction(
  channel: DesktopMenuChannel,
  handler: (payload?: unknown) => void
): () => void {
  const bridge = getBridge();
  if (!bridge) return () => {};
  return bridge.on(channel, (p) => handler(p));
}

/** 订阅格式菜单事件（带 payload） */
export function onFormatMenu(
  handler: (payload: FormatMenuPayload) => void
): () => void {
  const bridge = getBridge();
  if (!bridge) return () => {};
  return bridge.on("menu:format", (p) => handler((p as FormatMenuPayload) ?? {}));
}

/** Native window locking notification carries no content or credentials. */
export function onEncryptedAutoLock(handler: () => void): () => void {
  const bridge = getBridge();
  return bridge ? bridge.on("security:auto-lock", handler) : () => {};
}

export function getDesktopHotUpdate(): DesktopHotUpdateAPI | null {
  return getBridge()?.hotUpdate ?? null;
}

/** 订阅桌面热更新状态 */
export function onDesktopHotUpdateStatus(handler: (status: DesktopHotUpdateStatus) => void): () => void {
  const bridge = getBridge();
  if (!bridge?.hotUpdate) return () => {};
  return bridge.on("hot-update:status", (payload) => handler(payload as DesktopHotUpdateStatus));
}

/** 订阅自动更新事件 */
export function onUpdaterStatus(
  handler: (payload: UpdaterPayload) => void
): () => void {
  const bridge = getBridge();
  if (!bridge) return () => {};
  return bridge.on("updater:status", (p) => handler(p as UpdaterPayload));
}

export async function checkForUpdates(): Promise<{ ok: boolean; reason?: string; version?: string }> {
  const bridge = getBridge();
  if (!bridge) return { ok: false, reason: "not-desktop" };
  return bridge.checkForUpdates();
}

export async function openMicrosoftStoreUpdates(): Promise<{ ok: boolean; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.openMicrosoftStoreUpdates) return { ok: false, reason: "not-supported" };
  return bridge.openMicrosoftStoreUpdates();
}

export async function quitAndInstall(): Promise<void> {
  const bridge = getBridge();
  if (!bridge) return;
  await bridge.quitAndInstall();
}

export async function getAppInfo(): Promise<AppInfo | null> {
  const bridge = getBridge();
  if (!bridge) return null;
  return bridge.getAppInfo();
}

export interface DesktopLocalLoginHint {
  serverUrl: string;
  username: string;
  password: string;
  role: "admin";
}

export async function startLiteMigration(serverUrl: string, token: string, refreshToken?: string | null): Promise<LiteMigrationResult> {
  const bridge = getBridge();
  if (!bridge?.startLiteMigration) return { ok:false,error:"当前桌面端不支持数据本地化迁移" };
  return refreshToken ? bridge.startLiteMigration(serverUrl,token,refreshToken) : bridge.startLiteMigration(serverUrl,token);
}

export async function getLiteMigrationProgress(): Promise<LiteMigrationResult> {
  const bridge = getBridge();
  if (!bridge?.getLiteMigrationProgress) return { ok:false,error:"当前桌面端不支持数据本地化迁移" };
  return bridge.getLiteMigrationProgress();
}

/** 获取 full 模式内置本地账号会话；非桌面端或 lite 模式返回 null。 */
export async function getDesktopLocalAuth(): Promise<{ token: string; user: unknown } | null> {
  const bridge = getBridge();
  if (!bridge?.getLocalAuth) return null;
  return bridge.getLocalAuth();
}

/** 获取 Full 桌面端尚未使用的本地登录信息；成功登录后主进程返回 null。 */
export async function getDesktopLocalLoginHint(): Promise<DesktopLocalLoginHint | null> {
  const bridge = getBridge();
  if (!bridge?.getLocalLoginHint) return null;
  return bridge.getLocalLoginHint();
}

/** 确认本地 desktop 账号已登录成功，并持久化关闭明文登录提示。 */
export async function completeDesktopLocalLoginHint(
  serverUrl: string,
  username: string,
): Promise<{ ok: boolean; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.completeLocalLoginHint) return { ok: false, reason: "not-supported" };
  return bridge.completeLocalLoginHint({ serverUrl, username });
}

/** SEC-ELECTRON-01-C: 获取诊断信息（敏感字段，仅在诊断/关于页面调用） */
export async function getDiagnosticsInfo(): Promise<DiagnosticsInfo | null> {
  const bridge = getBridge();
  if (!bridge?.getDiagnosticsInfo) return null;
  return bridge.getDiagnosticsInfo();
}

export async function setDesktopHideMenuBar(next: boolean): Promise<{ ok: boolean; hideMenuBar?: boolean; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.setHideMenuBar) return { ok: false, reason: "not-supported" };
  return bridge.setHideMenuBar(next);
}

/** 切换到桌面端本地 full 模式（由主进程确认、清 storage 并重启）。 */
export async function switchDesktopToFull(): Promise<{ ok: boolean; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.mode?.switchToFull) return { ok: false, reason: "not-supported" };
  return bridge.mode.switchToFull();
}

/** 切换到桌面端远端 lite 模式（主进程弹出服务器选择窗口）。 */
export async function switchDesktopToLite(): Promise<{ ok: boolean; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.mode?.switchToLite) return { ok: false, reason: "not-supported" };
  return bridge.mode.switchToLite();
}

/** 更换桌面端 lite 模式下的远端服务器。 */
export async function changeDesktopServer(): Promise<{ ok: boolean; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.mode?.changeServer) return { ok: false, reason: "not-supported" };
  return bridge.mode.changeServer();
}

/** 仅接收独立文件窗口发起的显式导入。 */
export function onFileImport(handler: ((file: OpenFilePayload) => Promise<boolean>) | null): () => void {
  return getBridge()?.onFileImport?.(handler) ?? (() => {});
}

/** 仅响应独立文件窗口在用户主动点击导入/文档 AI 时发起的只读上下文查询。 */
export function onLibraryContext(handler: (() => Promise<DesktopLibraryContextPayload>) | null): () => void {
  return getBridge()?.onLibraryContext?.(handler) ?? (() => {});
}

/** 仅响应独立文件窗口在用户显式点击文档 AI 发送后发起的提问与取消。 */
export function onDocAiAsk(
  handler: ((payload: DesktopDocAiAskPayload) => Promise<DesktopDocAiResult>) | null,
  cancelHandler?: ((requestId: string) => void) | null,
): () => void {
  return getBridge()?.onDocAiAsk?.(handler, cancelHandler) ?? (() => {});
}

/** 打开日志目录（用户反馈问题时附带日志） */
export async function openLogDir(): Promise<void> {
  const bridge = getBridge();
  if (!bridge) return;
  await bridge.openLogDir();
}

export async function openDataDir(): Promise<{ ok: boolean; path?: string; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.openDataDir) return { ok: false, reason: "not-supported" };
  return bridge.openDataDir();
}

export function getDesktopAttachmentOpener() {
  return getBridge()?.attachments?.openWithApp;
}

export async function openDesktopAttachmentWithSystem(
  attachmentId: string,
): Promise<DesktopAttachmentOpenResult> {
  const bridge = getBridge();
  if (!bridge?.attachments?.openWithSystem) return { ok: false, error: "NOT_DESKTOP" };
  return bridge.attachments.openWithSystem(attachmentId);
}

export async function getOfflineStorageInfo(): Promise<OfflineStorageInfo | null> {
  const bridge = getBridge();
  if (!bridge?.getOfflineStorageInfo) return null;
  return bridge.getOfflineStorageInfo();
}

export async function openOfflineStorageDir(): Promise<{ ok: boolean; path?: string; error?: string; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.openOfflineStorageDir) return { ok: false, reason: "not-supported" };
  return bridge.openOfflineStorageDir();
}

export async function chooseOfflineStorageDir(): Promise<OfflineStorageChooseResult> {
  const bridge = getBridge();
  if (!bridge?.chooseOfflineStorageDir) return { ok: false, error: "not-supported" };
  return bridge.chooseOfflineStorageDir();
}

export async function getDesktopDataDirInfo(): Promise<DataDirInfo | null> {
  const bridge = getBridge();
  if (!bridge?.dataDir?.getInfo) return null;
  return bridge.dataDir.getInfo();
}

export async function chooseDesktopDataDir(): Promise<DataDirChooseResult> {
  const bridge = getBridge();
  if (!bridge?.dataDir?.choose) return { ok: false, error: "not-supported" };
  return bridge.dataDir.choose();
}

export async function migrateDesktopDataDir(targetPath: string): Promise<DataDirMigrationResult> {
  const bridge = getBridge();
  if (!bridge?.dataDir?.migrate) return { ok: false, error: "not-supported" };
  return bridge.dataDir.migrate(targetPath);
}

export async function resetDesktopLocalAuth(): Promise<{ ok: boolean; cancelled?: boolean; token?: string; refreshToken?: string; user?: unknown; error?: string; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.resetLocalAuth) return { ok: false, reason: "not-supported" };
  return bridge.resetLocalAuth();
}

export async function bringToFrontForPairing(): Promise<void> {
  await getBridge()?.bringToFrontForPairing?.();
}

export async function clearDesktopLocalAuth(): Promise<{ ok: boolean; reason?: string }> {
  const bridge = getBridge();
  if (!bridge?.clearLocalAuth) return { ok: false, reason: "not-supported" };
  return bridge.clearLocalAuth();
}

/**
 * 上报当前编辑器的格式状态，供主进程同步系统菜单栏 checked 标记。
 *
 * 使用约束（调用方职责，不在此函数内做）：
 *   - 节流（建议 100ms）；
 *   - 浅比较去重（只在状态真正变化时调用）。
 *   这两项在 TiptapEditor 的 effect 内实现，此处保持"薄封装"。
 *
 * 非 Electron 环境 / 旧版本 preload（没注入 sendFormatState）自动 no-op。
 */
export function sendFormatState(state: FormatStateSnapshot | null): void {
  const bridge = getBridge();
  bridge?.sendFormatState?.(state);
}
