import { canUseAndroidFiles, localFilePath, saveAndroidFile } from "./androidFileActions";
import { extractAttachmentId } from "./noteAttachmentAccessBridge";
import { extractLegacyDownloadToken } from "./reliableExportDownloadBridge";
import { getServerUrl } from "./api.impl";

let installed = false;

const originOf = (url: string) => { try { return new URL(url, window.location.href).origin; } catch { return ""; } };

/**
 * 安卓 WebView 不处理 `<a download>`，网页里所有下载点了都没反应。
 * 在链接被点击时统一接管，交给原生保存；其他链接一律不动。
 */
function takeOver(anchor: HTMLAnchorElement, fetchContent: typeof fetch): boolean {
  const href = anchor.href;
  if (!href || !(anchor.hasAttribute("download") || (anchor.target === "_blank" && extractAttachmentId(href)))) return false;
  // 编辑器正文里的链接有自己的点击处理（预览或详情），那里再发起的下载会重新走到这里。
  if (anchor.isConnected && anchor.closest('[contenteditable="true"]')) return false;
  // 旧服务器的导出内容由 reliableExportDownloadBridge 保管，它会换成 blob: 再点一次。
  if (extractLegacyDownloadToken(href)) return false;

  const filename = anchor.download || undefined;
  if (/^(?:blob|data):/i.test(href)) {
    // 调用处很快会释放地址，必须在这次点击里就开始读取。
    const content = fetchContent(href).then((response) => response.blob());
    content.catch(() => undefined);
    void saveAndroidFile({ url: href, filename }, content);
    return true;
  }
  if (!/^https?:/i.test(href)) return false;
  const origin = originOf(href);
  if (extractAttachmentId(href) || localFilePath(href) || origin === window.location.origin || origin === originOf(getServerUrl())) {
    void saveAndroidFile({ url: href, filename });
    return true;
  }
  // 外站文件交给系统浏览器。
  window.open(href, "_blank", "noopener");
  return true;
}

export function installAndroidDownloadBridge(): void {
  if (installed || typeof window === "undefined" || !canUseAndroidFiles()) return;
  installed = true;
  const web = window as Window & { CapacitorWebFetch?: typeof fetch };
  const fetchContent = (web.CapacitorWebFetch ?? window.fetch).bind(window);

  document.addEventListener("click", (event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (!(anchor instanceof HTMLAnchorElement) || !takeOver(anchor, fetchContent)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  // 有些下载没把链接挂到页面就调用 click()，文档上收不到事件。
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.isConnected || !takeOver(this, fetchContent)) click.call(this);
  };
}
