import DOMPurify from "dompurify";
import { marked } from "marked";

export type CoreDocumentFormat = "md" | "markdown" | "txt" | "docx" | "xlsx" | "pptx" | "pdf";
export type ExtendedPreviewFormat = "csv" | "tsv" | "json" | "yaml" | "yml" | "log" | "html" | "htm" | "rtf" | "epub";
export type DocumentFormat = CoreDocumentFormat | ExtendedPreviewFormat;
export type SaveState = "clean" | "dirty" | "saving" | "conflict" | "read-only" | "error" | "recoverable";
export type MarkdownViewMode = "live" | "source" | "split";
export type ViewerTheme = "system" | "light" | "dark";

const EXTENDED_PREVIEW_SET = new Set<string>(["csv", "tsv", "json", "yaml", "yml", "log", "html", "htm", "rtf", "epub"]);

export function isExtendedPreviewFormat(kind: string | undefined | null): kind is ExtendedPreviewFormat {
  return typeof kind === "string" && EXTENDED_PREVIEW_SET.has(kind.toLowerCase());
}

export interface DocumentCapabilities {
  editable: boolean;
  copyEditable: boolean;
  readOnly: boolean;
  searchable: boolean;
  replaceable: boolean;
  outline: boolean;
  thumbnails: boolean;
  zoomable: boolean;
  rotatable: boolean;
  presentable: boolean;
  printable: boolean;
  sourceModeToggle: boolean;
  formulaBar: boolean;
  speakerNotes: boolean;
}

export interface OutlineItem {
  id: string;
  title: string;
  level: number;
  line?: number;
  pageIndex?: number;
  elementId?: string;
}

export interface SearchMatch {
  pageIndex: number;
  index: number;
  label: string;
  excerpt: string;
  ref?: string;
  elementId?: string;
}

export type DegradationWarningCode =
  | "floating-objects"
  | "tracked-changes"
  | "comments"
  | "complex-fields"
  | "charts-or-smartart"
  | "macros"
  | "formula-no-recalc"
  | "formula-cache-stale"
  | "pivot-tables"
  | "conditional-formatting"
  | "animations"
  | "media"
  | "scanned-pdf";

export interface ExternalChangePayload {
  changed: boolean;
  status: "unchanged" | "modified" | "deleted";
  reason?: string | null;
  mtimeMs?: number | null;
  size?: number | null;
}

export interface RecoveryPayload {
  revision: number;
  updatedAt: number;
  content?: string;
  officePatches?: Array<{ target: string; text: string }>;
  lineEnding?: string;
  sourceMatchesCurrent: boolean;
}

export interface DocumentPreferences {
  defaultMarkdownMode: MarkdownViewMode;
  defaultZoom: number;
  rememberReadingPosition: boolean;
  crashRecoveryEnabled: boolean;
  recoveryRetentionDays: number;
  recentFilesEnabled: boolean;
  legacyLibreOfficeConvertEnabled?: boolean;
  theme: ViewerTheme;
}

export interface ReadingPosition {
  page: number;
  scrollTop: number;
  zoom?: number;
  sheet?: string;
  viewMode?: MarkdownViewMode;
  updatedAt?: number;
}

export interface DocumentAdapter {
  readonly format: DocumentFormat;
  readonly capabilities: DocumentCapabilities;
  getOutline(): OutlineItem[];
  search(query: string, signal?: AbortSignal): Promise<SearchMatch[]>;
  dispose(): void;
}

