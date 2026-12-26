import { parser as markdownParser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import i18n from "i18next";
import { api } from "@/lib/api";
import {
  createRoundTripPackageImportFile,
  importNotes,
  parseRoundTripPackageManifest,
  type PackageManifestPreview,
} from "@/lib/importService";
import {
  knowledgeTreeApi,
  type KnowledgeTreeNode,
} from "@/lib/knowledgeTreeApi";
import {
  getKnowledgeTreeExpansionScope,
  getKnowledgeTreeExpansionSnapshot,
  saveKnowledgeTreeExpansion,
} from "@/lib/knowledgeTreeExpansion";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { safeDecode } from "@/lib/obsidianPath";
import { computeMarkdownCodeMask } from "@/lib/markdownImportImages";
import { isNetworkError } from "@/lib/offlineQueue";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { remoteImageLocalizationApi } from "@/lib/remoteImageLocalizationApi";
import { toast } from "@/lib/toast";

const TREE_SELECTOR = '[data-nowen-knowledge-tree="embedded"]';
const TREE_NODE_SELECTOR = "[data-knowledge-tree-node-id]";
const ACTIVE_DROP_CLASS = "knowledge-tree-markdown-drop-target";
const TREE_CHANGED_EVENT = "nowen:knowledge-tree-changed";

export const MAX_MARKDOWN_DROP_FILES = 100;
export const MAX_MARKDOWN_DROP_FILE_SIZE = 20 * 1024 * 1024;
export const MAX_MARKDOWN_DROP_TOTAL_SIZE = 100 * 1024 * 1024;
export const MAX_MARKDOWN_ZIP_FILE_SIZE = 512 * 1024 * 1024;
const MAX_MARKDOWN_ZIP_ENTRIES = 2_000;
const MAX_MARKDOWN_ZIP_ASSET_BYTES = 512 * 1024 * 1024;

type ImportedMarkdownNote = Awaited<ReturnType<typeof api.getNote>>;

export interface MarkdownBatchImportFailure {
  name: string;
  reason: string;
}

export interface MarkdownBatchImportResult {
  imported: ImportedMarkdownNote[];
  failures: MarkdownBatchImportFailure[];
  importedCount?: number;
  cancelled?: boolean;
}

export function markdownBatchImportedCount(result: MarkdownBatchImportResult): number {
  return result.importedCount ?? result.imported.length;
}

let installed = false;
let importing = false;
let activeDropRow: HTMLElement | null = null;

export function isMarkdownDropFile(file: Pick<File, "name">): boolean {
  return /\.(?:md|markdown)$/i.test(String(file.name || "").trim());
}

export function isWordDropFile(file: Pick<File, "name">): boolean {
  return /\.docx$/i.test(String(file.name || "").trim());
}

export function isPptDropFile(file: Pick<File, "name">): boolean {
  return /\.pptx$/i.test(String(file.name || "").trim());
}

export function isSheetDropFile(file: Pick<File, "name">): boolean {
  return /\.(?:xlsx|csv)$/i.test(String(file.name || "").trim());
}

export function isMarkdownZipDropFile(file: Pick<File, "name">): boolean {
  return /\.zip$/i.test(String(file.name || "").trim());
}

export function isHtmlDropFile(file: Pick<File, "name">): boolean {
  return /\.html?$/i.test(String(file.name || "").trim());
}

export function markdownDropTitle(fileName: string): string {
  const normalized = String(fileName || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/\.(?:md|markdown)$/i, "")
    .trim();
  return normalized || i18n.t("quickImport.untitledMarkdown");
}

export function hasExternalFilePayload(dataTransfer: Pick<DataTransfer, "types" | "items">): boolean {
  if (Array.from(dataTransfer.types || []).some((type) => type === "Files")) return true;
  return Array.from(dataTransfer.items || []).some((item) => item.kind === "file");
}

export function markdownFilesFromDataTransfer(dataTransfer: Pick<DataTransfer, "files">): File[] {
  return Array.from(dataTransfer.files || []).filter(isMarkdownDropFile);
}

export function knowledgeTreeFilesFromDataTransfer(dataTransfer: Pick<DataTransfer, "files">): File[] {
  return Array.from(dataTransfer.files || []).filter((file) => (
    isMarkdownDropFile(file)
    || isMarkdownZipDropFile(file)
    || isWordDropFile(file)
    || isPptDropFile(file)
    || isSheetDropFile(file)
    || isHtmlDropFile(file)
  ));
}

/** 打开系统文件选择器，支持一次选择多个 Markdown 文件。 */
export function pickMarkdownFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.markdown,text/markdown,text/x-markdown";
    input.multiple = true;
    input.style.display = "none";
    document.body.appendChild(input);

    let settled = false;
    const cleanup = () => input.remove();
    input.onchange = () => {
      settled = true;
      const files = Array.from(input.files || []).filter(isMarkdownDropFile);
      cleanup();
      resolve(files);
    };
    input.oncancel = () => {
      if (settled) return;
      cleanup();
      resolve([]);
    };
    input.click();
  });
}

/** 打开系统文件选择器，支持一次选择多个 HTML 文件。 */
export function pickHtmlFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".html,.htm,text/html";
    input.multiple = true;
    input.style.display = "none";
    document.body.appendChild(input);

    let settled = false;
    input.onchange = () => {
      settled = true;
      const files = Array.from(input.files || []).filter(isHtmlDropFile);
      input.remove();
      resolve(files);
    };
    input.oncancel = () => {
      if (settled) return;
      input.remove();
      resolve([]);
    };
    input.click();
  });
}

/** 打开系统文件选择器，选择 Markdown + 附件 ZIP。 */
export function pickMarkdownZipFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".zip,application/zip";
    input.multiple = true;
    input.style.display = "none";
    document.body.appendChild(input);

    let settled = false;
    const cleanup = () => input.remove();
    input.onchange = () => {
      settled = true;
      const files = Array.from(input.files || []).filter(isMarkdownZipDropFile);
      cleanup();
      resolve(files);
    };
    input.oncancel = () => {
      if (settled) return;
      cleanup();
      resolve([]);
    };
    input.click();
  });
}

export function findKnowledgeTreeDropRow(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const row = target.closest<HTMLElement>(TREE_NODE_SELECTOR);
  if (!row || !row.closest(TREE_SELECTOR)) return null;
  return row;
}

