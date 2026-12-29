import DOMPurify from "dompurify";
import JSZip from "jszip";
import type { OutlineItem, SearchMatch } from "./documentAdapter";

// ---------------------------------------------------------------------------
// 1. CSV / TSV 解析（RFC 4180 + 分隔符识别 + 安全行/列上限）
// ---------------------------------------------------------------------------

export interface ParsedDelimitedTable {
  delimiter: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  columnCount: number;
  truncated: boolean;
}

const MAX_DELIMITED_ROWS = 50_000;
const MAX_DELIMITED_COLS = 500;

export function detectDelimiter(text: string, hintKind?: "csv" | "tsv"): string {
  if (hintKind === "tsv") return "\t";
  const sampleLines = text.split(/\r\n|\r|\n/).filter(l => l.trim().length > 0).slice(0, 12);
  if (!sampleLines.length) return ",";
  const candidates = [",", "\t", ";", "|"];
  let best = ",";
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = sampleLines.map(line => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (!inQuotes && ch === delim) count += 1;
      }
      return count;
    });
    const nonZero = counts.filter(c => c > 0);
    if (!nonZero.length) continue;
    const avg = nonZero.reduce((a, b) => a + b, 0) / counts.length;
    const variance = counts.reduce((acc, c) => acc + Math.abs(c - avg), 0) / counts.length;
    const score = avg * 10 - variance * 4 + (delim === "," ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

export function parseDelimitedText(
  rawText: string,
  hintKind?: "csv" | "tsv",
): ParsedDelimitedTable {
  const text = rawText.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text, hintKind);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;
  let truncated = false;
  let maxCols = 0;

  const pushField = () => {
    if (currentRow.length < MAX_DELIMITED_COLS) {
      currentRow.push(field);
    }
    field = "";
  };

  const pushRow = () => {
    pushField();
    if (rows.length >= MAX_DELIMITED_ROWS + 1) {
      truncated = true;
      currentRow = [];
      return false;
    }
    if (currentRow.length > maxCols) maxCols = currentRow.length;
    rows.push(currentRow);
    currentRow = [];
    return true;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      if (!pushRow()) break;
    } else if (ch === "\n") {
      if (!pushRow()) break;
    } else {
      field += ch;
    }
  }

  if (!truncated && (field.length > 0 || currentRow.length > 0)) {
    pushRow();
  }

  // 去掉末尾空行
  while (rows.length > 1 && rows[rows.length - 1].every(cell => cell === "")) {
    rows.pop();
  }

  const headers = rows.length ? rows[0].map((h, idx) => h.trim() || `Col ${idx + 1}`) : [];
  const dataRows = rows.length > 1 ? rows.slice(1) : [];
  return {
    delimiter,
    headers,
    rows: dataRows,
    totalRows: dataRows.length,
    columnCount: Math.max(headers.length, maxCols),
    truncated,
  };
}

