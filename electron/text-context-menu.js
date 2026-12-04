"use strict";

function hasSelection(params) {
  return typeof params?.selectionText === "string" && params.selectionText.length > 0;
}

function resolveContextMenuLabels(locale) {
  const normalized = String(locale || "").toLowerCase();
  const isEnglish = normalized.startsWith("en");
  if (isEnglish) {
    return {
      undo: "Undo",
      redo: "Redo",
      cut: "Cut",
      copy: "Copy",
      paste: "Paste",
      selectAll: "Select All",
    };
  }
  return {
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "复制",
    paste: "粘贴",
    selectAll: "全选",
  };
}

/**
 * 构建桌面端文本编辑菜单。所有编辑动作都使用 Electron role，确保粘贴继续进入
 * Chromium 原生 paste 事件链，不绕过编辑器的附件处理、清洗、选区和撤销历史。
 * 同时提供本地化中文/英文 label，修复 Windows 端 Electron 默认显示英文的问题（Issue #953）。
 */
function buildTextContextMenuTemplate(params = {}, options = {}) {
  const isEditable = params.isEditable === true;
  const selectionAvailable = hasSelection(params);
  const isMediaTarget = params.mediaType && params.mediaType !== "none";
  if (isMediaTarget || (!isEditable && !selectionAvailable)) return null;

  const labels = resolveContextMenuLabels(options.locale);
  const editFlags = params.editFlags || {};
  const copyItem = {
    role: "copy",
    label: labels.copy,
    enabled: selectionAvailable && editFlags.canCopy === true,
  };
  const selectAllItem = {
    role: "selectAll",
    label: labels.selectAll,
    enabled: editFlags.canSelectAll === true,
  };

  if (!isEditable) {
    return [copyItem, { type: "separator" }, selectAllItem];
  }

  return [
    { role: "undo", label: labels.undo, enabled: editFlags.canUndo === true },
    { role: "redo", label: labels.redo, enabled: editFlags.canRedo === true },
    { type: "separator" },
    {
      role: "cut",
      label: labels.cut,
      enabled: selectionAvailable && editFlags.canCut === true,
    },
    copyItem,
    { role: "paste", label: labels.paste, enabled: editFlags.canPaste === true },
    { type: "separator" },
    selectAllItem,
  ];
}

function registerTextContextMenu(browserWindow, Menu, options = {}) {
  if (!browserWindow?.webContents || typeof Menu?.buildFromTemplate !== "function") return;

  browserWindow.webContents.on("context-menu", (event, params) => {
    const locale = typeof options.getLocale === "function" ? options.getLocale() : options.locale;
    const template = buildTextContextMenuTemplate(params, { locale });
    if (!template) return;

    event.preventDefault();
    Menu.buildFromTemplate(template).popup({ window: browserWindow });
  });
}

module.exports = {
  buildTextContextMenuTemplate,
  registerTextContextMenu,
  resolveContextMenuLabels,
};