function setActiveDropRow(row: HTMLElement | null): void {
  if (activeDropRow === row) return;
  activeDropRow?.classList.remove(ACTIVE_DROP_CLASS);
  activeDropRow = row;
  activeDropRow?.classList.add(ACTIVE_DROP_CLASS);
}

function clearActiveDropRow(): void {
  setActiveDropRow(null);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error || i18n.t("common.unknownError"));
}

interface KnowledgeTreeDropTarget {
  node: KnowledgeTreeNode;
  nodes: KnowledgeTreeNode[];
}

async function resolveTargetNode(nodeId: string): Promise<KnowledgeTreeDropTarget | null> {
  const [ownedResult, sharedResult] = await Promise.allSettled([
    knowledgeTreeApi.list(),
    knowledgeTreeApi.listShared(),
  ]);
  const nodes: KnowledgeTreeNode[] = [];
  if (ownedResult.status === "fulfilled") nodes.push(...ownedResult.value.nodes);
  if (sharedResult.status === "fulfilled") nodes.push(...sharedResult.value.nodes);
  if (nodes.length === 0) {
    const reason = ownedResult.status === "rejected"
      ? ownedResult.reason
      : sharedResult.status === "rejected"
        ? sharedResult.reason
        : new Error(i18n.t("quickImport.targetMissing"));
    throw reason;
  }
  const node = nodes.find((candidate) => candidate.id === nodeId);
  return node ? { node, nodes } : null;
}

async function readMarkdownFile(file: File): Promise<string> {
  if (file.size > MAX_MARKDOWN_DROP_FILE_SIZE) {
    throw new Error(i18n.t("quickImport.fileTooLarge", { size: formatBytes(MAX_MARKDOWN_DROP_FILE_SIZE) }));
  }
  const text = await file.text();
  return text.replace(/^\uFEFF/, "");
}

interface MarkdownImportDocument {
  title: string | null;
  content: string;
  targetFormat: "markdown" | "tiptap-json";
}

function parseFrontmatterValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"');
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function parseMarkdownImportDocument(source: string): MarkdownImportDocument {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { title: null, content: source, targetFormat: "markdown" };

  const metadata = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/);
    if (field) metadata.set(field[1].toLowerCase(), parseFrontmatterValue(field[2]));
  }

  const declaredFormat = (
    metadata.get("sourcecontentformat")
    || metadata.get("contentformat")
    || ""
  ).toLowerCase();
  const isNowenExport = Boolean(declaredFormat);
  const targetFormat = declaredFormat === "tiptap-json"
    || declaredFormat === "html"
    ? "tiptap-json"
    : "markdown";

  return {
    title: isNowenExport ? metadata.get("title")?.trim() || null : null,
    content: isNowenExport ? source.slice(match[0].length) : source,
    targetFormat,
  };
}

interface MarkdownZipDocument {
  path: string;
  fileName: string;
  imported: MarkdownImportDocument;
  assetPaths: string[];
}

interface MarkdownZipEntry {
  name: string;
  dir: boolean;
  unsafeOriginalName?: string;
  async(type: "string"): Promise<string>;
  async(type: "blob"): Promise<Blob>;
}

interface MarkdownZipArchive {
  kind: "markdown";
  entries: Map<string, MarkdownZipEntry>;
  documents: MarkdownZipDocument[];
}

interface NowenPackageZipArchive {
  kind: "nowen-package";
  manifest: PackageManifestPreview;
}

type InspectedMarkdownZipArchive = MarkdownZipArchive | NowenPackageZipArchive;

export interface MarkdownZipImportTarget {
  parentId: string | null;
  targetNotebookId?: string;
  workspaceId?: string;
  targetLabel?: string;
}

interface MarkdownLinkDestination {
  start: number;
  end: number;
  zipPath: string;
}

function normalizeZipEntryPath(rawPath: string): string {
  const unified = String(rawPath || "").normalize("NFC").replace(/\\/g, "/");
  if (!unified || unified.includes("\0")) throw new Error(i18n.t("quickImport.zipUnsafePath", { path: rawPath }));
  if (unified.startsWith("/") || /^[A-Za-z]:\//.test(unified)) {
    throw new Error(i18n.t("quickImport.zipUnsafePath", { path: rawPath }));
  }
  const segments = unified.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..")) {
    throw new Error(i18n.t("quickImport.zipUnsafePath", { path: rawPath }));
  }
  return segments.join("/");
}

