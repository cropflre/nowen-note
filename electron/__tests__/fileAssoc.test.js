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
    dialog.showMessageBoxSync = () => 2;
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
    assert.deepEqual([...opts.buttons], ["계속 편집", "저장 후 닫기", "변경 사항 버리기"]);
    return 0;
  };
  assert.equal(windows.closeAll(), false);
});

test("DCC-004: Office 和 PDF 独立打开，只能同格式另存新文件，原件始终不变", async t => {
  const { windows, created, ipcMain, file, dialog, sent, main } = setup(t);
  for (const kind of ["docx", "xlsx", "pptx", "pdf"]) {
    const source = file + "." + kind.toUpperCase();
    const original = Buffer.from(kind === "pdf" ? "%PDF-1.7" : "PK\x03\x04original");
    fs.writeFileSync(source, original);
    const count = created.length;
    assert.equal(windows.handleArgv([source]), true);
    windows.handleArgv([source]);
    assert.equal(created.length, count + 1);
    const sender = created.at(-1).webContents;
    const event = { sender, senderFrame: sender.mainFrame };
    const snapshot = ipcMain["document:read"](event);
    assert.equal(snapshot.kind, kind);
    assert.deepEqual(Buffer.from(snapshot.bytes), original);
    assert.equal(ipcMain["document:save"](event, "覆盖"), "denied");
    const copy = content => ipcMain["document:copy"](event, content);
    dialog.showSaveDialog = async () => ({ filePath: source });
    assert.equal(await copy(null), false);
    dialog.showSaveDialog = async () => ({ filePath: source + ".txt" });
    assert.ok(!await copy(null));
    const target = source + "." + kind;
    dialog.showSaveDialog = async () => ({ filePath: target });
    assert.equal(await copy("text"), false);
    const edited = new TextEncoder().encode("PK\x03\x04edited").buffer;
    if (kind === "pdf") assert.equal(await copy(edited), false);
    const value = kind === "pdf" ? null : edited;
    assert.equal(await copy(value), true);
    assert.deepEqual(fs.readFileSync(target), value ? Buffer.from(value) : original);
    assert.deepEqual(fs.readFileSync(source), original);
    assert.equal(sent.length, 0);
    ipcMain.emit("file:import-ready", main, 1);
    const result = ipcMain["document:import"](event, value);
    const { payload } = sent.pop();
    assert.deepEqual(Buffer.from(payload.bytes), fs.readFileSync(target));
    ipcMain.emit("file:import-result", main, payload.id, true);
    assert.equal(await result, "imported");
  }
});

test("Linux 的本地 file URI 解码后复用文件窗口", t => {
  const { windows, file, created } = setup(t);
  assert.equal(windows.handleArgv([pathToFileURL(file).href]), true);
  assert.equal(created.length, 1);
  assert.equal(created[0].focused, true);
});

test("安装包为 Office 和 PDF 注册候选打开方式，NSIS 不写这四种扩展名的默认值", () => {
  const config = require("../builder.config");
  const store = require("../builder.store.config");
  const include = fs.readFileSync(path.join(__dirname, "../..", config.nsis.include), "utf8");
  for (const ext of ["docx", "xlsx", "pptx", "pdf"]) {
    const item = config.mac.fileAssociations.find(entry => entry.ext === ext);
    assert.equal(item.rank, "Alternate");
    assert.equal(item.role, "Viewer");
    assert.ok(config.linux.mimeTypes.includes(item.mimeType));
    assert.ok(store.win.fileAssociations.some(entry => entry.ext === ext));
    assert.ok(!config.fileAssociations.some(entry => entry.ext === ext));
    assert.ok(include.includes("!insertmacro nowenOfferDocument " + ext));
    assert.ok(include.includes("!insertmacro nowenRemoveDocument " + ext));
  }
  assert.match(include, /OpenWithProgids/);
  assert.doesNotMatch(include, /UserChoice.*"|WriteRegStr .*Classes\\\.\$\{EXT\}" ""/);
});

