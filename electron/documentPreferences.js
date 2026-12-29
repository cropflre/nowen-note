"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const documentAssociations = require("./documentAssociations");
const { detectLocalLibreOffice } = require("./legacyOfficeConverter");

const DEFAULT_DOCUMENT_PREFERENCES = Object.freeze({
  defaultMarkdownMode: "live", // "live" | "source" | "split"
  defaultZoom: 100,            // 50..250
  rememberReadingPosition: true,
  crashRecoveryEnabled: true,
  recoveryRetentionDays: 14,
  recentFilesEnabled: false,   // 默认谨慎关闭，绝不同步绝对路径
  legacyLibreOfficeConvertEnabled: false, // 自选本机 LibreOffice 转换 .doc/.xls/.ppt，默认关闭
  theme: "system",             // "system" | "light" | "dark"
});

const VALID_MD_MODES = new Set(["live", "source", "split"]);
const VALID_THEMES = new Set(["system", "light", "dark"]);
const MAX_READING_POSITIONS = 200;
const MAX_RECENT_FILES = 20;

function normalizePreferences(raw) {
  const out = { ...DEFAULT_DOCUMENT_PREFERENCES };
  if (!raw || typeof raw !== "object") return out;
  if (typeof raw.defaultMarkdownMode === "string" && VALID_MD_MODES.has(raw.defaultMarkdownMode)) {
    out.defaultMarkdownMode = raw.defaultMarkdownMode;
  }
  if (Number.isFinite(Number(raw.defaultZoom))) {
    const z = Math.round(Number(raw.defaultZoom));
    if (z >= 50 && z <= 250) out.defaultZoom = z;
  }
  if (typeof raw.rememberReadingPosition === "boolean") out.rememberReadingPosition = raw.rememberReadingPosition;
  if (typeof raw.crashRecoveryEnabled === "boolean") out.crashRecoveryEnabled = raw.crashRecoveryEnabled;
  if (Number.isFinite(Number(raw.recoveryRetentionDays))) {
    out.recoveryRetentionDays = Math.max(1, Math.min(90, Math.round(Number(raw.recoveryRetentionDays))));
  }
  if (typeof raw.recentFilesEnabled === "boolean") out.recentFilesEnabled = raw.recentFilesEnabled;
  if (typeof raw.legacyLibreOfficeConvertEnabled === "boolean") {
    out.legacyLibreOfficeConvertEnabled = raw.legacyLibreOfficeConvertEnabled;
  }
  if (typeof raw.theme === "string" && VALID_THEMES.has(raw.theme)) out.theme = raw.theme;
  return out;
}

function atomicWriteJsonSync(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temp, filePath);
  } finally {
    try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch { /* ignore */ }
  }
}

