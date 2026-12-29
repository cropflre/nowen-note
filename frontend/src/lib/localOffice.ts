import JSZip from "jszip";
import { parseNumbering, renderMarker } from "@/office/parsers/numbering";
import { parseStyles, resolveHeadingLevel } from "@/office/parsers/styles";
import type { DegradationWarningCode, OutlineItem, SearchMatch } from "./documentAdapter";
import {
  BUILTIN_DATE_FORMAT_IDS,
  boundedPartReader,
  columnIndexFromRef,
  columnRef,
  excelSerialToIsoDate,
  looksLikeDateFormat,
  normalizeZipPath,
  rowIndexFromRef,
  workbookUses1904Dates,
} from "./sheetXlsx";

export type OfficeKind = "docx" | "xlsx" | "pptx";

export interface OfficeCellSelection {
  sheet: string;
  ref: string;
  value: string;
  formula?: string;
  readOnly: boolean;
}

export interface OfficePage {
  sheet?: string;
  title?: string;
  notes?: string;
  thumbnailText?: string;
  render(): HTMLElement;
}

export interface OfficePatch {
  target: string;
  text: string;
}

export interface OpenedOfficeDocument {
  kind: OfficeKind;
  pages: OfficePage[];
  outline: OutlineItem[];
  warnings: DegradationWarningCode[];
  aspectRatio?: number;
  hasFormulas?: boolean;
  exportCopy(): Promise<ArrayBuffer | null>;
  search(query: string, signal?: AbortSignal): Promise<SearchMatch[]>;
  getPatches(): OfficePatch[];
  applyPatches(patches: OfficePatch[]): number;
  dispose(): void;
}

export interface OpenOfficeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onCellSelect?: (cell: OfficeCellSelection) => void;
}

const MAX_ZIP_ENTRIES = 5000;
const MAX_SINGLE_PART_BYTES = 50 * 1024 * 1024;
const MAX_SINGLE_XML_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_EXPANDED_BYTES = 300 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 100;
const DEFAULT_PARSE_TIMEOUT_MS = 15_000;
const EMU_PER_PT = 12700;

const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: "#fef08a",
  green: "#bbf7d0",
  cyan: "#a5f3fc",
  magenta: "#f5d0fe",
  blue: "#bfdbfe",
  red: "#fecaca",
  darkBlue: "#1e3a8a",
  darkCyan: "#155e75",
  darkGreen: "#166534",
  darkMagenta: "#701a75",
  darkRed: "#991b1b",
  darkYellow: "#854d0e",
  darkGray: "#52525b",
  lightGray: "#e4e4e7",
  black: "#18181b",
  white: "#ffffff",
  none: "transparent",
};

function all(parent: Element | Document, tag: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS("*", tag));
}

function first(parent: Element | Document, tag: string): Element | undefined {
  return parent.getElementsByTagNameNS("*", tag)[0];
}

function childElements(parent: Element): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i += 1) out.push(parent.children[i]);
  return out;
}

function firstChild(parent: Element, tag: string): Element | undefined {
  for (let i = 0; i < parent.children.length; i += 1) {
    if (parent.children[i].localName === tag) return parent.children[i];
  }
  return undefined;
}

function attr(el: Element | undefined | null, names: string[]): string {
  if (!el) return "";
  for (const name of names) {
    const val = el.getAttribute(name);
    if (val !== null && val !== "") return val;
  }
  return "";
}

function relationId(node: Element, name = "id"): string | undefined {
  return Array.from(node.attributes).find(
    a => a.localName === name && a.namespaceURI?.endsWith("/relationships"),
  )?.value;
}

function validHexColor(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(cleaned)) return `#${cleaned.toLowerCase()}`;
  if (/^[0-9a-f]{8}$/i.test(cleaned)) return `#${cleaned.slice(2).toLowerCase()}`;
  return null;
}

