"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

// 语言包加载期间也可能收到主窗口切换事件，挂载后补发最新一次。
let latestLanguage;
let languageListener;
ipcRenderer.on("document:language", (_event, locale) => {
  latestLanguage = locale;
  languageListener?.(locale);
});

let dropFeedbackListener;
let saveAndCloseListener;
let externalChangeListener;

ipcRenderer.on("document:changed", (_event, payload) => {
  externalChangeListener?.(payload);
});

ipcRenderer.on("document:request-save-and-close", (_event, mode) => {
  if (!saveAndCloseListener) {
    ipcRenderer.send("document:save-and-close-result", false);
    return;
  }
  Promise.resolve(saveAndCloseListener(mode))
    .then(ok => ipcRenderer.send("document:save-and-close-result", ok === true))
    .catch(() => ipcRenderer.send("document:save-and-close-result", false));
});

// 仅在 preload 内部处理可信用户拖放，通过 Electron 官方 webUtils.getPathForFile 获取路径；
// renderer 无法伪造任意路径参数调用打开接口，且阻止拖放引发 HTML 页面导航。
window.addEventListener("dragover", event => {
  if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files")) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }
}, true);

window.addEventListener("drop", event => {
  if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes("Files")) return;
  event.preventDefault();
  if (event.isTrusted !== true) return;
  const files = Array.from(event.dataTransfer.files || []);
  if (!files.length) return;
  const paths = [];
  const rejected = [];
  for (const file of files) {
    let resolved = "";
    try {
      if (webUtils && typeof webUtils.getPathForFile === "function") {
        resolved = webUtils.getPathForFile(file) || "";
      }
    } catch {
      resolved = "";
    }
    if (resolved) paths.push(resolved);
    else rejected.push(file?.name || "file");
  }
  if (!paths.length) {
    dropFeedbackListener?.({ opened: 0, rejected });
    return;
  }
  ipcRenderer.invoke("document:open-dropped", paths)
    .then(result => {
      const mergedRejected = [...rejected, ...((result && Array.isArray(result.rejected)) ? result.rejected : [])];
      dropFeedbackListener?.({ opened: Number(result?.opened) || 0, rejected: mergedRejected });
    })
    .catch(() => {
      dropFeedbackListener?.({ opened: 0, rejected: files.map(f => f?.name || "file") });
    });
}, true);

contextBridge.exposeInMainWorld("nowenDocument", {
  onLanguage(handler) {
    languageListener = handler;
    if (latestLanguage) handler(latestLanguage);
  },
  onChanged(handler) {
    externalChangeListener = handler;
  },
  onDropResult(handler) {
    dropFeedbackListener = handler;
  },
  onSaveAndCloseRequest(handler) {
    saveAndCloseListener = handler;
  },
  openDialog: () => ipcRenderer.invoke("document:open-dialog"),
  openWith: () => ipcRenderer.invoke("document:open-with"),
  read: () => ipcRenderer.invoke("document:read"),
  reload: () => ipcRenderer.invoke("document:reload"),
  readExternalText: () => ipcRenderer.invoke("document:read-external"),
  getInfo: () => ipcRenderer.invoke("document:info"),
  revealInFolder: () => ipcRenderer.invoke("document:reveal"),
  dirty: value => ipcRenderer.send("document:dirty", value === true),
  save: text => ipcRenderer.invoke("document:save", text),
  saveVersioned: (revision, content) => ipcRenderer.invoke("document:save-versioned", { revision, content }),
  copy: (data, options) => ipcRenderer.invoke("document:copy", data, options),
  openLastCopy: () => ipcRenderer.invoke("document:open-last-copy"),
  importNote: (data, options) => ipcRenderer.invoke("document:import", data, options),
  getLibraryContext: () => ipcRenderer.invoke("document:library-context"),
  listRecent: () => ipcRenderer.invoke("document:recent-list"),
  openRecent: id => ipcRenderer.invoke("document:open-recent", typeof id === "string" ? id.slice(0, 64) : ""),
  removeRecent: id => ipcRenderer.invoke("document:remove-recent", typeof id === "string" ? id.slice(0, 64) : ""),
  askAi: payload => ipcRenderer.invoke("document:ai-ask", payload),
  cancelAi: requestId => ipcRenderer.invoke("document:ai-cancel", typeof requestId === "string" ? requestId.slice(0, 128) : ""),
  saveRecovery: payload => ipcRenderer.invoke("document:recovery-save", payload),
  discardRecovery: () => ipcRenderer.invoke("document:recovery-discard"),
  saveReadingPosition: pos => ipcRenderer.invoke("document:save-reading-position", pos),
  updateTheme: theme => ipcRenderer.invoke("document:set-theme", theme),
  readRelativeImage: relPath => ipcRenderer.invoke("document:read-relative-image", relPath),
  setRemoteImagesAllowed: allowed => ipcRenderer.invoke("document:set-remote-images", allowed === true),
  fetchRemoteImage: url => ipcRenderer.invoke("document:fetch-remote-image", url),
  print: () => ipcRenderer.invoke("document:print"),
});
