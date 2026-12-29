"use strict";

const fs = require("node:fs");
const net = require("node:net");
const dns = require("node:dns").promises;
const path = require("node:path");
const { URL, pathToFileURL } = require("node:url");
const { createHash, randomUUID } = require("node:crypto");
const electron = require("electron");
const { app, BrowserWindow, dialog, ipcMain, Menu } = electron;
const { chooseApplication } = require("./attachment-open");
const { nativeLabels } = require("./native-labels");
const { registerTextContextMenu } = require("./text-context-menu");
const { bringWindowToFront } = require("./clipper-launch");
const {
  isDocument,
  normalizeDocumentInput,
  openDocument,
  openDocumentAsync,
  writeExclusiveCopyAsync,
  MAX_BYTES,
} = require("./externalDocument");
const {
  detectLocalLibreOffice,
  isLegacyOfficeExtension,
  convertLegacyOfficeLocally,
} = require("./legacyOfficeConverter");
const { createRecoveryStore } = require("./documentRecovery");
const { createDocumentPreferencesStore } = require("./documentPreferences");

const CORE_DOC_EXTENSIONS = ["md", "markdown", "txt", "docx", "xlsx", "pptx", "pdf"];
const EXTENDED_PREVIEW_EXTENSIONS = ["csv", "tsv", "json", "yaml", "yml", "log", "html", "htm", "rtf", "epub"];
const LEGACY_OFFICE_EXTENSIONS = ["doc", "xls", "ppt"];
const MAX_DOC_AI_CHARS = 24_000;
const ALLOWED_IMPORT_MODES = new Set(["auto", "note", "markdown", "insert", "attachment"]);
const ALLOWED_AI_SCOPES = new Set(["selection", "page", "full"]);

const DOCUMENT_PARTITION = "nowen-external-documents";
const MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_REMOTE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
]);

function isPrivateOrLocalIp(address) {
  if (!address || typeof address !== "string") return true;
  const cleaned = address.toLowerCase().replace(/^::ffff:/, "");
  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split(".").map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(cleaned)) {
    if (cleaned === "::1" || cleaned === "::") return true;
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/i.test(cleaned)) return true;
    return false;
  }
  return true;
}

async function fetchSafeRemoteImage(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch {
    return { ok: false, reason: "INVALID_URL" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "UNSUPPORTED_PROTOCOL" };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, reason: "BLOCKED_HOST" };
  }
  if (net.isIP(host)) {
    if (isPrivateOrLocalIp(host)) return { ok: false, reason: "BLOCKED_HOST" };
  } else {
    try {
      const addresses = await dns.lookup(host, { all: true });
      if (!addresses.length || addresses.some(item => isPrivateOrLocalIp(item.address))) {
        return { ok: false, reason: "BLOCKED_HOST" };
      }
    } catch {
      return { ok: false, reason: "DNS_FAILED" };
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(parsed.href, {
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
      headers: { Accept: "image/png,image/jpeg,image/webp,image/gif,image/avif,*/*;q=0.1" },
    });
    if (!res.ok) return { ok: false, reason: `HTTP_${res.status}` };
    const contentType = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_REMOTE_IMAGE_MIMES.has(contentType)) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return { ok: false, reason: "UNSUPPORTED_IMAGE_TYPE" };
    }
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_REMOTE_IMAGE_BYTES) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return { ok: false, reason: "TOO_LARGE" };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_REMOTE_IMAGE_BYTES) {
      return { ok: false, reason: "TOO_LARGE" };
    }
    return { ok: true, mime: contentType, bytes: Uint8Array.from(buf).buffer };
  } catch {
    return { ok: false, reason: "FETCH_FAILED" };
  } finally {
    clearTimeout(timer);
  }
}

