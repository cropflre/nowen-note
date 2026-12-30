// electron/preload.js
// 通过 contextBridge 把主进程事件暴露给 renderer，保持 contextIsolation=true。
const { contextBridge, ipcRenderer } = require("electron");

const allowedChannels = new Set([
  // 主进程 → renderer 的菜单/快捷键广播
  "menu:new-note",
  "menu:search",
  "menu:open-settings",
  "menu:open-shortcuts",
  "menu:toggle-sidebar",
  "menu:focus-note-list",
  "menu:zoom-in",
  "menu:zoom-out",
  "menu:zoom-reset",
  "security:auto-lock",
  // 格式菜单：{ mark?: "bold"|"italic"|"underline"|"strike"|"code", node?: "heading"|"paragraph", level?: number }
  "menu:format",
  // Dock Quick Action（macOS）
  "dock:new-note",
  "dock:search",
  // 自动更新状态
  "updater:status",
  // 热更新状态
  "hot-update:status",
  "ugreen:gateway-ready",
  "ugreen:auth-cancelled",
]);

function readSystemLocale() {
  try {
    const locale = ipcRenderer.sendSync("app:system-locale");
    return typeof locale === "string" && locale.trim() ? locale.trim() : undefined;
  } catch {
    return undefined;
  }
}

let importHandler;
let libraryContextHandler;
let docAiAskHandler;
let docAiCancelHandler;
let importSession = 0;
ipcRenderer.on("file:import", async (_event, msg) => {
  const { id, session, name, content, bytes, sourceKey, contentHash, mode, notebookId, title, location, excerpt } = msg || {};
  // 切换账号、重新挂载工作区后不接收上一会话的文件。
  if (!importHandler || session !== importSession) {
    ipcRenderer.send("file:import-result", id, false);
    return;
  }
  let ok = false;
  try {
    const payload = {
      id,
      name,
      sourceKey,
      contentHash,
      ...(bytes ? { bytes } : { content }),
      ...(typeof mode === "string" ? { mode } : {}),
      ...(typeof notebookId === "string" ? { notebookId } : {}),
      ...(typeof title === "string" ? { title } : {}),
      ...(typeof location === "string" ? { location } : {}),
      ...(excerpt === true ? { excerpt: true } : {}),
    };
    ok = await importHandler(payload) === true;
  }
  catch { /* 只反馈结果，不向日志或独立窗口传递笔记错误详情。 */ }
  ipcRenderer.send("file:import-result", id, ok);
});

ipcRenderer.on("file:library-context", async (_event, { id, session } = {}) => {
  if (!libraryContextHandler || session !== importSession) {
    ipcRenderer.send("file:library-context-result", id, { ok: false, reason: "login" });
    return;
  }
  try {
    const result = await libraryContextHandler();
    ipcRenderer.send("file:library-context-result", id, result || { ok: false, reason: "failed" });
  } catch {
    ipcRenderer.send("file:library-context-result", id, { ok: false, reason: "failed" });
  }
});

ipcRenderer.on("file:doc-ai-ask", async (_event, msg) => {
  const { id, session, fileName, kind, scope, location, prompt, content } = msg || {};
  if (!docAiAskHandler || session !== importSession) {
    ipcRenderer.send("file:doc-ai-result", id, { ok: false, reason: "login" });
    return;
  }
  try {
    const result = await docAiAskHandler({ id, fileName, kind, scope, location, prompt, content });
    ipcRenderer.send("file:doc-ai-result", id, result || { ok: false, reason: "failed" });
  } catch {
    ipcRenderer.send("file:doc-ai-result", id, { ok: false, reason: "failed" });
  }
});

ipcRenderer.on("file:doc-ai-cancel", (_event, { id, session } = {}) => {
  if (!docAiCancelHandler || session !== importSession) return;
  try { docAiCancelHandler(id); } catch { /* ignore */ }
});

