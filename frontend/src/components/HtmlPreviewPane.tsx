/**
 * HtmlPreviewPane — 只读 HTML 预览面板
 *
 * 两种渲染策略：
 *   1. **完整 HTML 文档**（以 `<!DOCTYPE` 或 `<html` 开头）：
 *      使用 `<iframe srcdoc>` 渲染，完全隔离样式，1:1 还原原始页面。
 *      这通常是 nowen-clipper 的「完全克隆」模式产出的内容。
 *      带 `<style>` 或 html/head/body 结构的内容（即使没有 DOCTYPE）同样走 iframe，
 *      避免样式泄漏到应用页面。
 *
 *   2. **HTML 片段**（普通 clipper 剪藏）：
 *      使用 DOMPurify + `dangerouslySetInnerHTML` 渲染，
 *      配合 Tailwind prose 样式。
 *
 * 安全：
 *   - iframe 模式使用 sandbox 属性限制脚本执行
 *   - 片段模式通过 DOMPurify 清洗 XSS
 */

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
} from "react";
import DOMPurify from "dompurify";
import { useTranslation } from "react-i18next";
import { Eye } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { NoteEditorHandle, NoteEditorProps } from "@/components/editors/types";
import { getBaseUrl, resolveAttachmentUrl } from "@/lib/api";
import { getAccessToken } from "@/lib/authSession";
import { getAttachmentAccessSnapshot, subscribeAttachmentAccess } from "@/lib/noteAttachmentAccessBridge";
import { hasPersistentNoteAttachmentReference, primeNoteAttachmentAccess } from "@/lib/noteAttachmentAccessPriming";
import { resolveHtmlPreviewAssetUrls } from "@/lib/htmlPreviewAssets";
import { detectFormat } from "@/lib/detectContentFormat";
import {
  scrollToHtmlPreviewHeading,
  syncHtmlPreviewOutline,
} from "@/lib/htmlPreviewOutline";
import "./HtmlPreviewPane.css";

/**
 * DOMPurify 配置：保留常见剪藏标签 & 属性（图片、链接、样式），
 * 但移除 <script>、<iframe>、onXxx 事件属性等。
 */
const PURIFY_CONFIG: DOMPurify.Config = {
  ALLOWED_TAGS: [
    // 文本 & 格式
    "h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "hr",
    "strong", "b", "em", "i", "u", "s", "del", "ins", "mark",
    "sub", "sup", "small", "abbr", "time", "code", "kbd", "samp", "var",
    // 块级结构
    "div", "span", "section", "article", "aside", "header", "footer",
    "nav", "main", "figure", "figcaption", "details", "summary",
    "blockquote", "pre", "address",
    // 列表
    "ul", "ol", "li", "dl", "dt", "dd",
    // 表格（公众号文章 / 剪藏常含 colspan/rowspan 表格，ALLOWED_ATTR 已放行对应属性）
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col",
    // 媒体
    "img", "picture", "source", "video", "audio",
    // 链接
    "a",
    // 样式（完全克隆模式需要）
    "style",
  ],
  ALLOWED_ATTR: [
    "href", "src", "alt", "title", "width", "height",
    "class", "id", "style", "target", "rel",
    "colspan", "rowspan", "scope", "headers", "span", "align", "valign",
    "controls", "autoplay", "loop", "muted", "poster", "preload",
    "datetime", "open", "loading", "decoding",
    "data-*",
  ],
  ALLOW_DATA_ATTR: true,
};

/** 清洗 HTML：移除 XSS 向量，保留排版 */
function sanitize(html: string): string {
  return DOMPurify.sanitize(html, PURIFY_CONFIG as Record<string, unknown>);
}

/** 检测是否为完整 HTML 文档（包含 DOCTYPE 或 <html> 标签）
 *  兼容旧数据：早期 fullpage 模式可能在文档前面拼了 HTML 注释（<!-- clipper-xxx -->），
 *  需要先跳过这些注释再检测。
 */
export function isFullHtmlDocument(content: string): boolean {
  // 跳过开头的 HTML 注释
  const stripped = content.trimStart().replace(/^(\s*<!--[\s\S]*?-->\s*)+/, "");
  const lower = stripped.slice(0, 30).toLowerCase();
  return lower.startsWith("<!doctype") || lower.startsWith("<html");
}

/** 带 `<style>` 或 html/head/body 页面结构的 HTML 必须放进沙箱 iframe，样式不能漏到应用页面。 */
export function needsIsolatedHtmlFrame(content: string): boolean {
  return isFullHtmlDocument(content) || /<(?:html|head|body|style)[\s>/]/i.test(content);
}