function configureDocumentPartition() {
  const sessionApi = electron.session;
  if (!sessionApi || typeof sessionApi.fromPartition !== "function") return;
  try {
    const part = sessionApi.fromPartition(DOCUMENT_PARTITION);
    if (part.__nowenDocumentHardened) return;
    part.__nowenDocumentHardened = true;
    part.setPermissionRequestHandler?.((_wc, _permission, callback) => callback(false));
    part.setPermissionCheckHandler?.(() => false);
    part.webRequest?.onBeforeRequest?.({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (_details, callback) => {
      // 独立文档窗口默认不主动连网；显式允许的远程图片由主进程代理返回 blob。
      callback({ cancel: true });
    });
  } catch {
    // 测试环境或精简运行时跳过。
  }
}

function hashPayload(data) {
  const hash = createHash("sha256");
  if (typeof data === "string") hash.update(data, "utf8");
  else hash.update(data);
  return hash.digest("hex");
}

// 文件路径只来自系统打开事件、原生对话框或可信拖放。每个窗口使用独立 preload，且仅能操作自己的文件。
function createFileWindows({ getFrontendDist, getMainWindow, openLibrary, getLocale, getUserDataRoot }) {
  const windows = new Map();
  const pending = [];
  const imports = new Map();
  const contextRequests = new Map();
  const aiRequests = new Map(); // requestId -> { sender, finish }
  const activeImportRequests = new Map(); // requestId -> Promise<status>
  let ready = false;
  let partitionReady = false;
  const labels = () => nativeLabels(getLocale());
  const entry = () => path.join(getFrontendDist(), "document.html");
  const resolveUserDataRoot = () => {
    if (typeof getUserDataRoot === "function") return getUserDataRoot();
    try { return app.getPath("userData"); } catch { return path.join(getFrontendDist(), ".nowen-doc-state"); }
  };

  const preferences = createDocumentPreferencesStore({ getUserDataRoot: resolveUserDataRoot });
  const recovery = createRecoveryStore({
    rootDir: path.join(resolveUserDataRoot(), "nowen-document-recovery"),
    getRetentionDays: () => preferences.readPreferences().recoveryRetentionDays,
  });

  function getOpenDialogFilters() {
    const copy = labels();
    const prefs = preferences.readPreferences();
    const lo = prefs.legacyLibreOfficeConvertEnabled ? detectLocalLibreOffice() : { available: false };
    const allExts = lo.available
      ? [...CORE_DOC_EXTENSIONS, ...EXTENDED_PREVIEW_EXTENSIONS, ...LEGACY_OFFICE_EXTENSIONS]
      : [...CORE_DOC_EXTENSIONS, ...EXTENDED_PREVIEW_EXTENSIONS];
    const filters = [
      { name: copy.supportedDocuments, extensions: allExts },
      { name: `${copy.supportedDocuments} (Core)`, extensions: CORE_DOC_EXTENSIONS },
      { name: copy.extendedPreviewFormats || "Extended Preview", extensions: EXTENDED_PREVIEW_EXTENSIONS },
    ];
    if (lo.available) {
      filters.push({ name: "Legacy Office (LibreOffice)", extensions: LEGACY_OFFICE_EXTENSIONS });
    }
    return filters;
  }

  function sessionFor(event) {
    const session = windows.get(event.sender);
    if (!session || event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame?.url !== pathToFileURL(entry()).href) return null;
    return session;
  }

  function refreshWindowTitles() {
    const byName = new Map();
    for (const session of windows.values()) {
      const base = session.displayBaseName || path.basename(session.doc.file);
      const list = byName.get(base) || [];
      list.push(session);
      byName.set(base, list);
    }
    for (const [base, list] of byName.entries()) {
      const disambiguate = list.length > 1;
      for (const session of list) {
        if (session.win.isDestroyed()) continue;
        const sourcePath = session.originalFile || session.doc.file;
        const parent = path.basename(path.dirname(sourcePath));
        const displayName = disambiguate && parent ? `${base} — ${parent}` : base;
        session.displayTitle = displayName;
        if (!session.win.webContents.isDestroyed()) {
          session.win.setTitle?.(displayName);
        }
      }
    }
  }

  function canSaveInPlace(session) {
    return !session.doc.kind && !session.doc.readOnly && session.externalState?.status !== "modified" && session.externalState?.status !== "deleted";
  }

  function closeDialogChoiceSync(session) {
    const copy = labels();
    const primary = canSaveInPlace(session) ? copy.saveAndClose : copy.saveCopyAndClose;
    // 返回 0=继续编辑(默认/Esc取消), 1=保存/另存并关闭, 2=放弃修改
    return dialog.showMessageBoxSync(session.win, {
      type: "warning",
      message: copy.fileUnsaved,
      detail: path.basename(session.doc.file),
      buttons: [copy.keepEditing, primary, copy.discardChanges],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
  }

  function requestRendererSaveAndClose(session, mode) {
    return new Promise(resolve => {
      if (session.win.isDestroyed() || session.win.webContents.isDestroyed()) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ipcMain.off("document:save-and-close-result", onReply);
        resolve(ok === true);
      };
      const onReply = (event, ok) => {
        if (event.sender !== session.win.webContents) return;
        finish(ok);
      };
      const timer = setTimeout(() => finish(false), 30000);
      timer.unref?.();
      ipcMain.on("document:save-and-close-result", onReply);
      session.win.webContents.send("document:request-save-and-close", mode);
    });
  }

  function confirmCloseSync(session) {
    if (!session.dirty) return true;
    const choice = closeDialogChoiceSync(session);
    if (choice === 2) {
      void recovery.removeDraft(session.doc.documentKey);
      return true;
    }
    if (choice === 1) {
      // 同步 close/before-quit 路径下无法阻塞等待异步保存，先拦截关闭并让窗口触发保存与关闭。
      const mode = canSaveInPlace(session) ? "save" : "copy";
      void requestRendererSaveAndClose(session, mode).then(ok => {
        if (!ok || session.win.isDestroyed()) return;
        session.forceClose = true;
        session.dirty = false;
        void recovery.removeDraft(session.doc.documentKey);
        session.win.destroy();
      });
      return false;
    }
    return false;
  }

  async function confirmCloseAsync(session) {
    if (!session.dirty) return true;
    const choice = closeDialogChoiceSync(session);
    if (choice === 2) {
      await recovery.removeDraft(session.doc.documentKey);
      return true;
    }
    if (choice === 1) {
      const mode = canSaveInPlace(session) ? "save" : "copy";
      const ok = await requestRendererSaveAndClose(session, mode);
      if (!ok) return false;
      session.dirty = false;
      await recovery.removeDraft(session.doc.documentKey);
      return true;
    }
    return false;
  }

  function showError(err) {
    const copy = labels();
    let msg = copy.fileOpenFailed;
    if (err?.code === "LEGACY_OLE_UNSUPPORTED") msg = copy.fileLegacyOleUnsupported;
    else if (err?.code === "TOO_LARGE") msg = copy.fileTooLarge;
    dialog.showErrorBox("Nowen Note", msg);
  }

  function setupWatchers(session) {
    let debounceTimer = null;
    let checking = false;

    const runCheck = async (fullHash = false) => {
      if (checking || session.win.isDestroyed() || session.win.webContents.isDestroyed()) return;
      checking = true;
      try {
        const next = await session.doc.checkExternalAsync({ fullHash });
        session.externalState = next;
        const changed = next.status !== "unchanged";
        if (!session.win.webContents.isDestroyed()) {
          // 保持向后兼容：同时携带 changed 布尔与详细状态对象（前端可兼容 boolean 或 object）。
          session.win.webContents.send("document:changed", {
            changed,
            status: next.status,
            reason: next.reason || null,
            mtimeMs: next.mtimeMs || null,
            size: next.size ?? null,
          });
        }
      } catch {
        // ignore check transient errors
      } finally {
        checking = false;
      }
    };

    const scheduleCheck = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void runCheck(false);
      }, 250);
      debounceTimer.unref?.();
    };

    let fsWatcher = null;
    try {
      fsWatcher = fs.watch(session.doc.file, { persistent: false }, () => scheduleCheck());
      fsWatcher.on("error", () => {
        // 文件被删除/移动时立即复检
        scheduleCheck();
      });
    } catch {
      fsWatcher = null;
    }

    const pollListener = () => scheduleCheck();
    fs.watchFile(session.doc.file, { interval: 2500, persistent: false }, pollListener);

    session.check = () => void runCheck(true);
    session.stopWatching = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (fsWatcher) {
        try { fsWatcher.close(); } catch { /* ignore */ }
        fsWatcher = null;
      }
      fs.unwatchFile(session.doc.file, pollListener);
    };
  }

  function attachWindow(file, doc, { silentError = false, cleanup = null, originalFile = null } = {}) {
    if (!partitionReady) {
      partitionReady = true;
      configureDocumentPartition();
      void recovery.pruneExpired();
    }

    const same = [...windows.values()].find(s =>
      s.doc.file === doc.file || (originalFile && s.originalFile === originalFile)
    );
    if (same) {
      if (typeof cleanup === "function") {
        try { cleanup(); } catch { /* ignore */ }
      }
      bringWindowToFront(same.win, app);
      same.check?.();
      return true;
    }

    const displayBaseName = doc.snapshot().name || path.basename(originalFile || doc.file);
    const win = new BrowserWindow({
      width: 960, height: 760, minWidth: 520, minHeight: 320, show: false,
      title: displayBaseName, autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "document-preload.js"),
        partition: DOCUMENT_PARTITION, sandbox: true, contextIsolation: true,
        nodeIntegration: false, spellcheck: false,
      },
    });
    registerTextContextMenu(win, Menu, { getLocale });
    const wc = win.webContents;
    const session = {
      id: randomUUID(),
      win,
      doc,
      input: file,
      originalFile: originalFile || null,
      cleanup: typeof cleanup === "function" ? cleanup : null,
      dirty: false,
      forceClose: false,
      remoteImagesAllowed: false,
      lastCopiedPath: null,
      externalState: { status: "unchanged" },
      completedImports: new Map(), // importKeyHash -> { requestId, importedAt }
      displayBaseName,
      displayTitle: displayBaseName,
      check: () => {},
      stopWatching: () => {},
    };
    windows.set(wc, session);
    setupWatchers(session);
    refreshWindowTitles();

    preferences.recordRecentFile({
      documentKey: doc.documentKey,
      fileName: displayBaseName,
      kind: doc.kind || path.extname(originalFile || doc.file).slice(1).toLowerCase(),
      filePath: originalFile || doc.file,
    });

    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", event => event.preventDefault());
    wc.on("will-attach-webview", event => event.preventDefault());
    wc.on("before-input-event", (event, input) => {
      if (input.key === "F5" || ((input.meta || input.control) && input.key.toLowerCase() === "r")) {
        event.preventDefault();
      }
    });
    wc.on("render-process-gone", (_event, details) => {
      // 渲染进程异常崩溃时绝不清除恢复记录，重新加载页面让用户找回草稿。
      if (details && details.reason !== "clean-exit" && !win.isDestroyed()) {
        session.dirty = false;
        win.loadFile(entry()).catch(() => {});
      }
    });
    win.on("close", event => {
      if (session.forceClose) return;
      if (!confirmCloseSync(session)) event.preventDefault();
    });
    win.on("focus", () => session.check());
    win.once("closed", () => {
      session.stopWatching();
      if (session.cleanup) {
        try { session.cleanup(); } catch { /* ignore */ }
        session.cleanup = null;
      }
      windows.delete(wc);
      refreshWindowTitles();
    });
    win.once("ready-to-show", () => bringWindowToFront(win, app));
    win.loadFile(entry()).catch(() => {
      if (!silentError) showError();
      if (session.cleanup) {
        try { session.cleanup(); } catch { /* ignore */ }
        session.cleanup = null;
      }
      if (!win.isDestroyed()) win.destroy();
    });
    return true;
  }

  async function tryOpenLegacyWithLibreOffice(file, { silentError = false } = {}) {
    const prefs = preferences.readPreferences();
    if (!prefs.legacyLibreOfficeConvertEnabled) {
      if (!silentError) showError({ code: "LEGACY_OLE_UNSUPPORTED" });
      return false;
    }
    const lo = detectLocalLibreOffice();
    if (!lo.available) {
      if (!silentError) showError({ code: "LEGACY_OLE_UNSUPPORTED" });
      return false;
    }
    const existing = [...windows.values()].find(s => s.originalFile === file);
    if (existing) {
      bringWindowToFront(existing.win, app);
      return true;
    }
    const copy = labels();
    const parentWin = BrowserWindow.getFocusedWindow?.() || undefined;
    const choice = dialog.showMessageBoxSync(parentWin, {
      type: "question",
      message: copy.fileLegacyConvertConfirmTitle,
      detail: `${path.basename(file)}\n\n${copy.fileLegacyConvertConfirmDetail}`,
      buttons: [copy.fileLegacyConvertConfirmCancel, copy.fileLegacyConvertConfirmOk],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice !== 1) return false;

    const converted = await convertLegacyOfficeLocally(file, { binaryPath: lo.binaryPath });
    if (!converted.ok) {
      if (!silentError) showError();
      return false;
    }
    try {
      const doc = await openDocumentAsync(converted.convertedPath, {
        displayName: path.basename(file),
        convertedFromLegacy: true,
      });
      return attachWindow(file, doc, { silentError, cleanup: converted.cleanup, originalFile: file });
    } catch (err) {
      converted.cleanup();
      if (!silentError) showError(err);
      return false;
    }
  }

  function open(input, cwd = process.cwd(), { silentError = false } = {}) {
    const file = normalizeDocumentInput(input, cwd);
    if (!file) return false;
    if (!ready) {
      pending.push(file);
      return true;
    }
    try {
      const existing = [...windows.values()].find(s => s.input === file || s.doc.file === file);
      if (existing) {
        bringWindowToFront(existing.win, app);
        existing.check();
        return true;
      }
      const doc = openDocument(file);
      return attachWindow(file, doc, { silentError });
    } catch (err) {
      if (!silentError) showError(err);
      return false;
    }
  }

  async function openAsync(input, cwd = process.cwd(), { silentError = false } = {}) {
    const file = normalizeDocumentInput(input, cwd, { allowLegacyOffice: true });
    if (!file) return false;
    if (!ready) {
      pending.push(file);
      return true;
    }
    if (isLegacyOfficeExtension(file)) {
      return tryOpenLegacyWithLibreOffice(file, { silentError });
    }
    try {
      const existing = [...windows.values()].find(s => s.input === file || s.doc.file === file);
      if (existing) {
        bringWindowToFront(existing.win, app);
        existing.check();
        return true;
      }
      const doc = await openDocumentAsync(file);
      return attachWindow(file, doc, { silentError });
    } catch (err) {
      if (!silentError) showError(err);
      return false;
    }
  }

  ipcMain.handle("document:read", event => {
    const session = sessionFor(event);
    if (!session) return null;
    const snap = session.doc.snapshot();
    const meta = session.doc.metadata();
    const prefs = preferences.readPreferences();
    const draft = prefs.crashRecoveryEnabled ? recovery.getDraftSync(session.doc.documentKey) : null;
    const readingPosition = preferences.readPosition(session.doc.documentKey);
    return {
      ...snap,
      ...meta,
      sessionId: session.id,
      displayTitle: session.displayTitle,
      locale: getLocale(),
      preferences: prefs,
      readingPosition,
      recovery: draft
        ? {
            revision: draft.revision,
            updatedAt: draft.updatedAt,
            content: draft.content,
            officePatches: draft.officePatches,
            lineEnding: draft.lineEnding,
            sourceMatchesCurrent: draft.sourceIdentity?.baselineHash === meta.baselineHash,
          }
        : null,
      externalState: session.externalState,
    };
  });

  ipcMain.handle("document:open-dialog", async event => {
    const session = sessionFor(event);
    if (!session) return { opened: 0 };
    const copy = labels();
    const result = await dialog.showOpenDialog(session.win, {
      title: copy.openDocumentTitle,
      properties: ["openFile", "multiSelections"],
      filters: getOpenDialogFilters(),
    });
    if (result.canceled || !Array.isArray(result.filePaths) || !result.filePaths.length) {
      return { opened: 0, canceled: true };
    }
    let opened = 0;
    const rejected = [];
    for (const filePath of result.filePaths) {
      if (await openAsync(filePath, process.cwd(), { silentError: true })) opened += 1;
      else rejected.push(path.basename(filePath));
    }
    return { opened, rejected };
  });

  ipcMain.handle("document:recent-list", event => {
    const session = sessionFor(event);
    if (!session) return [];
    return preferences.listRecentFiles();
  });

  ipcMain.handle("document:open-recent", async (event, documentKey) => {
    const session = sessionFor(event);
    if (!session || typeof documentKey !== "string") return { ok: false, reason: "DENIED" };
    const resolved = preferences.resolveRecentFilePath(documentKey);
    if (!resolved) return { ok: false, reason: "MOVED_OR_MISSING" };
    const opened = await openAsync(resolved, process.cwd(), { silentError: false });
    return { ok: Boolean(opened), reason: opened ? null : "OPEN_FAILED" };
  });

  ipcMain.handle("document:remove-recent", (event, documentKey) => {
    const session = sessionFor(event);
    if (!session || typeof documentKey !== "string") return false;
    return preferences.removeRecentFile(documentKey);
  });

  ipcMain.handle("document:open-dropped", async (event, paths) => {
    const session = sessionFor(event);
    if (!session || !Array.isArray(paths)) return { opened: 0, rejected: [] };
    let opened = 0;
    const rejected = [];
    for (const candidate of paths.slice(0, 16)) {
      if (typeof candidate !== "string") continue;
      if (await openAsync(candidate, process.cwd(), { silentError: true })) opened += 1;
      else rejected.push(path.basename(candidate));
    }
    return { opened, rejected };
  });

  ipcMain.handle("document:info", event => {
    const session = sessionFor(event);
    if (!session) return null;
    const snap = session.doc.snapshot();
    const meta = session.doc.metadata();
    const sourcePath = session.originalFile || session.doc.file;
    return {
      name: snap.name,
      directory: path.dirname(sourcePath),
      fullPath: sourcePath,
      size: meta.size,
      mtimeMs: meta.mtimeMs,
      encoding: snap.encoding || null,
      hadBom: snap.hadBom || false,
      kind: snap.kind || path.extname(sourcePath).slice(1).toLowerCase(),
      readOnly: meta.readOnly,
      readOnlyReason: meta.readOnlyReason,
      convertedFromLegacy: Boolean(meta.convertedFromLegacy),
    };
  });

  ipcMain.handle("document:reveal", event => {
    const session = sessionFor(event);
    if (!session) return false;
    try {
      electron.shell?.showItemInFolder?.(session.originalFile || session.doc.file);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.on("document:dirty", (event, dirty) => {
    const session = sessionFor(event);
    if (session) session.dirty = dirty === true;
  });

  // 兼容旧同步签名的 IPC，同时提供结构化版本化保存 IPC。
  ipcMain.handle("document:save", (event, content) => {
    const session = sessionFor(event);
    if (!session) return "denied";
    const status = session.doc.save(content);
    if (status === "saved") {
      session.externalState = { status: "unchanged" };
      void recovery.removeDraft(session.doc.documentKey);
    }
    return status;
  });

  ipcMain.handle("document:save-versioned", async (event, payload) => {
    const session = sessionFor(event);
    if (!session) return { status: "denied", revision: 0, sessionId: null };
    const revision = Number.isInteger(payload?.revision) ? payload.revision : 0;
    const content = payload?.content;
    const result = await session.doc.saveAsync(content);
    if (result.status === "saved") {
      session.externalState = { status: "unchanged" };
      await recovery.removeDraft(session.doc.documentKey, { maxRevision: revision });
    }
    return { ...result, revision, sessionId: session.id };
  });

  ipcMain.handle("document:reload", async event => {
    const session = sessionFor(event);
    if (!session) return null;
    try {
      const snap = await session.doc.reloadAsync();
      const meta = session.doc.metadata();
      session.externalState = { status: "unchanged" };
      session.dirty = false;
      await recovery.removeDraft(session.doc.documentKey);
      return {
        ...snap,
        ...meta,
        sessionId: session.id,
        displayTitle: session.displayTitle,
        locale: getLocale(),
        externalState: session.externalState,
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle("document:read-external", async event => {
    const session = sessionFor(event);
    if (!session || session.doc.kind) return null;
    try {
      return await session.doc.readExternalTextAsync();
    } catch {
      return null;
    }
  });

  ipcMain.handle("document:recovery-save", async (event, payload) => {
    const session = sessionFor(event);
    if (!session || !payload || typeof payload !== "object") return { ok: false };
    if (!preferences.readPreferences().crashRecoveryEnabled) return { ok: false, reason: "DISABLED" };
    const kind = session.doc.kind || path.extname(session.doc.file).slice(1).toLowerCase();
    return recovery.saveDraft({
      documentKey: session.doc.documentKey,
      fileName: path.basename(session.doc.file),
      kind,
      revision: payload.revision,
      encoding: session.doc.encoding || "utf-8",
      hadBom: session.doc.hadBom || false,
      lineEnding: payload.lineEnding || "LF",
      sourceIdentity: session.doc.identity,
      content: payload.content,
      officePatches: payload.officePatches,
    });
  });

  ipcMain.handle("document:recovery-discard", async event => {
    const session = sessionFor(event);
    if (!session) return false;
    return recovery.removeDraft(session.doc.documentKey);
  });

  ipcMain.handle("document:save-reading-position", (event, pos) => {
    const session = sessionFor(event);
    if (!session) return false;
    return preferences.savePosition(session.doc.documentKey, pos);
  });

  ipcMain.handle("document:set-theme", (event, theme) => {
    const session = sessionFor(event);
    if (!session) return null;
    return preferences.updatePreferences({ theme }).theme;
  });

  ipcMain.handle("document:read-relative-image", async (event, relPath) => {
    const session = sessionFor(event);
    if (!session) return { ok: false, reason: "DENIED" };
    return session.doc.readRelativeImageAsync(relPath);
  });

  ipcMain.handle("document:set-remote-images", (event, allowed) => {
    const session = sessionFor(event);
    if (!session) return false;
    session.remoteImagesAllowed = allowed === true;
    return session.remoteImagesAllowed;
  });

  ipcMain.handle("document:fetch-remote-image", async (event, url) => {
    const session = sessionFor(event);
    if (!session || !session.remoteImagesAllowed) return { ok: false, reason: "BLOCKED" };
    return fetchSafeRemoteImage(url);
  });

  ipcMain.handle("document:print", async event => {
    const session = sessionFor(event);
    if (!session || session.win.isDestroyed()) return false;
    return new Promise(resolve => {
      try {
        session.win.webContents.print({ silent: false, printBackground: true }, success => {
          resolve(Boolean(success));
        });
      } catch {
        resolve(false);
      }
    });
  });

  ipcMain.handle("document:open-with", async event => {
    const session = sessionFor(event);
    if (!session || session.doc.changed()) return false;
    try {
      const opened = await chooseApplication(session.doc.file, async options => {
        const choice = await dialog.showOpenDialog(session.win, { ...options, title: labels().openOriginal });
        return session.doc.changed() || !windows.has(event.sender) ? { canceled: true } : choice;
      }, getLocale());
      return opened || null;
    } catch { return false; }
  });

  function exportData(doc, value) {
    if (doc.kind) return doc.exportBytes(value);
    return typeof value === "string" && Buffer.byteLength(value) <= MAX_BYTES ? value : null;
  }

  ipcMain.handle("document:copy", async (event, content, options = {}) => {
    const session = sessionFor(event);
    if (!session) return false;
    const data = exportData(session.doc, content);
    if (data === null) return false;
    const { dir, name, ext } = path.parse(session.doc.file);
    const forceUtf8 = options && options.forceUtf8 === true;
    const result = await dialog.showSaveDialog(session.win, {
      title: session.doc.kind ? labels().saveAs : (forceUtf8 ? labels().saveCopy : labels().saveAs),
      defaultPath: path.join(dir, name + " " + labels().copySuffix + ext),
      filters: [{ name: session.doc.kind?.toUpperCase() || "UTF-8", extensions: [ext.slice(1)] }],
    });
    if (result.canceled || !result.filePath) return null;
    const target = path.extname(result.filePath).toLowerCase();
    if (session.doc.kind ? target !== ext.toLowerCase() : ![".md", ".markdown", ".txt"].includes(target)) return false;
    if (path.resolve(result.filePath) === session.doc.file) return false;
    try {
      await writeExclusiveCopyAsync(result.filePath, data);
      session.lastCopiedPath = path.resolve(result.filePath);
      if (session.doc.kind) {
        // Office 编辑另存副本成功后，原件未改但用户已导出当前编辑结果。
        await recovery.removeDraft(session.doc.documentKey);
      }
      return true;
    } catch { return false; }
  });

  ipcMain.handle("document:open-last-copy", async event => {
    const session = sessionFor(event);
    if (!session || !session.lastCopiedPath) return false;
    return openAsync(session.lastCopiedPath, process.cwd(), { silentError: false });
  });

  // 只在点击导入/文档 AI/查询目标笔记本时按需启动笔记库。首次启动等登录后的 AppLayout 挂载，超时不排队重放。
  function fromLibrary(event) {
    return event.sender === getMainWindow()?.webContents && event.senderFrame === event.sender.mainFrame &&
      event.senderFrame?.url.split("?")[0].split("#")[0] === pathToFileURL(path.join(getFrontendDist(), "index.html")).href;
  }
  let libraryFrame = null;
  let librarySession = null;
  ipcMain.on("file:import-ready", (event, session) => {
    if (!fromLibrary(event)) return;
    libraryFrame = event.senderFrame;
    librarySession = session;
  });
  ipcMain.on("file:import-result", (event, id, ok) => {
    if (fromLibrary(event)) imports.get(id)?.(ok === true ? "imported" : "failed");
  });
  ipcMain.on("file:library-context-result", (event, id, payload) => {
    if (fromLibrary(event)) contextRequests.get(id)?.(payload);
  });
  ipcMain.on("file:doc-ai-result", (event, id, payload) => {
    if (fromLibrary(event)) aiRequests.get(id)?.finish(payload);
  });

  function getWarmLibrary(sender) {
    openLibrary();
    const wc = getMainWindow()?.webContents;
    if (!wc || !windows.has(sender) || !librarySession || libraryFrame !== wc.mainFrame ||
        !fromLibrary({ sender: wc, senderFrame: wc.mainFrame })) {
      return { ok: false, reason: "login" };
    }
    return { ok: true, wc, sessionToken: librarySession };
  }

  async function ensureLibraryReady(sender) {
    const cold = !getMainWindow() || getMainWindow().webContents.isLoading();
    if (cold) {
      const mounted = new Promise(resolve => {
        const finish = value => {
          clearTimeout(timer);
          ipcMain.off("file:import-ready", onReady);
          resolve(value);
        };
        const onReady = (e, token) => { if (fromLibrary(e)) finish(!!token); };
        const timer = setTimeout(() => finish(false), 15000);
        timer.unref?.();
        ipcMain.on("file:import-ready", onReady);
      });
      openLibrary();
      if (!await mounted) return { ok: false, reason: "login" };
    }
    return getWarmLibrary(sender);
  }

  ipcMain.handle("document:library-context", async event => {
    const session = sessionFor(event);
    if (!session) return { ok: false, reason: "denied" };
    const lib = await ensureLibraryReady(event.sender);
    if (!lib.ok) return { ok: false, reason: lib.reason };

    const reqId = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), 15000);
      timer.unref?.();
      function finish(result) {
        contextRequests.delete(reqId);
        clearTimeout(timer);
        resolve(result && typeof result === "object" ? result : { ok: false, reason: "failed" });
      }
      contextRequests.set(reqId, finish);
      lib.wc.send("file:library-context", { id: reqId, session: lib.sessionToken });
    });
  });

  ipcMain.handle("document:ai-ask", async (event, payload = {}) => {
    const session = sessionFor(event);
    if (!session || !payload || typeof payload !== "object") {
      return { ok: false, reason: "denied" };
    }
    const scope = typeof payload.scope === "string" && ALLOWED_AI_SCOPES.has(payload.scope) ? payload.scope : "selection";
    const prompt = typeof payload.prompt === "string" ? payload.prompt.trim().slice(0, 2000) : "";
    const rawContent = typeof payload.content === "string" ? payload.content : "";
    if (!prompt || !rawContent.trim()) {
      return { ok: false, reason: "empty" };
    }
    const content = rawContent.slice(0, MAX_DOC_AI_CHARS);
    const location = typeof payload.location === "string" ? payload.location.slice(0, 128) : "";
    const requestId = typeof payload.requestId === "string" && payload.requestId.trim()
      ? payload.requestId.trim().slice(0, 128)
      : randomUUID();

    const lib = await ensureLibraryReady(event.sender);
    if (!lib.ok) return { ok: false, reason: lib.reason };

    return new Promise(resolve => {
      const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), 65000);
      timer.unref?.();
      function finish(result) {
        aiRequests.delete(requestId);
        clearTimeout(timer);
        resolve(result && typeof result === "object" ? result : { ok: false, reason: "failed" });
      }
      aiRequests.set(requestId, { sender: event.sender, finish });
      lib.wc.send("file:doc-ai-ask", {
        id: requestId,
        session: lib.sessionToken,
        fileName: session.displayBaseName || path.basename(session.doc.file),
        kind: session.doc.kind || path.extname(session.doc.file).slice(1).toLowerCase(),
        scope,
        location,
        prompt,
        content,
      });
    });
  });

  ipcMain.handle("document:ai-cancel", (event, requestId) => {
    const session = sessionFor(event);
    if (!session || typeof requestId !== "string") return false;
    const entryReq = aiRequests.get(requestId);
    if (!entryReq || entryReq.sender !== event.sender) return false;
    const wc = getMainWindow()?.webContents;
    if (wc && !wc.isDestroyed() && librarySession) {
      wc.send("file:doc-ai-cancel", { id: requestId, session: librarySession });
    }
    entryReq.finish({ ok: false, reason: "cancelled" });
    return true;
  });

  ipcMain.handle("document:import", async (event, content, options = {}) => {
    const session = sessionFor(event);
    if (!session) return "failed";

    const mode = typeof options?.mode === "string" && ALLOWED_IMPORT_MODES.has(options.mode)
      ? options.mode
      : "auto";
    const notebookId = typeof options?.notebookId === "string" ? options.notebookId.trim().slice(0, 128) : "";
    const title = typeof options?.title === "string" ? options.title.trim().slice(0, 200) : "";
    const location = typeof options?.location === "string" ? options.location.trim().slice(0, 128) : "";
    const excerpt = options?.excerpt === true;
    const hasMarkdownOverride = typeof options?.markdownText === "string";

    let data;
    let sendAsText = false;
    if (hasMarkdownOverride) {
      if (Buffer.byteLength(options.markdownText, "utf8") > MAX_BYTES) return "failed";
      data = options.markdownText;
      sendAsText = true;
    } else {
      data = exportData(session.doc, content);
      if (data === null) return "failed";
      sendAsText = !session.doc.kind && mode !== "attachment";
    }

    const contentHash = hashPayload(data);
    const dedupeKey = hashPayload(`${contentHash}:${mode}:${notebookId}:${excerpt ? "excerpt" : "doc"}`);
    const requestId = typeof options?.requestId === "string" && options.requestId.trim()
      ? options.requestId.trim().slice(0, 128)
      : randomUUID();
    const allowDuplicate = options?.allowDuplicate === true;

    // 同一 requestId 在途或已完成时幂等复用，避免超时重试意外创建两份。
    if (activeImportRequests.has(requestId)) {
      return activeImportRequests.get(requestId);
    }
    const previous = session.completedImports.get(dedupeKey);
    if (previous) {
      if (previous.requestId === requestId) return "imported";
      if (!allowDuplicate) return "duplicate";
    }

    const work = (async () => {
      const cold = !getMainWindow() || getMainWindow().webContents.isLoading();
      const lib = cold ? await ensureLibraryReady(event.sender) : getWarmLibrary(event.sender);
      if (!lib.ok) return "login";

      const result = await new Promise(resolve => {
        const timer = setTimeout(() => finish("unknown"), 60000);
        timer.unref?.();
        function finish(status) {
          imports.delete(requestId);
          clearTimeout(timer);
          resolve(status);
        }
        imports.set(requestId, finish);
        const payload = sendAsText
          ? { content: typeof data === "string" ? data : data.toString("utf8") }
          : { bytes: Uint8Array.from(typeof data === "string" ? Buffer.from(data, "utf8") : data).buffer };
        const extra = {};
        if (mode !== "auto") extra.mode = mode;
        if (notebookId) extra.notebookId = notebookId;
        if (title) extra.title = title;
        if (location) extra.location = location;
        if (excerpt) extra.excerpt = true;
        lib.wc.send("file:import", {
          id: requestId,
          session: lib.sessionToken,
          name: session.displayBaseName || path.basename(session.doc.file),
          sourceKey: session.doc.documentKey,
          contentHash,
          ...payload,
          ...extra,
        });
      });
      if (result === "imported") {
        session.completedImports.set(dedupeKey, { requestId, importedAt: Date.now() });
      }
      return result;
    })();

    activeImportRequests.set(requestId, work);
    try {
      return await work;
    } finally {
      activeImportRequests.delete(requestId);
    }
  });

  app.on("open-file", (event, file) => {
    event.preventDefault();
    open(file);
  });

  return {
    preferences,
    recovery,
    getOpenDialogFilters,
    start() {
      ready = true;
      const files = [...pending, ...process.argv.filter(arg => isDocument(arg))];
      pending.length = 0;
      for (const file of files) open(file);
      return windows.size > 0;
    },
    handleArgv(argv, cwd = process.cwd()) {
      let opened = false;
      for (const arg of argv.filter(item => normalizeDocumentInput(item, cwd) !== null)) {
        if (open(arg, cwd)) opened = true;
      }
      return opened;
    },
    openFile(input, cwd = process.cwd()) {
      return openAsync(input, cwd);
    },
    async openRecent(documentKey) {
      const resolved = preferences.resolveRecentFilePath(documentKey);
      if (!resolved) return { ok: false, reason: "MOVED_OR_MISSING" };
      const opened = await openAsync(resolved, process.cwd(), { silentError: false });
      return { ok: Boolean(opened), reason: opened ? null : "OPEN_FAILED" };
    },
    removeRecent(documentKey) {
      return preferences.removeRecentFile(documentKey);
    },
    updateLanguage() {
      for (const wc of windows.keys()) {
        if (!wc.isDestroyed()) wc.send("document:language", getLocale());
      }
    },
    isFocused() {
      return windows.has(BrowserWindow.getFocusedWindow()?.webContents);
    },
    hasDirtyWindows() {
      for (const session of windows.values()) {
        if (session.dirty) return true;
      }
      return false;
    },
    closeAll() {
      for (const session of windows.values()) {
        if (!confirmCloseSync(session)) return false;
      }
      for (const session of [...windows.values()]) {
        session.forceClose = true;
        session.win.destroy();
      }
      return true;
    },
    async closeAllAsync() {
      for (const session of [...windows.values()]) {
        if (!windows.has(session.win.webContents)) continue;
        const ok = await confirmCloseAsync(session);
        if (!ok) return false;
      }
      for (const session of [...windows.values()]) {
        session.forceClose = true;
        if (!session.win.isDestroyed()) session.win.destroy();
      }
      return true;
    },
  };
}

module.exports = { createFileWindows, DOCUMENT_PARTITION, isPrivateOrLocalIp };