const desktopBridge = {
  onFileImport(handler) {
    importHandler = handler;
    importSession++;
    ipcRenderer.send("file:import-ready", handler ? importSession : null);
    return () => {
      importHandler = undefined;
      ipcRenderer.send("file:import-ready", null);
    };
  },
  onLibraryContext(handler) {
    libraryContextHandler = handler || undefined;
    return () => {
      libraryContextHandler = undefined;
    };
  },
  onDocAiAsk(handler, cancelHandler) {
    docAiAskHandler = handler || undefined;
    docAiCancelHandler = cancelHandler || undefined;
    return () => {
      docAiAskHandler = undefined;
      docAiCancelHandler = undefined;
    };
  },
  /**
   * 订阅主进程事件。返回反注册函数。
   * @param {string} channel 频道名（必须在 allowedChannels 白名单中）
   * @param {(payload: any) => void} listener
   */
  on(channel, listener) {
    if (!allowedChannels.has(channel)) {
      console.warn("[preload] blocked channel:", channel);
      return () => {};
    }
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },

  // Return only public WeChat article URLs, never arbitrary clipboard text.
  readWechatArticleClipboard() {
    return ipcRenderer.invoke("clipboard:wechat-articles");
  },

  /** 主动触发更新检查 */
  checkForUpdates() {
    return ipcRenderer.invoke("updater:check");
  },

  /** Store 专用固定入口，无法由网页决定外部 URL */
  openMicrosoftStoreUpdates() {
    return ipcRenderer.invoke("updater:open-store");
  },

  /** 下载完成后由用户触发安装 */
  quitAndInstall() {
    return ipcRenderer.invoke("updater:quit-and-install");
  },

  /** 热更新：只能查询状态、触发检查、确认就绪、请求重启，地址和公钥都由主进程固定 */
  hotUpdate: {
    status: () => ipcRenderer.invoke("hot-update:status"),
    check: () => ipcRenderer.invoke("hot-update:check"),
    apply: () => ipcRenderer.invoke("hot-update:apply"),
    ready: () => ipcRenderer.invoke("hot-update:ready"),
    setAutoDownload: (enabled) => ipcRenderer.invoke("hot-update:set-auto-download", enabled === true),
  },

  /** 获取 app 基本信息（版本号等） */
  getAppInfo() {
    return ipcRenderer.invoke("app:info");
  },

  /** 打开日志目录（方便用户取日志反馈问题） */
  openLogDir() {
    return ipcRenderer.invoke("app:open-log-dir");
  },

  /** 打开本地数据目录，便于用户备份/定位 SQLite 与附件数据。 */
  openDataDir() {
    return ipcRenderer.invoke("app:open-data-dir");
  },

  /** 应用选择和文件路径均由主进程管理。 */
  attachments: {
    async openWithApp({ attachmentId, apiBase, kind, signature }) {
      const cancel = () => ipcRenderer.send("attachment:cancel-pending");
      window.addEventListener("nowen:token-changed", cancel);
      window.addEventListener("nowen:server-url-changed", cancel);
      window.addEventListener("pagehide", cancel);
      try {
        return await ipcRenderer.invoke("attachment:open-with-app", { attachmentId, apiBase, kind, signature });
      } finally {
        window.removeEventListener("nowen:token-changed", cancel);
        window.removeEventListener("nowen:server-url-changed", cancel);
        window.removeEventListener("pagehide", cancel);
      }
    },
    openWithSystem(attachmentId) {
      if (typeof attachmentId !== "string"
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attachmentId)) {
        return Promise.resolve({ ok: false, error: "INVALID_ATTACHMENT_ID" });
      }
      return ipcRenderer.invoke("attachment:open-with-system", { attachmentId });
    },
  },

  /** 查看桌面端 IndexedDB 离线缓存位置。 */
  getOfflineStorageInfo() {
    return ipcRenderer.invoke("app:get-offline-storage-info");
  },

  openOfflineStorageDir() {
    return ipcRenderer.invoke("app:open-offline-storage-dir");
  },

  /** 在无 Node/IPC 注入的 Electron 安全窗口中完成绿联认证并访问远程工作台。 */
  openUgreenRemoteWorkspace(url) {
    if (typeof url !== "string") {
      return Promise.resolve({ ok: false, error: "INVALID_URL" });
    }
    return ipcRenderer.invoke("app:open-ugreen-remote-workspace", { url: url.slice(0, 4096) });
  },

  chooseOfflineStorageDir() {
    return ipcRenderer.invoke("app:choose-offline-storage-dir");
  },

  /** 本地数据目录：查询、选择与迁移。 */
  accountLibraries: {
    list: () => ipcRenderer.invoke("app:list-libraries"),
    switchTo: (target) => ipcRenderer.invoke("app:switch-library", target),
  },
  dataDir: {
    getInfo() {
      return ipcRenderer.invoke("app:get-data-dir-info");
    },
    choose() {
      return ipcRenderer.invoke("app:choose-data-dir");
    },
    migrate(targetPath) {
      if (typeof targetPath !== "string") {
        return Promise.resolve({ ok: false, error: "INVALID_PATH" });
      }
      return ipcRenderer.invoke("app:migrate-data-dir", { targetPath: targetPath.slice(0, 4096) });
    },
  },

  /** 设置 Windows/Linux 原生菜单栏是否隐藏。 */
  setHideMenuBar(next) {
    return ipcRenderer.invoke("app:set-hide-menu-bar", Boolean(next));
  },

  /** 发送任务提醒通知（SEC-ELECTRON-01-C: 参数校验） */
  taskNotify(title, body) {
    const safeTitle = typeof title === "string" ? title.slice(0, 200) : "";
    const safeBody = typeof body === "string" ? body.slice(0, 1000) : "";
    return ipcRenderer.invoke("task:notify", { title: safeTitle, body: safeBody });
  },

  /** 检查通知权限 */
  taskNotifyPermission() {
    return ipcRenderer.invoke("task:notify-permission");
  },

  taskWidget: {
    open(apiBaseUrl) {
      return ipcRenderer.invoke("task-widget:open", typeof apiBaseUrl === "string" ? apiBaseUrl.slice(0, 4096) : "");
    },
  },

  quickNote: {
    open(apiBaseUrl) {
      return ipcRenderer.invoke("quick-note:open", typeof apiBaseUrl === "string" ? apiBaseUrl.slice(0, 4096) : "");
    },
    getSettings() {
      return ipcRenderer.invoke("quick-note:get-settings");
    },
    updateSettings(patch) {
      const safe = patch && typeof patch === "object" ? patch : {};
      return ipcRenderer.invoke("quick-note:update-settings", {
        ...(typeof safe.enabled === "boolean" ? { enabled: safe.enabled } : {}),
        ...(typeof safe.shortcut === "string" ? { shortcut: safe.shortcut.slice(0, 80) } : {}),
        ...(typeof safe.defaultNotebookId === "string" ? { defaultNotebookId: safe.defaultNotebookId.slice(0, 128) } : {}),
        ...(typeof safe.showModeInTray === "boolean" ? { showModeInTray: safe.showModeInTray } : {}),
      });
    },
    onSaved(callback) {
      const listener = (_event, payload) => callback(payload || {});
      ipcRenderer.on("quick-note:saved", listener);
      return () => ipcRenderer.removeListener("quick-note:saved", listener);
    },
    onOpenNoteInMain(callback) {
      const listener = (_event, payload) => callback(payload || {});
      ipcRenderer.on("quick-note:open-note", listener);
      return () => ipcRenderer.removeListener("quick-note:open-note", listener);
    },
  },

  documentViewer: {
    getSettings() {
      return ipcRenderer.invoke("document-viewer:get-settings");
    },
    updateSettings(patch) {
      const safe = patch && typeof patch === "object" ? patch : {};
      return ipcRenderer.invoke("document-viewer:update-settings", {
        ...(typeof safe.defaultMarkdownMode === "string" ? { defaultMarkdownMode: safe.defaultMarkdownMode } : {}),
        ...(Number.isFinite(Number(safe.defaultZoom)) ? { defaultZoom: Number(safe.defaultZoom) } : {}),
        ...(typeof safe.rememberReadingPosition === "boolean" ? { rememberReadingPosition: safe.rememberReadingPosition } : {}),
        ...(typeof safe.crashRecoveryEnabled === "boolean" ? { crashRecoveryEnabled: safe.crashRecoveryEnabled } : {}),
        ...(Number.isFinite(Number(safe.recoveryRetentionDays)) ? { recoveryRetentionDays: Number(safe.recoveryRetentionDays) } : {}),
        ...(typeof safe.recentFilesEnabled === "boolean" ? { recentFilesEnabled: safe.recentFilesEnabled } : {}),
        ...(typeof safe.legacyLibreOfficeConvertEnabled === "boolean" ? { legacyLibreOfficeConvertEnabled: safe.legacyLibreOfficeConvertEnabled } : {}),
        ...(typeof safe.theme === "string" ? { theme: safe.theme } : {}),
      });
    },
    clearHistory() {
      return ipcRenderer.invoke("document-viewer:clear-history");
    },
    clearRecovery() {
      return ipcRenderer.invoke("document-viewer:clear-recovery");
    },
    openDefaultApps() {
      return ipcRenderer.invoke("document-viewer:open-default-apps");
    },
    openLocalFileDialog() {
      return ipcRenderer.invoke("document-viewer:open-local-file");
    },
    openRecent(documentKey) {
      return ipcRenderer.invoke("document-viewer:open-recent", typeof documentKey === "string" ? documentKey.slice(0, 64) : "");
    },
    removeRecent(documentKey) {
      return ipcRenderer.invoke("document-viewer:remove-recent", typeof documentKey === "string" ? documentKey.slice(0, 64) : "");
    },
  },

  /** SEC-ELECTRON-01-C: 诊断信息接口（敏感路径等） */
  getDiagnosticsInfo() {
    return ipcRenderer.invoke("app:diagnostics-info");
  },

  /** 性能签收专用：读取当前 renderer 进程内存，不在正常业务流程自动调用。 */
  getEditorPerformanceMetrics() {
    return ipcRenderer.invoke("app:editor-performance-metrics");
  },

  /**
   * renderer → 主进程：上报当前编辑器"格式状态"，供主进程同步系统菜单栏的
   * checked 标记（HIG：菜单项应反映当前上下文状态）。
   *
   * @param {null | {
   *   bold?: boolean,
   *   italic?: boolean,
   *   underline?: boolean,
   *   strike?: boolean,
   *   code?: boolean,
   *   heading1?: boolean,
   *   heading2?: boolean,
   *   heading3?: boolean,
  *   heading4?: boolean,
  *   heading5?: boolean,
  *   heading6?: boolean,
   *   paragraph?: boolean,
   * }} state
   *   null 表示"无可用编辑器"（编辑器销毁 / 焦点离开 / MD 模式未命中），
   *   主进程应清空所有格式菜单的 checked。
   *
   * 调用端职责：**自己做节流**（建议 100ms）与 **去重**（浅比较）。此 IPC 极轻量但频繁调用仍划不来。
   */
  sendFormatState(state) {
    if (!state || typeof state !== "object") {
      ipcRenderer.send("menu:format-state", null);
      return;
    }
    const allowed = [
      "bold", "italic", "underline", "strike", "code",
      "heading1", "heading2", "heading3", "heading4", "heading5", "heading6", "paragraph",
    ];
    const safe = {};
    for (const key of allowed) {
      if (typeof state[key] === "boolean") safe[key] = state[key];
    }
    ipcRenderer.send("menu:format-state", safe);
  },

  /** 运行在 Electron 客户端的标识（前端用来条件渲染桌面专属 UI） */
  isDesktop: true,
  platform: process.platform,
  systemLocale: readSystemLocale(),
  setLanguage(language) {
    if (!["zh-CN", "zh-TW", "en", "ja", "ko"].includes(language)) return;
    ipcRenderer.send("app:set-language", language);
  },
  /**
   * 通过主进程网络栈发送 JSON API 请求，避免 file:// renderer 的跨域预检
   * 被第三方反向代理拒绝。仅允许 http(s) /api 请求，主进程会再次校验。
   */
  http: {
    requestJson(payload) {
      if (!payload || typeof payload !== "object") {
        return Promise.resolve({ ok: false, error: "INVALID_REQUEST" });
      }
      const safe = {
        url: typeof payload.url === "string" ? payload.url.slice(0, 4096) : "",
        method: typeof payload.method === "string" ? payload.method.slice(0, 16) : "GET",
        headers: {},
        body: typeof payload.body === "string" ? payload.body : undefined,
      };
      if (payload.headers && typeof payload.headers === "object" && !Array.isArray(payload.headers)) {
        for (const [name, value] of Object.entries(payload.headers)) {
          if (typeof value === "string") safe.headers[String(name).slice(0, 256)] = value.slice(0, 16_384);
        }
      }
      return ipcRenderer.invoke("client:http-json", safe);
    },
  },
  /**
   * Lite-only 发行版标识：通过 additionalArguments 传递。
   * true 表示这份安装包里没有打包 backend，无法切回 full 模式，前端应隐藏
   * "切回本地模式"等入口，登录页默认强制客户端模式。
   */
  isLiteOnly: (process.argv || []).includes("--nowen-lite-only"),

  /**
   * 发布渠道标识（AboutPanel 展示用）：
   *   - "lite"    lite-only 发行版；electron-updater 只会从 latest-lite*.yml 拉取
   *   - "latest"  默认 full 版
   * 与 builder.config.js / builder.lite.config.js 里的 publish.channel 对齐。
   * 前端可以据此在 "关于" 页展示 "发布渠道：lite"，方便排查"为什么我升不上 full"。
   */
  releaseChannel: (process.argv || []).includes("--nowen-lite-only") ? "lite" : "latest",

  /**
   * 是否运行在 portable / 免安装版下。
   *
   * electron-builder 的 Windows portable target 启动时会注入环境变量
   * `PORTABLE_EXECUTABLE_FILE`（值为 .exe 自身路径）；其它包格式（NSIS 安装版、
   * dmg、AppImage）不会有这个 env。我们在这里**仅**用它的存在性作为信号。
   *
   * 为什么需要：electron-updater 不支持 portable 包的差分自更新，autoUpdater
   * 在 portable 上调 `checkForUpdates()` 会抛 error，但用户看到的现象是关于页
   * 一直转圈或显示"更新失败"——很难排查。前端拿到 `isPortable=true` 后，应该
   * 把"检查桌面端更新"按钮替换成"前往下载页"，给出明确的人工升级路径。
   *
   * 注意：AppImage 的"无升级"也类似，但目前 release 流水线没有 AppImage 产物，
   * 暂不在这里处理；如未来加入，可在主进程里统一判定后通过额外字段下发。
   */
  isPortable: Boolean(
    process.env.PORTABLE_EXECUTABLE_FILE && process.env.PORTABLE_EXECUTABLE_FILE.length > 0,
  ),

  /**
   * 凭据存储（记住密码 / 自动登录）。
   * renderer 同步 / 异步都走这些接口；主进程用 safeStorage 加密落盘。
   *
   *   load():    { serverUrl, username, password, hasPassword, autoLogin } | null
   *   save():    { ok, encrypted, error? }
   *              payload 至少包含 { remember:boolean }，其余字段可选
   *   clear():   { ok, error? }
   *   isEncryptionAvailable(): boolean
   */
  credentials: {
    load() {
      return ipcRenderer.invoke("credentials:load");
    },
    save(payload) {
      if (!payload || typeof payload !== "object") return Promise.resolve({ ok: false, error: "INVALID_PAYLOAD" });
      const safe = {};
      if (typeof payload.remember === "boolean") safe.remember = payload.remember;
      if (typeof payload.autoLogin === "boolean") safe.autoLogin = payload.autoLogin;
      if (typeof payload.serverUrl === "string") safe.serverUrl = payload.serverUrl.slice(0, 2048);
      if (typeof payload.username === "string") safe.username = payload.username.slice(0, 256);
      if (typeof payload.password === "string") safe.password = payload.password.slice(0, 1024);
      return ipcRenderer.invoke("credentials:save", safe);
    },
    clear() {
      return ipcRenderer.invoke("credentials:clear");
    },
    isEncryptionAvailable() {
      return ipcRenderer.invoke("credentials:is-encryption-available");
    },
  },

  /** 登录历史：账号元数据可列出，令牌只在用户显式切换时经 safeStorage 解密。 */
  accountHistory: {
    list() {
      return ipcRenderer.invoke("account-history:list");
    },
    save(payload) {
      if (!payload || typeof payload !== "object") return Promise.resolve({ ok: false, error: "INVALID_PAYLOAD" });
      const safe = {};
      if (typeof payload.serverUrl === "string") safe.serverUrl = payload.serverUrl.slice(0, 2048);
      if (typeof payload.userId === "string") safe.userId = payload.userId.slice(0, 256);
      if (typeof payload.username === "string") safe.username = payload.username.slice(0, 256);
      if (typeof payload.displayName === "string") safe.displayName = payload.displayName.slice(0, 256);
      if (typeof payload.avatarUrl === "string") safe.avatarUrl = payload.avatarUrl.slice(0, 2048);
      if (typeof payload.token === "string") safe.token = payload.token.slice(0, 16384);
      if (typeof payload.refreshToken === "string") safe.refreshToken = payload.refreshToken.slice(0, 16384);
      if (typeof payload.lastUsedAt === "number") safe.lastUsedAt = payload.lastUsedAt;
      return ipcRenderer.invoke("account-history:save", safe);
    },
    loadToken(id) {
      return ipcRenderer.invoke("account-history:load-token", typeof id === "string" ? id.slice(0, 128) : "");
    },
    markRequiresReauth(id) {
      return ipcRenderer.invoke("account-history:mark-reauth", typeof id === "string" ? id.slice(0, 128) : "");
    },
    remove(id) {
      return ipcRenderer.invoke("account-history:remove", typeof id === "string" ? id.slice(0, 128) : "");
    },
  },

  /**
   * 模式切换：前端"设置/关于"页可以放按钮调用这些接口，等价于走系统菜单。
   * 调用任意一个都会写入 settings.json + 清登录态 + relaunch（不会立刻 resolve）。
   *
   *   switchToLite:    弹出"选择服务器"窗，用户选完后切到 lite 并重启
   *   switchToFull:    确认后切回内置本地模式并重启
   *   changeServer:    仅更换 lite 模式下的远端 URL（依然停留在 lite）
   */
  mode: {
    switchToLite() {
      return ipcRenderer.invoke("mode:switch-to-lite");
    },
    switchToFull() {
      return ipcRenderer.invoke("mode:switch-to-full");
    },
    changeServer() {
      return ipcRenderer.invoke("mode:change-server");
    },
  },

  /**
   * 单笔记导出为 PDF：renderer 构造好完整 HTML（含内联样式与图片），主进程
   * 用离屏 BrowserWindow 渲染后 printToPDF，弹保存对话框写盘。
   *
   * @param {{ html: string, suggestedName?: string }} payload
   * @returns {Promise<{ ok: boolean, path?: string, canceled?: boolean, error?: string }>}
   */
  exportNoteToPDF(payload) {
    return ipcRenderer.invoke("export:note-to-pdf", payload);
  },

  /**
   * Phase A: 桌面零登录入口。
   *
   *   getLocalAuth():   { token, user } | null
   *     启动后 renderer 第一时间调它；非 null 则直接写入 localStorage("nowen-token")
   *     并跳过登录页。lite 模式 / 失败时返回 null。
   *
   *   clearLocalAuth(): 用户在 App 内切换到云账号时调；仅清掉主进程里的内存缓存，
   *     不删 userData 下的 secret，下次重启又能自动恢复本地登录。
   */
  getLocalAuth() {
    return ipcRenderer.invoke("desktop:get-local-auth");
  },

  resumeLocalAuth(target) {
    return ipcRenderer.invoke("desktop:resume-local-auth", target === "renamed" ? "renamed" : "desktop");
  },

  /** 收到浏览器剪藏的配对请求时，把主窗口带到前台等用户核对 */
  bringToFrontForPairing() {
    return ipcRenderer.invoke("desktop:bring-to-front-for-pairing");
  },

  getLocalLoginHint() {
    return ipcRenderer.invoke("desktop:get-local-login-hint");
  },

  completeLocalLoginHint(payload) {
    return ipcRenderer.invoke("desktop:complete-local-login-hint", payload);
  },

  /**
   * Lite → Local 数据本地化迁移（阶段 E）。
   *
   * 只有 legacy Lite 用户升级后才需要调用：他们的数据完全在远端，
   * 必须先整体搬到本机 SQLite 才能切到 Local-first，
   * 否则会打开一个空知识库。
   *
   * token 由 renderer 提供（Lite 模式下它就是用这个 token 直连服务器的），
   * 主进程转交给 Embedded Backend 用于下载。
   *
   * 返回 progress.stage：
   *   complete       迁移成功，重启后即为 Local-first
   *   auth_required  token 失效，需要用户重新登录
   *   failed         失败，仍可继续用 Lite，可重试
   *   其它           进行中
   */
  startLiteMigration(serverUrl, token, refreshToken) {
    const payload = {
      serverUrl: String(serverUrl || "").slice(0, 2048),
      token: String(token || "").slice(0, 8192),
    };
    if (typeof refreshToken === "string" && refreshToken.trim()) {
      payload.refreshToken = refreshToken.trim().slice(0, 8192);
    }
    return ipcRenderer.invoke("sync:start-lite-migration", payload);
  },
  getLiteMigrationProgress() {
    return ipcRenderer.invoke("sync:lite-migration-progress");
  },
  clearLocalAuth() {
    return ipcRenderer.invoke("desktop:clear-local-auth");
  },
  resetLocalAuth() {
    return ipcRenderer.invoke("desktop:reset-local-auth");
  },

  /**
   * 文件夹同步配置（Phase B：仅配置 CRUD，不做扫描/上传）。
   */
  /** SEC-ELECTRON-01-C: folderSync 参数校验 */
  folderSync: {
    selectFolder() {
      return ipcRenderer.invoke("folder-sync:select-folder");
    },
    getConfigs() {
      return ipcRenderer.invoke("folder-sync:get-configs");
    },
    saveConfig(config) {
      if (!config || typeof config !== "object") {
        return Promise.resolve({ ok: false, error: "INVALID_CONFIG" });
      }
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
      return ipcRenderer.invoke("folder-sync:save-config", safe);
    },
    removeConfig(folderId) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      return ipcRenderer.invoke("folder-sync:remove-config", folderId);
    },
    getLogs(folderId) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      return ipcRenderer.invoke("folder-sync:get-logs", folderId);
    },
    runNow(folderId) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      return ipcRenderer.invoke("folder-sync:run-now", folderId);
    },
    getIndex(folderId) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      return ipcRenderer.invoke("folder-sync:get-index", folderId);
    },
    getPendingUploads(folderId) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      return ipcRenderer.invoke("folder-sync:get-pending-uploads", folderId);
    },
    markUploadResult(folderId, relativePath, result) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      if (typeof relativePath !== "string" || relativePath.includes("..") || relativePath.length > 4096) {
        return Promise.resolve({ ok: false, error: "INVALID_PATH" });
      }
      if (!result || typeof result !== "object") {
        return Promise.resolve({ ok: false, error: "INVALID_RESULT" });
      }
      const safe = {};
      if (typeof result.success === "boolean") safe.success = result.success;
      if (typeof result.skipped === "boolean") safe.skipped = result.skipped;
      if (typeof result.noteId === "string") safe.noteId = result.noteId;
      if (typeof result.attachmentId === "string") safe.attachmentId = result.attachmentId;
      // Idempotent hierarchy reconciliation acknowledgement, scoped to the current sync root.
      if (typeof result.hierarchyTarget === "string" && /^[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{6,80}$/.test(result.hierarchyTarget)) {
        safe.hierarchyTarget = result.hierarchyTarget;
      }
      if (typeof result.error === "string") safe.error = result.error.slice(0, 1000);
      return ipcRenderer.invoke("folder-sync:mark-upload-result", folderId, relativePath, safe);
    },
    appendLog(folderId, type, message, detail) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      const allowedTypes = ["info", "warn", "error", "sync", "upload"];
      const safeType = allowedTypes.includes(type) ? type : "info";
      const safeMsg = typeof message === "string" ? message.slice(0, 1000) : "";
      const safeDetail = typeof detail === "string" ? detail.slice(0, 2000) : "";
      return ipcRenderer.invoke("folder-sync:append-log", folderId, safeType, safeMsg, safeDetail);
    },
    getUploadFile(folderId, relativePath) {
      if (typeof folderId !== "string" || folderId.length > 128) {
        return Promise.resolve({ ok: false, error: "INVALID_FOLDER_ID" });
      }
      if (typeof relativePath !== "string" || relativePath.includes("..") || relativePath.length > 4096) {
        return Promise.resolve({ ok: false, error: "INVALID_PATH" });
      }
      return ipcRenderer.invoke("folder-sync:get-upload-file", folderId, relativePath);
    },
  },
  migration: {
    importLocalFolder(options) {
      const safe = {};
      if (options && typeof options === "object") {
        if (typeof options.workspaceId === "string") safe.workspaceId = options.workspaceId.slice(0, 128);
        if (typeof options.targetNotebookId === "string") safe.targetNotebookId = options.targetNotebookId.slice(0, 128);
        if (typeof options.token === "string") safe.token = options.token.slice(0, 8192);
      }
      return ipcRenderer.invoke("migration:import-local-folder", safe);
    },
  },
};