export function capabilitiesFor(
  format: DocumentFormat,
  opts: { readOnly?: boolean; large?: boolean } = {},
): DocumentCapabilities {
  const isMd = format === "md" || format === "markdown";
  const isTxt = format === "txt";
  const isText = isMd || isTxt;
  const isPdf = format === "pdf";
  const isDocx = format === "docx";
  const isXlsx = format === "xlsx";
  const isPptx = format === "pptx";
  const isExtended = isExtendedPreviewFormat(format);

  return {
    editable: isText && !opts.readOnly,
    copyEditable: isDocx || isXlsx || isPptx,
    readOnly: isPdf || isExtended || Boolean(opts.readOnly),
    searchable: true,
    replaceable: isText,
    outline: isMd || isDocx || isPdf || format === "epub" || format === "html" || format === "htm" || format === "yaml" || format === "yml" || format === "json",
    thumbnails: isPptx || isPdf || isXlsx,
    zoomable: true,
    rotatable: isPdf,
    presentable: isPptx,
    printable: true,
    sourceModeToggle: (isMd && !opts.large) || format === "html" || format === "htm" || format === "json",
    formulaBar: isXlsx,
    speakerNotes: isPptx,
  };
}

/**
 * 代际守卫 + AbortController 管理。
 * 保证快速翻页、缩放、搜索或重载时，晚到的异步结果绝不覆盖当前文档状态。
 */
export function createGenerationGuard() {
  let token = 0;
  let controller: AbortController | null = null;

  return {
    next(): { token: number; signal: AbortSignal } {
      controller?.abort();
      token += 1;
      controller = new AbortController();
      return { token, signal: controller.signal };
    },
    isCurrent(candidate: number): boolean {
      return candidate === token;
    },
    abort(): void {
      token += 1;
      controller?.abort();
      controller = null;
    },
  };
}

export function normalizeExternalChange(input: boolean | ExternalChangePayload): ExternalChangePayload {
  if (typeof input === "boolean") {
    return { changed: input, status: input ? "modified" : "unchanged" };
  }
  if (!input || typeof input !== "object") {
    return { changed: false, status: "unchanged" };
  }
  const status = input.status === "deleted" || input.status === "modified" ? input.status : "unchanged";
  return {
    changed: input.changed === true || status !== "unchanged",
    status,
    reason: input.reason ?? null,
    mtimeMs: input.mtimeMs ?? null,
    size: input.size ?? null,
  };
}