function safeCssFont(raw: string): string {
  const cleaned = raw.replace(/["';{}<>\\]/g, "").trim().slice(0, 64);
  return cleaned ? `"${cleaned}", inherit` : "";
}

function xmlPart(bytes: Uint8Array): Document {
  if (bytes.byteLength > MAX_SINGLE_XML_BYTES) throw new Error("LIMIT");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("DOCTYPE");
  const xml = new DOMParser().parseFromString(source, "application/xml");
  if (first(xml, "parsererror")) throw new Error("XML");
  return xml;
}

function checkAborted(signal: AbortSignal | undefined, deadline: number): void {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (Date.now() > deadline) throw new Error("TIMEOUT");
}

function isUnsafeZipPath(name: string): boolean {
  if (!name || name.startsWith("/") || name.includes("\\") || name.includes("\0")) return true;
  return name.split("/").some(seg => seg === "..");
}

interface XlsxStyleInfo {
  numFmtId: number;
  formatCode: string;
  isDate: boolean;
  isPercent: boolean;
  currencySymbol: string | null;
  bold: boolean;
  italic: boolean;
  fontColor: string | null;
  fillColor: string | null;
  align: string | null;
  wrapText: boolean;
}

function parseXlsxStyles(doc: Document | null): XlsxStyleInfo[] {
  if (!doc) return [];
  const numFmtCodes = new Map<number, string>([
    [9, "0%"],
    [10, "0.00%"],
    [5, "$#,##0"],
    [6, "$#,##0"],
    [7, "$#,##0.00"],
    [8, "$#,##0.00"],
    [41, "#,##0"],
    [42, "$#,##0"],
    [43, "#,##0.00"],
    [44, "$#,##0.00"],
  ]);
  for (const nf of all(doc, "numFmt")) {
    const id = Number.parseInt(attr(nf, ["numFmtId"]), 10);
    const code = attr(nf, ["formatCode"]);
    if (Number.isFinite(id) && code) numFmtCodes.set(id, code);
  }

  const fonts: Array<{ bold: boolean; italic: boolean; color: string | null }> = [];
  const fontsRoot = first(doc, "fonts");
  if (fontsRoot) {
    for (const f of childElements(fontsRoot)) {
      if (f.localName !== "font") continue;
      const bEl = firstChild(f, "b");
      const iEl = firstChild(f, "i");
      const cEl = firstChild(f, "color");
      const bVal = attr(bEl, ["val"]).toLowerCase();
      const iVal = attr(iEl, ["val"]).toLowerCase();
      const rgb = validHexColor(attr(cEl, ["rgb"]));
      fonts.push({
        bold: Boolean(bEl) && bVal !== "0" && bVal !== "false",
        italic: Boolean(iEl) && iVal !== "0" && iVal !== "false",
        color: rgb && rgb !== "#000000" ? rgb : null,
      });
    }
  }

  const fills: Array<string | null> = [];
  const fillsRoot = first(doc, "fills");
  if (fillsRoot) {
    for (const fill of childElements(fillsRoot)) {
      if (fill.localName !== "fill") continue;
      const pf = firstChild(fill, "patternFill");
      const patternType = attr(pf, ["patternType"]).toLowerCase();
      if (patternType === "solid" && pf) {
        const fg = firstChild(pf, "fgColor");
        const rgb = validHexColor(attr(fg, ["rgb"]));
        fills.push(rgb && rgb !== "#ffffff" && rgb !== "#000000" ? rgb : null);
      } else {
        fills.push(null);
      }
    }
  }

  const out: XlsxStyleInfo[] = [];
  const xfsRoot = first(doc, "cellXfs");
  if (!xfsRoot) return out;
  for (const xf of childElements(xfsRoot)) {
    if (xf.localName !== "xf") continue;
    const numFmtId = Number.parseInt(attr(xf, ["numFmtId"]) || "0", 10) || 0;
    const fontId = Number.parseInt(attr(xf, ["fontId"]) || "0", 10) || 0;
    const fillId = Number.parseInt(attr(xf, ["fillId"]) || "0", 10) || 0;
    const code = numFmtCodes.get(numFmtId) || "";
    const isDate = BUILTIN_DATE_FORMAT_IDS.has(numFmtId) || (Boolean(code) && looksLikeDateFormat(code));
    const isPercent = !isDate && (numFmtId === 9 || numFmtId === 10 || /%/.test(code));
    const currencyMatch = !isDate ? code.match(/([¥￥$€£])/) : null;
    const alignEl = firstChild(xf, "alignment");
    const alignRaw = attr(alignEl, ["horizontal"]).toLowerCase();
    const align = ["left", "center", "right"].includes(alignRaw) ? alignRaw : null;
    const wrapText = attr(alignEl, ["wrapText"]) === "1" || attr(alignEl, ["wrapText"]).toLowerCase() === "true";
    const font = fonts[fontId];
    out.push({
      numFmtId,
      formatCode: code,
      isDate,
      isPercent,
      currencySymbol: currencyMatch ? currencyMatch[1] : null,
      bold: Boolean(font?.bold),
      italic: Boolean(font?.italic),
      fontColor: font?.color ?? null,
      fillColor: fills[fillId] ?? null,
      align,
      wrapText,
    });
  }
  return out;
}

function formatXlsxNumber(raw: string, style: XlsxStyleInfo | undefined, use1904: boolean): string {
  if (!raw || !style) return raw;
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  if (style.isDate) {
    return excelSerialToIsoDate(raw, use1904) || raw;
  }
  if (style.isPercent) {
    const decimals = style.formatCode.includes(".00") ? 2 : style.formatCode.includes(".0") ? 1 : 0;
    return `${(num * 100).toFixed(decimals)}%`;
  }
  if (style.currencySymbol) {
    const decimals = style.formatCode.includes(".00") ? 2 : 0;
    return `${style.currencySymbol}${num.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
  }
  if (style.formatCode.includes("#,##0")) {
    const decimals = style.formatCode.includes(".00") ? 2 : 0;
    return num.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  }
  return raw;
}

function parsePptThemeColors(doc: Document | null): Map<string, string> {
  const map = new Map<string, string>([
    ["dk1", "#1e293b"],
    ["tx1", "#1e293b"],
    ["lt1", "#ffffff"],
    ["bg1", "#ffffff"],
    ["dk2", "#334155"],
    ["tx2", "#334155"],
    ["lt2", "#f1f5f9"],
    ["bg2", "#f1f5f9"],
    ["accent1", "#4453c6"],
    ["accent2", "#0ea5e9"],
    ["accent3", "#10b981"],
    ["accent4", "#f59e0b"],
    ["accent5", "#8b5cf6"],
    ["accent6", "#ec4899"],
  ]);
  if (!doc) return map;
  const scheme = first(doc, "clrScheme");
  if (!scheme) return map;
  for (const child of childElements(scheme)) {
    const srgb = firstChild(child, "srgbClr");
    const sys = firstChild(child, "sysClr");
    const hex = validHexColor(attr(srgb, ["val"]) || attr(sys, ["lastClr"]));
    if (hex) map.set(child.localName, hex);
  }
  if (map.has("dk1")) map.set("tx1", map.get("dk1")!);
  if (map.has("lt1")) map.set("bg1", map.get("lt1")!);
  if (map.has("dk2")) map.set("tx2", map.get("dk2")!);
  if (map.has("lt2")) map.set("bg2", map.get("lt2")!);
  return map;
}

function resolveDrawingColor(container: Element | undefined | null, theme: Map<string, string>): string | null {
  if (!container) return null;
  const srgb = first(container, "srgbClr");
  if (srgb) return validHexColor(attr(srgb, ["val"]));
  const scheme = first(container, "schemeClr");
  if (scheme) {
    const key = attr(scheme, ["val"]);
    if (key && theme.has(key)) return theme.get(key)!;
  }
  return null;
}

// 仅展示白名单中的文字、表格、基本形状和内嵌位图。原始 XML 不作为 HTML 挂载，也不跟随外部关系。
export async function openOffice(
  kind: OfficeKind,
  bytes: ArrayBuffer,
  changed: () => void,
  options: OpenOfficeOptions = {},
): Promise<OpenedOfficeDocument> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_PARSE_TIMEOUT_MS);
  checkAborted(options.signal, deadline);

  const zip = await JSZip.loadAsync(bytes);
  checkAborted(options.signal, deadline);

  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) throw new Error("ZIP");

  const warnings = new Set<DegradationWarningCode>();
  let expanded = 0;
  for (const item of entries) {
    if ((item.unsafeOriginalName && item.unsafeOriginalName !== item.name) || isUnsafeZipPath(item.name)) {
      throw new Error("ZIP");
    }
    if (!item.dir && /\.zip$/i.test(item.name)) {
      throw new Error("ZIP");
    }
    if (/vbaProject\.bin$/i.test(item.name)) {
      warnings.add("macros");
    }
    const metadata = item as JSZip.JSZipObject & {
      _data?: { uncompressedSize?: number; compressedSize?: number };
    };
    const uSize = metadata._data?.uncompressedSize ?? 0;
    const cSize = metadata._data?.compressedSize ?? 0;
    if (uSize > MAX_SINGLE_PART_BYTES) throw new Error("LIMIT");
    if (uSize > 1024 * 1024 && cSize > 0 && uSize / cSize > MAX_COMPRESSION_RATIO) {
      throw new Error("ZIP_BOMB");
    }
    expanded += uSize;
    if (expanded > MAX_TOTAL_EXPANDED_BYTES) throw new Error("LIMIT");
  }

  const read = boundedPartReader(zip);
  const pages: OfficePage[] = [];
  const outline: OutlineItem[] = [];
  const edits = new Map<string, Document>();
  const images = new Map<string, string>();
  const patchMap = new Map<string, string>();
  const patchAppliers = new Map<string, (text: string) => void>();
  const pageSearchCorpus: Array<{ pageIndex: number; sheet?: string; entries: Array<{ text: string; ref?: string; elementId?: string }> }> = [];
  let hasFormulas = false;
  let slideAspectRatio: number | undefined;

  async function xml(partPath: string): Promise<Document> {
    checkAborted(options.signal, deadline);
    const data = await read(partPath);
    if (!data) throw new Error("MISSING");
    return xmlPart(data);
  }

  async function optionalXml(partPath: string): Promise<Document | null> {
    if (!zip.file(partPath)) return null;
    try {
      return await xml(partPath);
    } catch {
      return null;
    }
  }

  async function relations(part: string): Promise<Map<string, { target: string; type: string; external: boolean }>> {
    const paths = new Map<string, { target: string; type: string; external: boolean }>();
    const relsPath = part.replace(/([^/]+)$/, "_rels/$1.rels");
    if (!zip.file(relsPath)) return paths;
    for (const rel of all(await xml(relsPath), "Relationship")) {
      const id = rel.getAttribute("Id");
      const target = rel.getAttribute("Target") || "";
      const type = rel.getAttribute("Type") || "";
      const external = rel.getAttribute("TargetMode") === "External";
      if (!id || !target) continue;
      if (external) {
        if (/^https?:|^mailto:/i.test(target)) {
          paths.set(id, { target, type, external: true });
        }
        continue;
      }
      if (target.includes(":") || target.includes("\\")) continue;
      const normalized = normalizeZipPath(part, target);
      if (isUnsafeZipPath(normalized)) continue;
      paths.set(id, { target: normalized, type, external: false });
    }
    return paths;
  }

  async function resolveImageUrl(partPath: string): Promise<string | null> {
    if (!partPath || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(partPath)) return null;
    if (!images.has(partPath)) {
      const data = await read(partPath);
      if (!data) return null;
      const ext = partPath.split(".").pop()?.toLowerCase() || "png";
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg"
        : ext === "gif" ? "image/gif"
          : ext === "webp" ? "image/webp"
            : ext === "bmp" ? "image/bmp" : "image/png";
      images.set(partPath, URL.createObjectURL(new Blob([data.slice()], { type: mime })));
    }
    return images.get(partPath) || null;
  }

  function editable(
    node: HTMLElement,
    value: string,
    part: string,
    source: Element,
    patchKey: string,
    update: (text: string) => void,
  ) {
    node.textContent = value;
    node.classList.add("office-text");
    const apply = (text: string, markChanged: boolean) => {
      update(text);
      edits.set(part, source.ownerDocument);
      patchMap.set(patchKey, text);
      if (hasFormulas) warnings.add("formula-cache-stale");
      if (markChanged) changed();
    };
    patchAppliers.set(patchKey, text => {
      node.textContent = text;
      apply(text, false);
    });
    node.oninput = () => {
      apply(node.innerText ?? node.textContent ?? "", true);
    };
  }

  async function buildDocx(): Promise<void> {
    const part = "word/document.xml";
    const doc = await xml(part);
    if (doc.documentElement.localName !== "document") throw new Error("FORMAT");
    const body = first(doc, "body");
    if (!body || all(body, "p").length > 30000) throw new Error("LIMIT");

    const styleMap = parseStyles(await optionalXml("word/styles.xml"));
    const numberingMap = parseNumbering(await optionalXml("word/numbering.xml"));
    const rels = await relations(part);
    const counters = new Map<number, number[]>();

    // 检测未完整支持的特性并显式告知用户（不悄悄吞掉也不伪称完全保真）
    for (const el of all(body, "*")) {
      const ln = el.localName;
      if (ln === "ins" || ln === "del") warnings.add("tracked-changes");
      else if (ln === "commentRangeStart") warnings.add("comments");
      else if (ln === "anchor" || ln === "txbxContent") warnings.add("floating-objects");
      else if (ln === "fldChar" || ln === "fldSimple") warnings.add("complex-fields");
      else if (ln === "graphicData") {
        const uri = (el.getAttribute("uri") || "").toLowerCase();
        if (uri.includes("diagram") || uri.includes("chart")) warnings.add("charts-or-smartart");
      }
    }

    // 页面布局与页眉/页脚
    let headerText = "";
    let footerText = "";
    let pageWidthPt = 595;
    let marginPt = { top: 56, right: 56, bottom: 56, left: 56 };
    const sectPr = firstChild(body, "sectPr");
    if (sectPr) {
      const pgSz = firstChild(sectPr, "pgSz");
      const wTwip = Number.parseFloat(attr(pgSz, ["w:w", "w"]));
      if (Number.isFinite(wTwip) && wTwip > 2000) pageWidthPt = Math.min(1200, Math.max(360, wTwip / 20));
      const pgMar = firstChild(sectPr, "pgMar");
      if (pgMar) {
        const readMar = (k: string, fb: number) => {
          const v = Number.parseFloat(attr(pgMar, [`w:${k}`, k]));
          return Number.isFinite(v) && v >= 0 ? Math.min(144, Math.round(v / 20)) : fb;
        };
        marginPt = {
          top: readMar("top", 56),
          right: readMar("right", 56),
          bottom: readMar("bottom", 56),
          left: readMar("left", 56),
        };
      }
      for (const ref of childElements(sectPr)) {
        if (ref.localName !== "headerReference" && ref.localName !== "footerReference") continue;
        const rId = relationId(ref);
        const rel = rId ? rels.get(rId) : undefined;
        if (!rel || rel.external) continue;
        const hfDoc = await optionalXml(rel.target);
        const text = (hfDoc?.documentElement.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        if (ref.localName === "headerReference" && !headerText) headerText = text;
        if (ref.localName === "footerReference" && !footerText) footerText = text;
      }
    }

    const page = document.createElement("article");
    page.className = "word-page";
    page.style.maxWidth = `${Math.round(pageWidthPt * (96 / 72))}px`;
    page.style.padding = `${Math.round(marginPt.top * 0.9)}px ${Math.round(marginPt.right * 0.9)}px ${Math.round(marginPt.bottom * 0.9)}px ${Math.round(marginPt.left * 0.9)}px`;

    if (headerText) {
      const headerEl = document.createElement("div");
      headerEl.className = "office-page-header";
      headerEl.textContent = headerText;
      page.append(headerEl);
    }

    const searchEntries: Array<{ text: string; elementId?: string }> = [];
    let runCounter = 0;
    let headingCounter = 0;

    async function appendDrawing(drawing: Element, container: HTMLElement) {
      const blip = first(drawing, "blip");
      if (!blip) return;
      const rId = relationId(blip, "embed");
      const rel = rId ? rels.get(rId) : undefined;
      if (!rel || rel.external) return;
      const url = await resolveImageUrl(rel.target);
      if (!url) return;
      const img = document.createElement("img");
      img.src = url;
      const docPr = first(drawing, "docPr");
      img.alt = attr(docPr, ["descr", "title"]);
      const extent = first(drawing, "extent");
      const cx = Number.parseInt(attr(extent, ["cx"]), 10);
      const cy = Number.parseInt(attr(extent, ["cy"]), 10);
      if (Number.isFinite(cx) && cx > 0) img.style.width = `${Math.min(760, Math.round((cx / EMU_PER_PT) * (96 / 72)))}px`;
      if (Number.isFinite(cy) && cy > 0) img.style.maxHeight = `${Math.min(900, Math.round((cy / EMU_PER_PT) * (96 / 72)))}px`;
      container.append(img);
    }

    function computeListMarker(pPr: Element): { marker: string; ilvl: number } | null {
      const numPr = firstChild(pPr, "numPr");
      if (!numPr) return null;
      const ilvl = Number.parseInt(attr(firstChild(numPr, "ilvl"), ["w:val", "val"]) || "0", 10) || 0;
      const numId = Number.parseInt(attr(firstChild(numPr, "numId"), ["w:val", "val"]) || "0", 10);
      if (!Number.isFinite(numId) || numId === 0) return null;
      const levels = numberingMap.get(numId);
      if (!levels || !levels.length) return { marker: "•", ilvl };
      const safeIlvl = Math.max(0, Math.min(ilvl, levels.length - 1));
      const def = levels[safeIlvl];
      let c = counters.get(numId);
      if (!c) {
        c = new Array(levels.length).fill(0);
        counters.set(numId, c);
      }
      c[safeIlvl] = c[safeIlvl] === 0 ? def.start : c[safeIlvl] + 1;
      for (let i = safeIlvl + 1; i < c.length; i += 1) c[i] = 0;
      return { marker: renderMarker(def, c, levels), ilvl: safeIlvl };
    }

    function applyRunStyle(span: HTMLElement, run: Element) {
      const rPr = firstChild(run, "rPr");
      if (!rPr) return;
      const flag = (tag: string): boolean | undefined => {
        const el = firstChild(rPr, tag);
        if (!el) return undefined;
        const v = attr(el, ["w:val", "val"]).toLowerCase();
        if (v === "0" || v === "false" || v === "off") return false;
        return true;
      };
      if (flag("b")) span.style.fontWeight = "700";
      if (flag("i")) span.style.fontStyle = "italic";
      const decos: string[] = [];
      const uEl = firstChild(rPr, "u");
      if (uEl && attr(uEl, ["w:val", "val"]).toLowerCase() !== "none") decos.push("underline");
      if (flag("strike") || flag("dstrike")) decos.push("line-through");
      if (decos.length) span.style.textDecoration = decos.join(" ");
      const sz = Number.parseFloat(attr(firstChild(rPr, "sz"), ["w:val", "val"]));
      if (Number.isFinite(sz) && sz > 0) span.style.fontSize = `${Math.max(9, Math.min(72, sz / 2))}pt`;
      const color = validHexColor(attr(firstChild(rPr, "color"), ["w:val", "val"]));
      if (color) span.style.color = color;
      const hl = attr(firstChild(rPr, "highlight"), ["w:val", "val"]);
      if (hl && HIGHLIGHT_COLORS[hl]) span.style.backgroundColor = HIGHLIGHT_COLORS[hl];
      const rFonts = firstChild(rPr, "rFonts");
      const family = safeCssFont(attr(rFonts, ["w:eastAsia", "eastAsia", "w:ascii", "ascii", "w:hAnsi", "hAnsi"]));
      if (family) span.style.fontFamily = family;
    }

    async function appendRunChildren(run: Element, target: HTMLElement) {
      for (const child of childElements(run)) {
        if (child.localName === "br") {
          const brType = attr(child, ["w:type", "type"]).toLowerCase();
          if (brType === "page") {
            const sep = document.createElement("hr");
            sep.className = "office-page-break";
            target.append(sep);
          } else {
            target.append(document.createElement("br"));
          }
        } else if (child.localName === "tab") {
          target.append("\t");
        } else if (child.localName === "drawing") {
          await appendDrawing(child, target);
        } else if (child.localName === "t") {
          const span = document.createElement("span");
          applyRunStyle(span, run);
          const patchKey = `docx:t:${runCounter++}`;
          editable(span, child.textContent ?? "", part, child, patchKey, text => {
            child.textContent = text;
            child.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
          });
          target.append(span);
        }
      }
    }

    async function renderParagraph(p: Element, container: HTMLElement) {
      const pPr = firstChild(p, "pPr");
      if (pPr && firstChild(pPr, "pageBreakBefore")) {
        const sep = document.createElement("hr");
        sep.className = "office-page-break";
        container.append(sep);
      }

      const line = document.createElement("p");
      const styleId = pPr ? attr(firstChild(pPr, "pStyle"), ["w:val", "val"]) : "";
      const headingLevel = resolveHeadingLevel(styleId, styleMap);
      if (/^title$/i.test(styleId) || headingLevel === 1) line.className = "office-title";
      else if (headingLevel && headingLevel >= 2) line.className = `office-heading office-h${headingLevel}`;
      else if (/^heading/i.test(styleId)) line.className = "office-heading";

      if (pPr) {
        const jc = attr(firstChild(pPr, "jc"), ["w:val", "val"]).toLowerCase();
        const alignMap: Record<string, string> = { left: "left", start: "left", center: "center", right: "right", end: "right", both: "justify", justify: "justify" };
        if (alignMap[jc]) line.style.textAlign = alignMap[jc];

        const ind = firstChild(pPr, "ind");
        if (ind) {
          const left = Number.parseFloat(attr(ind, ["w:left", "left", "w:start", "start"]));
          const right = Number.parseFloat(attr(ind, ["w:right", "right", "w:end", "end"]));
          const firstLine = Number.parseFloat(attr(ind, ["w:firstLine", "firstLine"]));
          const hanging = Number.parseFloat(attr(ind, ["w:hanging", "hanging"]));
          if (Number.isFinite(left) && left > 0) line.style.paddingLeft = `${Math.round((left / 20) * (96 / 72))}px`;
          if (Number.isFinite(right) && right > 0) line.style.paddingRight = `${Math.round((right / 20) * (96 / 72))}px`;
          if (Number.isFinite(hanging) && hanging > 0) line.style.textIndent = `-${Math.round((hanging / 20) * (96 / 72))}px`;
          else if (Number.isFinite(firstLine) && firstLine > 0) line.style.textIndent = `${Math.round((firstLine / 20) * (96 / 72))}px`;
        }

        const sp = firstChild(pPr, "spacing");
        if (sp) {
          const before = Number.parseFloat(attr(sp, ["w:before", "before"]));
          const after = Number.parseFloat(attr(sp, ["w:after", "after"]));
          const lineSp = Number.parseFloat(attr(sp, ["w:line", "line"]));
          const rule = attr(sp, ["w:lineRule", "lineRule"]).toLowerCase() || "auto";
          if (Number.isFinite(before) && before >= 0) line.style.marginTop = `${Math.round(before / 20)}pt`;
          if (Number.isFinite(after) && after >= 0) line.style.marginBottom = `${Math.round(after / 20)}pt`;
          if (Number.isFinite(lineSp) && lineSp > 0) {
            line.style.lineHeight = rule === "exact" || rule === "atleast" ? `${Math.round(lineSp / 20)}pt` : String(Math.min(4, Math.max(1, lineSp / 240)));
          }
        }

        const shd = firstChild(pPr, "shd");
        const fill = validHexColor(attr(shd, ["w:fill", "fill"]));
        if (fill && fill !== "#ffffff") {
          line.style.backgroundColor = fill;
          line.style.padding = "4px 8px";
          line.style.borderRadius = "4px";
        }

        const listMarker = computeListMarker(pPr);
        if (listMarker) {
          line.classList.add("office-list-item");
          if (!ind) line.style.paddingLeft = `${(listMarker.ilvl + 1) * 22}px`;
          const markerSpan = document.createElement("span");
          markerSpan.className = "office-list-marker";
          markerSpan.textContent = listMarker.marker + " ";
          line.append(markerSpan);
        }
      }

      for (const child of childElements(p)) {
        if (child.localName === "r") {
          await appendRunChildren(child, line);
        } else if (child.localName === "hyperlink") {
          const rId = relationId(child);
          const rel = rId ? rels.get(rId) : undefined;
          const wrap = rel?.external && /^https?:|^mailto:/i.test(rel.target)
            ? Object.assign(document.createElement("a"), { href: rel.target, target: "_blank", rel: "noopener noreferrer" })
            : document.createElement("span");
          wrap.className = "office-link";
          for (const sub of childElements(child)) {
            if (sub.localName === "r") await appendRunChildren(sub, wrap);
          }
          line.append(wrap);
        }
      }

      const plainText = (line.textContent || "").trim();
      if (headingLevel && plainText) {
        const elementId = `docx-h-${++headingCounter}`;
        line.id = elementId;
        outline.push({ id: elementId, title: plainText, level: headingLevel, pageIndex: 0, elementId });
      }
      if (plainText) {
        if (!line.id) line.id = `docx-p-${searchEntries.length + 1}`;
        searchEntries.push({ text: plainText, elementId: line.id });
      }
      container.append(line);
    }

    async function renderTable(tbl: Element, container: HTMLElement) {
      const grid = document.createElement("table");
      grid.className = "office-table";

      // 解析列宽
      const tblGrid = firstChild(tbl, "tblGrid");
      if (tblGrid) {
        const colgroup = document.createElement("colgroup");
        for (const gc of childElements(tblGrid)) {
          if (gc.localName !== "gridCol") continue;
          const w = Number.parseFloat(attr(gc, ["w:w", "w"]));
          const col = document.createElement("col");
          if (Number.isFinite(w) && w > 0) col.style.width = `${Math.round((w / 20) * (96 / 72))}px`;
          colgroup.append(col);
        }
        if (colgroup.children.length) grid.append(colgroup);
      }

      // 两阶段收集处理 vMerge (rowSpan) + gridSpan (colSpan)
      type RawCell = { tc: Element; gridSpan: number; vMerge: "restart" | "continue" | null; rowSpan: number; skip: boolean };
      const rawRows: RawCell[][] = [];
      for (const tr of childElements(tbl)) {
        if (tr.localName !== "tr") continue;
        const rowCells: RawCell[] = [];
        for (const tc of childElements(tr)) {
          if (tc.localName !== "tc") continue;
          const tcPr = firstChild(tc, "tcPr");
          const gsRaw = Number.parseInt(attr(tcPr && firstChild(tcPr, "gridSpan"), ["w:val", "val"]) || "1", 10);
          const gridSpan = Number.isFinite(gsRaw) && gsRaw > 1 ? gsRaw : 1;
          const vmEl = tcPr && firstChild(tcPr, "vMerge");
          let vMerge: "restart" | "continue" | null = null;
          if (vmEl) {
            const v = attr(vmEl, ["w:val", "val"]).toLowerCase();
            vMerge = v === "restart" ? "restart" : "continue";
          }
          rowCells.push({ tc, gridSpan, vMerge, rowSpan: 1, skip: false });
        }
        rawRows.push(rowCells);
      }

      const starts = rawRows.map(row => {
        const cols: number[] = [];
        let cursor = 0;
        for (const c of row) {
          cols.push(cursor);
          cursor += c.gridSpan;
        }
        return cols;
      });
      for (let r = 0; r < rawRows.length; r += 1) {
        for (let c = 0; c < rawRows[r].length; c += 1) {
          const cell = rawRows[r][c];
          if (cell.vMerge !== "restart") continue;
          const colStart = starts[r][c];
          for (let r2 = r + 1; r2 < rawRows.length; r2 += 1) {
            const idx = starts[r2].indexOf(colStart);
            if (idx < 0) break;
            if (rawRows[r2][idx].vMerge !== "continue") break;
            rawRows[r2][idx].skip = true;
            cell.rowSpan += 1;
          }
        }
      }

      for (const row of rawRows) {
        const tr = grid.insertRow();
        for (const cell of row) {
          if (cell.skip) continue;
          const td = tr.insertCell();
          if (cell.gridSpan > 1) td.colSpan = cell.gridSpan;
          if (cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
          const tcPr = firstChild(cell.tc, "tcPr");
          const fill = validHexColor(attr(tcPr && firstChild(tcPr, "shd"), ["w:fill", "fill"]));
          if (fill && fill !== "#ffffff") td.style.backgroundColor = fill;
          for (const p of childElements(cell.tc)) {
            if (p.localName === "p") await renderParagraph(p, td);
          }
        }
      }
      container.append(grid);
    }

    for (const node of childElements(body)) {
      checkAborted(options.signal, deadline);
      if (node.localName === "p") await renderParagraph(node, page);
      else if (node.localName === "tbl") await renderTable(node, page);
    }

    if (footerText) {
      const footerEl = document.createElement("div");
      footerEl.className = "office-page-footer";
      footerEl.textContent = footerText;
      page.append(footerEl);
    }

    pageSearchCorpus.push({ pageIndex: 0, entries: searchEntries });
    pages.push({ title: "Document", render: () => page });
  }

  async function buildXlsx(): Promise<void> {
    const main = "xl/workbook.xml";
    const manifest = await xml(main);
    const workbookXmlText = new XMLSerializer().serializeToString(manifest);
    const use1904 = workbookUses1904Dates(workbookXmlText);
    const paths = await relations(main);
    const parts = all(manifest, "sheet");
    if (parts.length > 100) throw new Error("LIMIT");

    const strings = zip.file("xl/sharedStrings.xml")
      ? all(await xml("xl/sharedStrings.xml"), "si").map(si => all(si, "t").map(t => t.textContent ?? "").join(""))
      : [];
    const styles = parseXlsxStyles(await optionalXml("xl/styles.xml"));

    for (const name of Object.keys(zip.files)) {
      if (/^xl\/(?:charts|drawings)\//i.test(name)) warnings.add("charts-or-smartart");
      if (/^xl\/pivotTables\//i.test(name)) warnings.add("pivot-tables");
    }

    for (const item of parts) {
      checkAborted(options.signal, deadline);
      const rel = paths.get(relationId(item) ?? "");
      if (!rel || rel.external) throw new Error("RELATION");
      if (item.getAttribute("state")?.endsWith("idden")) continue;
      const part = rel.target;
      const doc = await xml(part);
      const data = first(doc, "sheetData");
      if (!data) throw new Error("SHEET");
      const sheet = item.getAttribute("name") || "Sheet";
      const protectedSheet = !!first(doc, "sheetProtection");
      if (first(doc, "conditionalFormatting")) warnings.add("conditional-formatting");

      // 列宽、行高、冻结窗格与合并单元格
      const colWidths = new Map<number, number>();
      for (const col of all(doc, "col")) {
        const min = Number.parseInt(col.getAttribute("min") || "0", 10);
        const max = Number.parseInt(col.getAttribute("max") || "0", 10);
        const w = Number.parseFloat(col.getAttribute("width") || "0");
        if (min > 0 && max >= min && Number.isFinite(w) && w > 0) {
          const px = Math.max(48, Math.min(420, Math.round(w * 7.5 + 12)));
          for (let c = min - 1; c < Math.min(max, 1000); c += 1) colWidths.set(c, px);
        }
      }
      const rowHeights = new Map<number, number>();
      const rows = new Map<number, Element>();
      for (const row of all(data, "row")) {
        const rNum = Number(row.getAttribute("r"));
        rows.set(rNum, row);
        const ht = Number.parseFloat(row.getAttribute("ht") || "0");
        if (Number.isFinite(ht) && ht > 0) rowHeights.set(rNum, Math.max(22, Math.min(260, Math.round(ht * (96 / 72)))));
      }

      const pane = first(doc, "pane");
      const frozenRows = pane && attr(pane, ["state"]) === "frozen" ? Math.min(10, Number.parseInt(attr(pane, ["ySplit"]) || "0", 10) || 0) : 0;
      const frozenCols = pane && attr(pane, ["state"]) === "frozen" ? Math.min(5, Number.parseInt(attr(pane, ["xSplit"]) || "0", 10) || 0) : 0;

      // 解析合并单元格
      const mergeMaster = new Map<string, { colSpan: number; rowSpan: number }>();
      const mergeCovered = new Set<string>();
      for (const mc of all(doc, "mergeCell")) {
        const ref = mc.getAttribute("ref") || "";
        const [startRef, endRef] = ref.split(":");
        if (!startRef || !endRef) continue;
        const c1 = columnIndexFromRef(startRef);
        const r1 = rowIndexFromRef(startRef);
        const c2 = columnIndexFromRef(endRef);
        const r2 = rowIndexFromRef(endRef);
        if (c1 < 0 || r1 < 0 || c2 < c1 || r2 < r1 || (c2 - c1 + 1) * (r2 - r1 + 1) > 10000) continue;
        mergeMaster.set(columnRef(c1) + (r1 + 1), { colSpan: c2 - c1 + 1, rowSpan: r2 - r1 + 1 });
        for (let rr = r1; rr <= r2; rr += 1) {
          for (let cc = c1; cc <= c2; cc += 1) {
            if (rr === r1 && cc === c1) continue;
            mergeCovered.add(columnRef(cc) + (rr + 1));
          }
        }
      }

      const textCells = new Set<string>();
      const cells = new Map<string, Element>();
      let height = 20;
      let width = 8;
      for (const cell of all(data, "c")) {
        const ref = cell.getAttribute("r") ?? "";
        if (!/^[A-Z]{1,3}[1-9]\d*$/.test(ref)) throw new Error("CELL");
        height = Math.max(height, rowIndexFromRef(ref) + 1);
        width = Math.max(width, columnIndexFromRef(ref) + 1);
        if (height > 20000 || width > 1000 || cells.size >= 200000) throw new Error("LIMIT");
        if (["s", "str", "inlineStr"].includes(cell.getAttribute("t") ?? "")) textCells.add(ref);
        if (first(cell, "f")) {
          hasFormulas = true;
          warnings.add("formula-no-recalc");
        }
        cells.set(ref, cell);
      }

      const make = (tag: string) => doc.createElementNS(data.namespaceURI, tag);
      function setCell(ref: string, rowNumber: number, col: number, value: string) {
        let row = rows.get(rowNumber);
        if (!row) {
          row = make("row");
          row.setAttribute("r", String(rowNumber));
          data!.insertBefore(row, Array.from(data!.children).find(r => Number(r.getAttribute("r")) > rowNumber) ?? null);
          rows.set(rowNumber, row);
        }
        let cell = cells.get(ref);
        if (!cell) {
          cell = make("c");
          cell.setAttribute("r", ref);
          row.insertBefore(cell, Array.from(row.children).find(c => columnIndexFromRef(c.getAttribute("r") ?? "") > col) ?? null);
          cells.set(ref, cell);
          first(doc, "dimension")?.setAttribute("ref", "A1:" + columnRef(width - 1) + height);
        }
        // 只更新当前单元格，不改共享字符串表，也不将普通文本升级为公式。
        const numeric = /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) && value.length <= 15 && !textCells.has(ref);
        cell.setAttribute("t", numeric ? "n" : "inlineStr");
        const textNode = make(numeric ? "v" : "t");
        textNode.textContent = value;
        if (numeric) cell.replaceChildren(textNode);
        else {
          textNode.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
          const inline = make("is");
          inline.append(textNode);
          cell.replaceChildren(inline);
        }
      }

      function displayValueForCell(cell: Element | undefined): { display: string; raw: string; formula?: string; style?: XlsxStyleInfo } {
        if (!cell) return { display: "", raw: "" };
        const type = cell.getAttribute("t") || "";
        const sIdx = Number.parseInt(cell.getAttribute("s") || "", 10);
        const style = Number.isFinite(sIdx) ? styles[sIdx] : undefined;
        const vText = first(cell, "v")?.textContent ?? "";
        const fEl = first(cell, "f");
        const formula = fEl ? (fEl.textContent ? `=${fEl.textContent}` : "=") : undefined;

        let display = "";
        if (type === "s") {
          display = strings[Number(vText)] ?? "";
        } else if (type === "inlineStr") {
          display = all(cell, "t").map(t => t.textContent ?? "").join("") || cell.textContent || "";
        } else if (type === "b") {
          display = vText === "1" ? "TRUE" : vText === "0" ? "FALSE" : vText;
        } else if (type === "e" || type === "str") {
          display = vText;
        } else if (type === "d") {
          display = vText.slice(0, 10);
        } else {
          display = vText ? formatXlsxNumber(vText, style, use1904) : "";
        }
        if (formula && !display) display = formula;
        return { display, raw: vText, formula, style };
      }

      // 预先注册当前 sheet 的文本检索索引 & 补丁恢复入口
      for (let y = 0; y < height; y += 50) {
        for (let x = 0; x < width; x += 26) {
          const right = Math.min(x + 26, width);
          const bottom = Math.min(y + 50, height);
          const range = columnRef(x) + (y + 1) + "–" + columnRef(right - 1) + bottom;
          const pageIndex = pages.length;
          const searchEntries: Array<{ text: string; ref?: string }> = [];
          for (let r = y + 1; r <= bottom; r += 1) {
            for (let c = x; c < right; c += 1) {
              const ref = columnRef(c) + r;
              const cell = cells.get(ref);
              if (!cell) continue;
              const { display, formula } = displayValueForCell(cell);
              if (display || formula) {
                searchEntries.push({ text: [display, formula].filter(Boolean).join(" "), ref });
              }
            }
          }
          pageSearchCorpus.push({ pageIndex, sheet, entries: searchEntries });

          pages.push({
            sheet,
            title: `${sheet} (${range})`,
            render() {
              const grid = document.createElement("table");
              grid.className = "sheet-page";
              const head = grid.insertRow();
              head.insertCell().textContent = range;
              for (let c = x; c < right; c += 1) {
                const th = head.insertCell();
                th.textContent = columnRef(c);
                const w = colWidths.get(c);
                if (w) th.style.minWidth = `${w}px`;
              }
              for (let r = y + 1; r <= bottom; r += 1) {
                const row = grid.insertRow();
                const rh = rowHeights.get(r);
                if (rh) row.style.height = `${rh}px`;
                const rowHead = row.insertCell();
                rowHead.textContent = String(r);
                if (y === 0 && r <= frozenRows) row.classList.add("sheet-row-frozen");

                for (let c = x; c < right; c += 1) {
                  const ref = columnRef(c) + r;
                  if (mergeCovered.has(ref)) continue;
                  const cell = cells.get(ref);
                  const td = row.insertCell();
                  td.setAttribute("aria-label", ref);
                  td.dataset.ref = ref;
                  if (x === 0 && c < frozenCols) td.classList.add("sheet-col-frozen");

                  const merge = mergeMaster.get(ref);
                  if (merge) {
                    const maxColSpan = Math.min(merge.colSpan, right - c);
                    const maxRowSpan = Math.min(merge.rowSpan, bottom - r + 1);
                    if (maxColSpan > 1) td.colSpan = maxColSpan;
                    if (maxRowSpan > 1) td.rowSpan = maxRowSpan;
                  }

                  const { display, formula, style } = displayValueForCell(cell);
                  if (style) {
                    if (style.bold) td.style.fontWeight = "600";
                    if (style.italic) td.style.fontStyle = "italic";
                    if (style.fontColor) td.style.color = style.fontColor;
                    if (style.fillColor) td.style.backgroundColor = style.fillColor;
                    if (style.align) td.style.textAlign = style.align;
                    if (style.wrapText) td.style.whiteSpace = "pre-wrap";
                  }

                  const isCellReadOnly = Boolean(formula || protectedSheet || merge);
                  if (formula) {
                    td.textContent = display;
                    td.title = formula;
                    td.dataset.formula = formula;
                    td.classList.add("sheet-cell-formula");
                  } else if (isCellReadOnly) {
                    td.textContent = display;
                  } else {
                    const patchKey = `xlsx:${sheet}:${ref}`;
                    editable(td, display, part, data!, patchKey, text => setCell(ref, r, c, text));
                  }

                  const notifySelect = () => {
                    options.onCellSelect?.({
                      sheet,
                      ref,
                      value: td.textContent ?? "",
                      formula,
                      readOnly: isCellReadOnly,
                    });
                  };
                  td.addEventListener("click", notifySelect);
                  td.addEventListener("focus", notifySelect);
                }
              }
              return grid;
            },
          });
        }
      }
    }
  }

  async function buildPptx(): Promise<void> {
    const main = "ppt/presentation.xml";
    const manifest = await xml(main);
    const paths = await relations(main);
    const parts = all(manifest, "sldId");
    if (parts.length > 500) throw new Error("LIMIT");

    // 真实画布宽高比 (p:sldSz cx cy)
    const sldSz = first(manifest, "sldSz");
    const slideCx = Number.parseInt(attr(sldSz, ["cx"]), 10) || 12192000;
    const slideCy = Number.parseInt(attr(sldSz, ["cy"]), 10) || 6858000;
    slideAspectRatio = slideCx > 0 && slideCy > 0 ? slideCx / slideCy : 16 / 9;

    // 主题色板
    const themeDoc = await optionalXml("ppt/theme/theme1.xml");
    const themeColors = parsePptThemeColors(themeDoc);

    for (const name of Object.keys(zip.files)) {
      if (/^ppt\/diagrams\//i.test(name)) warnings.add("charts-or-smartart");
      if (/^ppt\/charts\//i.test(name)) warnings.add("charts-or-smartart");
      if (/^ppt\/media\/.*\.(mp4|mov|wmv|mp3|wav|m4a)$/i.test(name)) warnings.add("media");
    }

    let slideIndex = 0;
    for (const item of parts) {
      checkAborted(options.signal, deadline);
      const rel = paths.get(relationId(item) ?? "");
      if (!rel || rel.external) throw new Error("RELATION");
      const part = rel.target;
      const doc = await xml(part);
      if (doc.documentElement.localName !== "sld") throw new Error("FORMAT");
      const spTree = first(doc, "spTree");
      if (!spTree || all(spTree, "p").length > 30000) throw new Error("LIMIT");

      if (first(doc, "timing") || first(doc, "transition")) warnings.add("animations");

      const slideRels = await relations(part);
      const currentSlideIdx = slideIndex++;

      // 演讲者备注（只读）
      let notesText = "";
      for (const sRel of slideRels.values()) {
        if (!sRel.external && sRel.type.includes("notesSlide")) {
          const notesDoc = await optionalXml(sRel.target);
          if (notesDoc) {
            const noteLines: string[] = [];
            for (const sp of all(notesDoc, "sp")) {
              const ph = attr(first(sp, "ph"), ["type"]).toLowerCase();
              if (ph === "sldnum" || ph === "sldimg") continue;
              const txt = all(sp, "t").map(t => t.textContent ?? "").join("").trim();
              if (txt) noteLines.push(txt);
            }
            notesText = noteLines.join("\n").trim();
          }
          break;
        }
      }

      // 背景色
      const bg = first(doc, "bg");
      const bgColor = resolveDrawingColor(bg && first(bg, "solidFill"), themeColors);

      // 检查是否含绝对坐标 xfrm（真实 PPTX 带 xfrm；最小测试样本不含 xfrm 走流式排版）
      const positionedNodes = childElements(spTree).filter(el => Boolean(first(el, "off") && first(el, "ext")));
      const useCanvasPositioning = positionedNodes.length > 0;

      const page = document.createElement("article");
      page.className = useCanvasPositioning ? "slide-page slide-positioned" : "slide-page";
      page.style.aspectRatio = `${slideCx} / ${slideCy}`;
      if (bgColor) page.style.backgroundColor = bgColor;

      const searchEntries: Array<{ text: string; elementId?: string }> = [];
      let runIdx = 0;
      let slideTitle = "";

      function renderSlideParagraph(p: Element, container: HTMLElement, isTitle = false) {
        const line = document.createElement("p");
        if (isTitle) line.className = "office-title";
        const pPr = firstChild(p, "pPr");
        const algn = attr(pPr, ["algn"]).toLowerCase();
        if (algn === "ctr") line.style.textAlign = "center";
        else if (algn === "r") line.style.textAlign = "right";
        else if (algn === "just") line.style.textAlign = "justify";
        if (pPr && (firstChild(pPr, "buChar") || firstChild(pPr, "buAutoNum"))) {
          line.classList.add("office-bullet");
        }
        for (const child of p.querySelectorAll("*")) {
          if (child.localName === "br") line.append(document.createElement("br"));
          if (child.localName === "tab") line.append("\t");
          if (child.localName !== "t") continue;
          const span = document.createElement("span");
          const run = child.parentElement!;
          const rPr = firstChild(run, "rPr");
          if (rPr) {
            if (rPr.getAttribute("b") === "1") span.style.fontWeight = "700";
            if (rPr.getAttribute("i") === "1") span.style.fontStyle = "italic";
            const u = rPr.getAttribute("u");
            if (u && u !== "none") span.style.textDecoration = "underline";
            const sz = Number.parseInt(rPr.getAttribute("sz") || "", 10);
            if (Number.isFinite(sz) && sz > 0) {
              // 以相对画布字号比例缩放，避免小窗口溢出
              span.style.fontSize = `${Math.max(10, Math.min(64, Math.round(sz / 100)))}px`;
            }
            const fillColor = resolveDrawingColor(firstChild(rPr, "solidFill"), themeColors);
            if (fillColor) span.style.color = fillColor;
          }
          const patchKey = `pptx:${currentSlideIdx}:${runIdx++}`;
          editable(span, child.textContent ?? "", part, child, patchKey, text => {
            child.textContent = text;
            child.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
          });
          line.append(span);
        }
        const txt = (line.textContent || "").trim();
        if (txt) {
          if (!slideTitle && (isTitle || searchEntries.length === 0)) slideTitle = txt;
          const elementId = `slide-${currentSlideIdx}-p-${searchEntries.length}`;
          line.id = elementId;
          searchEntries.push({ text: txt, elementId });
        }
        container.append(line);
      }

      function applyBoxPosition(el: HTMLElement, xmlNode: Element) {
        if (!useCanvasPositioning) return;
        const off = first(xmlNode, "off");
        const ext = first(xmlNode, "ext");
        if (!off || !ext) return;
        const x = Number.parseInt(off.getAttribute("x") || "0", 10);
        const y = Number.parseInt(off.getAttribute("y") || "0", 10);
        const cx = Number.parseInt(ext.getAttribute("cx") || "0", 10);
        const cy = Number.parseInt(ext.getAttribute("cy") || "0", 10);
        if (cx <= 0 || cy <= 0) return;
        el.classList.add("slide-box");
        el.style.left = `${Math.max(0, Math.min(98, (x / slideCx) * 100))}%`;
        el.style.top = `${Math.max(0, Math.min(98, (y / slideCy) * 100))}%`;
        el.style.width = `${Math.max(2, Math.min(100, (cx / slideCx) * 100))}%`;
        el.style.height = `${Math.max(2, Math.min(100, (cy / slideCy) * 100))}%`;
      }

      for (const node of childElements(spTree)) {
        const table = node.localName === "tbl" ? node : first(node, "tbl");
        if (table) {
          const wrap = document.createElement("div");
          applyBoxPosition(wrap, node);
          const grid = document.createElement("table");
          grid.className = "office-table";
          for (const row of all(table, "tr")) {
            const tr = grid.insertRow();
            for (const cell of all(row, "tc")) {
              const td = tr.insertCell();
              for (const p of all(cell, "p")) renderSlideParagraph(p, td, false);
            }
          }
          wrap.append(grid);
          page.append(wrap);
          continue;
        }

        if (node.localName === "pic") {
          const blip = first(node, "blip");
          const rId = blip ? relationId(blip, "embed") : undefined;
          const mediaRel = rId ? slideRels.get(rId) : undefined;
          if (mediaRel && !mediaRel.external) {
            const url = await resolveImageUrl(mediaRel.target);
            if (url) {
              const wrap = document.createElement("div");
              wrap.className = "slide-image-box";
              applyBoxPosition(wrap, node);
              const img = document.createElement("img");
              img.src = url;
              img.alt = attr(first(node, "cNvPr"), ["descr", "name"]);
              wrap.append(img);
              page.append(wrap);
            }
          }
          continue;
        }

        if (node.localName === "sp" || node.localName === "grpSp") {
          const spPr = firstChild(node, "spPr");
          const geom = attr(spPr && firstChild(spPr, "prstGeom"), ["prst"]).toLowerCase();
          const shapeFill = resolveDrawingColor(spPr && firstChild(spPr, "solidFill"), themeColors);
          const ln = spPr && firstChild(spPr, "ln");
          const strokeColor = resolveDrawingColor(ln && firstChild(ln, "solidFill"), themeColors);
          const placeholder = attr(first(node, "ph"), ["type"]).toLowerCase();
          const isTitle = /title/i.test(placeholder) || (!useCanvasPositioning && !page.children.length);
          const paragraphs = all(node, "p");

          if (useCanvasPositioning) {
            const box = document.createElement("div");
            box.className = "slide-shape";
            applyBoxPosition(box, node);
            if (shapeFill) box.style.backgroundColor = shapeFill;
            if (strokeColor) box.style.border = `1px solid ${strokeColor}`;
            if (geom === "roundrect") box.style.borderRadius = "10px";
            else if (geom === "ellipse") box.style.borderRadius = "50%";
            for (const p of paragraphs) renderSlideParagraph(p, box, isTitle);
            if (paragraphs.length || shapeFill || strokeColor) page.append(box);
          } else {
            for (const p of paragraphs) renderSlideParagraph(p, page, isTitle);
          }
        }
      }

      if (notesText) {
        searchEntries.push({ text: notesText });
      }
      pageSearchCorpus.push({ pageIndex: currentSlideIdx, entries: searchEntries });
      pages.push({
        title: slideTitle || `Slide ${currentSlideIdx + 1}`,
        notes: notesText || undefined,
        thumbnailText: slideTitle || searchEntries[0]?.text?.slice(0, 60) || "",
        render: () => page,
      });
    }
  }

  if (kind === "docx") await buildDocx();
  else if (kind === "xlsx") await buildXlsx();
  else await buildPptx();

  if (!pages.length) throw new Error("EMPTY");

  return {
    kind,
    pages,
    outline,
    get warnings() { return Array.from(warnings); },
    aspectRatio: slideAspectRatio,
    hasFormulas,
    async exportCopy() {
      if (!edits.size) return null;
      for (const [partPath, doc] of edits) {
        // 同一版本多次导出应产生相同字节，保留原条目时间戳且不新增目录条目。
        zip.file(partPath, new XMLSerializer().serializeToString(doc), {
          date: zip.file(partPath)!.date,
          createFolders: false,
        });
      }
      return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    },
    async search(query: string, signal?: AbortSignal): Promise<SearchMatch[]> {
      const needle = query.trim().toLowerCase();
      if (!needle) return [];
      const matches: SearchMatch[] = [];
      for (const bucket of pageSearchCorpus) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        for (const item of bucket.entries) {
          const hay = item.text.toLowerCase();
          let pos = hay.indexOf(needle);
          while (pos !== -1) {
            const start = Math.max(0, pos - 20);
            const end = Math.min(item.text.length, pos + needle.length + 30);
            matches.push({
              pageIndex: bucket.pageIndex,
              index: matches.length,
              label: bucket.sheet ? `${bucket.sheet} ${item.ref || ""}`.trim() : `#${bucket.pageIndex + 1}`,
              excerpt: item.text.slice(start, end),
              ref: item.ref,
              elementId: item.elementId,
            });
            if (matches.length >= 500) return matches;
            pos = hay.indexOf(needle, pos + needle.length);
          }
        }
      }
      return matches;
    },
    getPatches(): OfficePatch[] {
      return Array.from(patchMap.entries()).map(([target, text]) => ({ target, text }));
    },
    applyPatches(patches: OfficePatch[]): number {
      let applied = 0;
      for (const patch of patches) {
        const fn = patchAppliers.get(patch.target);
        if (fn) {
          fn(patch.text);
          applied += 1;
        }
      }
      return applied;
    },
    dispose() {
      for (const url of images.values()) {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }
      images.clear();
    },
  };
}
