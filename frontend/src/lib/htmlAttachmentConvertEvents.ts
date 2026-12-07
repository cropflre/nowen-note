/**
 * 打开「HTML 附件转为可编辑笔记」向导的事件。
 *
 * 附件抽屉、编辑器菜单与知识树菜单只派发事件，由常驻的 HtmlAttachmentConvertHost 懒加载向导；
 * 本模块不依赖转换实现，避免把 HTML 解析代码打进编辑器主包。
 */
export const HTML_ATTACHMENT_CONVERT_EVENT = "nowen:html-attachment-convert-request";

export interface HtmlAttachmentConvertRequestDetail {
  noteId: string;
  /** 从附件抽屉进入时只预选这一个附件。 */
  attachmentId?: string;
  filename?: string;
}

export function requestHtmlAttachmentConvert(detail: HtmlAttachmentConvertRequestDetail): void {
  window.dispatchEvent(new CustomEvent<HtmlAttachmentConvertRequestDetail>(HTML_ATTACHMENT_CONVERT_EVENT, { detail }));
}

/** 只做廉价字符串判断，供菜单显隐使用；精确结果以 findHtmlAttachmentLinks 为准。 */
export function mightContainHtmlAttachmentLinks(content: string | null | undefined): boolean {
  if (!content || !content.includes("/api/attachments/")) return false;
  return /\.html?\b/i.test(content);
}
