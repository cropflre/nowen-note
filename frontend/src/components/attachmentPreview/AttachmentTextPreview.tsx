import { HtmlPresentationActions } from "../HtmlPresentation";
import { useAttachmentTranslator } from "@/lib/attachmentI18n";
// 附件文本预览：所有附件只读，Markdown 视图复用笔记的 MarkdownPreview / KaTeX，HTML 视图使用隔离沙箱 iframe 渲染。
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, AlertTriangle, Download, Copy, Check, Eye, Code2 } from "lucide-react";
import DOMPurify from "dompurify";
import { common, createLowlight } from "lowlight";
import { decodeHtmlAttachmentBytes, prepareAttachmentHtmlPreview } from "@/lib/attachmentHtmlPreview";
import { LoadOnDemand } from "@/components/LoadOnDemand";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

// 不增加文件管理首页的 ReactMarkdown/KaTeX 初始体积：只在打开 Markdown 的视图时加载。
const loadMarkdownPreview = () => import("@/components/MarkdownPreview").then((mod) => ({ default: mod.MarkdownPreview }));
const lowlight = createLowlight(common);

interface Props {
  url: string;
  filename: string;
  mimeType: string;
  size: number;
  heightClass?: string;
}

// 兼容既有附件预览保护：超过 2MB 的文本仅显示前 200KB。
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const PREVIEW_HEAD_BYTES = 200 * 1024;
// 网页存档常带内联 base64 图片和大段 <head> 脚本样式，只取前 200KB 时根本到不了正文，渲染为空白。
const MAX_HTML_PREVIEW_BYTES = 20 * 1024 * 1024;
const HTML_PREVIEW_HEAD_BYTES = 2 * 1024 * 1024;

const EXT_TO_LANG: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", tsx: "typescript", jsx: "javascript",
  py: "python", java: "java", c: "c", h: "c",
  cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", cs: "csharp",
  go: "go", rs: "rust", rb: "ruby", php: "php", swift: "swift",
  kt: "kotlin", kts: "kotlin", sh: "bash", bash: "bash", zsh: "bash",
  ps1: "powershell", sql: "sql", html: "xml", htm: "xml", xml: "xml",
  css: "css", scss: "scss", less: "less", yml: "yaml", yaml: "yaml",
  toml: "ini", ini: "ini", conf: "ini", dockerfile: "dockerfile",
  md: "markdown", markdown: "markdown", json: "json",
};

function getExt(filename: string): string {
  const idx = filename.lastIndexOf(".");
  if (idx < 0 || idx === filename.length - 1) return "";
  return filename.slice(idx + 1).toLowerCase();
}

function normalizeMime(mime: string): string {
  return (mime || "").toLowerCase().split(";", 1)[0].trim();
}

function detectLanguage(filename: string, mime: string): string {
  const ext = getExt(filename);
  const normalizedMime = normalizeMime(mime);
  if (ext && EXT_TO_LANG[ext]) return EXT_TO_LANG[ext];
  if (normalizedMime === "application/json") return "json";
  if (normalizedMime === "application/xml" || normalizedMime === "text/xml" || normalizedMime === "text/html") return "xml";
  if (normalizedMime === "text/css") return "css";
  if (normalizedMime === "text/javascript" || normalizedMime === "application/javascript") return "javascript";
  return "";
}

