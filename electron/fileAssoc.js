"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomUUID } = require("node:crypto");
const { app, BrowserWindow, dialog, ipcMain, Menu } = require("electron");
const { nativeLabels } = require("./native-labels");
const { registerTextContextMenu } = require("./text-context-menu");
const { bringWindowToFront } = require("./clipper-launch");
const { isDocument, openDocument, MAX_BYTES } = require("./externalDocument");

// 文件路径只来自系统打开事件。每个窗口使用独立 preload，且仅能操作自己的文件。
function createFileWindows({ getFrontendDist, getMainWindow, openLibrary, getLocale }) {
  const windows = new Map();
  const pending = [];
  const imports = new Map();
  let ready = false;
  const labels = () => nativeLabels(getLocale());
  const entry = () => path.join(getFrontendDist(), "document.html");

  function sessionFor(event) {
    const session = windows.get(event.sender);
    if (!session || event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame?.url !== pathToFileURL(entry()).href) return null;
    return session;
  }

  function confirmClose(session) {
    if (!session.dirty) return true;
    const copy = labels();
    return dialog.showMessageBoxSync(session.win, {
      type: "warning", message: copy.fileUnsaved,
      detail: path.basename(session.doc.file),
      buttons: [copy.keepEditing, copy.discardChanges],
      defaultId: 0, cancelId: 0, noLink: true,
    }) === 1;
  }

  function open(input) {
    if (!isDocument(input)) return false;
    if (!ready) {
      pending.push(input);
      return true;
    }
    try {
      const file = path.resolve(input);
      const existing = [...windows.values()].find(s => s.input === file || s.doc.file === file);
      if (existing) {
        bringWindowToFront(existing.win, app);
        existing.check();
        return true;
      }
      const doc = openDocument(file);
      const same = [...windows.values()].find(s => s.doc.file === doc.file);
      if (same) {
        bringWindowToFront(same.win, app);
        return true;
      }
      const win = new BrowserWindow({
        width: 900, height: 750, minWidth: 520, minHeight: 320, show: false,
        title: path.basename(file), autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, "document-preload.js"),
          partition: "nowen-external-documents", sandbox: true, contextIsolation: true,
          nodeIntegration: false, spellcheck: false,
        },
      });
      registerTextContextMenu(win, Menu, { getLocale });
      const wc = win.webContents;
      const check = () => {
        if (!wc.isDestroyed()) wc.send("document:changed", doc.changed());
      };
      const session = { win, doc, check, input: file, dirty: false };
      windows.set(wc, session);
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      wc.on("will-navigate", event => event.preventDefault());
      wc.on("will-attach-webview", event => event.preventDefault());
      wc.on("before-input-event", (event, input) => {
        if (input.key === "F5" || ((input.meta || input.control) && input.key.toLowerCase() === "r")) event.preventDefault();
      });
      win.on("close", event => {
        if (!confirmClose(session)) event.preventDefault();
      });
      win.on("focus", check);
      fs.watchFile(doc.file, { interval: 1500, persistent: false }, check);
      win.once("closed", () => {
        fs.unwatchFile(doc.file, check);
        windows.delete(wc);
      });
      win.once("ready-to-show", () => bringWindowToFront(win, app));
      win.loadFile(entry()).catch(() => {
        showError();
        if (!win.isDestroyed()) win.destroy();
      });
      return true;
    } catch {
      showError();
      return false;
    }
  }

  function showError() {
    dialog.showErrorBox("Nowen Note", labels().fileOpenFailed);
  }

  ipcMain.handle("document:read", event => {
    const session = sessionFor(event);
    if (!session) return null;
    return { ...session.doc.snapshot(), locale: getLocale() };
  });
  ipcMain.on("document:dirty", (event, dirty) => {
    const session = sessionFor(event);
    if (session) session.dirty = dirty === true;
  });
  ipcMain.handle("document:save", (event, content) => {
    const session = sessionFor(event);
    return session ? session.doc.save(content) : "denied";
  });
  ipcMain.handle("document:copy", async (event, content) => {
    const session = sessionFor(event);
    if (!session || typeof content !== "string" || Buffer.byteLength(content) > MAX_BYTES) return false;
    const { dir, name, ext } = path.parse(session.doc.file);
    const result = await dialog.showSaveDialog(session.win, {
      title: labels().saveCopy,
      defaultPath: path.join(dir, name + " " + labels().copySuffix + ext),
      filters: [{ name: "UTF-8", extensions: [ext.slice(1)] }],
    });
    if (result.canceled || !result.filePath || !isDocument(result.filePath)) return null;
    try {
      fs.writeFileSync(result.filePath, content, { flag: "wx", mode: 0o600, flush: true });
      return true;
    } catch { return false; }
  });

  // 只在点击导入时启动笔记库。首次启动等登录后的 AppLayout 挂载，超时不排队重放。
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
  ipcMain.handle("document:import", async (event, content) => {
    const session = sessionFor(event);
    if (!session || typeof content !== "string" || content.length > MAX_BYTES) return "failed";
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
        ipcMain.on("file:import-ready", onReady);
      });
      openLibrary();
      if (!await mounted) return "login";
    } else openLibrary();
    const wc = getMainWindow()?.webContents;
    if (!wc || !windows.has(event.sender) || !librarySession || libraryFrame !== wc.mainFrame ||
        !fromLibrary({ sender: wc, senderFrame: wc.mainFrame })) return "login";
    return new Promise(resolve => {
      const id = randomUUID();
      const timer = setTimeout(() => finish("unknown"), 60000);
      function finish(result) {
        imports.delete(id);
        clearTimeout(timer);
        resolve(result);
      }
      imports.set(id, finish);
      wc.send("file:import", { id, session: librarySession, name: path.basename(session.doc.file), content });
    });
  });

  app.on("open-file", (event, file) => {
    event.preventDefault();
    open(file);
  });

  return {
    start() {
      ready = true;
      const files = [...pending, ...process.argv.filter(isDocument)];
      pending.length = 0;
      for (const file of files) open(file);
      return windows.size > 0;
    },
    handleArgv(argv, cwd = process.cwd()) {
      let opened = false;
      for (const arg of argv.filter(isDocument)) {
        if (open(path.resolve(cwd, arg))) opened = true;
      }
      return opened;
    },
    updateLanguage() {
      for (const wc of windows.keys()) {
        if (!wc.isDestroyed()) wc.send("document:language", getLocale());
      }
    },
    isFocused() {
      return windows.has(BrowserWindow.getFocusedWindow()?.webContents);
    },
    closeAll() {
      for (const session of windows.values()) {
        if (!confirmClose(session)) return false;
      }
      for (const { win } of [...windows.values()]) win.destroy();
      return true;
    },
  };
}

module.exports = { createFileWindows };
