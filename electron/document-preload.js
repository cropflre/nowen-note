"use strict";

const { contextBridge, ipcRenderer } = require("electron");

// 语言包加载期间也可能收到主窗口切换事件，挂载后补发最新一次。
let latestLanguage;
let languageListener;
ipcRenderer.on("document:language", (_event, locale) => {
  latestLanguage = locale;
  languageListener?.(locale);
});

contextBridge.exposeInMainWorld("nowenDocument", {
  onLanguage(handler) {
    languageListener = handler;
    if (latestLanguage) handler(latestLanguage);
  },
  read: () => ipcRenderer.invoke("document:read"),
  dirty: value => ipcRenderer.send("document:dirty", value === true),
  save: text => ipcRenderer.invoke("document:save", text),
  copy: text => ipcRenderer.invoke("document:copy", text),
  importNote: text => ipcRenderer.invoke("document:import", text),
  onChanged: handler => ipcRenderer.on("document:changed", (_event, changed) => handler(changed)),
});