export function delimitedToMarkdown(table: ParsedDelimitedTable, maxRows = 120): string {
  if (!table.headers.length) return "";
  const escape = (cell: string) => cell.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const cols = table.columnCount;
  const head = Array.from({ length: cols }, (_, i) => escape(table.headers[i] ?? `Col ${i + 1}`));
  const lines = [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
  ];
  const slice = table.rows.slice(0, maxRows);
  for (const row of slice) {
    const cells = Array.from({ length: cols }, (_, i) => escape(row[i] ?? ""));
    lines.push(`| ${cells.join(" | ")} |`);
  }
  if (table.rows.length > maxRows) {
    lines.push("", `> … 已省略其余 ${table.rows.length - maxRows} 行`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// 2. JSON 解析 + 语法错误行/列诊断 + 大纲提取
// ---------------------------------------------------------------------------

export interface ParsedJsonDocument {
  ok: boolean;
  value?: unknown;
  pretty?: string;
  outline: OutlineItem[];
  errorMessage?: string;
  errorLine?: number;
  errorColumn?: number;
}

export function parseJsonDocument(rawText: string): ParsedJsonDocument {
  const cleaned = rawText.replace(/^\uFEFF/, "");
  try {
    const value = JSON.parse(cleaned);
    const pretty = JSON.stringify(value, null, 2);
    const outline: OutlineItem[] = [];
    if (value && typeof value === "object") {
      if (Array.isArray(value)) {
        value.slice(0, 120).forEach((item, idx) => {
          const hint = item && typeof item === "object" && !Array.isArray(item)
            ? String((item as Record<string, unknown>).name ?? (item as Record<string, unknown>).title ?? (item as Record<string, unknown>).id ?? `[${idx}]`)
            : `[${idx}]`;
          outline.push({ id: `json-root-${idx}`, title: hint.slice(0, 80), level: 1, elementId: `json-node-${idx}` });
        });
      } else {
        Object.keys(value as Record<string, unknown>).slice(0, 200).forEach((key, idx) => {
          outline.push({ id: `json-key-${idx}`, title: key, level: 1, elementId: `json-node-${idx}` });
        });
      }
    }
    return { ok: true, value, pretty, outline };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    let errorLine: number | undefined;
    let errorColumn: number | undefined;
    const posMatch = message.match(/position\s+(\d+)/i);
    if (posMatch) {
      const pos = Math.min(cleaned.length, Number.parseInt(posMatch[1], 10));
      const before = cleaned.slice(0, pos);
      const parts = before.split(/\r\n|\r|\n/);
      errorLine = parts.length;
      errorColumn = (parts[parts.length - 1]?.length ?? 0) + 1;
    } else {
      const lcMatch = message.match(/line\s+(\d+)\s+column\s+(\d+)/i);
      if (lcMatch) {
        errorLine = Number.parseInt(lcMatch[1], 10);
        errorColumn = Number.parseInt(lcMatch[2], 10);
      }
    }
    return { ok: false, outline: [], errorMessage: message, errorLine, errorColumn };
  }
}

// ---------------------------------------------------------------------------
// 3. YAML 纯本地结构化行视图 + 顶层大纲（无危险反序列化）
// ---------------------------------------------------------------------------

export interface YamlParsedLine {
  lineNumber: number;
  indent: number;
  kind: "blank" | "comment" | "separator" | "kv" | "list" | "text";
  key?: string;
  value?: string;
  raw: string;
}

export function parseYamlLines(rawText: string): { lines: YamlParsedLine[]; outline: OutlineItem[] } {
  const rawLines = rawText.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const lines: YamlParsedLine[] = [];
  const outline: OutlineItem[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const lineNumber = i + 1;
    const trimmed = raw.trim();
    const indent = raw.length - raw.trimStart().length;

    if (!trimmed) {
      lines.push({ lineNumber, indent, kind: "blank", raw });
      continue;
    }
    if (trimmed.startsWith("#")) {
      lines.push({ lineNumber, indent, kind: "comment", raw });
      continue;
    }
    if (trimmed === "---" || trimmed === "...") {
      lines.push({ lineNumber, indent, kind: "separator", raw });
      continue;
    }
    const kv = trimmed.match(/^([A-Za-z0-9_.\-/[\]"'\u4e00-\u9fff]+)\s*:(?:\s+(.*))?$/);
    if (kv) {
      lines.push({ lineNumber, indent, kind: "kv", key: kv[1], value: kv[2] ?? "", raw });
      if (indent <= 2 && outline.length < 250) {
        outline.push({
          id: `yaml-line-${lineNumber}`,
          title: kv[1],
          level: indent === 0 ? 1 : 2,
          line: lineNumber,
          elementId: `yaml-row-${lineNumber}`,
        });
      }
      continue;
    }
    if (trimmed.startsWith("- ")) {
      lines.push({ lineNumber, indent, kind: "list", value: trimmed.slice(2), raw });
      continue;
    }
    lines.push({ lineNumber, indent, kind: "text", raw });
  }

  return { lines, outline };
}

// ---------------------------------------------------------------------------
// 4. LOG 日志解析 + 级别计数 + 窗口分页
// ---------------------------------------------------------------------------

export type LogLevel = "error" | "warn" | "info" | "debug" | "other";

export interface ParsedLogLine {
  lineNumber: number;
  level: LogLevel;
  text: string;
}

export interface ParsedLogDocument {
  lines: ParsedLogLine[];
  counts: Record<LogLevel, number>;
}

const LOG_LEVEL_PATTERNS: Array<[LogLevel, RegExp]> = [
  ["error", /\b(?:FATAL|CRITICAL|CRIT|ERROR|ERR|EXCEPTION|PANIC)\b|\[(?:ERROR|FATAL|ERR)\]/i],
  ["warn", /\b(?:WARN|WARNING)\b|\[(?:WARN|WARNING)\]/i],
  ["info", /\b(?:INFO|NOTICE)\b|\[(?:INFO|NOTICE)\]/i],
  ["debug", /\b(?:DEBUG|TRACE|VERBOSE)\b|\[(?:DEBUG|TRACE)\]/i],
];

export function detectLogLevel(line: string): LogLevel {
  for (const [level, re] of LOG_LEVEL_PATTERNS) {
    if (re.test(line)) return level;
  }
  return "other";
}

export function parseLogDocument(rawText: string): ParsedLogDocument {
  const rawLines = rawText.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const counts: Record<LogLevel, number> = { error: 0, warn: 0, info: 0, debug: 0, other: 0 };
  const lines: ParsedLogLine[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const text = rawLines[i];
    const level = detectLogLevel(text);
    counts[level] += 1;
    lines.push({ lineNumber: i + 1, level, text });
  }
  return { lines, counts };
}

// ---------------------------------------------------------------------------
// 5. HTML / HTM 严格离线安全净化（禁止脚本/iframe/表单/隐式联网）
// ---------------------------------------------------------------------------

const SAFE_HTML_TAGS = [
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "br", "hr", "blockquote", "pre", "code", "kbd", "samp",
  "ul", "ol", "li", "dl", "dt", "dd",
  "strong", "b", "em", "i", "u", "s", "del", "ins", "mark", "small", "sub", "sup", "abbr", "cite", "q",
  "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col",
  "a", "img", "figure", "figcaption",
  "div", "span", "section", "article", "header", "footer", "main", "aside", "nav", "details", "summary",
];

const SAFE_HTML_ATTRS = [
  "href", "title", "alt", "src", "class", "id",
  "colspan", "rowspan", "align", "width", "height", "dir", "lang",
  "data-local-src", "data-remote-src", "data-image-blocked",
];

export interface SanitizedHtmlResult {
  html: string;
  title: string;
  plainText: string;
  outline: OutlineItem[];
  hasRemoteImages: boolean;
}

export function sanitizeLocalHtmlDocument(rawHtml: string): SanitizedHtmlResult {
  const rawDoc = new DOMParser().parseFromString(rawHtml, "text/html");
  const docTitle = rawDoc.title?.trim() || "";
  const bodyContent = rawDoc.body ? rawDoc.body.innerHTML : rawHtml;

  const clean = DOMPurify.sanitize(bodyContent, {
    ALLOWED_TAGS: SAFE_HTML_TAGS,
    ALLOWED_ATTR: SAFE_HTML_ATTRS,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: [
      "script", "style", "iframe", "frame", "frameset", "object", "embed",
      "applet", "form", "input", "button", "select", "textarea", "base",
      "meta", "link", "svg", "math", "audio", "video", "source", "canvas",
    ],
    FORBID_ATTR: ["style", "onerror", "onload", "onclick", "onmouseover", "onfocus", "srcset", "ping", "formaction"],
  });

  const parsed = new DOMParser().parseFromString(`<div id="html-root">${clean}</div>`, "text/html");
  const root = parsed.getElementById("html-root")!;
  let hasRemoteImages = false;

  // 链接安全清洗
  for (const link of Array.from(root.querySelectorAll("a"))) {
    const href = (link.getAttribute("href") || "").trim();
    if (!href || /^(?:javascript|vbscript|data|file):/i.test(href)) {
      link.removeAttribute("href");
      link.classList.add("doc-link-disabled");
    } else if (/^https?:|^mailto:/i.test(href)) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
  }

  // 图片拦截策略：绝不让浏览器自主请求远程资源，相对路径走会话绑定代理
  for (const img of Array.from(root.querySelectorAll("img"))) {
    const src = (img.getAttribute("src") || "").trim();
    img.removeAttribute("src");
    if (!src || /^(?:javascript|vbscript):/i.test(src)) {
      img.setAttribute("data-image-blocked", "invalid");
      continue;
    }
    if (/^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,/i.test(src)) {
      img.setAttribute("src", src);
    } else if (/^https?:\/\//i.test(src)) {
      hasRemoteImages = true;
      img.setAttribute("data-remote-src", src);
    } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) {
      img.setAttribute("data-local-src", src);
    } else {
      img.setAttribute("data-image-blocked", "unsupported");
    }
  }

  // 提取标题大纲
  const outline: OutlineItem[] = [];
  let hIdx = 0;
  for (const heading of Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6"))) {
    const text = (heading.textContent || "").trim();
    if (!text) continue;
    hIdx += 1;
    const id = `html-h-${hIdx}`;
    heading.id = id;
    outline.push({
      id,
      title: text.slice(0, 120),
      level: Number.parseInt(heading.tagName.slice(1), 10) || 1,
      elementId: id,
    });
    if (outline.length >= 300) break;
  }

  const plainText = (root.textContent || "").replace(/\s+\n/g, "\n").trim();
  return {
    html: root.innerHTML,
    title: docTitle,
    plainText,
    outline,
    hasRemoteImages,
  };
}

// ---------------------------------------------------------------------------
// 6. RTF 纯本地只读解析器（支持 \uN Unicode、\'hh 代码页中文解码、加粗/斜体/下划线）
// ---------------------------------------------------------------------------

export interface RtfRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export interface RtfParagraph {
  runs: RtfRun[];
}

export interface ParsedRtfDocument {
  codepage: number;
  paragraphs: RtfParagraph[];
  plainText: string;
  markdownText: string;
}

const RTF_SKIP_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "objdata",
  "header", "footer", "headerl", "headerr", "headerf", "footerl", "footerr", "footerf",
  "listtable", "listoverridetable", "revtbl", "rsidtbl", "generator",
  "themedata", "colorschememapping", "datastore", "latentstyles", "xmlnstbl",
  "mmathPr", "fldinst", "footnote", "bkmkstart", "bkmkend", "xe", "tc",
]);

function codepageToEncoding(cp: number): string {
  switch (cp) {
    case 936: return "gb18030";
    case 950: return "big5";
    case 932: return "shift_jis";
    case 949: return "euc-kr";
    case 65001: return "utf-8";
    case 1251: return "windows-1251";
    case 1250: return "windows-1250";
    default: return "windows-1252";
  }
}

function decodeHexBytes(bytes: number[], codepage: number): string {
  if (!bytes.length) return "";
  const arr = Uint8Array.from(bytes);
  const enc = codepageToEncoding(codepage);
  try {
    return new TextDecoder(enc, { fatal: false }).decode(arr);
  } catch {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(arr);
    } catch {
      return String.fromCharCode(...bytes);
    }
  }
}

export function parseRtfDocument(rawText: string): ParsedRtfDocument {
  interface State {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    uc: number;
    skip: boolean;
  }

  let codepage = 1252;
  const stack: State[] = [];
  let state: State = { bold: false, italic: false, underline: false, uc: 1, skip: false };

  const paragraphs: RtfParagraph[] = [];
  let currentRuns: RtfRun[] = [];
  let pendingHex: number[] = [];
  let skipChars = 0;

  const flushHex = () => {
    if (!pendingHex.length) return;
    if (!state.skip) {
      appendText(decodeHexBytes(pendingHex, codepage));
    }
    pendingHex = [];
  };

  const appendText = (chunk: string) => {
    if (!chunk || state.skip) return;
    const prev = currentRuns[currentRuns.length - 1];
    if (prev && prev.bold === state.bold && prev.italic === state.italic && prev.underline === state.underline) {
      prev.text += chunk;
    } else {
      currentRuns.push({
        text: chunk,
        bold: state.bold,
        italic: state.italic,
        underline: state.underline,
      });
    }
  };

  const flushParagraph = () => {
    flushHex();
    paragraphs.push({ runs: currentRuns });
    currentRuns = [];
  };

  const len = rawText.length;
  let i = 0;
  while (i < len) {
    const ch = rawText[i];

    if (ch === "{") {
      flushHex();
      stack.push({ ...state });
      i += 1;
      continue;
    }

    if (ch === "}") {
      flushHex();
      state = stack.pop() ?? { bold: false, italic: false, underline: false, uc: 1, skip: false };
      i += 1;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }

    if (ch === "\\") {
      i += 1;
      if (i >= len) break;
      const next = rawText[i];

      // 转义符号与 ignorable destination \*
      if (next === "*") {
        flushHex();
        state.skip = true;
        i += 1;
        continue;
      }
      if (next === "\\" || next === "{" || next === "}") {
        flushHex();
        if (skipChars > 0) skipChars -= 1;
        else appendText(next);
        i += 1;
        continue;
      }
      if (next === "~") {
        flushHex();
        appendText("\u00a0");
        i += 1;
        continue;
      }
      if (next === "_") {
        flushHex();
        appendText("-");
        i += 1;
        continue;
      }
      if (next === "-") {
        flushHex();
        i += 1;
        continue;
      }
      if (next === "\r" || next === "\n") {
        flushParagraph();
        i += 1;
        continue;
      }
      if (next === "'") {
        const hex = rawText.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          if (skipChars > 0) {
            skipChars -= 1;
          } else if (!state.skip) {
            pendingHex.push(Number.parseInt(hex, 16));
          }
          i += 3;
          continue;
        }
        i += 1;
        continue;
      }

      // 控制字 [a-zA-Z]+(-?[0-9]+)?
      if (/[a-zA-Z]/.test(next)) {
        let word = "";
        while (i < len && /[a-zA-Z]/.test(rawText[i])) {
          word += rawText[i];
          i += 1;
        }
        let numStr = "";
        if (i < len && (rawText[i] === "-" || /[0-9]/.test(rawText[i]))) {
          if (rawText[i] === "-") {
            numStr = "-";
            i += 1;
          }
          while (i < len && /[0-9]/.test(rawText[i])) {
            numStr += rawText[i];
            i += 1;
          }
        }
        // 控制字后的单个空格是分隔符，不作为正文字符
        if (i < len && rawText[i] === " ") i += 1;
        const param = numStr !== "" && numStr !== "-" ? Number.parseInt(numStr, 10) : null;

        if (word === "ansicpg" && param !== null) {
          codepage = param;
          continue;
        }
        if (RTF_SKIP_DESTINATIONS.has(word)) {
          flushHex();
          state.skip = true;
          continue;
        }
        if (state.skip) continue;

        flushHex();
        if (word === "par") {
          flushParagraph();
        } else if (word === "line") {
          appendText("\n");
        } else if (word === "tab") {
          appendText("\t");
        } else if (word === "b") {
          state.bold = param !== 0;
        } else if (word === "i") {
          state.italic = param !== 0;
        } else if (word === "ul") {
          state.underline = param !== 0;
        } else if (word === "ulnone") {
          state.underline = false;
        } else if (word === "plain" || word === "pard") {
          state.bold = false;
          state.italic = false;
          state.underline = false;
        } else if (word === "uc" && param !== null && param >= 0) {
          state.uc = param;
        } else if (word === "u" && param !== null) {
          const codeUnit = param < 0 ? param + 65536 : param;
          appendText(String.fromCharCode(codeUnit));
          skipChars = state.uc;
        } else if (word === "emdash") {
          appendText("—");
        } else if (word === "endash") {
          appendText("–");
        } else if (word === "lquote") {
          appendText("‘");
        } else if (word === "rquote") {
          appendText("’");
        } else if (word === "ldblquote") {
          appendText("“");
        } else if (word === "rdblquote") {
          appendText("”");
        } else if (word === "bullet") {
          appendText("• ");
        }
        continue;
      }

      i += 1;
      continue;
    }

    flushHex();
    if (skipChars > 0) {
      skipChars -= 1;
    } else if (!state.skip) {
      appendText(ch);
    }
    i += 1;
  }

  flushHex();
  if (currentRuns.length) {
    paragraphs.push({ runs: currentRuns });
  }

  const plainLines = paragraphs.map(p => p.runs.map(r => r.text).join(""));
  const plainText = plainLines.join("\n").trim();
  const markdownText = paragraphs
    .map(p => p.runs.map(r => {
      if (!r.text) return "";
      let out = r.text;
      if (r.bold) out = `**${out}**`;
      if (r.italic) out = `*${out}*`;
      return out;
    }).join(""))
    .join("\n\n")
    .trim();

  return { codepage, paragraphs, plainText, markdownText };
}

// ---------------------------------------------------------------------------
// 7. EPUB 纯本地 ZIP/OPC 电子书阅读器（含 ZIP 炸弹/目录穿越/DOCTYPE 守卫）
// ---------------------------------------------------------------------------

const EPUB_MAX_ENTRIES = 5000;
const EPUB_MAX_PART_BYTES = 50 * 1024 * 1024;
const EPUB_MAX_TOTAL_BYTES = 300 * 1024 * 1024;
const EPUB_MAX_RATIO = 100;

export interface EpubChapter {
  index: number;
  id: string;
  href: string;
  title: string;
  html: string;
  plainText: string;
}

export interface OpenedEpubDocument {
  title: string;
  creator: string;
  chapters: EpubChapter[];
  outline: OutlineItem[];
  renderChapterHtml(chapterIndex: number): Promise<string>;
  getChapterPlainText(chapterIndex: number): Promise<string>;
  search(query: string, signal?: AbortSignal): Promise<SearchMatch[]>;
  dispose(): void;
}

function normalizeEpubPath(baseFile: string, relativeHref: string): string | null {
  const cleaned = relativeHref.split("#")[0].split("?")[0].trim();
  if (!cleaned || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) return null;
  let decoded = cleaned;
  try {
    decoded = decodeURIComponent(cleaned);
  } catch { /* keep */ }
  const baseParts = baseFile.split("/").slice(0, -1).filter(Boolean);
  const relParts = decoded.replace(/\\/g, "/").split("/");
  const stack = decoded.startsWith("/") ? [] : [...baseParts];
  for (const part of relParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!stack.length) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join("/");
}

function parseSafeXml(xmlText: string): Document {
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xmlText)) {
    throw new Error("XML_DOCTYPE_REJECTED");
  }
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    throw new Error("XML_PARSE_ERROR");
  }
  return doc;
}