/**
 * 打开笔记时是否默认只读预览：`contentFormat: "html"` 的笔记一律预览（编辑前须整篇转为富文本）；
 * 历史剪藏按富文本格式存下的整页网页同样预览；纯文本笔记里的 HTML 源码不算。
 */
export function opensInHtmlPreview(note: { contentFormat?: string | null; content?: string | null }): boolean {
  if (note.contentFormat === "plaintext") return false;
  if (note.contentFormat === "html") return true;
  const content = note.content || "";
  return detectFormat(content) === "html" && isFullHtmlDocument(content);
}

/**
 * 为 iframe srcdoc 准备安全的 HTML 文档：
 * - 移除所有 <script> 标签
 * - 移除所有 onXxx 事件属性
 * - 注入链接拦截脚本（在新窗口打开外部链接）
 * - 注入自动高度上报脚本
 */
function prepareIframeHtml(html: string): string {
  // 移除 <script> 标签
  let safe = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");

  // 移除内联事件属性（onclick, onload 等）
  safe = safe.replace(/\s+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, "");

  // 在 </body> 前注入：
  //   1. 链接拦截（所有 <a> 在新窗口打开）
  //   2. 高度上报（通知父窗口 iframe 内容高度，实现自适应）
  const injectedScript = `
<script>
  // 链接在新窗口打开
  document.addEventListener('click', function(e) {
    var a = e.target.closest ? e.target.closest('a') : null;
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    e.preventDefault();
    window.open(href, '_blank', 'noopener,noreferrer');
  }, true);

  // 上报内容高度给父窗口
  function reportHeight() {
    var h = Math.max(
      document.body ? document.body.scrollHeight : 0,
      document.documentElement ? document.documentElement.scrollHeight : 0
    );
    window.parent.postMessage({ type: '__nowen_iframe_height__', height: h }, '*');
  }
  // 初始 + 图片加载后 + resize
  window.addEventListener('load', function() { setTimeout(reportHeight, 100); });
  window.addEventListener('resize', reportHeight);
  new MutationObserver(reportHeight).observe(document.body || document.documentElement, { childList: true, subtree: true });
  // 图片加载完后再报一次
  document.querySelectorAll('img').forEach(function(img) {
    if (!img.complete) img.addEventListener('load', reportHeight);
  });
  setTimeout(reportHeight, 50);
  setTimeout(reportHeight, 500);
  setTimeout(reportHeight, 2000);
</script>`;

  // 注入到 </body> 前，如果没有 </body> 就追加到末尾
  if (safe.includes("</body>")) {
    safe = safe.replace("</body>", injectedScript + "\n</body>");
  } else {
    safe += injectedScript;
  }

  return safe;
}

// ─────────────────────────────────────────────────────────────────────────────

