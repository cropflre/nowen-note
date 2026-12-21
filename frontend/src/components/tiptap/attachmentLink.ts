/**
 * 把附件信息渲染成一段「可粘附进 Tiptap 内容」的 HTML 链接。
 *
 * 形态：
 *   <a href="/api/attachments/<id>" download="<filename>"
 *      data-attachment="1" data-size="<bytes>"
 *      target="_blank" rel="noopener noreferrer">📎 filename (大小)</a>
 *
 * 设计点：
 *   - 用相对 URL：与图片一致，避免把 lite 模式下的远端 host 写进 notes.content；
 *     渲染端 / 分享页可以由 resolveAttachmentUrl 自动补 origin。
 *   - download 属性 + 后端 Content-Disposition 双保险，浏览器点击触发下载。
 *   - data-attachment="1" 给将来"换成自定义节点视图"留个抓手（识别一段链接是否
 *     源自附件上传），不影响导出/分享/SSR。
 *   - filename 通过 escapeHtml 双重转义；data-size 是纯数字。
 */
export function buildAttachmentLinkHtml(filename: string, url: string, size: number): string {
  const safeName = escapeHtml(filename || "attachment");
  const safeUrl = escapeHtml(url);
  const sizeLabel = formatBytes(size);
  // 加 \u00a0(NBSP) + 一个普通空格，避免后续 typing 紧贴链接末尾导致光标卡在 mark 边界
  return `<a href="${safeUrl}" download="${safeName}" data-attachment="1" data-size="${size}" target="_blank" rel="noopener noreferrer">📎 ${safeName} (${sizeLabel})</a>&nbsp;`;
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(gb < 10 ? 2 : 1)} GB`;
}
