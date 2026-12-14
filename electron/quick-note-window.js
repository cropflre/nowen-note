const path = require("node:path");
const { attachWindowStatePersistence, resolveWindowBounds } = require("./window-state");

const QUICK_NOTE_SIZE = Object.freeze({ minWidth: 340, minHeight: 280, defaultWidth: 440, defaultHeight: 460 });
const INVALID_QUICK_NOTE_SENDER = { ok: false, error: "UNTRUSTED_SENDER" };

function parseQuickNoteApiBase(value) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const base = new URL(value);
    base.pathname = base.pathname.replace(/\/+$/, "");
    if (!/^https?:$/.test(base.protocol) || !base.pathname.endsWith("/api")
      || base.username || base.password || base.search || base.hash) return null;
    return base;
  } catch {
    return null;
  }
}

function isAllowedQuickNoteApiRequest(apiBase, target, method) {
  if (target.origin !== apiBase.origin || target.username || target.password || target.hash
    || !target.pathname.startsWith(`${apiBase.pathname}/`)) return false;

  const route = target.pathname.slice(apiBase.pathname.length);
  if (method === "GET") return route === "/notebooks" || route === "/knowledge-tree/nodes";
  if (method === "POST") return route === "/notes" || route === "/auth/refresh";
  if (method === "PUT") return /^\/notes\/[\w-]+$/.test(route);
  return false;
}

function createQuickNoteWindow({ BrowserWindow, screen, readSettings, writeSettings }) {
  let current = null;

  const saveSettings = (patch) => {
    try {
      writeSettings(patch);
    } catch (error) {
      console.warn("[quick-note] persist failed:", error?.message || error);
    }
  };

  function isSender(event) {
    return !!current && !current.window.isDestroyed()
      && event.sender.id === current.window.webContents.id
      && event.senderFrame === event.sender.mainFrame
      && event.senderFrame?.url === current.url;
  }

  function close() {
    if (!current || current.window.isDestroyed()) return;
    const { window } = current;
    current = null;
    saveSettings({ quickNoteBounds: window.getNormalBounds() });
    window.destroy();
  }

  async function open(owner, source, apiBaseUrl, title) {
    const apiBase = parseQuickNoteApiBase(apiBaseUrl);
    if (!source || !apiBase) return { ok: false, error: "QUICK_NOTE_UNAVAILABLE" };
    if (current && current.apiBase.href !== apiBase.href) close();

    if (!current) {
      const { quickNoteBounds, quickNoteAlwaysOnTop } = readSettings();
      const display = owner && !owner.isDestroyed()
        ? screen.getDisplayMatching(owner.getBounds())
        : screen.getPrimaryDisplay();
      const workArea = display.workArea;
      const { minWidth, minHeight, defaultWidth, defaultHeight } = QUICK_NOTE_SIZE;
      const initialBounds = {
        x: workArea.x + Math.max(0, Math.round((workArea.width - defaultWidth) / 2)),
        y: workArea.y + Math.max(0, Math.round((workArea.height - defaultHeight) / 3)),
        width: defaultWidth,
        height: Math.min(defaultHeight, workArea.height - 48),
      };
      const { bounds } = resolveWindowBounds(
        quickNoteBounds || initialBounds,
        screen.getAllDisplays().map((item) => item.workArea),
        workArea,
        QUICK_NOTE_SIZE,
      );
      const window = new BrowserWindow({
        ...bounds,
        minWidth,
        minHeight,
        title,
        show: false,
        frame: false,
        alwaysOnTop: quickNoteAlwaysOnTop,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: false,
        icon: path.join(__dirname, "icon.png"),
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          additionalArguments: ["--nowen-quick-note"],
          session: owner.webContents.session,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          sandbox: true,
        },
      });
      const url = new URL(source);
      url.searchParams.set("nowenWindow", "quick-note");
      const entry = { window, apiBase, url: url.href, loaded: null };
      current = entry;
      attachWindowStatePersistence(window, (quickNoteBounds) => saveSettings({ quickNoteBounds }), QUICK_NOTE_SIZE);
      window.on("page-title-updated", (event) => event.preventDefault());
      window.on("closed", () => {
        if (current === entry) current = null;
      });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-frame-navigate", (event) => event.preventDefault());
      window.webContents.on("will-redirect", (event) => event.preventDefault());
      window.webContents.on("render-process-gone", () => window.close());
      entry.loaded = window.loadURL(entry.url);
    }

    const entry = current;
    try {
      await entry.loaded;
    } catch {
      if (!entry.window.isDestroyed()) entry.window.destroy();
      return { ok: false, error: "QUICK_NOTE_LOAD_FAILED" };
    }
    const { window } = entry;
    if (window.isDestroyed()) return { ok: false, error: "QUICK_NOTE_CLOSED" };
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    window.webContents.send("quick-note:focus");
    return { ok: true, alwaysOnTop: window.isAlwaysOnTop() };
  }

  function getState(event) {
    if (!isSender(event)) return INVALID_QUICK_NOTE_SENDER;
    const { quickNoteDefaultNotebookId } = readSettings();
    return {
      ok: true,
      alwaysOnTop: current.window.isAlwaysOnTop(),
      apiBaseUrl: current.apiBase.href,
      defaultNotebookId: quickNoteDefaultNotebookId || "",
    };
  }

  function setAlwaysOnTop(event, enabled) {
    if (!isSender(event)) return INVALID_QUICK_NOTE_SENDER;
    if (typeof enabled !== "boolean") return { ok: false, error: "INVALID_PIN_STATE" };
    current.window.setAlwaysOnTop(enabled);
    const alwaysOnTop = current.window.isAlwaysOnTop();
    saveSettings({ quickNoteAlwaysOnTop: alwaysOnTop });
    return { ok: true, alwaysOnTop };
  }

  function closeFromRenderer(event) {
    if (!isSender(event)) return INVALID_QUICK_NOTE_SENDER;
    current.window.close();
    return { ok: true };
  }

  return {
    open,
    getState,
    setAlwaysOnTop,
    closeFromRenderer,
    close,
    isSender,
    allowsApiRequest: (target, method) => !!current && isAllowedQuickNoteApiRequest(current.apiBase, target, method),
  };
}

module.exports = {
  QUICK_NOTE_SIZE,
  parseQuickNoteApiBase,
  isAllowedQuickNoteApiRequest,
  createQuickNoteWindow,
};