type RenderMode = "markdown" | "html" | "code" | "json" | "csv" | "svg" | "plain";
function detectRenderMode(filename: string, mime: string): RenderMode {
  const ext = getExt(filename);
  const normalizedMime = normalizeMime(mime);
  if (normalizedMime === "image/svg+xml" || ext === "svg") return "svg";
  if (ext === "html" || ext === "htm" || normalizedMime === "text/html") return "html";
  if (ext === "md" || ext === "markdown" || normalizedMime === "text/markdown") return "markdown";
  if (normalizedMime === "application/json" || ext === "json") return "json";
  if (normalizedMime === "text/csv" || normalizedMime === "text/tab-separated-values" || ext === "csv" || ext === "tsv") return "csv";
  if (detectLanguage(filename, mime)) return "code";
  return "plain";
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function hastToHtml(node: any): string {
  if (!node) return "";
  if (node.type === "root") return (node.children || []).map(hastToHtml).join("");
  if (node.type === "text") return escapeHtml(node.value || "");
  if (node.type === "element") {
    const tag = String(node.tagName || "span");
    const classList = node.properties && Array.isArray(node.properties.className)
      ? node.properties.className.join(" ") : "";
    const classAttr = classList ? ` class="${escapeHtml(classList)}"` : "";
    return `<${tag}${classAttr}>${(node.children || []).map(hastToHtml).join("")}</${tag}>`;
  }
  return "";
}

function highlightCode(code: string, lang: string): string {
  if (!code) return "";
  try {
    if (!lowlight.registered(lang)) return escapeHtml(code);
    return hastToHtml(lowlight.highlight(lang, code));
  } catch {
    return escapeHtml(code);
  }
}

function parseCsv(text: string, delim: string): string[][] {
  const lines = text.split(/\r?\n/).filter((line, index, all) => line.length > 0 || index < all.length - 1);
  return lines.length > 1000 ? [] : lines.map((line) => line.split(delim));
}

export default function AttachmentTextPreview({ url, filename, mimeType, size, heightClass }: Props) {
  const t = useAttachmentTranslator();
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [richView, setRichView] = useState<"rendered" | "source">("rendered");
  const mode = useMemo(() => detectRenderMode(filename, mimeType), [filename, mimeType]);
  const lang = useMemo(() => detectLanguage(filename, mimeType), [filename, mimeType]);
  const langBadge = mode === "html" ? "html" : lang;
  const hasRichView = mode === "markdown" || mode === "html";
  const maxPreviewBytes = mode === "html" ? MAX_HTML_PREVIEW_BYTES : MAX_PREVIEW_BYTES;
  const headBytes = mode === "html" ? HTML_PREVIEW_HEAD_BYTES : PREVIEW_HEAD_BYTES;

  useEffect(() => {
    // 使用本次请求独立的 cancelled 标记；不能复用 ref，否则新 URL 会让旧请求重新获得写入资格。
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setErrMsg("");
    setText("");
    setTruncated(false);
    setRichView("rendered");

    (async () => {
      try {
        const tooLarge = size > maxPreviewBytes;
        const headers: HeadersInit = tooLarge ? { Range: `bytes=0-${headBytes - 1}` } : {};
        const res = await fetch(url, { headers, signal: controller.signal });
        if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
        let buf = await res.arrayBuffer();
        if (tooLarge && res.status === 200 && buf.byteLength > headBytes) {
          buf = buf.slice(0, headBytes);
        }
        if (cancelled) return;
        // HTML 按 BOM / <meta charset> / GBK 兜底解码，避免 GBK 网页乱码。
        setText(mode === "html"
          ? decodeHtmlAttachmentBytes(buf, res.headers?.get("Content-Type") || mimeType).text
          : new TextDecoder("utf-8", { fatal: false }).decode(buf));
        setTruncated(tooLarge || res.status === 206);
      } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
        if (!cancelled && error?.name !== "AbortError") setErrMsg(String(error?.message || error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [url, size, mode, mimeType, maxPreviewBytes, headBytes]);

  const onCopy = useCallback(async () => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      toast.success(t("attachmentUi.copiedClipboard"));
      setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error(t("attachmentUi.copyFailed"));
    }
  }, [text]);

  const minH = heightClass ?? "min-h-[400px]";
  if (loading) {
    return <div className={cn("relative w-full flex items-center justify-center text-tx-tertiary", minH)}>
      <Loader2 size={16} className="animate-spin mr-2" />{t("attachmentUi.loadingFilename", { name: filename })}
    </div>;
  }
  if (errMsg) {
    return <div className={cn("relative w-full flex flex-col items-center justify-center gap-2 text-tx-tertiary px-6 text-center", minH)}>
      <AlertTriangle size={20} className="text-amber-500" />
      <div className="text-xs">{t("attachmentUi.previewFailed")}</div>
      <div className="text-[10px] text-tx-tertiary/70 max-w-full break-all">{errMsg}</div>
      <a href={url} download={filename}
        className="mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] bg-app-surface border border-app-border hover:bg-app-hover text-tx-primary">
        <Download size={11} />{t("attachmentUi.downloadOriginal")}
      </a>
    </div>;
  }

  return <div className="flex flex-col min-w-0">
    <div className="flex items-center justify-between px-3 py-1.5 border-b border-app-border bg-app-surface text-[11px]">
      <div className="flex items-center gap-2 text-tx-tertiary min-w-0">
        {langBadge && <span className="px-1.5 py-0.5 rounded bg-app-hover text-tx-secondary uppercase text-[10px] font-mono">{langBadge}</span>}
        {truncated && <span className="text-amber-600" title={t("attachmentUi.originalSize", { mb: (size / 1024 / 1024).toFixed(1), kb: headBytes / 1024 })}>
          {t("attachmentUi.truncated", { kb: headBytes / 1024 })}
        </span>}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {hasRichView && <div className="inline-flex items-center rounded border border-app-border overflow-hidden" role="tablist" aria-label={mode === "html" ? t("attachmentUi.htmlMode") : t("attachmentUi.markdownMode")}>
          <button type="button" role="tab" aria-selected={richView === "rendered"} onClick={() => setRichView("rendered")}
            className={cn("px-2 py-0.5 inline-flex items-center gap-1 transition-colors", richView === "rendered" ? "bg-accent-primary/15 text-accent-primary" : "text-tx-secondary hover:bg-app-hover")} title={t("attachmentUi.renderedView")}>
            <Eye size={11} />{t("attachmentUi.view")}
          </button>
          <button type="button" role="tab" aria-selected={richView === "source"} onClick={() => setRichView("source")}
            className={cn("px-2 py-0.5 inline-flex items-center gap-1 transition-colors border-l border-app-border", richView === "source" ? "bg-accent-primary/15 text-accent-primary" : "text-tx-secondary hover:bg-app-hover")} title={t("attachmentUi.sourceCode")}>
            <Code2 size={11} />{t("attachmentUi.source")}
          </button>
        </div>}
        {(mode === "code" || mode === "json" || mode === "plain" || (hasRichView && richView === "source")) &&
          <button type="button" onClick={() => setWrap((value) => !value)} className="px-2 py-0.5 rounded hover:bg-app-hover text-tx-secondary" title={wrap ? t("attachmentUi.disableWrap") : t("attachmentUi.enableWrap")}>
            {wrap ? t("attachmentUi.noWrap") : t("attachmentUi.wrap")}
          </button>}
        <button type="button" onClick={onCopy} className="px-2 py-0.5 rounded hover:bg-app-hover text-tx-secondary inline-flex items-center gap-1" title={t("attachmentUi.copyAll")}>
          {copied ? <Check size={11} className="text-green-500" /> : <Copy size={11} />}{copied ? t("attachmentUi.copied") : t("attachmentUi.copy")}
        </button>
      </div>
    </div>
    <div className={cn("relative w-full min-w-0", mode === "html" && richView === "rendered" ? "flex flex-col overflow-hidden bg-white" : "overflow-auto bg-app-bg", minH)}>
      {mode === "svg" ? <SvgPane text={text} />
        : mode === "html" ? (richView === "rendered" ? <HtmlPane key={url} complete={!truncated} text={text} filename={filename} minHeightClass={minH} onShowSource={() => setRichView("source")} /> : <CodePane text={text} lang="xml" wrap={wrap} />)
        : mode === "markdown" ? (richView === "rendered" ? <MarkdownPane text={text} /> : <CodePane text={text} lang="markdown" wrap={wrap} />)
        : mode === "json" ? <CodePane text={prettifyJson(text)} lang="json" wrap={wrap} />
        : mode === "csv" ? <CsvPane text={text} delim={getExt(filename) === "tsv" || normalizeMime(mimeType) === "text/tab-separated-values" ? "\t" : ","} />
        : mode === "code" ? <CodePane text={text} lang={lang} wrap={wrap} />
        : <CodePane text={text} lang="" wrap={wrap} />}
    </div>
  </div>;
}

function CodePane({ text, lang, wrap }: { text: string; lang: string; wrap: boolean }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  const html = useMemo(() => lang ? DOMPurify.sanitize(highlightCode(text, lang)) : escapeHtml(text), [text, lang]);
  return <div className="flex font-mono text-[12px] leading-[1.55]">
    <div className="select-none text-right text-tx-tertiary/60 px-2 py-2 border-r border-app-border bg-app-surface/50 sticky left-0" aria-hidden>
      {lines.map((_, index) => <div key={index}>{index + 1}</div>)}
    </div>
    <pre className={cn("py-2 px-3 flex-1 hljs", wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre")}
      dangerouslySetInnerHTML={{ __html: html }} />
  </div>;
}

function prettifyJson(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

function CsvPane({ text, delim }: { text: string; delim: string }) {
  const rows = useMemo(() => parseCsv(text, delim), [text, delim]);
  if (!rows.length) return <CodePane text={text} lang="" wrap={false} />;
  const [header, ...body] = rows;
  return <div className="overflow-auto p-2"><table className="text-[12px] border-collapse">
    <thead><tr>{header.map((cell, index) => <th key={index} className="px-2 py-1 border border-app-border bg-app-surface text-tx-primary text-left font-semibold whitespace-nowrap">{cell}</th>)}</tr></thead>
    <tbody>{body.map((row, ri) => <tr key={ri} className="hover:bg-app-hover/40">
      {row.map((cell, ci) => <td key={ci} className="px-2 py-1 border border-app-border text-tx-secondary whitespace-nowrap">{cell}</td>)}
    </tr>)}</tbody>
  </table></div>;
}

function SvgPane({ text }: { text: string }) {
  const safe = useMemo(() => DOMPurify.sanitize(text, { USE_PROFILES: { svg: true, svgFilters: true } }), [text]);
  return <div className="flex items-center justify-center p-4 [&>svg]:max-w-full [&>svg]:h-auto" dangerouslySetInnerHTML={{ __html: safe }} />;
}

/**
 * 使用无脚本、不同源的沙箱 iframe 隔离渲染完整 HTML 页面样式与排版。
 * iframe 用视口高度给出确定高度：父容器只有 min-height 时 flex-1 撑不开，手机抽屉里只剩一小条。
 */
function HtmlPane({ text, filename, minHeightClass, onShowSource, complete }: {
  complete: boolean;
  text: string;
  filename: string;
  minHeightClass: string;
  onShowSource: () => void;
}) {
  const { t } = useTranslation();
  const preview = useMemo(() => prepareAttachmentHtmlPreview(text), [text]);
  return (
    <>
      {complete && (
        <div className="flex items-center gap-2 border-b border-app-border bg-app-surface px-3 py-1.5 text-xs text-tx-secondary">
          <HtmlPresentationActions page={preview.srcDoc} original={preview.interactive ? text : undefined} />
        </div>
      )}
      {!preview.hasVisibleContent && (
        <div role="status" className="flex items-center gap-2 border-b border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">{t("htmlAttachmentPreview.noStaticContent")}</span>
          <button type="button" onClick={onShowSource} className="shrink-0 underline underline-offset-2">
            {t("htmlAttachmentPreview.viewSource")}
          </button>
        </div>
      )}
      <iframe
        title={filename || t("attachmentUi.htmlPreview")}
        srcDoc={preview.srcDoc}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        data-testid="attachment-html-preview-frame"
        className={cn("block h-[60vh] w-full shrink-0 border-0 bg-white sm:h-[70vh]", minHeightClass)}
      />
    </>
  );
}

/** 与原生 Markdown 笔记共用同一套数学公式预处理、KaTeX 和安全渲染逻辑；附件仍保持只读。 */
function MarkdownPane({ text }: { text: string }) {
  const t = useAttachmentTranslator();
  return <div className="min-w-0 max-w-full overflow-x-auto [&_.math-view-block]:max-w-full [&_.math-view-block]:overflow-x-auto [&_.katex-display]:overflow-x-auto">
    <LoadOnDemand
      id="markdown-preview"
      name={t("coreUiI18n.markdownPreview")}
      load={loadMarkdownPreview}
      placeholder={<div className="flex items-center justify-center py-10 text-tx-tertiary text-xs"><Loader2 size={14} className="animate-spin mr-2" />{t("attachmentUi.renderLoading")}</div>}
      markdown={text}
      compact
      className="!mx-0 !max-w-none !p-4 break-words"
    />
  </div>;
}
