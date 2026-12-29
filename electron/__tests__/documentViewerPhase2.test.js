"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const {
  detectLocalLibreOffice,
  isLegacyOfficeExtension,
  convertLegacyOfficeLocally,
} = require("../legacyOfficeConverter");
const { createDocumentPreferencesStore, getFileAssociationSummary } = require("../documentPreferences");

function loadFileAssoc(electronMock) {
  const filename = path.join(__dirname, "../fileAssoc.js");
  const mod = { exports: {} };
  const dir = path.dirname(filename);
  const customRequire = id => (id === "electron" ? electronMock : require(id.startsWith(".") ? path.resolve(dir, id) : id));
  vm.runInNewContext(
    `(function(exports, require, module, __filename, __dirname){${fs.readFileSync(filename, "utf8")}\n})`,
    { Buffer, URL, clearTimeout, console, process, setTimeout, Uint8Array },
    { filename },
  )(mod.exports, customRequire, mod, filename, dir);
  return mod.exports;
}

function setupEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-doc-p2-"));
  const dist = path.join(dir, "dist");
  const userData = path.join(dir, "userData");
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const ipcMain = new EventEmitter();
  ipcMain.handle = (ch, fn) => { ipcMain[ch] = fn; };
  const sent = [];
  const main = {
    webContents: {
      mainFrame: { url: pathToFileURL(path.join(dist, "index.html")).href },
      isLoading: () => false,
      isDestroyed: () => false,
      send: (channel, payload) => sent.push({ channel, payload }),
    },
  };
  const created = [];
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: pathToFileURL(path.join(dist, "document.html")).href };
      this.webContents.isDestroyed = () => this.destroyed;
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.send = () => {};
      this.loadFile = () => Promise.resolve();
      this.isDestroyed = () => this.destroyed;
      this.isMinimized = () => false;
      this.show = () => {};
      this.focus = () => {};
      this.setTitle = () => {};
      this.destroy = () => { this.destroyed = true; this.emit("closed"); };
      created.push(this);
    }
    static getFocusedWindow() { return created.at(-1) || null; }
  }
  const errors = [];
  const dialog = {
    showMessageBoxSync: () => 0,
    showErrorBox: (_title, msg) => errors.push(msg),
    showOpenDialog: async () => ({ canceled: true }),
    showSaveDialog: async () => ({ canceled: true }),
  };
  const app = new EventEmitter();
  app.getPath = () => userData;
  const { createFileWindows } = loadFileAssoc({ app, BrowserWindow, dialog, ipcMain, Menu: { buildFromTemplate: () => ({ popup() {} }) } });
  const windows = createFileWindows({
    getFrontendDist: () => dist,
    getMainWindow: () => main,
    openLibrary: () => {},
    getLocale: () => "zh-CN",
    getUserDataRoot: () => userData,
  });
  windows.start();
  const mainEvent = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  return { dir, userData, ipcMain, sent, created, errors, dialog, windows, mainEvent };
}

test("legacyOfficeConverter: 拒绝非法扩展名、符号链接与不存在文件，且仅做本机检测", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-lo-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(isLegacyOfficeExtension("a.doc"), true);
  assert.equal(isLegacyOfficeExtension("b.XLS"), true);
  assert.equal(isLegacyOfficeExtension("c.ppt"), true);
  assert.equal(isLegacyOfficeExtension("d.docx"), false);

  const detected = detectLocalLibreOffice();
  assert.equal(typeof detected.available, "boolean");

  const badExt = await convertLegacyOfficeLocally(path.join(dir, "a.docx"));
  assert.equal(badExt.ok, false);
  assert.equal(badExt.error, "UNSUPPORTED_LEGACY_EXT");

  const missing = await convertLegacyOfficeLocally(path.join(dir, "missing.doc"));
  assert.equal(missing.ok, false);
  assert.equal(missing.error, "NOT_FOUND");

  const realDoc = path.join(dir, "real.doc");
  const symDoc = path.join(dir, "link.doc");
  fs.writeFileSync(realDoc, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  fs.symlinkSync(realDoc, symDoc);
  const symRes = await convertLegacyOfficeLocally(symDoc);
  assert.equal(symRes.ok, false);
  assert.equal(symRes.error, "INVALID_SOURCE");
});

