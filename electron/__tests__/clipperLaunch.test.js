const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { bringWindowToFront, clipperLaunchMode, withoutClipperArgs } = require("../clipper-launch");
const clipperHost = require("../clipper-host");

const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8").replace(/\r\n/g, "\n");

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `main.js still contains ${startMarker}`);
  return source.slice(start, end + endMarker.length);
}

function fakeWindow({ minimized = false, visible = false } = {}) {
  const win = new EventEmitter();
  const calls = [];
  return Object.assign(win, {
    calls,
    destroyed: false,
    isDestroyed: () => win.destroyed,
    isMinimized: () => minimized,
    restore: () => { minimized = false; calls.push("restore"); },
    show: () => {
      calls.push("show");
      if (!visible) { visible = true; win.emit("show"); }
    },
    hide: () => { visible = false; calls.push("hide"); },
    focus: () => calls.push("focus"),
    maximize: () => {
      // 真实窗口的 maximize() 会让隐藏的窗口显示出来
      calls.push("maximize");
      if (!visible) { visible = true; win.emit("show"); }
    },
    setAlwaysOnTop: (on) => calls.push(`top:${on}`),
    webContents: { getURL: () => "http://127.0.0.1:57892/" },
  });
}

test("the two launch arguments are recognized exactly and a pairing request wins", () => {
  assert.equal(clipperLaunchMode(["nowen", "--clipper-background"]), "background");
  assert.equal(clipperLaunchMode(["nowen", "--clipper-pair"]), "pair");
  assert.equal(clipperLaunchMode(["nowen", "--clipper-background", "--clipper-pair"]), "pair");
  assert.equal(clipperLaunchMode(["nowen", "--clipper-pairing", "note--clipper-pair.md"]), null);
  assert.equal(clipperLaunchMode(["nowen"]), null);
  assert.equal(clipperLaunchMode(undefined), null);
  assert.deepEqual(
    withoutClipperArgs(["main.js", "--clipper-background", "--flag", "--clipper-pair", "a.md"]),
    ["main.js", "--flag", "a.md"],
  );
});

test("a hidden or minimized window is restored, shown and focused on every platform", () => {
  const focused = [];
  const app = { focus: (options) => focused.push(options) };

  const mac = fakeWindow({ minimized: true });
  assert.equal(bringWindowToFront(mac, app, "darwin"), true);
  assert.deepEqual(mac.calls, ["restore", "show", "focus"]);
  assert.deepEqual(focused, [{ steal: true }]);

  // Windows 不让后台进程抢前台，窗口要先置顶再取消才会越过浏览器，且不能一直停留在置顶状态
  const windows = fakeWindow();
  assert.equal(bringWindowToFront(windows, app, "win32"), true);
  assert.deepEqual(windows.calls, ["show", "top:true", "top:false", "focus"]);

  const linux = fakeWindow();
  assert.equal(bringWindowToFront(linux, app, "linux"), true);
  assert.deepEqual(linux.calls, ["show", "focus"]);
  assert.equal(focused.length, 1, "only macOS takes the focus from another app");

  const gone = fakeWindow();
  gone.destroyed = true;
  assert.equal(bringWindowToFront(gone, app, "darwin"), false);
  assert.equal(bringWindowToFront(null, app, "darwin"), false);
  assert.deepEqual(gone.calls, []);
});

test("only the main frame of the main window can raise the window for pairing", () => {
  const raised = [];
  const context = {
    ipcMain: { removeHandler() {}, handle: (name, handler) => { context.name = name; context.raise = handler; } },
    assertMainWindowSender: () => ({ ok: false, error: "UNTRUSTED_SENDER" }),
    showMainWindow: () => { raised.push("raised"); return context.available; },
    getIsQuitting: () => context.quitting,
    available: true,
    quitting: false,
  };
  vm.runInNewContext(slice('  ipcMain.handle("desktop:bring-to-front-for-pairing",', "\n  });"), context);
  const mainFrame = {};
  const event = { senderFrame: mainFrame, sender: { mainFrame } };

  assert.equal(context.raise(event).error, "UNTRUSTED_SENDER");
  context.assertMainWindowSender = () => null;
  assert.equal(context.raise({ ...event, senderFrame: {} }).ok, false, "an embedded frame is refused");
  context.quitting = true;
  assert.equal(context.raise(event).ok, false, "a window that is closing stays closed");
  assert.deepEqual(raised, []);

  context.quitting = false;
  assert.equal(context.raise(event).ok, true);
  context.available = false;
  assert.equal(context.raise(event).ok, false);
  assert.equal(raised.length, 2);
});