const EPUB_IMAGE_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

export async function openEpubDocument(bytes: ArrayBuffer): Promise<OpenedEpubDocument> {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (entries.length > EPUB_MAX_ENTRIES) {
    throw new Error("EPUB_TOO_MANY_ENTRIES");
  }

  let totalExpanded = 0;
  for (const entry of entries) {
    const normalized = entry.name.replace(/\\/g, "/");
    if (normalized.startsWith("/") || normalized.split("/").includes("..")) {
      throw new Error("EPUB_PATH_TRAVERSAL");
    }
    if (!entry.dir && /\.zip$/i.test(normalized)) {
      throw new Error("EPUB_NESTED_ARCHIVE");
    }
    const rawData = (entry as unknown as { _data?: { compressedSize?: number; uncompressedSize?: number } })._data;
    const uncompressed = Number(rawData?.uncompressedSize ?? 0);
    const compressed = Math.max(1, Number(rawData?.compressedSize ?? 1));
    if (uncompressed > EPUB_MAX_PART_BYTES) throw new Error("EPUB_PART_TOO_LARGE");
    if (uncompressed > 1024 * 1024 && uncompressed / compressed > EPUB_MAX_RATIO) {
      throw new Error("EPUB_COMPRESSION_RATIO_EXCEEDED");
    }
    totalExpanded += uncompressed;
    if (totalExpanded > EPUB_MAX_TOTAL_BYTES) throw new Error("EPUB_TOTAL_TOO_LARGE");
  }

  const readTextPart = async (partPath: string): Promise<string> => {
    const entry = zip.file(partPath);
    if (!entry) throw new Error(`EPUB_MISSING_PART:${partPath}`);
    const u8 = await entry.async("uint8array");
    if (u8.byteLength > EPUB_MAX_PART_BYTES) throw new Error("EPUB_PART_TOO_LARGE");
    return new TextDecoder("utf-8", { fatal: false }).decode(u8);
  };

  // 1. 解析 META-INF/container.xml 找到 OPF 路径
  const containerXml = parseSafeXml(await readTextPart("META-INF/container.xml"));
  const rootfile = containerXml.getElementsByTagNameNS("*", "rootfile")[0] || containerXml.querySelector("rootfile");
  const opfPath = rootfile?.getAttribute("full-path")?.trim();
  if (!opfPath || opfPath.includes("..")) throw new Error("EPUB_INVALID_CONTAINER");

  // 2. 解析 OPF metadata / manifest / spine
  const opfXml = parseSafeXml(await readTextPart(opfPath));
  const titleEl = opfXml.getElementsByTagNameNS("*", "title")[0];
  const creatorEl = opfXml.getElementsByTagNameNS("*", "creator")[0];
  const title = (titleEl?.textContent || "").trim();
  const creator = (creatorEl?.textContent || "").trim();

  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  for (const item of Array.from(opfXml.getElementsByTagNameNS("*", "item"))) {
    const id = item.getAttribute("id") || "";
    const href = item.getAttribute("href") || "";
    if (!id || !href) continue;
    const resolved = normalizeEpubPath(opfPath, href);
    if (!resolved) continue;
    manifest.set(id, {
      href: resolved,
      mediaType: (item.getAttribute("media-type") || "").toLowerCase(),
      properties: (item.getAttribute("properties") || "").toLowerCase(),
    });
  }

  const spineItems: Array<{ id: string; href: string }> = [];
  for (const itemref of Array.from(opfXml.getElementsByTagNameNS("*", "itemref"))) {
    const idref = itemref.getAttribute("idref") || "";
    const entry = manifest.get(idref);
    if (entry && (entry.mediaType.includes("html") || entry.mediaType.includes("xml") || /\.(x?html?|htm)$/i.test(entry.href))) {
      spineItems.push({ id: idref, href: entry.href });
    }
  }
  if (!spineItems.length) throw new Error("EPUB_EMPTY_SPINE");

  // 3. 解析目录（优先 EPUB3 nav.xhtml，其次 EPUB2 toc.ncx）
  const hrefToChapterIndex = new Map<string, number>();
  spineItems.forEach((s, idx) => hrefToChapterIndex.set(s.href, idx));
  const outline: OutlineItem[] = [];
  const chapterTitles = new Map<number, string>();

  const navEntry = Array.from(manifest.values()).find(m => m.properties.split(/\s+/).includes("nav"));
  if (navEntry && zip.file(navEntry.href)) {
    try {
      const navText = await readTextPart(navEntry.href);
      const navDoc = new DOMParser().parseFromString(navText, "text/html");
      const navEl = navDoc.querySelector('nav[epub\\:type="toc"], nav[role="doc-toc"], nav');
      if (navEl) {
        const walk = (listEl: Element, level: number) => {
          for (const li of Array.from(listEl.children)) {
            if (li.tagName.toLowerCase() !== "li") continue;
            const a = li.querySelector(":scope > a");
            if (a) {
              const label = (a.textContent || "").trim();
              const targetHref = normalizeEpubPath(navEntry.href, a.getAttribute("href") || "");
              const pageIndex = targetHref ? hrefToChapterIndex.get(targetHref) : undefined;
              if (label && pageIndex !== undefined) {
                if (!chapterTitles.has(pageIndex)) chapterTitles.set(pageIndex, label);
                outline.push({ id: `epub-toc-${outline.length}`, title: label, level, pageIndex });
              }
            }
            const sub = li.querySelector(":scope > ol, :scope > ul");
            if (sub && outline.length < 400) walk(sub, Math.min(6, level + 1));
          }
        };
        const rootList = navEl.querySelector("ol, ul");
        if (rootList) walk(rootList, 1);
      }
    } catch { /* fallback to ncx */ }
  }

  if (!outline.length) {
    const ncxEntry = Array.from(manifest.values()).find(m => m.mediaType.includes("dtbncx") || /\.ncx$/i.test(m.href));
    if (ncxEntry && zip.file(ncxEntry.href)) {
      try {
        const ncxXml = parseSafeXml(await readTextPart(ncxEntry.href));
        const walkNcx = (parent: Element, level: number) => {
          for (const child of Array.from(parent.children)) {
            if (child.localName !== "navPoint") continue;
            const textEl = child.getElementsByTagNameNS("*", "text")[0];
            const contentEl = child.getElementsByTagNameNS("*", "content")[0];
            const label = (textEl?.textContent || "").trim();
            const src = contentEl?.getAttribute("src") || "";
            const targetHref = normalizeEpubPath(ncxEntry.href, src);
            const pageIndex = targetHref ? hrefToChapterIndex.get(targetHref) : undefined;
            if (label && pageIndex !== undefined) {
              if (!chapterTitles.has(pageIndex)) chapterTitles.set(pageIndex, label);
              outline.push({ id: `epub-ncx-${outline.length}`, title: label, level, pageIndex });
            }
            if (outline.length < 400) walkNcx(child, Math.min(6, level + 1));
          }
        };
        const navMap = ncxXml.getElementsByTagNameNS("*", "navMap")[0];
        if (navMap) walkNcx(navMap, 1);
      } catch { /* fallback to spine */ }
    }
  }

  const chapters: EpubChapter[] = spineItems.map((item, idx) => ({
    index: idx,
    id: item.id,
    href: item.href,
    title: chapterTitles.get(idx) || `Chapter ${idx + 1}`,
    html: "",
    plainText: "",
  }));

  if (!outline.length) {
    chapters.forEach(ch => {
      outline.push({ id: `epub-sp-${ch.index}`, title: ch.title, level: 1, pageIndex: ch.index });
    });
  }

  const blobUrls = new Map<string, string>();
  const loadedChapters = new Set<number>();

  async function resolveEmbeddedImageUrl(chapterHref: string, rawSrc: string): Promise<string | null> {
    const targetPath = normalizeEpubPath(chapterHref, rawSrc);
    if (!targetPath) return null;
    if (blobUrls.has(targetPath)) return blobUrls.get(targetPath)!;
    const entry = zip.file(targetPath);
    if (!entry) return null;
    const ext = targetPath.split(".").pop()?.toLowerCase() || "";
    const mime = EPUB_IMAGE_MIMES[ext];
    if (!mime || mime === "image/svg+xml") return null; // 不加载可执行 SVG
    const data = await entry.async("uint8array");
    if (data.byteLength > 20 * 1024 * 1024) return null;
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    blobUrls.set(targetPath, url);
    return url;
  }

  async function ensureChapterLoaded(chapterIndex: number): Promise<EpubChapter> {
    const ch = chapters[chapterIndex];
    if (!ch) throw new Error("EPUB_INVALID_CHAPTER");
    if (loadedChapters.has(chapterIndex)) return ch;
    const raw = await readTextPart(ch.href);
    const sanitized = sanitizeLocalHtmlDocument(raw);

    // 将 data-local-src 映射到 EPUB 内嵌图片 blob: URL
    const wrapper = new DOMParser().parseFromString(`<div id="epub-ch">${sanitized.html}</div>`, "text/html");
    const root = wrapper.getElementById("epub-ch")!;
    for (const img of Array.from(root.querySelectorAll("img[data-local-src]"))) {
      const rel = img.getAttribute("data-local-src") || "";
      const blob = await resolveEmbeddedImageUrl(ch.href, rel);
      img.removeAttribute("data-local-src");
      if (blob) img.setAttribute("src", blob);
      else img.setAttribute("data-image-blocked", "missing");
    }
    ch.html = root.innerHTML;
    ch.plainText = sanitized.plainText;
    if (ch.title === `Chapter ${chapterIndex + 1}` && sanitized.title) {
      ch.title = sanitized.title;
    }
    loadedChapters.add(chapterIndex);
    return ch;
  }

  return {
    title,
    creator,
    chapters,
    outline,
    async renderChapterHtml(chapterIndex: number) {
      const ch = await ensureChapterLoaded(chapterIndex);
      return ch.html;
    },
    async getChapterPlainText(chapterIndex: number) {
      const ch = await ensureChapterLoaded(chapterIndex);
      return ch.plainText;
    },
    async search(query: string, signal?: AbortSignal): Promise<SearchMatch[]> {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const matches: SearchMatch[] = [];
      for (let i = 0; i < chapters.length; i += 1) {
        if (signal?.aborted) return matches;
        const ch = await ensureChapterLoaded(i);
        const hay = ch.plainText;
        const lower = hay.toLowerCase();
        let pos = 0;
        let hitIdx = 0;
        while ((pos = lower.indexOf(q, pos)) !== -1) {
          const start = Math.max(0, pos - 24);
          const end = Math.min(hay.length, pos + q.length + 36);
          matches.push({
            pageIndex: i,
            index: hitIdx,
            label: `${ch.title}`,
            excerpt: hay.slice(start, end).replace(/\s+/g, " "),
          });
          hitIdx += 1;
          pos += q.length;
          if (matches.length >= 200) return matches;
        }
      }
      return matches;
    },
    dispose() {
      for (const url of blobUrls.values()) {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }
      blobUrls.clear();
    },
  };
}
