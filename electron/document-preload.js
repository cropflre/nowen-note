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
  openWith: () => ipcRenderer.invoke("document:open-with"),
  read: () => ipcRenderer.invoke("document:read"),
  dirty: value => ipcRenderer.send("document:dirty", value === true),
  save: text => ipcRenderer.invoke("document:save", text),
  copy: data => ipcRenderer.invoke("document:copy", data),
  importNote: data => ipcRenderer.invoke("document:import", data),
  onChanged: handler => ipcRenderer.on("document:changed", (_event, changed) => handler(changed)),
});
