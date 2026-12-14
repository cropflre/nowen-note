const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { createTaskWidgetWindow, parseTaskWidgetApiBase, isAllowedTaskWidgetApiRequest } = require("../task-widget-window");

test("待办小窗的原生请求只访问打开时的 API 和待办能力", () => {
  const base = parseTaskWidgetApiBase("https://notes.example.com/nowen/api/");
  const allowed = (method, url, body) => isAllowedTaskWidgetApiRequest(base, new URL(url, base), method, body);

  assert.ok(allowed("GET", "/nowen/api/tasks?workspaceId=team"));
  assert.ok(allowed("POST", "/nowen/api/tasks"));
  assert.ok(allowed("POST", "/nowen/api/auth/refresh"));
  assert.ok(allowed("PUT", "/nowen/api/tasks/task-1", '{"isCompleted":1}'));
  assert.equal(allowed("PUT", "/nowen/api/tasks/task-1", '{"isCompleted":1,"title":"other"}'), false);
  assert.equal(allowed("PUT", "/nowen/api/tasks/task-1", "null"), false);
  assert.equal(allowed("DELETE", "/nowen/api/tasks/task-1"), false);
  assert.equal(allowed("POST", "/nowen/api/tasks/batch"), false);
  assert.equal(allowed("GET", "/nowen/api/notes"), false);
  assert.equal(allowed("GET", "/api/tasks"), false);
  assert.equal(allowed("GET", "https://other.example.com/nowen/api/tasks"), false);
  assert.equal(parseTaskWidgetApiBase("https://user:secret@example.com/api"), null);
  assert.equal(parseTaskWidgetApiBase("https://example.com/api?server=other"), null);
});

test("重复打开使用同一小窗，只有自己的当前主 frame 能操作置顶状态", async () => {
  const windows = [];
  const settings = { taskWidgetAlwaysOnTop: true };
  const display = { workArea: { x: 0, y: 0, width: 1100, height: 800 } };
  const owner = { getBounds: () => display.workArea, webContents: { session: {} } };

  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      windows.push(this);
      this.options = options;
      this.webContents = new EventEmitter();
      this.webContents.id = windows.length;
      this.webContents.setWindowOpenHandler = (handler) => { this.popup = handler; };
    }
    async loadURL(url) { this.webContents.mainFrame = { url }; }
    show() { this.visible = true; }
    focus() {}
    isMinimized() { return false; }
    isAlwaysOnTop() { return this.options.alwaysOnTop; }
    setAlwaysOnTop(enabled) { this.options.alwaysOnTop = enabled; }
    isDestroyed() { return !!this.destroyed; }
    getNormalBounds() { return { x: this.options.x, y: this.options.y, width: this.options.width, height: this.options.height }; }
    close() { this.emit("close"); this.destroy(); }
    destroy() { this.destroyed = true; this.emit("closed"); }
  }

  const widget = createTaskWidgetWindow({
    BrowserWindow: FakeWindow,
    screen: { getAllDisplays: () => [display], getDisplayMatching: () => display },
    readSettings: () => settings,
    writeSettings: (patch) => Object.assign(settings, patch),
  });
  const apiBase = "http://127.0.0.1:5173/api";
  const source = "file:///application/Nowen%20Note/index.html?serverUrl=http%3A%2F%2F127.0.0.1%3A5173";
  const first = widget.open(owner, source, apiBase, "桌面待办");
  const second = widget.open(owner, source, apiBase, "桌面待办");

  assert.deepEqual(await first, { ok: true, alwaysOnTop: true });
  assert.deepEqual(await second, { ok: true, alwaysOnTop: true });
  assert.equal(windows.length, 1);

  const [window] = windows;
  const sender = window.webContents;
  const senderFrame = sender.mainFrame;
  const event = { sender, senderFrame };
  const wrongFrame = { sender, senderFrame: { url: senderFrame.url } };
  assert.equal(window.options.webPreferences.session, owner.webContents.session);
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.equal(new URL(senderFrame.url).searchParams.get("nowenWindow"), "tasks");
  assert.deepEqual(window.popup(), { action: "deny" });
  assert.deepEqual(widget.getState(event), { ok: true, alwaysOnTop: true, apiBaseUrl: apiBase });
  assert.equal(widget.getState(wrongFrame).error, "UNTRUSTED_SENDER");
  assert.equal(widget.setAlwaysOnTop(wrongFrame, false).error, "UNTRUSTED_SENDER");
  assert.equal(widget.setAlwaysOnTop(event, "false").error, "INVALID_PIN_STATE");
  assert.deepEqual(widget.setAlwaysOnTop(event, false), { ok: true, alwaysOnTop: false });
  assert.equal(settings.taskWidgetAlwaysOnTop, false);
  assert.deepEqual(widget.closeFromRenderer(event), { ok: true });
  assert.equal(window.isDestroyed(), true);
  assert.equal(settings.taskWidgetBounds.width, 360);
  assert.equal(widget.getState(event).error, "UNTRUSTED_SENDER");
  assert.deepEqual(await widget.open(owner, source, apiBase, "桌面待办"), { ok: true, alwaysOnTop: false });
  assert.equal(windows.length, 2);
});