export function extractMarkdownOutline(text: string): OutlineItem[] {
  const lines = text.split(/\r\n|\r|\n/);
  const items: OutlineItem[] = [];
  let inFence = false;
  let fenceChar = "";

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const fence = raw.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      const ch = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (inFence) continue;

    const match = raw.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const level = match[1].length;
    const title = match[2].replace(/[*_`~[\]]/g, "").trim();
    if (!title) continue;
    items.push({
      id: `md-h-${i + 1}`,
      title,
      level,
      line: i + 1,
    });
    if (items.length >= 500) break;
  }
  return items;
}

const ALLOWED_MD_TAGS = [
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "br", "hr", "blockquote", "pre", "code",
  "ul", "ol", "li", "strong", "em", "del", "s", "mark", "sub", "sup",
  "table", "thead", "tbody", "tr", "th", "td",
  "a", "img", "input", "span", "div", "details", "summary",
];

const ALLOWED_MD_ATTRS = [
  "href", "title", "alt", "src", "class", "type", "checked", "disabled",
  "colspan", "rowspan", "align", "data-local-src", "data-remote-src", "data-heading-line",
];

/**
 * 将 Markdown 渲染为经过白名单净化、绝不自动请求远程图片或执行脚本的安全 HTML。
 * 相对图片标记为 data-local-src（由主进程会话校验加载），远程图片标记为 data-remote-src（默认拦截）。
 */
export function renderSafeMarkdownHtml(markdownText: string): string {
  const rawHtml = marked.parse(markdownText, {
    gfm: true,
    breaks: false,
    async: false,
  }) as string;

  const clean = DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: ALLOWED_MD_TAGS,
    ALLOWED_ATTR: ALLOWED_MD_ATTRS,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "svg", "math"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "style"],
  });

  const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, "text/html");
  const container = doc.body.firstElementChild as HTMLElement | null;
  if (!container) return "";

  // 链接：拒绝 javascript:/vbscript:/data:，仅保留 http/https/mailto/锚点，禁止隐式跳转。
  for (const link of Array.from(container.querySelectorAll("a"))) {
    const href = (link.getAttribute("href") || "").trim();
    if (!href || /^(?:javascript|vbscript|data):/i.test(href)) {
      link.removeAttribute("href");
      link.classList.add("doc-link-disabled");
    } else if (/^https?:|^mailto:/i.test(href)) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
  }

  // 任务列表复选框在预览中只读
  for (const input of Array.from(container.querySelectorAll("input"))) {
    if (input.getAttribute("type")?.toLowerCase() === "checkbox") {
      input.setAttribute("disabled", "true");
    } else {
      input.remove();
    }
  }

  // 图片：禁止浏览器直接发请求，改由宿主按策略加载（本地相对路径走 IPC，远程默认拦截）。
  for (const img of Array.from(container.querySelectorAll("img"))) {
    const src = (img.getAttribute("src") || "").trim();
    img.removeAttribute("src");
    if (!src || /^(?:javascript|vbscript):/i.test(src)) {
      img.setAttribute("data-image-blocked", "invalid");
      continue;
    }
    if (/^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,/i.test(src)) {
      img.setAttribute("src", src);
    } else if (/^https?:\/\//i.test(src)) {
      img.setAttribute("data-remote-src", src);
    } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) {
      img.setAttribute("data-local-src", src);
    } else {
      img.setAttribute("data-image-blocked", "unsupported");
    }
  }

  return container.innerHTML;
}

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
  externalLine?: number;
  localLine?: number;
}

/**
 * 轻量按行对比，用于外部修改冲突时的只读差异预览。
 * 超大文件（> 4000 行）按首尾抽样比较，避免主线程卡顿。
 */
export function buildLineDiff(externalText: string, localText: string, maxLines = 1500): {
  lines: DiffLine[];
  truncated: boolean;
} {
  const a = externalText.split(/\r\n|\r|\n/);
  const b = localText.split(/\r\n|\r|\n/);
  const truncated = a.length > maxLines || b.length > maxLines;
  const left = a.slice(0, maxLines);
  const right = b.slice(0, maxLines);

  // 剥离共同前后缀，大幅缩小动态规划规模。
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1;
  let endA = left.length - 1;
  let endB = right.length - 1;
  while (endA >= start && endB >= start && left[endA] === right[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < start; i += 1) {
    out.push({ kind: "same", text: left[i], externalLine: i + 1, localLine: i + 1 });
  }

  const midA = left.slice(start, endA + 1);
  const midB = right.slice(start, endB + 1);
  if (midA.length * midB.length > 250_000) {
    for (let i = 0; i < midA.length; i += 1) {
      out.push({ kind: "removed", text: midA[i], externalLine: start + i + 1 });
    }
    for (let j = 0; j < midB.length; j += 1) {
      out.push({ kind: "added", text: midB[j], localLine: start + j + 1 });
    }
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        out.push({ kind: "same", text: midA[i], externalLine: start + i + 1, localLine: start + j + 1 });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ kind: "removed", text: midA[i], externalLine: start + i + 1 });
        i += 1;
      } else {
        out.push({ kind: "added", text: midB[j], localLine: start + j + 1 });
        j += 1;
      }
    }
    while (i < m) {
      out.push({ kind: "removed", text: midA[i], externalLine: start + i + 1 });
      i += 1;
    }
    while (j < n) {
      out.push({ kind: "added", text: midB[j], localLine: start + j + 1 });
      j += 1;
    }
  }

  for (let i = endA + 1, j = endB + 1; i < left.length && j < right.length; i += 1, j += 1) {
    out.push({ kind: "same", text: left[i], externalLine: i + 1, localLine: j + 1 });
  }

  return { lines: out, truncated };
}

export function applyViewerTheme(theme: ViewerTheme): void {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  } else {
    delete root.dataset.theme;
    root.style.colorScheme = "light dark";
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function countTextStats(text: string): { words: number; chars: number; lines: number } {
  const lines = text ? text.split(/\r\n|\r|\n/).length : 1;
  const chars = text.length;
  // 中日韩按字计数，西文按词计数。
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latin = (text.replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g, " ").match(/[A-Za-z0-9_'-]+/g) || []).length;
  return { words: cjk + latin, chars, lines };
}