function readJsonSafeSync(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * 独立于账号同步的本机文档阅读偏好、阅读位置与审慎最近列表存储。
 * 存放在 userData 根目录，即使主笔记库未启动或未登录仍可独立读写。
 */
function createDocumentPreferencesStore({ getUserDataRoot }) {
  const settingsFile = () => path.join(getUserDataRoot(), "document-viewer-settings.json");
  const positionsFile = () => path.join(getUserDataRoot(), "document-reading-positions.json");
  const recentFile = () => path.join(getUserDataRoot(), "document-recent-files.json");
  // 最近文件本机映射表（仅主进程可读写，0600 权限，绝不向前端或远端暴露绝对路径）
  const recentPathMapFile = () => path.join(getUserDataRoot(), "document-recent-paths.local.json");

  function readPreferences() {
    return normalizePreferences(readJsonSafeSync(settingsFile(), null));
  }

  function updatePreferences(patch) {
    const current = readPreferences();
    const next = normalizePreferences({ ...current, ...(patch && typeof patch === "object" ? patch : {}) });
    atomicWriteJsonSync(settingsFile(), next);
    if (!next.recentFilesEnabled) {
      clearRecentFiles();
    }
    if (!next.rememberReadingPosition) {
      clearReadingPositions();
    }
    return next;
  }

  function readPosition(documentKey) {
    if (!documentKey || !readPreferences().rememberReadingPosition) return null;
    const map = readJsonSafeSync(positionsFile(), {});
    const item = map && typeof map === "object" ? map[documentKey] : null;
    if (!item || typeof item !== "object") return null;
    return {
      page: Number.isInteger(item.page) && item.page >= 0 ? item.page : 0,
      scrollTop: Number.isFinite(Number(item.scrollTop)) ? Math.max(0, Number(item.scrollTop)) : 0,
      zoom: Number.isFinite(Number(item.zoom)) ? Math.max(50, Math.min(250, Math.round(Number(item.zoom)))) : undefined,
      sheet: typeof item.sheet === "string" ? item.sheet.slice(0, 128) : undefined,
      viewMode: typeof item.viewMode === "string" && VALID_MD_MODES.has(item.viewMode) ? item.viewMode : undefined,
      updatedAt: Number(item.updatedAt) || 0,
    };
  }

  function savePosition(documentKey, position) {
    if (!documentKey || !readPreferences().rememberReadingPosition) return false;
    if (!position || typeof position !== "object") return false;
    const map = readJsonSafeSync(positionsFile(), {});
    const safeMap = map && typeof map === "object" ? { ...map } : {};
    safeMap[documentKey] = {
      page: Number.isInteger(position.page) && position.page >= 0 ? position.page : 0,
      scrollTop: Number.isFinite(Number(position.scrollTop)) ? Math.max(0, Math.round(Number(position.scrollTop))) : 0,
      ...(Number.isFinite(Number(position.zoom))
        ? { zoom: Math.max(50, Math.min(250, Math.round(Number(position.zoom)))) }
        : {}),
      ...(typeof position.sheet === "string" ? { sheet: position.sheet.slice(0, 128) } : {}),
      ...(typeof position.viewMode === "string" && VALID_MD_MODES.has(position.viewMode) ? { viewMode: position.viewMode } : {}),
      updatedAt: Date.now(),
    };
    const entries = Object.entries(safeMap).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
    const trimmed = Object.fromEntries(entries.slice(0, MAX_READING_POSITIONS));
    atomicWriteJsonSync(positionsFile(), trimmed);
    return true;
  }

  function clearReadingPositions() {
    try {
      const f = positionsFile();
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch { /* ignore */ }
    return true;
  }

  function recordRecentFile({ documentKey, fileName, kind, filePath }) {
    if (!readPreferences().recentFilesEnabled) return false;
    if (!documentKey || !fileName) return false;
    const id = String(documentKey).slice(0, 16);
    const list = Array.isArray(readJsonSafeSync(recentFile(), [])) ? readJsonSafeSync(recentFile(), []) : [];
    const filtered = list.filter(item => item && item.documentKey !== id);
    filtered.unshift({
      documentKey: id,
      fileName: path.basename(String(fileName)).slice(0, 256),
      kind: String(kind || "md").slice(0, 16),
      openedAt: Date.now(),
    });
    const nextList = filtered.slice(0, MAX_RECENT_FILES);
    // document-recent-files.json 绝不包含绝对路径
    atomicWriteJsonSync(recentFile(), nextList);

    if (typeof filePath === "string" && path.isAbsolute(filePath)) {
      const pMap = readJsonSafeSync(recentPathMapFile(), {});
      const nextMap = {};
      const validIds = new Set(nextList.map(i => i.documentKey));
      for (const [k, v] of Object.entries(pMap && typeof pMap === "object" ? pMap : {})) {
        if (validIds.has(k) && typeof v === "string") nextMap[k] = v;
      }
      nextMap[id] = filePath;
      atomicWriteJsonSync(recentPathMapFile(), nextMap);
    }
    return true;
  }

  function listRecentFiles() {
    if (!readPreferences().recentFilesEnabled) return [];
    const list = readJsonSafeSync(recentFile(), []);
    if (!Array.isArray(list)) return [];
    const pMap = readJsonSafeSync(recentPathMapFile(), {});
    return list.map(item => {
      const localPath = pMap && typeof pMap === "object" ? pMap[item.documentKey] : null;
      let available = true;
      if (typeof localPath === "string" && localPath) {
        try {
          const stat = fs.lstatSync(localPath);
          available = !stat.isSymbolicLink() && stat.isFile();
        } catch {
          available = false;
        }
      }
      // 返回给前端时绝不附带绝对路径，仅告知原文件是否仍存在（移动/改名/删除后标 available=false）。
      return {
        documentKey: item.documentKey,
        fileName: item.fileName,
        kind: item.kind,
        openedAt: item.openedAt,
        available,
      };
    });
  }

  function resolveRecentFilePath(documentKey) {
    if (!documentKey || !readPreferences().recentFilesEnabled) return null;
    const pMap = readJsonSafeSync(recentPathMapFile(), {});
    const target = pMap && typeof pMap === "object" ? pMap[String(documentKey)] : null;
    if (typeof target !== "string" || !path.isAbsolute(target)) return null;
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) return null;
      return target;
    } catch {
      return null;
    }
  }

  function removeRecentFile(documentKey) {
    const id = String(documentKey || "");
    if (!id) return false;
    const list = readJsonSafeSync(recentFile(), []);
    if (Array.isArray(list)) {
      atomicWriteJsonSync(recentFile(), list.filter(item => item && item.documentKey !== id));
    }
    const pMap = readJsonSafeSync(recentPathMapFile(), {});
    if (pMap && typeof pMap === "object" && id in pMap) {
      delete pMap[id];
      atomicWriteJsonSync(recentPathMapFile(), pMap);
    }
    return true;
  }

  function clearRecentFiles() {
    for (const f of [recentFile(), recentPathMapFile()]) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ }
    }
    return true;
  }

  function countReadingPositions() {
    const map = readJsonSafeSync(positionsFile(), {});
    return map && typeof map === "object" ? Object.keys(map).length : 0;
  }

  return {
    readPreferences,
    updatePreferences,
    readPosition,
    savePosition,
    clearReadingPositions,
    countReadingPositions,
    recordRecentFile,
    listRecentFiles,
    resolveRecentFilePath,
    removeRecentFile,
    clearRecentFiles,
  };
}

