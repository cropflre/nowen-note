/**
 * Electron 安全工具函数
 * ---------------------------------------------------------------------------
 * SEC-ELECTRON-01-B: 统一 IPC 来源校验和外部 URL 安全检查。
 *
 * 独立模块，避免 main.js ↔ credentials.js 循环依赖。
 */

// 主窗口 webContents.id，由 main.js 在创建窗口后设置
let trustedMainWindowId = null;

function isTrustedMainWindowUrl(rawUrl) {
  try {
    const url = String(rawUrl || "");
    if (url.startsWith("file://")) return true;
    if (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * 验证外部 URL 协议是否允许通过 shell.openExternal 打开。
 * 只允许 http/https/mailto，禁止 file/javascript/data/vbscript 等危险协议。
 */
function isAllowedExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * 只允许绿联远程访问的 HTTPS 主机进入桌面端内置登录窗口。
 * 不接受 http、相似域名或携带伪造后缀的地址。
 */
function isAllowedUgreenRemoteUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:" && (
      hostname === "ug.link"
      || hostname.endsWith(".ug.link")
      || hostname.endsWith(".ugdocker.link")
    );
  } catch {
    return false;
  }
}

/**
 * 判断 event.senderFrame 是否来自主窗口的可信 renderer。
 * 允许：file:// 本地 frontend/dist、开发环境 localhost
 */
function isTrustedMainWindowSender(event) {
  try {
    const frame = event.senderFrame;
    if (!frame) return false;
    return isTrustedMainWindowUrl(frame.url || "");
  } catch {
    return false;
  }
}

/**
 * 判断一个 WebContents 是否就是已登记的 Nowen 主窗口。
 * 与 senderFrame URL 校验不同，这个函数同时绑定 webContents.id，供摄像头等
 * 浏览器权限边界使用，避免 setupWindow / UGREEN 内置窗口 / 外部 renderer 复用权限。
 */
function isTrustedMainWebContents(webContents) {
  try {
    if (!webContents || trustedMainWindowId === null) return false;
    if (webContents.id !== trustedMainWindowId) return false;
    return isTrustedMainWindowUrl(webContents.getURL?.() || "");
  } catch {
    return false;
  }
}

/**
 * 判断 event.senderFrame 是否来自 setupWindow 的 data: 页面。
 */
function isTrustedSetupWindowSender(event) {
  try {
    const frame = event.senderFrame;
    if (!frame) return false;
    const url = frame.url || "";
    return url.startsWith("data:");
  } catch {
    return false;
  }
}

/**
 * 设置可信主窗口的 webContents.id（由 main.js 创建窗口后调用）。
 */
function setTrustedMainWindowId(id) {
  trustedMainWindowId = id;
}

/**
 * 统一 IPC 来源校验：只允许主窗口调用。
 * 检查 URL 来源 + webContents.id 双重绑定。
 * 返回 null 表示校验通过，返回错误对象表示拒绝。
 */
function assertMainWindowSender(event) {
  // SEC-ELECTRON-01-B-RV1: URL 来源校验
  if (!isTrustedMainWindowSender(event)) {
    console.warn("[security] blocked IPC from untrusted sender");
    return { ok: false, error: "UNTRUSTED_SENDER" };
  }
  // SEC-ELECTRON-01-B-RV1: webContents.id 绑定校验
  if (trustedMainWindowId !== null && event.sender.id !== trustedMainWindowId) {
    console.warn("[security] blocked IPC from wrong webContents");
    return { ok: false, error: "UNTRUSTED_SENDER" };
  }
  return null;
}

/**
 * 判断主窗口导航是否允许。
 *
 * 安全策略：
 *   - 只允许同源 http/https 导航和 hash 路由变化
 *   - 拒绝 data: / javascript: / vbscript: / chrome: / devtools: / mailto: / about: 等
 *   - file:// 不泛允许，避免任意本地文件进入主窗口
 *   - origin 为 "null" 的 URL 不因 origin 相同被误放行
 */
function isAllowedMainWindowNavigation(targetUrl, currentUrl) {
  try {
    const target = new URL(targetUrl);
    const current = new URL(currentUrl);

    // http/https 协议：只允许同源导航
    if (target.protocol === "http:" || target.protocol === "https:") {
      return target.origin === current.origin;
    }

    // file:// 协议：只允许当前前端入口文件自身重载（query/hash 可变化），
    // 不泛允许任意本地文件进入主窗口。
    if (target.protocol === "file:") {
      return current.protocol === "file:" && target.pathname === current.pathname;
    }

    // hash 路由变化：允许（同源页面内的 hash 变化）
    // 注意：URL 解析后 hash 变化不会改变 origin，上面的 http/https 同源判断已覆盖

    // 以下协议一律拒绝，不允许加载进主窗口
    // data: / javascript: / vbscript: / chrome: / devtools: / mailto: / about:
    return false;
  } catch {
    // URL 解析失败拒绝
    return false;
  }
}

// One-use V3 plugin UI document: <server>/api/plugin-ui-v3/<64 hex ticket>.
const PLUGIN_UI_DOCUMENT_PATH = /\/api\/plugin-ui-v3\/[a-f0-9]{64}$/;

function isPluginUiDocumentUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || ""));
    return (url.protocol === "http:" || url.protocol === "https:") && PLUGIN_UI_DOCUMENT_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * 插件界面 iframe 只能停留在宿主给它的一次性文档上。
 * 桌面端页面来自 file://，meta CSP 的 frame-src 放行任意 http/https，
 * 插件脚本若让自己的 frame 跳走，就能把数据带到别的站点。只有宿主页面可以替换这个 frame。
 */
function shouldBlockPluginFrameNavigation({ isMainFrame, frameUrl, initiatorIsHost }) {
  return !isMainFrame && isPluginUiDocumentUrl(frameUrl) && !initiatorIsHost;
}

function attachPluginFrameGuard(webContents, onBlocked = () => {}) {
  webContents.on("will-frame-navigate", (details) => {
    const host = webContents.mainFrame;
    const initiatorIsHost = Boolean(details.initiator && host && details.initiator.frameTreeNodeId === host.frameTreeNodeId);
    if (!shouldBlockPluginFrameNavigation({ isMainFrame: details.isMainFrame, frameUrl: details.frame?.url, initiatorIsHost })) return;
    details.preventDefault();
    onBlocked();
  });
}

// Only allow the official browser authorization endpoints of supported CLIs.
function isCliLoginUrl(value) {
  if (typeof value !== "string" || value.length > 8192) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return false;
    return (url.origin === "https://www.workbuddy.cn" && url.pathname === "/login")
      || (url.origin === "https://chat.qwen.ai" && url.pathname === "/authorize");
  } catch { return false; }
}

module.exports = {
  isCliLoginUrl,
  attachPluginFrameGuard,
  shouldBlockPluginFrameNavigation,
  isAllowedExternalUrl,
  isAllowedUgreenRemoteUrl,
  isAllowedMainWindowNavigation,
  isTrustedMainWindowSender,
  isTrustedMainWebContents,
  isTrustedSetupWindowSender,
  assertMainWindowSender,
  setTrustedMainWindowId,
};
