import { canUseAndroidFiles, localFilePath, saveAndroidFile } from "./androidFileActions";
import { dataUrlToBlob } from "./dataUrl";
import { extractAttachmentId } from "./noteAttachmentAccessBridge";
import { extractLegacyDownloadToken } from "./reliableExportDownloadBridge";
import { getServerUrl } from "./api.impl";

let installed = false;
/** 页面的安全策略不允许 fetch(blob:)，所以记住每个地址对应的内容，释放地址时一起丢掉。 */
const generated = new Map<string, Blob>();

const originOf = (url: string) => { try { return new URL(url, window.location.href).origin; } catch { return ""; } };

async function generatedContent(href: string): Promise<Blob> {
  const blob = generated.get(href);
  if (blob) return blob;
  if (/^blob:/i.test(href)) throw new Error("BLOB_URL_REVOKED");
  return dataUrlToBlob(href);
}

/**
 * 安卓 WebView 不处理 `<a download>`，网页里所有下载点了都没反应。
 * 在链接被点击时统一接管，交给原生保存；其他链接一律不动。
 */
function takeOver(anchor: HTMLAnchorElement): boolean {
  const href = anchor.href;
  if (!href || !(anchor.hasAttribute("download") || (anchor.target === "_blank" && extractAttachmentId(href)))) return false;
  // 编辑器正文里的链接有自己的点击处理（预览或详情），那里再发起的下载会重新走到这里。
  if (anchor.isConnected && anchor.closest('[contenteditable="true"]')) return false;
  // 旧服务器的导出内容由 reliableExportDownloadBridge 保管，它会换成 blob: 再点一次。
  if (extractLegacyDownloadToken(href)) return false;

  const filename = anchor.download || undefined;
  if (/^(?:blob|data):/i.test(href)) {
    // 调用处很快会释放地址，必须在这次点击里就取到内容。
    const content = generatedContent(href);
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

  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  URL.createObjectURL = (source: Blob | MediaSource) => {
    const url = create.call(URL, source);
    if (source instanceof Blob) generated.set(url, source);
    return url;
  };
  URL.revokeObjectURL = (url: string) => { generated.delete(url); revoke.call(URL, url); };

  document.addEventListener("click", (event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (!(anchor instanceof HTMLAnchorElement) || !takeOver(anchor)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  // 有些下载没把链接挂到页面就调用 click()，file-saver 则直接派发点击事件，文档上都收不到。
  const { click, dispatchEvent } = HTMLAnchorElement.prototype;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.isConnected || !takeOver(this)) click.call(this);
  };
  HTMLAnchorElement.prototype.dispatchEvent = function (this: HTMLAnchorElement, event: Event) {
    if (event.type === "click" && !this.isConnected && takeOver(this)) return false;
    return dispatchEvent.call(this, event);
  };
}