test("the pairing request is exposed to the main window only, not to the small tool windows", () => {
  const preload = fs.readFileSync(path.join(__dirname, "..", "preload.js"), "utf8");
  const exposed = (argv) => {
    let api;
    const invoked = [];
    vm.runInNewContext(preload, {
      console,
      process: { argv, platform: "darwin", env: {} },
      require: () => ({
        contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
        ipcRenderer: { sendSync: () => "zh-CN", on() {}, removeListener() {}, send() {}, invoke: (...args) => invoked.push(args) },
      }),
    });
    return { api, invoked };
  };
  const main = exposed([]);
  main.api.bringToFrontForPairing("ignored");
  assert.deepEqual(main.invoked.map((args) => [...args]), [["desktop:bring-to-front-for-pairing"]]);
  for (const flag of ["--nowen-task-widget", "--nowen-quick-note"]) {
    assert.equal("bringToFrontForPairing" in exposed([flag]).api, false);
  }
});

function secondInstance(mainWindow, keepMainWindowHidden = false) {
  const files = [];
  const context = {
    app: { on: (_name, handler) => { context.launchAgain = handler; }, focus() {} },
    mainWindow, bringWindowToFront, clipperLaunchMode,
    process: { argv: ["nowen", ...(keepMainWindowHidden ? ["--clipper-background"] : [])] },
    handleArgv: (argv) => { files.push(argv); return argv.some(require("../externalDocument").isDocument); },
    startLibrary() {},
  };
  vm.createContext(context);
  vm.runInContext(slice("const clipperLaunch = ", "\n});"), context);
  return {
    files,
    launch: (...args) => context.launchAgain({}, ["nowen", ...args]),
    hidden: () => vm.runInContext("keepMainWindowHidden", context),
  };
}

test("a background wake-up of a running app leaves its window alone", () => {
  for (const options of [{ minimized: true }, { visible: true }, {}]) {
    const win = fakeWindow(options);
    const app = secondInstance(win, true);
    app.launch("--clipper-background");
    assert.deepEqual(win.calls, []);
    assert.equal(app.hidden(), true, "a hidden start stays hidden");
  }
});

test("a pairing launch and an ordinary second launch bring the window to the front", () => {
  for (const args of [["--clipper-pair"], ["--clipper-background", "--clipper-pair"], []]) {
    const win = fakeWindow({ minimized: true });
    const app = secondInstance(win);
    app.launch(...args);
    assert.equal(win.calls[0], "restore");
    assert.equal(win.calls.at(-1), "focus");
    assert.deepEqual([...app.files[0]], ["nowen", ...args], "files passed on the command line still open");
  }
});

test("DCC-002: 打开外部文件不唤起导入笔记的主窗口", () => {
  for (const file of ["note.md", "笔记.MARKDOWN", "清单.txt", "表.xlsx", "报告.DOCX", "分享.pptx", "原件.pdf"]) {
    const win = fakeWindow({ minimized: true });
    const app = secondInstance(win);
    app.launch(file);
    assert.deepEqual(win.calls, []);
    assert.deepEqual([...app.files[0]], ["nowen", file]);
  }
});

test("a pairing launch during a background start lets the window appear once it is ready", () => {
  const app = secondInstance(null, true);
  assert.equal(app.hidden(), true);
  app.launch("--clipper-pair");
  assert.equal(app.hidden(), false);
});

function startWindow({ keepMainWindowHidden, clipperLaunch = null, maximized = false }) {
  const win = fakeWindow();
  const splash = [];
  const saved = [];
  const context = {
    console: { log() {}, warn() {} },
    setTimeout: (handler) => { context.timeout = handler; return { unref() {} }; },
    mainWindow: win, bringWindowToFront, app: { focus: () => win.calls.push("steal") },
    keepMainWindowHidden, clipperLaunch,
    restoredWindowState: { maximized },
    attachWindowStatePersistence: (target) => { assert.equal(target, win); win.calls.push("persist"); },
    writeSettings: (patch) => saved.push(patch),
    createRendererRecoveryGate: () => ({}),
    closeSplash: () => splash.push("closed"),
  };
  vm.createContext(context);
  vm.runInContext(
    slice("  const restoreWindowState = () => {", "\n  startupRevealTimer.unref?.();"),
    context,
  );
  return {
    win, splash,
    reveal: (reason) => vm.runInContext(`revealMainWindow(${JSON.stringify(reason)})`, context),
    timeout: () => context.timeout(),
    hidden: () => context.keepMainWindowHidden,
  };
}