test("D01/D02/D03: 版本化保存、外部重载、崩溃恢复与多窗口同名区分", async t => {
  const { windows, created, ipcMain, file, event, dialog } = setup(t);
  const read0 = ipcMain["document:read"](event);
  assert.equal(read0.readOnly, false);
  assert.equal(read0.recovery, null);
  assert.ok(read0.sessionId);

  // 写入崩溃恢复草稿并验证重启可读
  const savedDraft = await ipcMain["document:recovery-save"](event, {
    revision: 3,
    content: "未保存草稿内容",
    lineEnding: "LF",
  });
  assert.equal(savedDraft.ok, true);
  const readWithRecovery = ipcMain["document:read"](event);
  assert.equal(readWithRecovery.recovery.revision, 3);
  assert.equal(readWithRecovery.recovery.content, "未保存草稿内容");
  assert.equal(readWithRecovery.recovery.sourceMatchesCurrent, true);

  // 版本化保存成功后清理 <= revision 的恢复草稿
  const ack = await ipcMain["document:save-versioned"](event, { revision: 3, content: "正式保存内容" });
  assert.equal(ack.status, "saved");
  assert.equal(ack.revision, 3);
  assert.equal(ack.sessionId, read0.sessionId);
  assert.equal(fs.readFileSync(file, "utf8"), "正式保存内容");
  assert.equal(ipcMain["document:read"](event).recovery, null);

  // 外部修改后读取外部内容用于对比，并支持显式重载
  fs.writeFileSync(file, "外部新版本");
  const ext = await ipcMain["document:read-external"](event);
  assert.equal(ext.content, "外部新版本");
  const reloaded = await ipcMain["document:reload"](event);
  assert.equal(reloaded.content, "外部新版本");
  assert.equal(reloaded.externalState.status, "unchanged");

  // 不同目录同名文件允许各自打开且标题自动区分但不泄露完整路径
  const subDir = path.join(path.dirname(file), "子目录");
  fs.mkdirSync(subDir, { recursive: true });
  const sameName = path.join(subDir, path.basename(file));
  fs.writeFileSync(sameName, "另一个文件");
  assert.equal(windows.handleArgv([sameName]), true);
  assert.equal(created.length, 2);
  const secondSender = created[1].webContents;
  const secondEvent = { sender: secondSender, senderFrame: secondSender.mainFrame };
  const secondRead = ipcMain["document:read"](secondEvent);
  assert.ok(secondRead.displayTitle.includes("子目录"));
  assert.ok(!secondRead.displayTitle.includes(path.dirname(path.dirname(file))));

  // 拖放非法文件被拒绝，有效文件被打开
  const badDrop = path.join(path.dirname(file), "evil.exe");
  fs.writeFileSync(badDrop, "MZ");
  const dropRes = await ipcMain["document:open-dropped"](event, [badDrop, sameName]);
  assert.equal(dropRes.opened, 1);
  assert.deepEqual([...dropRes.rejected], ["evil.exe"]);

  // 渲染进程异常崩溃时不删除崩溃恢复记录并重新加载页面
  await ipcMain["document:recovery-save"](event, { revision: 9, content: "崩溃前稿件", lineEnding: "LF" });
  let reloadedOnCrash = false;
  created[0].loadFile = async () => { reloadedOnCrash = true; };
  event.sender.emit("render-process-gone", {}, { reason: "crashed" });
  assert.equal(reloadedOnCrash, true);
  const afterCrash = ipcMain["document:read"](event);
  assert.equal(afterCrash.recovery.revision, 9);
  assert.equal(afterCrash.recovery.content, "崩溃前稿件");

  // 保存并关闭失败时阻止退出并保留窗口
  ipcMain.emit("document:dirty", event, true);
  dialog.showMessageBoxSync = () => 1; // 选择保存并关闭
  const closePromise = windows.closeAllAsync();
  await new Promise(resolve => setTimeout(resolve, 10));
  ipcMain.emit("document:save-and-close-result", event, false);
  assert.equal(await closePromise, false);
  assert.equal(windows.hasDirtyWindows(), true);
});

test("D08: 显式导入同版本重复保护与 requestId 幂等", async t => {
  const { ipcMain, event, main, sent } = setup(t);
  ipcMain.emit("file:import-ready", main, 7);
  const p1 = ipcMain["document:import"](event, "同份正文", { requestId: "req-1" });
  // 同一个 requestId 在途复用同一个请求，不重复投递到主窗口
  const p1Dup = ipcMain["document:import"](event, "同份正文", { requestId: "req-1" });
  assert.equal(sent.length, 1);
  ipcMain.emit("file:import-result", main, "req-1", true);
  assert.equal(await p1, "imported");
  assert.equal(await p1Dup, "imported");

  // 同一内容再次导入（新 requestId）未显式 allowDuplicate 时返回 duplicate 提醒
  const dup = await ipcMain["document:import"](event, "同份正文", { requestId: "req-2" });
  assert.equal(dup, "duplicate");
  assert.equal(sent.length, 1);

  // 用户明确确认后 allowDuplicate=true 允许再导一份
  const p3 = ipcMain["document:import"](event, "同份正文", { requestId: "req-3", allowDuplicate: true });
  assert.equal(sent.length, 2);
  ipcMain.emit("file:import-result", main, "req-3", true);
  assert.equal(await p3, "imported");
});