test("documentPreferences: 最近文档列表检测移动/删除状态且绝不暴露绝对路径", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-recent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createDocumentPreferencesStore({ getUserDataRoot: () => dir });

  store.updatePreferences({ recentFilesEnabled: true });
  const sample = path.join(dir, "notes.csv");
  fs.writeFileSync(sample, "a,b\n1,2\n", "utf8");

  store.recordRecentFile({ documentKey: "abcdef0123456789", fileName: "notes.csv", kind: "csv", filePath: sample });

  const list1 = store.listRecentFiles();
  assert.equal(list1.length, 1);
  assert.equal(list1[0].available, true);
  assert.equal(JSON.stringify(list1).includes(dir), false);
  assert.equal(store.resolveRecentFilePath("abcdef0123456789"), sample);

  // 模拟原文件被移动或删除
  fs.unlinkSync(sample);
  const list2 = store.listRecentFiles();
  assert.equal(list2[0].available, false);
  assert.equal(store.resolveRecentFilePath("abcdef0123456789"), null);

  store.removeRecentFile("abcdef0123456789");
  assert.equal(store.listRecentFiles().length, 0);

  const summary = getFileAssociationSummary({ platform: "darwin" });
  assert.equal(summary.formats.length, 7);
  assert.ok(summary.extendedFormats.some(f => f.ext === "epub"));
  assert.ok(summary.extendedFormats.every(f => f.role === "in-app-open-only"));
});

test("fileAssoc: 扩展只读预览格式、富导入透传、上下文查询与文档 AI 截断/取消", async t => {
  const { dir, ipcMain, sent, created, windows, mainEvent, errors } = setupEnv(t);

  // 旧版 .doc 在未显式开启本机 LibreOffice 开关时必须拒绝
  const legacyDoc = path.join(dir, "old.doc");
  fs.writeFileSync(legacyDoc, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  assert.equal(await windows.openFile(legacyDoc), false);
  assert.equal(errors.length, 1);

  // 打开扩展本地预览格式 .csv，确认只读不可原地保存
  const csvPath = path.join(dir, "report.csv");
  fs.writeFileSync(csvPath, "name,score\nAlice,95\n", "utf8");
  assert.equal(await windows.openFile(csvPath), true);
  const sender = created.at(-1).webContents;
  const docEvent = { sender, senderFrame: sender.mainFrame };
  const snap = ipcMain["document:read"](docEvent);
  assert.equal(snap.kind, "csv");
  assert.equal(snap.readOnly, true);
  assert.equal(ipcMain["document:save"](docEvent, "篡改"), "denied");

  // 未登录时查询 library-context 返回 login
  const noLogin = await ipcMain["document:library-context"](docEvent);
  assert.deepEqual({ ...noLogin }, { ok: false, reason: "login" });

  // 登录后查询 library-context 透传笔记本与脱敏 AI 配置
  ipcMain.emit("file:import-ready", mainEvent, 5);
  const ctxPromise = ipcMain["document:library-context"](docEvent);
  await new Promise(resolve => setImmediate(resolve));
  const ctxMsg = sent.pop();
  assert.equal(ctxMsg.channel, "file:library-context");
  ipcMain.emit("file:library-context-result", mainEvent, ctxMsg.payload.id, {
    ok: true,
    notebooks: [{ id: "nb-1", name: "阅读" }],
    ai: { configured: true, provider: "openai", model: "gpt-4o-mini" },
  });
  const ctxRes = await ctxPromise;
  assert.equal(ctxRes.ok, true);
  assert.equal(ctxRes.notebooks[0].id, "nb-1");

  // 富导入：markdownText + mode=insert + excerpt 透传且不与 attachment 误判重复
  const impPromise = ipcMain["document:import"](docEvent, null, {
    requestId: "rich-1",
    mode: "insert",
    notebookId: "nb-1",
    location: "Rows 1-2",
    excerpt: true,
    markdownText: "> Alice 95",
  });
  const impMsg = sent.pop();
  assert.equal(impMsg.channel, "file:import");
  assert.equal(impMsg.payload.mode, "insert");
  assert.equal(impMsg.payload.notebookId, "nb-1");
  assert.equal(impMsg.payload.excerpt, true);
  assert.equal(impMsg.payload.content, "> Alice 95");
  ipcMain.emit("file:import-result", mainEvent, "rich-1", true);
  assert.equal(await impPromise, "imported");

  // 文档 AI：超过 24,000 字符强制截断，且支持主动取消
  const hugeContent = "A".repeat(30_000);
  const aiPromise = ipcMain["document:ai-ask"](docEvent, {
    requestId: "ai-1",
    scope: "full",
    location: "CSV",
    prompt: "总结要点",
    content: hugeContent,
  });
  await new Promise(resolve => setImmediate(resolve));
  const aiMsg = sent.pop();
  assert.equal(aiMsg.channel, "file:doc-ai-ask");
  assert.equal(aiMsg.payload.content.length, 24_000);

  const cancelled = ipcMain["document:ai-cancel"](docEvent, "ai-1");
  assert.equal(cancelled, true);
  const cancelMsg = sent.pop();
  assert.equal(cancelMsg.channel, "file:doc-ai-cancel");
  assert.equal(cancelMsg.payload.id, "ai-1");
  assert.deepEqual({ ...(await aiPromise) }, { ok: false, reason: "cancelled" });
});