test("a background start loads the window without ever showing it by itself", () => {
  const app = startWindow({ keepMainWindowHidden: true, clipperLaunch: "background", maximized: true });
  for (const reason of ["ready-to-show", "did-finish-load", "did-fail-load", "render-process-gone"]) app.reveal(reason);
  app.timeout();
  assert.deepEqual(app.win.calls, [], "neither shown nor maximized, and the saved state is not overwritten");

  // 托盘、Dock、二次启动和配对请求都会走到窗口的首次 show
  app.win.show();
  assert.deepEqual(app.win.calls, ["show", "maximize", "persist"]);
  assert.equal(app.hidden(), false);
  app.win.hide();
  app.reveal("did-finish-load");
  assert.equal(app.win.calls.at(-1), "hide", "a page load does not reopen a window the user has hidden");
});

test("an ordinary start and a pairing start still show the window when it is ready", () => {
  const ordinary = startWindow({ keepMainWindowHidden: false, maximized: true });
  assert.deepEqual(ordinary.win.calls, ["maximize", "persist"]);
  ordinary.reveal("ready-to-show");
  assert.deepEqual(ordinary.win.calls, ["maximize", "persist", "show", "focus"]);
  assert.deepEqual(ordinary.splash, ["closed"]);
  ordinary.reveal("did-finish-load");
  assert.equal(ordinary.win.calls.length, 4, "shown once");

  // 浏览器拉起的进程不在前台：配对启动，或后台启动中途又收到配对启动，都要真正越过浏览器
  for (const clipperLaunch of ["pair", "background"]) {
    const launched = startWindow({ keepMainWindowHidden: false, clipperLaunch });
    launched.reveal("ready-to-show");
    assert.ok(launched.win.calls.includes("show") && launched.win.calls.at(-1) === "focus");
    assert.equal(launched.win.calls.includes("steal"), process.platform === "darwin", clipperLaunch);
  }
});

test("a background start shows no splash window", () => {
  const splash = [];
  const context = {
    createSplash: (message) => splash.push(message),
    currentRuntime: "local", getDevelopmentBackendUrl: () => "", safeHost: String,
    keepMainWindowHidden: true,
  };
  const code = slice("  if (!keepMainWindowHidden) createSplash(", "\n  );");
  vm.runInNewContext(code, context);
  assert.deepEqual(splash, []);
  context.keepMainWindowHidden = false;
  vm.runInNewContext(code, context);
  assert.deepEqual(splash, ["正在启动本地服务"]);
});

test("restarting from the app never repeats a hidden or pairing launch", async () => {
  const relaunched = [];
  const context = {
    markQuitting() {}, taskWidget: { close() {} }, stopBackend: async () => {}, destroyTray() {},
    app: { relaunch: (...args) => relaunched.push(args), exit() {} },
    process: { argv: ["nowen", "main.js", "--clipper-background"] },
    fileWindows: { closeAll: () => true }, isDocument: require("../externalDocument").isDocument,
    clipperLaunch: "background", withoutClipperArgs,
  };
  vm.createContext(context);
  vm.runInContext(slice("async function relaunchApp()", "\n}\n"), context);
  await context.relaunchApp();
  assert.deepEqual(JSON.parse(JSON.stringify(relaunched)), [[{ args: ["main.js"] }]]);

  relaunched.length = 0;
  context.clipperLaunch = null;
  await context.relaunchApp();
  assert.deepEqual(relaunched, [[]], "an ordinary restart keeps Electron's own defaults");
});

test("the runtime file gives the native host a port and never a credential", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-clipper-runtime-"));
  try {
    const context = {
      clipperHost, backendPort: 57893, userDataPath: dir, app: { isPackaged: false },
      process: { resourcesPath: dir }, path, console,
      localAuthCache: { token: "jwt-secret", refreshToken: "refresh-secret" },
    };
    vm.runInNewContext(slice("  try {\n    // 只有完整版带 asar 外的 Native Messaging 资源", 'publish clipper runtime failed:", e?.message || e);\n  }'), context);
    const file = path.join(dir, "clipper-runtime.json");
    const raw = fs.readFileSync(file, "utf8");
    const runtime = JSON.parse(raw);
    assert.equal(runtime.port, 57893);
    assert.equal(runtime.token, "");
    assert.deepEqual(Object.keys(runtime).sort(), ["pid", "port", "token", "updatedAt"]);
    assert.doesNotMatch(raw, /secret/);
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    clipperHost.clearRuntime();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
