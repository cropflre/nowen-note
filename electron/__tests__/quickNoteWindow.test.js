const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Module = require("node:module");

const {
  parseQuickNoteApiBase,
  isAllowedQuickNoteApiRequest,
  createQuickNoteWindow,
} = require("../quick-note-window");

test("quick-note API allowlist only permits notebook list, note create/update and token refresh on the same origin", () => {
  const apiBase = parseQuickNoteApiBase("http://127.0.0.1:3001/api");
  assert.ok(apiBase);
  assert.equal(isAllowedQuickNoteApiRequest(apiBase, new URL("http://127.0.0.1:3001/api/notebooks"), "GET"), true);
  assert.equal(isAllowedQuickNoteApiRequest(apiBase, new URL("http://127.0.0.1:3001/api/notes"), "POST"), true);
  assert.equal(isAllowedQuickNoteApiRequest(apiBase, new URL("http://127.0.0.1:3001/api/notes/note-123"), "PUT"), true);
  assert.equal(isAllowedQuickNoteApiRequest(apiBase, new URL("http://127.0.0.1:3001/api/auth/refresh"), "POST"), true);

  // Disallowed routes / methods / cross-origin
  assert.equal(isAllowedQuickNoteApiRequest(apiBase, new URL("http://127.0.0.1:3001/api/notes/note-123"), "DELETE"), false);
  assert.equal(isAllowedQuickNoteApiRequest(apiBase, new URL("http://127.0.0.1:3001/api/users"), "GET"), false);
  assert.equal(isAllowedQuickNoteApiRequest(apiBase, new URL("http://evil.example/api/notes"), "POST"), false);
});

test("quick-note settings persist enabled flag, shortcut, default notebook and tray mode visibility", () => {
  const settings = require("../settings");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-quick-note-settings-"));
  try {
    settings.setSettingsPath(tmpDir);
    const defaults = settings.readSettings();
    assert.equal(defaults.quickNoteEnabled, true);
    assert.equal(defaults.quickNoteShortcut, "CommandOrControl+Shift+N");
    assert.equal(defaults.quickNoteDefaultNotebookId, "");
    assert.equal(defaults.showModeInTray, false);

    const updated = settings.writeSettings({
      quickNoteEnabled: false,
      quickNoteShortcut: "Alt+N",
      quickNoteDefaultNotebookId: "nb-inbox-1",
      showModeInTray: true,
    });
    assert.equal(updated.quickNoteEnabled, false);
    assert.equal(updated.quickNoteShortcut, "Alt+N");
    assert.equal(updated.quickNoteDefaultNotebookId, "nb-inbox-1");
    assert.equal(updated.showModeInTray, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("tray menu replaces New Note with Quick Note when enabled and hides Mode submenu by default", () => {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return {
        Tray: function () {},
        Menu: { buildFromTemplate: (t) => t },
        nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
        app: { getLocale: () => "zh-CN", quit: () => {} },
        BrowserWindow: function () {},
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve("../tray")];
    const { buildTrayMenuTemplate } = require("../tray");

    let quickNoteClicks = 0;
    const enabledTray = buildTrayMenuTemplate({
      locale: "zh-CN",
      mode: "full",
      quickNoteEnabled: true,
      showModeInTray: false,
      onQuickNote: () => { quickNoteClicks += 1; },
    });
    assert.equal(enabledTray[1].label, "新建快速笔记");
    assert.equal(enabledTray.some((item) => String(item.label || "").includes("当前模式")), false);
    enabledTray[1].click();
    assert.equal(quickNoteClicks, 1);

    const withModeTray = buildTrayMenuTemplate({
      locale: "zh-CN",
      mode: "full",
      quickNoteEnabled: false,
      showModeInTray: true,
    });
    assert.equal(withModeTray[1].label, "新建笔记");
    assert.equal(withModeTray.some((item) => String(item.label || "").includes("当前模式")), true);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve("../tray")];
  }
});

test("createQuickNoteWindow opens isolated window, returns state with defaultNotebookId and persists alwaysOnTop", async () => {
  let stored = { quickNoteBounds: null, quickNoteAlwaysOnTop: true, quickNoteDefaultNotebookId: "nb-work" };
  let createdOptions = null;
  let loadedUrl = "";
  let alwaysOnTop = true;
  let destroyed = false;
  const sentMessages = [];

  class FakeBrowserWindow {
    constructor(options) {
      createdOptions = options;
      alwaysOnTop = Boolean(options.alwaysOnTop);
      this.webContents = {
        id: 77,
        mainFrame: null,
        setWindowOpenHandler: () => {},
        on: () => {},
        send: (channel) => sentMessages.push(channel),
      };
    }
    on() {}
    isDestroyed() { return destroyed; }
    isMinimized() { return false; }
    isMaximized() { return false; }
    isFullScreen() { return false; }
    isAlwaysOnTop() { return alwaysOnTop; }
    setAlwaysOnTop(next) { alwaysOnTop = next; }
    getNormalBounds() { return { x: 100, y: 100, width: 440, height: 460 }; }
    show() {}
    focus() {}
    close() { destroyed = true; }
    destroy() { destroyed = true; }
    async loadURL(url) {
      loadedUrl = url;
      this.webContents.mainFrame = { url };
    }
  }

  const quickNote = createQuickNoteWindow({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
      getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }],
    },
    readSettings: () => stored,
    writeSettings: (patch) => { stored = { ...stored, ...patch }; },
  });

  const owner = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    webContents: { session: {} },
  };

  const opened = await quickNote.open(owner, "http://127.0.0.1:3001/", "http://127.0.0.1:3001/api", "快速笔记");
  assert.equal(opened.ok, true);
  assert.ok(loadedUrl.includes("nowenWindow=quick-note"));
  assert.ok(createdOptions.webPreferences.additionalArguments.includes("--nowen-quick-note"));
  assert.ok(sentMessages.includes("quick-note:focus"));

  const senderEvent = {
    sender: { id: 77, mainFrame: { url: loadedUrl } },
    senderFrame: null,
  };
  senderEvent.senderFrame = senderEvent.sender.mainFrame;

  const state = quickNote.getState(senderEvent);
  assert.deepEqual(state, {
    ok: true,
    alwaysOnTop: true,
    apiBaseUrl: "http://127.0.0.1:3001/api",
    defaultNotebookId: "nb-work",
  });

  const unpinned = quickNote.setAlwaysOnTop(senderEvent, false);
  assert.deepEqual(unpinned, { ok: true, alwaysOnTop: false });
  assert.equal(stored.quickNoteAlwaysOnTop, false);

  const untrusted = quickNote.getState({ sender: { id: 999 }, senderFrame: null });
  assert.equal(untrusted.ok, false);
});