function getFileAssociationSummary({ platform = process.platform, isPortable = false, isWindowsStore = false } = {}) {
  const textFormats = [
    { ext: "md", kind: "text", role: "editor", editMode: "in-place", maxMb: 10 },
    { ext: "markdown", kind: "text", role: "editor", editMode: "in-place", maxMb: 10 },
    { ext: "txt", kind: "text", role: "editor", editMode: "in-place", maxMb: 10 },
  ];
  const binaryFormats = documentAssociations.map(item => ({
    ext: item.ext,
    kind: item.ext === "pdf" ? "pdf" : "office",
    role: "open-with-candidate",
    editMode: item.ext === "pdf" ? "read-only" : "copy-only",
    maxMb: item.ext === "xlsx" ? 20 : item.ext === "pdf" ? 100 : 50,
    mimeType: item.mimeType,
  }));
  const extendedFormats = [
    { ext: "csv", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
    { ext: "tsv", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
    { ext: "json", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
    { ext: "yaml", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
    { ext: "log", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
    { ext: "html", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
    { ext: "rtf", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
    { ext: "epub", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 50 },
  ];

  const libreOffice = detectLocalLibreOffice(platform);

  return {
    platform,
    isPortable: Boolean(isPortable),
    isWindowsStore: Boolean(isWindowsStore),
    defaultHandlerStatus: "check-in-system-settings",
    canOpenSystemDefaultApps: platform === "win32" && !isPortable,
    libreOfficeAvailable: libreOffice.available,
    formats: [...textFormats, ...binaryFormats],
    extendedFormats,
  };
}

module.exports = {
  DEFAULT_DOCUMENT_PREFERENCES,
  normalizePreferences,
  createDocumentPreferencesStore,
  getFileAssociationSummary,
};
