import { encodeHtmlLesson, hasInlineInteraction } from "./htmlLesson";
import { decodeHtmlAttachmentBytes, stripActiveHtmlContent } from "./attachmentHtmlPreview";
import { detectFormat } from "./detectContentFormat";
import { convertHtmlToTiptapNote, pickTitle } from "./htmlAttachmentNote";

/**
 * 导入 .html/.htm 文件为 `contentFormat: "html"` 笔记的纯函数。
 *
 * HTML 笔记默认静态只读，交互源码只在独立沙箱中手动运行；编辑前要整篇转成 tiptap-json（见 convertHtmlToTiptapNote 的 wholeDocument），
 * 富文本 / Markdown 转 HTML 见 noteFormatConversion。
 */

export interface PreparedHtmlNote {
  title: string;
  /** 完整 HTML 文档，保留 `<style>` 与原始排版 DOM。 */
  content: string;
  contentText: string;
}

function documentText(doc: Document): string {
  const body = doc.body?.cloneNode(true) as HTMLElement | undefined;
  if (!body) return "";
  body.querySelectorAll("style,noscript,template").forEach((element) => element.remove());
  return (body.textContent || "").replace(/\s+/g, " ").trim();
}

/**
 * 把用户导入的 .html/.htm 文件整理为 HTML 笔记。
 *
 * 按 BOM、合法 UTF-8、meta charset、GBK 的顺序解码；标题依次取 `<title>`、`og:title`、文件名。
 * 只剥离脚本、内嵌框架、内联事件与 javascript:/vbscript: 链接，`<style>` 与排版 DOM 原样保留；
 * 原文的 DOCTYPE 也照抄，避免怪异模式页面换成标准模式后排版走样。
 */
export function prepareHtmlNoteImport(bytes: ArrayBuffer | Uint8Array, filename: string): PreparedHtmlNote {
  const { text } = decodeHtmlAttachmentBytes(bytes);
  const doc = new DOMParser().parseFromString(text, "text/html");
  const title = pickTitle(doc, filename);
  const lesson = hasInlineInteraction(doc) ? encodeHtmlLesson(text) : "";
  stripActiveHtmlContent(doc);
  const doctype = doc.doctype ? `${new XMLSerializer().serializeToString(doc.doctype)}\n` : "";
  return {
    title,
    content: `${doctype}${doc.documentElement.outerHTML}${lesson}`,
    contentText: documentText(doc),
  };
}

/**
 * HTML 笔记转为富文本时提交给 `PUT /api/notes/:id` 的请求体：按服务端当前正文整篇转换（不裁剪 article/main），
 * 以 tiptap-json 保存，并带上读到的版本号做乐观锁；版本落后时服务端返回 409，不会覆盖别处的修改。
 * 正文已不是 HTML（旧剪藏在编辑器里保存过，或别处已转换）时返回 null，避免把 JSON 当成 HTML 文本再转一遍。
 */
export function htmlNoteRichTextPayload(note: { title: string; content: string; contentFormat?: string | null; version: number }) {
  if (note.contentFormat !== "html" && detectFormat(note.content) !== "html") return null;
  const converted = convertHtmlToTiptapNote(note.content || "", { filename: note.title, wholeDocument: true });
  return {
    content: converted.content,
    contentText: converted.contentText,
    contentFormat: "tiptap-json",
    version: note.version,
    writeSource: "manual-save",
  };
}