if (process.argv.includes("--nowen-task-widget")) {
  // 小窗与主窗共用会话和传输，但只暴露待办所需的原生能力。
  const { http, isDesktop, platform, systemLocale } = desktopBridge;
  contextBridge.exposeInMainWorld("nowenDesktop", {
    http, isDesktop, platform, systemLocale,
    taskWidget: {
      getState: () => ipcRenderer.invoke("task-widget:state"),
      setAlwaysOnTop: (enabled) => ipcRenderer.invoke("task-widget:set-always-on-top", enabled),
      close: () => ipcRenderer.invoke("task-widget:close"),
    },
  });
} else if (process.argv.includes("--nowen-quick-note")) {
  // 快速笔记小窗仅暴露笔记记录所需的最小原生能力。
  const { http, isDesktop, platform, systemLocale } = desktopBridge;
  contextBridge.exposeInMainWorld("nowenDesktop", {
    http, isDesktop, platform, systemLocale,
    quickNote: {
      getState: () => ipcRenderer.invoke("quick-note:state"),
      setAlwaysOnTop: (enabled) => ipcRenderer.invoke("quick-note:set-always-on-top", enabled),
      openInMain: (noteId) => ipcRenderer.invoke("quick-note:open-in-main", typeof noteId === "string" ? noteId.slice(0, 128) : ""),
      notifySaved: (noteId) => ipcRenderer.invoke("quick-note:notify-saved", { noteId: typeof noteId === "string" ? noteId.slice(0, 128) : "" }),
      close: () => ipcRenderer.invoke("quick-note:close"),
      onFocus(callback) {
        const listener = () => callback();
        ipcRenderer.on("quick-note:focus", listener);
        return () => ipcRenderer.removeListener("quick-note:focus", listener);
      },
    },
  });
} else {
  contextBridge.exposeInMainWorld("nowenDesktop", desktopBridge);
}