function resolveZipReferencePath(
  markdownPath: string,
  rawTarget: string,
): { relative: string; fromRoot: string | null } | null {
  const target = rawTarget.trim();
  if (!target || target.startsWith("#")) return null;
  if (/^(?:blob|file):/i.test(target) || /^[A-Za-z]:[\\/]/.test(target)) {
    throw new Error(i18n.t("quickImport.zipLocalAttachment", { path: target }));
  }
  if (/^\/?api\/attachments\//i.test(target)) {
    throw new Error(i18n.t("quickImport.zipServerAttachment", { path: target }));
  }
  if (/^(?:https?:)?\/\//i.test(target)) {
    if (/\/api\/attachments\//i.test(target)) {
      throw new Error(i18n.t("quickImport.zipServerAttachment", { path: target }));
    }
    return null;
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/i.test(target)) return null;
  const decoded = safeDecode(target.split(/[?#]/, 1)[0])
    .normalize("NFC")
    .replace(/\\([ ()[\]#%_+*!'"])/g, "$1")
    .replace(/\\/g, "/");
  if (decoded.startsWith("/") || /^[A-Za-z]:\//.test(decoded)) {
    throw new Error(i18n.t("quickImport.zipOutsideAttachment", { path: target }));
  }
  const targetSegments = decoded.split("/").filter((segment) => segment && segment !== ".");
  const relative = joinZipReferencePath(markdownPath.split("/").slice(0, -1), targetSegments);
  if (relative === null) throw new Error(i18n.t("quickImport.zipOutsideAttachment", { path: target }));
  return { relative, fromRoot: joinZipReferencePath([], targetSegments) };
}

function joinZipReferencePath(resolvedSegments: string[], targetSegments: string[]): string | null {
  for (const segment of targetSegments) {
    if (segment === "..") {
      if (resolvedSegments.length === 0) return null;
      resolvedSegments.pop();
    } else {
      resolvedSegments.push(segment);
    }
  }
  return resolvedSegments.join("/");
}

function findZipEntryKey(
  candidatePath: string,
  entries: ReadonlyMap<string, MarkdownZipEntry>,
  lowerIndex: ReadonlyMap<string, string | null>,
): string | null {
  if (entries.has(candidatePath)) return candidatePath;
  return lowerIndex.get(candidatePath.toLowerCase()) ?? null;
}

function markdownDestinationCandidates(inner: string): Array<{ start: number; end: number }> {
  const leading = inner.length - inner.trimStart().length;
  const trimmed = inner.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("<")) {
    const closing = trimmed.indexOf(">");
    if (closing > 1) return [{ start: leading + 1, end: leading + closing }];
  }

  const candidates = [{ start: leading, end: leading + trimmed.length }];
  const withTitle = trimmed.match(/^(.+?)(\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))$/);
  if (withTitle) candidates.unshift({ start: leading, end: leading + withTitle[1].length });
  return candidates;
}

function findCommonZipTopDir(entries: ReadonlyMap<string, MarkdownZipEntry>): string | null {
  let topDir: string | null = null;
  for (const key of entries.keys()) {
    const slash = key.indexOf("/");
    if (slash <= 0) return null;
    const prefix = key.slice(0, slash);
    if (topDir === null) topDir = prefix;
    else if (topDir !== prefix) return null;
  }
  return topDir;
}

function locateMarkdownDestination(
  inner: string,
  markdownPath: string,
  entries: ReadonlyMap<string, MarkdownZipEntry>,
  lowerIndex: ReadonlyMap<string, string | null>,
  commonTopDir: string | null,
  isImage: boolean,
): MarkdownLinkDestination | null {
  let fallback: MarkdownLinkDestination | null = null;
  for (const candidate of markdownDestinationCandidates(inner)) {
    const rawTarget = inner.slice(candidate.start, candidate.end);
    const paths = resolveZipReferencePath(markdownPath, rawTarget);
    if (!paths) return null;
    const directHit = findZipEntryKey(paths.relative, entries, lowerIndex);
    if (directHit) return { ...candidate, zipPath: directHit };
    // 回退按压缩包根目录匹配（适配 Obsidian 相对仓库根路径，如子目录文章引用 assets/1.png）。
    const rootHit = paths.fromRoot ? findZipEntryKey(paths.fromRoot, entries, lowerIndex) : null;
    if (rootHit) return { ...candidate, zipPath: rootHit };
    // 若压缩包整体包了一层外层目录（如 export/sub/note.md 引用 assets/1.png 实际在 export/assets/1.png）
    if (commonTopDir && paths.fromRoot && !paths.fromRoot.startsWith(`${commonTopDir}/`)) {
      const topHit = findZipEntryKey(`${commonTopDir}/${paths.fromRoot}`, entries, lowerIndex);
      if (topHit) return { ...candidate, zipPath: topHit };
    }
    // 图片兜底：压缩包内仅存在唯一同名文件时自动匹配
    if (isImage && paths.fromRoot) {
      const base = paths.fromRoot.split("/").pop()?.toLowerCase();
      if (base) {
        const suffix = `/${base}`;
        const matches = Array.from(entries.keys()).filter((key) => {
          const lower = key.toLowerCase();
          return lower === base || lower.endsWith(suffix);
        });
        if (matches.length === 1) return { ...candidate, zipPath: matches[0] };
      }
    }
    fallback ||= { ...candidate, zipPath: paths.relative };
  }
  return fallback;
}

function scanMarkdownLinksAndImages(
  markdown: string,
  codeMask: Uint8Array,
): Array<{ start: number; end: number; prefix: string; inner: string; isImage: boolean }> {
  const results: Array<{ start: number; end: number; prefix: string; inner: string; isImage: boolean }> = [];
  const len = markdown.length;
  let i = 0;

  while (i < len) {
    const bracket = markdown.indexOf("[", i);
    if (bracket < 0) break;
    const isImage = bracket > 0 && markdown[bracket - 1] === "!" && !(bracket > 1 && markdown[bracket - 2] === "\\");
    const start = isImage ? bracket - 1 : bracket;
    if (codeMask[start] || (!isImage && bracket > 0 && markdown[bracket - 1] === "\\")) {
      i = bracket + 1;
      continue;
    }
    // 跳过 [[...]] / ![[...]]
    if (markdown[bracket + 1] === "[") {
      i = bracket + 2;
      continue;
    }

    let j = bracket + 1;
    let labelEnd = -1;
    while (j < len && markdown[j] !== "\n" && markdown[j] !== "\r") {
      if (markdown[j] === "\\" && j + 1 < len) {
        j += 2;
        continue;
      }
      if (markdown[j] === "]") {
        labelEnd = j;
        break;
      }
      j += 1;
    }
    if (labelEnd < 0 || markdown[labelEnd + 1] !== "(") {
      i = bracket + 1;
      continue;
    }

    const innerStart = labelEnd + 2;
    let k = innerStart;
    let parenDepth = 1;
    let inAngle = false;
    let quote: string | null = null;
    let closeParen = -1;

    while (k < len && markdown[k] !== "\n" && markdown[k] !== "\r") {
      const ch = markdown[k];
      if (ch === "\\" && k + 1 < len) {
        k += 2;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = null;
      } else if (inAngle) {
        if (ch === ">") inAngle = false;
      } else {
        if (ch === "<" && k === innerStart) {
          inAngle = true;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "(") {
          parenDepth += 1;
        } else if (ch === ")") {
          parenDepth -= 1;
          if (parenDepth === 0) {
            closeParen = k;
            break;
          }
        }
      }
      k += 1;
    }

    if (closeParen < 0) {
      i = bracket + 1;
      continue;
    }

    results.push({
      start,
      end: closeParen + 1,
      prefix: markdown.slice(start, labelEnd + 1),
      inner: markdown.slice(innerStart, closeParen),
      isImage,
    });
    i = closeParen + 1;
  }

  return results;
}

function isRequiredPackagedAsset(zipPath: string, isImage: boolean): boolean {
  if (isImage) return true;
  if (/(?:^|\/)(?:assets?|images?|files?)\//i.test(zipPath)) return true;
  const extension = zipPath.split("/").pop()?.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
  return Boolean(extension && !["md", "markdown", "html", "htm"].includes(extension));
}

function resolveObsidianWikiAsset(
  markdownPath: string,
  rawTarget: string,
  entries: ReadonlyMap<string, MarkdownZipEntry>,
  lowerIndex: ReadonlyMap<string, string | null>,
): string | null {
  const cleaned = safeDecode(rawTarget.trim()).normalize("NFC").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || cleaned.startsWith("/") || cleaned.split("/").some((part) => part === "..")) return null;
  if (/\.(?:md|markdown)$/i.test(cleaned)) return null;
  const baseDir = markdownPath.split("/").slice(0, -1).join("/");
  const sameDir = baseDir ? `${baseDir}/${cleaned}` : cleaned;
  const direct = findZipEntryKey(sameDir, entries, lowerIndex) ?? findZipEntryKey(cleaned, entries, lowerIndex);
  if (direct) return direct;
  const suffix = `/${cleaned.toLowerCase()}`;
  const matches = Array.from(entries.keys()).filter((key) => key.toLowerCase().endsWith(suffix));
  if (matches.length === 1) return matches[0];
  return null;
}

function transformMarkdownZipReferences(
  markdown: string,
  markdownPath: string,
  entries: ReadonlyMap<string, MarkdownZipEntry>,
  replacements?: ReadonlyMap<string, string>,
): { content: string; assetPaths: string[] } {
  const assetPaths = new Set<string>();
  const lowerIndex = new Map<string, string | null>();
  for (const key of entries.keys()) {
    const lower = key.toLowerCase();
    lowerIndex.set(lower, lowerIndex.has(lower) ? null : key);
  }
  const commonTopDir = findCommonZipTopDir(entries);

  const codeMask = computeMarkdownCodeMask(markdown);
  const links = scanMarkdownLinksAndImages(markdown, codeMask);
  let withLinks = markdown;
  if (links.length > 0) {
    const parts: string[] = [];
    let cursor = 0;
    for (const item of links) {
      parts.push(markdown.slice(cursor, item.start));
      const destination = locateMarkdownDestination(
        item.inner,
        markdownPath,
        entries,
        lowerIndex,
        commonTopDir,
        item.isImage,
      );
      if (!destination) {
        parts.push(markdown.slice(item.start, item.end));
        cursor = item.end;
        continue;
      }
      const entry = entries.get(destination.zipPath);
      if (!entry || entry.dir) {
        if (isRequiredPackagedAsset(destination.zipPath, item.isImage)) {
          throw new Error(i18n.t("quickImport.zipMissingAttachment", { path: destination.zipPath }));
        }
        parts.push(markdown.slice(item.start, item.end));
        cursor = item.end;
        continue;
      }
      if (/\.(?:md|markdown)$/i.test(destination.zipPath)) {
        parts.push(markdown.slice(item.start, item.end));
        cursor = item.end;
        continue;
      }

      assetPaths.add(destination.zipPath);
      const replacement = replacements?.get(destination.zipPath);
      if (!replacement) {
        parts.push(markdown.slice(item.start, item.end));
      } else {
        const nextInner = `${item.inner.slice(0, destination.start)}${replacement}${item.inner.slice(destination.end)}`;
        parts.push(`${item.prefix}(${nextInner})`);
      }
      cursor = item.end;
    }
    parts.push(markdown.slice(cursor));
    withLinks = parts.join("");
  }

  // 扫描并替换 Markdown 中内嵌的 HTML <img src="...">（常见于 Typora / 语雀 / 思源导出的定宽图片）
  let withHtmlImages = withLinks;
  if (/<img\b/i.test(withHtmlImages)) {
    const htmlCodeMask = computeMarkdownCodeMask(withHtmlImages);
    withHtmlImages = withHtmlImages.replace(/<img\b[^>]*>/gi, (tag: string, offset: number) => {
      if (htmlCodeMask[offset]) return tag;
      return tag.replace(
        /(\ssrc\s*=\s*)(["'])([^"']+)(\2)/i,
        (attrMatch, prefix: string, quote: string, rawSrc: string, suffix: string) => {
          const destination = locateMarkdownDestination(
            rawSrc,
            markdownPath,
            entries,
            lowerIndex,
            commonTopDir,
            true,
          );
          if (!destination) return attrMatch;
          const entry = entries.get(destination.zipPath);
          if (!entry || entry.dir) return attrMatch;
          assetPaths.add(destination.zipPath);
          const replacement = replacements?.get(destination.zipPath);
          if (!replacement) return attrMatch;
          return `${prefix}${quote}${replacement}${suffix}`;
        },
      );
    });
  }

  if (!withHtmlImages.includes("![[")) return { content: withHtmlImages, assetPaths: Array.from(assetPaths) };
  // 保留代码示例里的字面写法；嵌入改写放在普通链接扫描之后。
  const syntax = markdownParser.parse(withHtmlImages);
  const content = withHtmlImages.replace(/!\[\[([^[\]\r\n]+?)\]\]/g, (fullMatch, inner: string, offset: number) => {
    for (let node: SyntaxNode | null = syntax.resolve(offset, 1); node; node = node.parent) {
      if (["FencedCode", "CodeBlock", "InlineCode"].includes(node.name)) return fullMatch;
    }
    const [targetWithAnchor, ...aliasParts] = inner.split("|");
    const target = targetWithAnchor.split("#", 1)[0].trim();
    if (!target) return fullMatch;
    const resolved = resolveObsidianWikiAsset(markdownPath, target, entries, lowerIndex);
    if (!resolved) return fullMatch;
    assetPaths.add(resolved);
    const replacement = replacements?.get(resolved);
    if (!replacement) return fullMatch;
    const alias = aliasParts.join("|").trim();
    const label = alias && !/^\d+(?:x\d+)?$/.test(alias) ? alias : (resolved.split("/").pop() || target);
    const isImage = mimeTypeForZipAsset(resolved).startsWith("image/");
    return `${isImage ? "!" : ""}[${label.replace(/([\\[\]])/g, "\\$1")}](${replacement})`;
  });

  return { content, assetPaths: Array.from(assetPaths) };
}

function mimeTypeForZipAsset(fileName: string): string {
  const extension = fileName.split(".").pop()?.toLowerCase() || "";
  const byExtension: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    jpe: "image/jpeg",
    jfif: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    bmp: "image/bmp",
    avif: "image/avif",
    ico: "image/x-icon",
    pdf: "application/pdf",
    zip: "application/zip",
    txt: "text/plain",
    csv: "text/csv",
    json: "application/json",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    mp4: "video/mp4",
    webm: "video/webm",
  };
  return byExtension[extension] || "application/octet-stream";
}

async function readMarkdownZip(file: File): Promise<InspectedMarkdownZipArchive> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(file);
  const manifestEntry = zip.file("manifest.json");
  if (manifestEntry) {
    const manifest = parseRoundTripPackageManifest(await manifestEntry.async("string"));
    // Markdown round-trip 包同时包含给用户阅读的 Markdown 与 notes/* 私有正文。
    // 必须在枚举 Markdown 前整体分流，避免重复导入并保留服务端附件 ID 重映射契约。
    if (manifest) return { kind: "nowen-package", manifest };
  }

  if (file.size > MAX_MARKDOWN_ZIP_FILE_SIZE) {
    throw new Error(i18n.t("quickImport.zipTooLarge", { size: formatBytes(MAX_MARKDOWN_ZIP_FILE_SIZE) }));
  }
  const zipEntries = Object.values(zip.files);
  if (zipEntries.length > MAX_MARKDOWN_ZIP_ENTRIES) {
    throw new Error(i18n.t("quickImport.zipTooManyEntries", { count: MAX_MARKDOWN_ZIP_ENTRIES }));
  }

  const entries = new Map<string, MarkdownZipEntry>();
  for (const entry of zipEntries) {
    const originalPath = entry.unsafeOriginalName || entry.name;
    const normalizedPath = normalizeZipEntryPath(originalPath);
    if (!normalizedPath || entry.dir) continue;
    if (entries.has(normalizedPath)) throw new Error(i18n.t("quickImport.zipDuplicatePath", { path: normalizedPath }));
    entries.set(normalizedPath, entry);
  }

  const markdownEntries = Array.from(entries.entries()).filter(([entryPath]) => /\.(?:md|markdown)$/i.test(entryPath));
  if (markdownEntries.length === 0) throw new Error(i18n.t("quickImport.zipNoMarkdown"));
  if (markdownEntries.length > MAX_MARKDOWN_DROP_FILES) {
    throw new Error(i18n.t("quickImport.zipTooManyMarkdown", { count: MAX_MARKDOWN_DROP_FILES }));
  }

  const documents: MarkdownZipDocument[] = [];
  for (const [entryPath, entry] of markdownEntries) {
    const source = (await entry.async("string")).replace(/^\uFEFF/, "");
    if (new Blob([source]).size > MAX_MARKDOWN_DROP_FILE_SIZE) {
      throw new Error(`${entryPath}: ${i18n.t("quickImport.fileTooLarge", { size: formatBytes(MAX_MARKDOWN_DROP_FILE_SIZE) })}`);
    }
    const imported = parseMarkdownImportDocument(source);
    const references = transformMarkdownZipReferences(imported.content, entryPath, entries);
    documents.push({
      path: entryPath,
      fileName: entryPath.split("/").pop() || entryPath,
      imported,
      assetPaths: references.assetPaths,
    });
  }
  return { kind: "markdown", entries, documents };
}

function normalizeMarkdownZipImportTarget(
  target: string | null | MarkdownZipImportTarget,
): MarkdownZipImportTarget {
  return typeof target === "object" && target !== null
    ? target
    : { parentId: target };
}

async function importNowenPackageZip(
  file: File,
  manifest: PackageManifestPreview,
  target: MarkdownZipImportTarget,
): Promise<MarkdownBatchImportResult> {
  if (target.parentId && !target.targetNotebookId) {
    throw new Error(i18n.t("quickImport.packageNeedsFolder"));
  }

  let progressMessage = i18n.t("quickImport.packageFailed");
  const packageEntry = createRoundTripPackageImportFile(file, manifest);
  const result = await importNotes(
    [packageEntry],
    target.targetNotebookId,
    (progress) => { progressMessage = progress.message; },
    {
      workspaceId: target.workspaceId,
      targetLabel: target.targetLabel,
    },
  );
  if (!result.success) {
    if (progressMessage.startsWith("已取消导入")) {
      return { imported: [], failures: [], importedCount: 0, cancelled: true };
    }
    throw new Error(progressMessage.replace(/^导入失败：/, "") || i18n.t("quickImport.packageFailed"));
  }
  if (result.count <= 0) throw new Error(i18n.t("quickImport.packageEmpty"));

  window.dispatchEvent(new CustomEvent(TREE_CHANGED_EVENT, {
    detail: { reason: "roundtrip-markdown-package-imported", imported: result.count },
  }));
  return { imported: [], failures: [], importedCount: result.count };
}

async function importMarkdownZipDocument(
  document: MarkdownZipDocument,
  archive: MarkdownZipArchive,
  parentId: string | null,
  extractedBytes: { value: number },
): Promise<ImportedMarkdownNote> {
  const title = document.imported.title || markdownDropTitle(document.fileName);
  const isRichText = document.imported.targetFormat === "tiptap-json";
  const uploadedIds: string[] = [];
  let createdNode: KnowledgeTreeNode | null = null;

  try {
    createdNode = await knowledgeTreeApi.create({
      parentId,
      nodeType: isRichText ? "note" : "markdown",
      title,
    });
    const replacements = new Map<string, string>();
    for (const assetPath of document.assetPaths) {
      const entry = archive.entries.get(assetPath);
      if (!entry) throw new Error(i18n.t("quickImport.zipMissingAttachment", { path: assetPath }));
      const blob = await entry.async("blob");
      extractedBytes.value += blob.size;
      if (extractedBytes.value > MAX_MARKDOWN_ZIP_ASSET_BYTES) {
        throw new Error(i18n.t("quickImport.zipAssetsTooLarge", { size: formatBytes(MAX_MARKDOWN_ZIP_ASSET_BYTES) }));
      }
      const fileName = assetPath.split("/").pop() || "attachment";
      const file = new File([blob], fileName, { type: mimeTypeForZipAsset(fileName) });
      const uploaded = await api.attachments.upload(createdNode.resourceId, file);
      uploadedIds.push(uploaded.id);
      const stableUrl = /^\/?api\/attachments\//i.test(uploaded.url)
        ? uploaded.url.startsWith("/") ? uploaded.url : `/${uploaded.url}`
        : `/api/attachments/${uploaded.id}`;
      replacements.set(assetPath, stableUrl);
    }

    const rewritten = transformMarkdownZipReferences(
      document.imported.content,
      document.path,
      archive.entries,
      replacements,
    ).content;
    const content = isRichText
      ? JSON.stringify((await import("@/lib/contentFormat")).markdownToTiptapJSON(rewritten))
      : rewritten;
    const createdNote = await api.getNote(createdNode.resourceId);
    return await api.updateNoteConfirmed(createdNode.resourceId, {
      title,
      content,
      contentFormat: document.imported.targetFormat,
      version: createdNote.version,
    });
  } catch (error) {
    await Promise.allSettled(uploadedIds.map((attachmentId) => api.attachments.remove(attachmentId)));
    if (createdNode) await knowledgeTreeApi.remove(createdNode.id, "subtree").catch(() => undefined);
    throw error;
  }
}

export async function importMarkdownZipFileIntoKnowledgeTree(
  file: File,
  targetInput: string | null | MarkdownZipImportTarget,
): Promise<MarkdownBatchImportResult> {
  const archive = await readMarkdownZip(file);
  const target = normalizeMarkdownZipImportTarget(targetInput);
  if (archive.kind === "nowen-package") {
    return importNowenPackageZip(file, archive.manifest, target);
  }
  const imported: ImportedMarkdownNote[] = [];
  const failures: MarkdownBatchImportFailure[] = [];
  const extractedBytes = { value: 0 };

  for (const document of archive.documents) {
    try {
      imported.push(await importMarkdownZipDocument(document, archive, target.parentId, extractedBytes));
    } catch (error) {
      failures.push({ name: document.path, reason: errorMessage(error) });
    }
  }
  scheduleRemoteImageLocalizationForImportedNotes(imported);
  return { imported, failures, importedCount: imported.length };
}

function hasRemoteImageSyntax(content: string | null | undefined): boolean {
  if (!content) return false;
  return /!\[[^\]]*\]\(\s*<?https?:\/\/|<img\b[^>]*\ssrc\s*=\s*["']https?:\/\/|"src"\s*:\s*"https?:\/\//i.test(content);
}

function scheduleRemoteImageLocalizationForImportedNotes(notes: readonly ImportedMarkdownNote[]): void {
  const noteIds = notes
    .filter((note) => note?.id && hasRemoteImageSyntax(note.content))
    .map((note) => note.id);
  if (noteIds.length === 0) return;
  void remoteImageLocalizationApi.createJob({ noteIds }).catch(() => {
    // 后台任务冲突、离线或客户端本地模式下静默降级，不阻断导入结果
  });
}

export async function importMarkdownZipFilesIntoKnowledgeTree(
  files: Iterable<File>,
  target: string | null | MarkdownZipImportTarget,
): Promise<MarkdownBatchImportResult> {
  const imported: ImportedMarkdownNote[] = [];
  const failures: MarkdownBatchImportFailure[] = [];
  let importedCount = 0;
  let cancelled = false;
  for (const file of Array.from(files).filter(isMarkdownZipDropFile)) {
    try {
      const result = await importMarkdownZipFileIntoKnowledgeTree(file, target);
      imported.push(...result.imported);
      importedCount += markdownBatchImportedCount(result);
      failures.push(...result.failures);
      cancelled ||= result.cancelled === true;
    } catch (error) {
      failures.push({ name: file.name, reason: errorMessage(error) });
    }
  }
  return {
    imported,
    failures,
    importedCount,
    cancelled: cancelled && importedCount === 0 && failures.length === 0,
  };
}

export async function importMarkdownFileIntoKnowledgeTree(
  file: File,
  parentId: string | null,
): Promise<Awaited<ReturnType<typeof api.getNote>>> {
  const imported = parseMarkdownImportDocument(await readMarkdownFile(file));
  const title = imported.title || markdownDropTitle(file.name);
  const isRichText = imported.targetFormat === "tiptap-json";
  const content = isRichText
    ? JSON.stringify((await import("@/lib/contentFormat")).markdownToTiptapJSON(imported.content))
    : imported.content;
  let createdNode: KnowledgeTreeNode | null = null;

  try {
    createdNode = await knowledgeTreeApi.create({
      parentId,
      nodeType: isRichText ? "note" : "markdown",
      title,
    });
    const createdNote = await api.getNote(createdNode.resourceId);
    return await api.updateNoteConfirmed(createdNode.resourceId, {
      title,
      content,
      contentFormat: imported.targetFormat,
      version: createdNote.version,
    });
  } catch (error) {
    if (createdNode) {
      await knowledgeTreeApi.remove(createdNode.id, "subtree").catch(() => undefined);
    }
    throw error;
  }
}

export async function importMarkdownFilesIntoKnowledgeTree(
  files: Iterable<File>,
  parentId: string | null,
): Promise<MarkdownBatchImportResult> {
  const selected = Array.from(files).filter(isMarkdownDropFile);
  const imported: ImportedMarkdownNote[] = [];
  const failures: MarkdownBatchImportFailure[] = [];
  let acceptedBytes = 0;

  for (const [index, file] of selected.entries()) {
    if (index >= MAX_MARKDOWN_DROP_FILES) {
      failures.push({
        name: file.name,
        reason: i18n.t("quickImport.tooMany", { count: MAX_MARKDOWN_DROP_FILES }),
      });
      continue;
    }
    if (file.size > MAX_MARKDOWN_DROP_FILE_SIZE) {
      failures.push({
        name: file.name,
        reason: i18n.t("quickImport.fileTooLarge", { size: formatBytes(MAX_MARKDOWN_DROP_FILE_SIZE) }),
      });
      continue;
    }
    if (acceptedBytes + file.size > MAX_MARKDOWN_DROP_TOTAL_SIZE) {
      failures.push({
        name: file.name,
        reason: i18n.t("quickImport.totalTooLarge", { size: formatBytes(MAX_MARKDOWN_DROP_TOTAL_SIZE) }),
      });
      continue;
    }
    acceptedBytes += file.size;

    try {
      imported.push(await importMarkdownFileIntoKnowledgeTree(file, parentId));
    } catch (error) {
      failures.push({ name: file.name, reason: errorMessage(error) });
    }
  }

  scheduleRemoteImageLocalizationForImportedNotes(imported);
  return { imported, failures };
}

/** 导入单个 HTML 文件为纯展示笔记，明确写入失败时清理刚建的节点。 */
export async function importHtmlFileIntoKnowledgeTree(
  file: File,
  parentId: string | null,
): Promise<ImportedMarkdownNote> {
  const { prepareHtmlNoteImport } = await import("@/lib/htmlNoteFormat");
  const prepared = prepareHtmlNoteImport(await file.arrayBuffer(), file.name);
  const scope = getOfflineQueueStorageKey();
  const requireImportSession = () => {
    if (scope !== getOfflineQueueStorageKey()) throw new Error(i18n.t("htmlNoteFormat.import.sessionChanged"));
  };
  let createdNode: KnowledgeTreeNode | null = null;
  let mayRemoveNode = true;

  try {
    createdNode = await knowledgeTreeApi.create({ parentId, nodeType: "note", title: prepared.title });
    requireImportSession();
    const noteId = createdNode.resourceId;
    const { version } = await api.getNote(noteId);
    requireImportSession();
    const patch = { ...prepared, contentFormat: "html", version };
    try {
      return await api.updateNoteConfirmed(noteId, patch);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "VERSION_CONFLICT") mayRemoveNode = false;
      if (code !== "NOTE_CONFIRMATION_TIMEOUT" && !isNetworkError(error)) throw error;

      // 响应可能在提交后丢失。沿用原版本重试，让服务端拒绝重复写入和覆盖并发修改。
      mayRemoveNode = false;
      requireImportSession();
      try {
        return await api.updateNoteConfirmed(noteId, patch);
      } catch (retryError) {
        requireImportSession();
        const saved = await api.getNoteConfirmed(noteId).catch(() => null);
        requireImportSession();
        if (saved && saved.version > version && saved.contentFormat === "html"
          && saved.title === prepared.title && saved.content === prepared.content) {
          return saved;
        }
        throw new Error(i18n.t("htmlNoteFormat.import.saveUnconfirmed"), { cause: retryError });
      }
    }
  } catch (error) {
    if (createdNode && mayRemoveNode && scope === getOfflineQueueStorageKey()) {
      await knowledgeTreeApi.remove(createdNode.id, "subtree").catch(() => undefined);
    }
    throw error;
  }
}

export async function importHtmlFilesIntoKnowledgeTree(
  files: Iterable<File>,
  parentId: string | null,
): Promise<MarkdownBatchImportResult> {
  const imported: ImportedMarkdownNote[] = [];
  const failures: MarkdownBatchImportFailure[] = [];
  let acceptedBytes = 0;

  for (const [index, file] of Array.from(files).filter(isHtmlDropFile).entries()) {
    const reason = index >= MAX_MARKDOWN_DROP_FILES
      ? i18n.t("htmlNoteFormat.import.tooManyFiles", { count: MAX_MARKDOWN_DROP_FILES })
      : file.size > MAX_MARKDOWN_DROP_FILE_SIZE
        ? i18n.t("htmlNoteFormat.import.fileTooLarge", { size: formatBytes(MAX_MARKDOWN_DROP_FILE_SIZE) })
        : acceptedBytes + file.size > MAX_MARKDOWN_DROP_TOTAL_SIZE
          ? i18n.t("htmlNoteFormat.import.totalTooLarge", { size: formatBytes(MAX_MARKDOWN_DROP_TOTAL_SIZE) })
          : "";
    if (reason) {
      failures.push({ name: file.name, reason });
      continue;
    }
    acceptedBytes += file.size;
    try {
      imported.push(await importHtmlFileIntoKnowledgeTree(file, parentId));
    } catch (error) {
      failures.push({ name: file.name, reason: errorMessage(error) });
    }
  }

  return { imported, failures };
}

export function formatMarkdownImportFailures(
  failures: readonly MarkdownBatchImportFailure[],
  limit = 3,
): string {
  const visible = failures.slice(0, limit).map(({ name, reason }) => `${name}：${reason}`);
  const omitted = failures.length - visible.length;
  return `${visible.join("；")}${omitted > 0 ? `；${i18n.t("quickImport.moreFailures", { count: omitted })}` : ""}`;
}

async function resolveDropNotebookId(
  target: KnowledgeTreeNode,
  nodes: KnowledgeTreeNode[],
  label: string,
): Promise<string> {
  const byId = new Map(nodes.map((candidate) => [candidate.id, candidate]));
  const visited = new Set<string>();
  let cursor: KnowledgeTreeNode | undefined = target;
  let notebookId: string | null = null;

  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.resourceType === "notebook") {
      notebookId = cursor.resourceId;
      break;
    }
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  if (!notebookId && target.resourceType === "note") {
    notebookId = (await api.getNote(target.resourceId)).notebookId;
  }
  if (!notebookId) throw new Error(i18n.t("quickImport.targetUnknown", { name: label }));
  return notebookId;
}

async function importWordFileIntoKnowledgeTree(
  file: File,
  target: KnowledgeTreeNode,
  nodes: KnowledgeTreeNode[],
): Promise<void> {
  const notebookId = await resolveDropNotebookId(target, nodes, file.name);
  const { importDocxAsNote } = await import("@/lib/wordNoteService");
  const { note } = await importDocxAsNote({ notebookId, file });
  if (target.id !== `notebook:${notebookId}`) {
    await knowledgeTreeApi.move(`note:${note.id}`, { parentId: target.id });
  }
}

async function importPptFileIntoKnowledgeTree(
  file: File,
  target: KnowledgeTreeNode,
): Promise<void> {
  const { importPptxAsNote } = await import("@/lib/pptNoteService");
  await importPptxAsNote({ parentId: target.id, file });
}

async function importSheetFileIntoKnowledgeTree(
  file: File,
  target: KnowledgeTreeNode,
): Promise<void> {
  const { importSheetFileAsNode } = await import("@/lib/sheetNoteService");
  await importSheetFileAsNode({ parentId: target.id, file });
}

function emitTreeChanged(targetNodeId: string, imported: number): void {
  window.dispatchEvent(new CustomEvent(TREE_CHANGED_EVENT, {
    detail: {
      reason: "knowledge-tree-files-dropped",
      targetNodeId,
      imported,
    },
  }));
}

function expandImportedTarget(target: KnowledgeTreeNode): void {
  if (target.nodeType !== "folder") return;
  const scope = getKnowledgeTreeExpansionScope();
  const expanded = new Set(getKnowledgeTreeExpansionSnapshot(scope).expandedNodeIds);
  expanded.add(target.id);
  saveKnowledgeTreeExpansion(scope, expanded);
}

async function handleKnowledgeTreeFileDrop(row: HTMLElement, dataTransfer: DataTransfer): Promise<void> {
  const nodeId = row.dataset.knowledgeTreeNodeId || "";
  const allFiles = Array.from(dataTransfer.files || []);
  const supportedFiles = knowledgeTreeFilesFromDataTransfer(dataTransfer);
  const skippedCount = allFiles.length - supportedFiles.length;

  if (!nodeId) return;
  if (supportedFiles.length === 0) {
    toast.warning(i18n.t("quickImport.supportedTypes"));
    return;
  }
  if (importing) {
    toast.warning(i18n.t("quickImport.busy"));
    return;
  }

  importing = true;
  const progressToast = toast.info(i18n.t("quickImport.progressFiles", { count: supportedFiles.length }), 0);
  let target: KnowledgeTreeNode | null = null;
  let successCount = 0;
  const failures: MarkdownBatchImportFailure[] = supportedFiles
    .slice(MAX_MARKDOWN_DROP_FILES)
    .map((file) => ({
      name: file.name,
      reason: i18n.t("quickImport.tooMany", { count: MAX_MARKDOWN_DROP_FILES }),
    }));
  const filesToImport = supportedFiles.slice(0, MAX_MARKDOWN_DROP_FILES);

  try {
    const resolvedTarget = await resolveTargetNode(nodeId);
    if (!resolvedTarget) throw new Error(i18n.t("quickImport.targetMissing"));
    target = resolvedTarget.node;
    if (!target.access.capabilities.canCreate) {
      throw new Error(i18n.t("quickImport.noPermission"));
    }

    const markdownFiles = filesToImport.filter(isMarkdownDropFile);
    const markdownZipFiles = filesToImport.filter(isMarkdownZipDropFile);
    const wordFiles = filesToImport.filter(isWordDropFile);
    const pptFiles = filesToImport.filter(isPptDropFile);
    const sheetFiles = filesToImport.filter(isSheetDropFile);
    const markdownResult = await importMarkdownFilesIntoKnowledgeTree(markdownFiles, target.id);
    successCount += markdownResult.imported.length;
    failures.push(...markdownResult.failures);

    const markdownZipResult = await importMarkdownZipFilesIntoKnowledgeTree(markdownZipFiles, {
      parentId: target.id,
      targetNotebookId: target.resourceType === "notebook" ? target.resourceId : undefined,
      workspaceId: target.workspaceId || "personal",
      targetLabel: target.title,
    });
    successCount += markdownBatchImportedCount(markdownZipResult);
    failures.push(...markdownZipResult.failures);
    if (markdownZipResult.cancelled && successCount === 0 && failures.length === 0) {
      toast.info(i18n.t("quickImport.cancelled"));
      return;
    }

    for (const file of wordFiles) {
      try {
        await importWordFileIntoKnowledgeTree(file, target, resolvedTarget.nodes);
        successCount += 1;
      } catch (error) {
        failures.push({ name: file.name, reason: errorMessage(error) });
      }
    }

    for (const file of pptFiles) {
      try {
        await importPptFileIntoKnowledgeTree(file, target);
        successCount += 1;
      } catch (error) {
        failures.push({ name: file.name, reason: errorMessage(error) });
      }
    }

    for (const file of sheetFiles) {
      try {
        await importSheetFileIntoKnowledgeTree(file, target);
        successCount += 1;
      } catch (error) {
        failures.push({ name: file.name, reason: errorMessage(error) });
      }
    }

    const htmlResult = await importHtmlFilesIntoKnowledgeTree(filesToImport, target.id);
    successCount += htmlResult.imported.length;
    failures.push(...htmlResult.failures);

    if (successCount > 0) {
      expandImportedTarget(target);
      revealCreatedKnowledgeTreeNote(target.id);
      emitTreeChanged(target.id, successCount);
    }
  } catch (error) {
    failures.push({ name: i18n.t("quickImport.item"), reason: errorMessage(error) });
  } finally {
    importing = false;
    toast.dismiss(progressToast);
  }

  if (failures.length === 0 && successCount > 0) {
    toast.success(i18n.t(skippedCount > 0 ? "quickImport.doneIntoSkipped" : "quickImport.doneInto", {
      count: successCount,
      target: target?.title || i18n.t("quickImport.targetFolder"),
      skipped: skippedCount,
    }));
    return;
  }

  if (successCount > 0) {
    toast.warning(
      i18n.t("htmlNoteFormat.import.partial", {
        imported: successCount,
        failed: failures.length,
        details: formatMarkdownImportFailures(failures),
      }),
      8000,
    );
    return;
  }

  toast.error(
    failures.length > 0 ? formatMarkdownImportFailures(failures) : i18n.t("quickImport.failed"),
    8000,
  );
}

export function installKnowledgeTreeMarkdownDrop(): () => void {
  if (installed || typeof document === "undefined") return () => undefined;
  installed = true;

  const onDragOver = (event: DragEvent) => {
    const dataTransfer = event.dataTransfer;
    if (!dataTransfer || !hasExternalFilePayload(dataTransfer)) return;
    const row = findKnowledgeTreeDropRow(event.target);
    setActiveDropRow(row);
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    dataTransfer.dropEffect = "copy";
  };

  const onDrop = (event: DragEvent) => {
    const dataTransfer = event.dataTransfer;
    if (!dataTransfer || !hasExternalFilePayload(dataTransfer)) return;
    const row = findKnowledgeTreeDropRow(event.target);
    clearActiveDropRow();
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    void handleKnowledgeTreeFileDrop(row, dataTransfer);
  };

  const onDragLeave = (event: DragEvent) => {
    if (event.relatedTarget === null) clearActiveDropRow();
  };

  const onDragEnd = () => clearActiveDropRow();

  document.addEventListener("dragover", onDragOver, true);
  document.addEventListener("drop", onDrop, true);
  document.addEventListener("dragleave", onDragLeave, true);
  document.addEventListener("dragend", onDragEnd, true);

  return () => {
    document.removeEventListener("dragover", onDragOver, true);
    document.removeEventListener("drop", onDrop, true);
    document.removeEventListener("dragleave", onDragLeave, true);
    document.removeEventListener("dragend", onDragEnd, true);
    clearActiveDropRow();
    installed = false;
  };
}