const HtmlPreviewPane = forwardRef<NoteEditorHandle, NoteEditorProps>(
  function HtmlPreviewPane({ note, onUpdate, onHeadingsChange, onEditorReady }, ref) {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const iframeRef = useRef<HTMLIFrameElement>(null);

    // Text/HTML may appear before its signed attachment URLs. React to late
    // authorization without rewriting the persisted HTML or blocking reading.
    useSyncExternalStore(
      subscribeAttachmentAccess,
      getAttachmentAccessSnapshot,
      getAttachmentAccessSnapshot,
    );
    useEffect(() => {
      if (!hasPersistentNoteAttachmentReference(note.content) || !getAccessToken()) return;
      void primeNoteAttachmentAccess(note.id, getBaseUrl()).catch((error) => {
        console.warn("[HtmlPreviewPane] attachment access preparation failed:", error);
      });
    }, [note.id, note.content]);

    const isFullDoc = needsIsolatedHtmlFrame(note.content);
    const getOutlineRoot = useCallback(
      () => (isFullDoc ? iframeRef.current?.contentDocument?.body ?? null : containerRef.current),
      [isFullDoc],
    );

    // ── NoteEditorHandle：只读模式下大部分操作是 no-op ──
    useImperativeHandle(
      ref,
      () => ({
        flushSave: async () => {
          /* 只读预览——无待存数据 */
        },
        discardPending: () => {},
        getSnapshot: () => ({ content: note.content, contentText: note.content.replace(/<[^>]*>/g, "") }),
        isReady: () => true,
      }),
      [note.content],
    );

    // ── 暴露大纲跳转能力：HTML 预览按渲染后的标题序号滚动 ──
    useEffect(() => {
      if (!onEditorReady) return;
      onEditorReady((pos: number) => {
        const root = getOutlineRoot();
        syncHtmlPreviewOutline(root);
        scrollToHtmlPreviewHeading(root, pos);
      });
    }, [getOutlineRoot, onEditorReady]);

    const syncIframeOutline = useCallback(() => {
      if (!onHeadingsChange) return;
      const root = iframeRef.current?.contentDocument?.body;
      if (!root) return;
      onHeadingsChange(syncHtmlPreviewOutline(root));
    }, [onHeadingsChange]);

    // ── 从 HTML 提取标题供大纲面板使用 ──
    useEffect(() => {
      if (!onHeadingsChange) return;

      if (isFullDoc) {
        // 完整文档模式：先从字符串解析大纲，iframe load 后再同步真实 DOM id。
        const parser = new DOMParser();
        const doc = parser.parseFromString(note.content, "text/html");
        onHeadingsChange(syncHtmlPreviewOutline(doc.body));
        return;
      }

      onHeadingsChange(syncHtmlPreviewOutline(containerRef.current));
    }, [note.content, onHeadingsChange, isFullDoc]);

    useEffect(() => {
      if (!isFullDoc) window.dispatchEvent(new Event("nowen:inline-comment-surface-ready"));
    }, [note.id, note.content, isFullDoc]);

    // ── 链接在新窗口打开（仅片段模式） ──
    const handleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
      const target = (e.target as HTMLElement).closest("a");
      if (!target) return;
      e.preventDefault();
      const href = target.getAttribute("href");
      if (href) window.open(href, "_blank", "noopener,noreferrer");
    }, []);

    // ── 完整 HTML 文档模式：iframe srcdoc 渲染 ──
    // iframe 直接占满剩余高度，由 iframe 内部自行滚动，
    // 不再套 ScrollArea，避免出现双重滚动条。
    if (isFullDoc) {
      const iframeSrc = prepareIframeHtml(
        resolveHtmlPreviewAssetUrls(note.content, resolveAttachmentUrl, { fullDocument: true, deferUnsignedAttachments: true }),
      );
      return (
        <div className="flex flex-col h-full overflow-hidden">
          {/* 提示条 */}
          <div className="shrink-0 mx-2 mt-2 mb-1 md:mx-4 flex items-center gap-2 px-3 py-2 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-xs text-blue-700 dark:text-blue-300">
            <Eye size={14} className="shrink-0" />
            <span>{note.contentFormat === "html" ? t("htmlNoteFormat.previewBanner") : t("editor.htmlPreview.fullPageBanner", t("editor.htmlPreview.banner"))}</span>
          </div>

          {/* iframe 渲染完整页面 — 占满剩余空间，内部自行滚动 */}
          <iframe
            ref={iframeRef}
            srcDoc={iframeSrc}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            data-inline-comment-iframe="html"
            data-inline-comment-note-id={note.id}
            className="flex-1 w-full border-0 bg-white"
            title={t("editor.htmlPreview.switchToPreview")}
            onLoad={() => {
              syncIframeOutline();
              window.dispatchEvent(new Event("nowen:inline-comment-surface-ready"));
            }}
          />
        </div>
      );
    }

    // ── HTML 片段模式：dangerouslySetInnerHTML 渲染 ──
    const cleanHtml = resolveHtmlPreviewAssetUrls(note.content, resolveAttachmentUrl, { deferUnsignedAttachments: true, sanitizeHtml: sanitize });

    return (
      <ScrollArea className="h-full min-w-0">
        <div className="w-full min-w-0 max-w-4xl mx-auto px-3 py-6 sm:px-6 sm:py-8 md:px-10">
          {note.contentFormat === "html" && (
            <div className="mb-4 flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300">
              <Eye size={14} className="shrink-0" />
              <span>{t("htmlNoteFormat.previewBanner")}</span>
            </div>
          )}
          {/* HTML 内容渲染 */}
          <div
            ref={containerRef}
            data-inline-comment-surface="html"
            data-inline-comment-note-id={note.id}
            className="html-preview-content prose prose-sm dark:prose-invert max-w-none
              prose-headings:text-zinc-800 dark:prose-headings:text-zinc-200
              prose-p:text-zinc-600 dark:prose-p:text-zinc-300
              prose-a:text-indigo-500
              prose-code:text-indigo-600 dark:prose-code:text-indigo-400
              prose-blockquote:border-indigo-300 dark:prose-blockquote:border-indigo-700
              prose-pre:bg-zinc-900 prose-pre:text-zinc-100
              prose-img:rounded-lg prose-img:border prose-img:border-zinc-200 dark:prose-img:border-zinc-800"
            onClick={handleClick}
            dangerouslySetInnerHTML={{ __html: cleanHtml }}
          />
        </div>
      </ScrollArea>
    );
  },
);

export default HtmlPreviewPane;
