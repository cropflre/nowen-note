"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nowenDocument", {
  read: () => ipcRenderer.invoke("document:read"),
  dirty: value => ipcRenderer.send("document:dirty", value === true),
  save: text => ipcRenderer.invoke("document:save", text),
  copy: text => ipcRenderer.invoke("document:copy", text),
  importNote: text => ipcRenderer.invoke("document:import", text),
  onChanged: handler => ipcRenderer.on("document:changed", (_event, changed) => handler(changed)),
});
