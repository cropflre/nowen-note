const { isTrustedMainWebContents } = require("./security");

const CLIPBOARD_PERMISSIONS = new Set([
  "clipboard-read",
  "clipboard-sanitized-write",
  "clipboard-write",
]);

function normalizeUrl(value) {
  try {
    return new URL(String(value || ""));
  } catch {
    return null;
  }
}

function isSameTrustedMainDocument(webContents, requestingOrigin, details = {}) {
  if (!isTrustedMainWebContents(webContents)) return false;
  // 禁止任何子 iframe（例如 HTML 附件沙箱预览、插件 iframe、第三方嵌入）访问系统剪贴板。
  if (details && details.isMainFrame === false) return false;

  const top = normalizeUrl(webContents.getURL?.());
  if (!top) return false;

  const rawSource = String(
    details?.requestingUrl || details?.securityOrigin || requestingOrigin || "",
  ).trim();

  if (top.protocol === "file:") {
    // Electron 在 file:// 主页面回调中，requestingOrigin 可能是 ""、"null" 或泛型 "file://"。
    if (!rawSource || rawSource === "null" || rawSource === "file://" || rawSource === "file:///") {
      return true;
    }
    const requester = normalizeUrl(rawSource);
    if (!requester || requester.protocol !== "file:") return false;
    return !requester.pathname || requester.pathname === "/" || requester.pathname === top.pathname;
  }

  if (top.protocol === "http:" || top.protocol === "https:") {
    if (!rawSource) return details?.isMainFrame === true;
    const requester = normalizeUrl(rawSource);
    return Boolean(requester && requester.origin === top.origin);
  }

  return false;
}

function allowClipboardPermissionRequest(webContents, permission, details = {}) {
  if (!CLIPBOARD_PERMISSIONS.has(permission)) return false;
  return isSameTrustedMainDocument(webContents, "", details);
}

function allowClipboardPermissionCheck(webContents, permission, requestingOrigin, details = {}) {
  if (!CLIPBOARD_PERMISSIONS.has(permission)) return false;
  return isSameTrustedMainDocument(webContents, requestingOrigin, details);
}

module.exports = {
  CLIPBOARD_PERMISSIONS,
  allowClipboardPermissionRequest,
  allowClipboardPermissionCheck,
};
