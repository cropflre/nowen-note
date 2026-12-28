const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const { createRequire } = require("node:module");

function setup(t, getLocale = () => "zh-CN") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-window-"));
  const file = path.join(dir, "外部.md");
  fs.writeFileSync(file, "original");
  const app = new EventEmitter();
  app.focus = () => {};
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, handler) => { ipcMain[name] = handler; };
  const created = [];
  const dialog = { showMessageBoxSync: () => 0 };
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      created.push(this);
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, send() {}, isDestroyed: () => false,
      });
    }
    async loadFile(entry) {
      this.webContents.mainFrame = { url: pathToFileURL(entry).href };
    }
    isMinimized() { return false; }
    isDestroyed() { return false; }
    show() {}
    setAlwaysOnTop() {}
    focus() { this.focused = true; }
    destroy() { this.emit("closed"); }
  }
  const src = require.resolve("../fileAssoc");
  const localRequire = createRequire(src);
  const module = {};
  vm.runInNewContext(fs.readFileSync(src, "utf8"), {
    require: id => id === "electron" ? { app, ipcMain, BrowserWindow, dialog } : localRequire(id),
    module, __dirname: path.dirname(src), process: { argv: [], cwd: () => dir }, setTimeout, clearTimeout, Buffer,
  });
  const library = { webContents: { mainFrame: { url: pathToFileURL(path.join(dir, "index.html")).href } } };
  const sent = [];
  library.webContents.isLoading = () => false;
  library.webContents.send = (channel, payload) => sent.push({ channel, payload });
  const windows = module.exports.createFileWindows({
    getFrontendDist: () => dir, getLocale, getMainWindow: () => library, openLibrary() {},
  });
  t.after(() => {
    dialog.showMessageBoxSync = () => 1;
    windows.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  app.emit("open-file", { preventDefault() {} }, file);
  assert.equal(created.length, 0);
  assert.equal(windows.start(), true);
  const sender = created[0].webContents;
  return { created, file, windows, ipcMain, sent, dialog, event: { sender, senderFrame: sender.mainFrame },
    main: { sender: library.webContents, senderFrame: library.webContents.mainFrame } };
}

test("双击和相对路径二次启动复用窗口，不向主窗口投递文件；有修改可取消退出", t => {
  const { windows, file, created, ipcMain, event, sent } = setup(t);
  windows.handleArgv(["nowen", "外部.md"], path.dirname(file));
  assert.equal(created.length, 1);
  assert.equal(created[0].focused, true);
  assert.equal(created[0].options.webPreferences.sandbox, true);
  assert.deepEqual(sent, []);
  ipcMain.emit("document:dirty", event, true);
  assert.equal(windows.closeAll(), false);
  assert.equal(ipcMain["document:read"](event).content, "original");
});

test("文件读写仅允许文档窗口顶层页面，不能由前端指定目标路径", async t => {
  const { ipcMain, file, event, main } = setup(t);
  const frame = { ...event, senderFrame: { ...event.senderFrame } };
  for (const invalid of [frame, main]) {
    assert.equal(ipcMain["document:read"](invalid), null);
    assert.equal(ipcMain["document:save"](invalid, "修改"), "denied");
    assert.equal(await ipcMain["document:import"](invalid, "修改"), "failed");
  }
  assert.notEqual(ipcMain["document:save"](event, { path: file, content: "修改" }), "saved");
  assert.equal(fs.readFileSync(file, "utf8"), "original");
  assert.equal(ipcMain["document:save"](event, "修改"), "saved");
  assert.equal(fs.readFileSync(file, "utf8"), "修改");
  event.senderFrame.url = "file:///other.html";
  assert.equal(ipcMain["document:save"](event, "不能写入"), "denied");
});

test("DCC-006: 登录未就绪不重放文件，导入只接受主窗口的对应回执", async t => {
  const { ipcMain, event, main, sent } = setup(t);
  const request = () => ipcMain["document:import"](event, "当前未保存版本");
  main.sender.isLoading = () => true;
  const first = request();
  ipcMain.emit("file:import-ready", main, null);
  assert.equal(await first, "login");
  main.sender.isLoading = () => false;
  ipcMain.emit("file:import-ready", main, 2);
  assert.deepEqual(sent, []);
  const second = request();
  assert.equal(sent.length, 1);
  const { channel, payload } = sent[0];
  assert.equal(channel, "file:import");
  assert.equal(payload.content, "当前未保存版本");
  assert.equal(payload.session, 2);
  assert.equal(payload.path, undefined);
  ipcMain.emit("file:import-result", event, payload.id, false);
  ipcMain.emit("file:import-result", main, payload.id, true);
  assert.equal(await second, "imported");
});

test("已打开的窗口和关闭确认框同步切换语言，不发送文件内容", t => {
  let language = "ja";
  const { windows, event, ipcMain, dialog } = setup(t, () => language);
  assert.equal(ipcMain["document:read"](event).locale, "ja");
  const messages = [];
  event.sender.send = (...args) => messages.push(args);
  ipcMain.emit("document:dirty", event, true);
  language = "ko";
  windows.updateLanguage();
  assert.deepEqual(messages, [["document:language", "ko"]]);
  dialog.showMessageBoxSync = (_, opts) => {
    assert.equal(opts.message, "파일에 저장하지 않은 변경 사항이 있습니다");
    assert.deepEqual([...opts.buttons], ["계속 편집", "변경 사항 버리기"]);
    return 0;
  };
  assert.equal(windows.closeAll(), false);
});
