const path = require("node:path");
const { attachWindowStatePersistence, resolveWindowBounds } = require("./window-state");

const TASK_WIDGET_SIZE = Object.freeze({ minWidth: 300, minHeight: 260, defaultWidth: 360, defaultHeight: 520 });
const INVALID_WIDGET_SENDER = { ok: false, error: "UNTRUSTED_SENDER" };

function parseTaskWidgetApiBase(value) {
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

function isAllowedTaskWidgetApiRequest(apiBase, target, method, body) {
  if (target.origin !== apiBase.origin || target.username || target.password || target.hash
    || !target.pathname.startsWith(`${apiBase.pathname}/`)) return false;

  const route = target.pathname.slice(apiBase.pathname.length);
  if (method === "GET") return route === "/tasks";
  if (method === "POST") return route === "/tasks" || route === "/auth/refresh";
  if (method !== "PUT" || !/^\/tasks\/[\w-]+$/.test(route) || !body || body.length > 64) return false;
  try {
    const payload = JSON.parse(body);
    return (payload?.isCompleted === 0 || payload?.isCompleted === 1) && Object.keys(payload).length === 1;
  } catch {
    return false;
  }
}

function createTaskWidgetWindow({ BrowserWindow, screen, readSettings, writeSettings }) {
  let current = null;

  const saveSettings = (patch) => {
    try {
      writeSettings(patch);
    } catch (error) {
      console.warn("[task-widget] persist failed:", error?.message || error);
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
    saveSettings({ taskWidgetBounds: window.getNormalBounds() });
    window.destroy();
  }

  async function open(owner, source, apiBaseUrl, title) {
    const apiBase = parseTaskWidgetApiBase(apiBaseUrl);
    if (!source || !apiBase) return { ok: false, error: "TASK_WIDGET_UNAVAILABLE" };
    if (current && current.apiBase.href !== apiBase.href) close();

    if (!current) {
      const { taskWidgetBounds, taskWidgetAlwaysOnTop } = readSettings();
      const display = screen.getDisplayMatching(owner.getBounds());
      const workArea = display.workArea;
      const { minWidth, minHeight, defaultWidth, defaultHeight } = TASK_WIDGET_SIZE;
      const initialBounds = {
        x: workArea.x + Math.max(0, workArea.width - defaultWidth - 24),
        y: workArea.y + 24,
        width: defaultWidth,
        height: Math.min(defaultHeight, workArea.height - 48),
      };
      const { bounds } = resolveWindowBounds(
        taskWidgetBounds || initialBounds,
        screen.getAllDisplays().map((item) => item.workArea),
        workArea,
        TASK_WIDGET_SIZE,
      );
      const window = new BrowserWindow({
        ...bounds,
        minWidth,
        minHeight,
        title,
        show: false,
        frame: false,
        alwaysOnTop: taskWidgetAlwaysOnTop,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        icon: path.join(__dirname, "icon.png"),
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          additionalArguments: ["--nowen-task-widget"],
          session: owner.webContents.session,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          sandbox: true,
        },
      });
      const url = new URL(source);
      url.searchParams.set("nowenWindow", "tasks");
      const entry = { window, apiBase, url: url.href, loaded: null };
      current = entry;
      attachWindowStatePersistence(window, (taskWidgetBounds) => saveSettings({ taskWidgetBounds }), TASK_WIDGET_SIZE);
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
      return { ok: false, error: "TASK_WIDGET_LOAD_FAILED" };
    }
    const { window } = entry;
    if (window.isDestroyed()) return { ok: false, error: "TASK_WIDGET_CLOSED" };
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return { ok: true, alwaysOnTop: window.isAlwaysOnTop() };
  }

  function getState(event) {
    if (!isSender(event)) return INVALID_WIDGET_SENDER;
    return { ok: true, alwaysOnTop: current.window.isAlwaysOnTop(), apiBaseUrl: current.apiBase.href };
  }

  function setAlwaysOnTop(event, enabled) {
    if (!isSender(event)) return INVALID_WIDGET_SENDER;
    if (typeof enabled !== "boolean") return { ok: false, error: "INVALID_PIN_STATE" };
    current.window.setAlwaysOnTop(enabled);
    const alwaysOnTop = current.window.isAlwaysOnTop();
    saveSettings({ taskWidgetAlwaysOnTop: alwaysOnTop });
    return { ok: true, alwaysOnTop };
  }

  function closeFromRenderer(event) {
    if (!isSender(event)) return INVALID_WIDGET_SENDER;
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
    allowsApiRequest: (target, method, body) => !!current && isAllowedTaskWidgetApiRequest(current.apiBase, target, method, body),
  };
}

module.exports = { createTaskWidgetWindow, parseTaskWidgetApiBase, isAllowedTaskWidgetApiRequest };
