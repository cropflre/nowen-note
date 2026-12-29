import { loadDocumentCopy } from "./documentEditor";
import {
  applyViewerTheme,
  capabilitiesFor,
  createGenerationGuard,
  formatBytesCompact,
  normalizeExternalChange,
  type DocumentPreferences,
  type ExtendedPreviewFormat,
  type ExternalChangePayload,
  type OutlineItem,
  type ReadingPosition,
  type SearchMatch,
  type ViewerTheme,
} from "./documentAdapter";
import {
  delimitedToMarkdown,
  openEpubDocument,
  parseDelimitedText,
  parseJsonDocument,
  parseLogDocument,
  parseRtfDocument,
  parseYamlLines,
  sanitizeLocalHtmlDocument,
  type LogLevel,
  type OpenedEpubDocument,
  type ParsedDelimitedTable,
  type ParsedJsonDocument,
  type ParsedLogDocument,
  type ParsedRtfDocument,
  type SanitizedHtmlResult,
} from "./extendedDocuments";
import {
  attachReadingExcerptBar,
  createDocumentAiDrawer,
  openRecentFilesModal,
  openRichImportModal,
  type AssistBridge,
  type AssistContextProvider,
} from "./documentAssist";

export interface ExtendedFileSnapshot {
  kind: ExtendedPreviewFormat;
  name: string;
  locale: string;
  content?: string;
  encoding?: string;
  hadBom?: boolean;
  bytes: ArrayBuffer;
  sessionId?: string;
  displayTitle?: string;
  size?: number;
  mtimeMs?: number;
  readOnly?: boolean;
  readOnlyReason?: string | null;
  preferences?: DocumentPreferences;
  readingPosition?: ReadingPosition | null;
  externalState?: ExternalChangePayload;
}

export interface ExtendedBridge extends AssistBridge {
  read(): Promise<ExtendedFileSnapshot>;
  dirty(value: boolean): void;
  openDialog?(): Promise<{ opened: number; rejected?: string[]; canceled?: boolean }>;
  openWith?(): Promise<boolean | null>;
  copy(data: string | ArrayBuffer | null, options?: { forceUtf8?: boolean }): Promise<boolean | null>;
  openLastCopy?(): Promise<boolean>;
  reload?(): Promise<ExtendedFileSnapshot | null>;
  getInfo?(): Promise<{ name: string; directory: string; fullPath: string; size: number; mtimeMs: number; encoding: string | null; hadBom: boolean; kind: string; readOnly: boolean; readOnlyReason: string | null } | null>;
  revealInFolder?(): Promise<boolean>;
  saveReadingPosition?(pos: ReadingPosition): Promise<boolean>;
  updateTheme?(theme: ViewerTheme): Promise<ViewerTheme | null>;
  readRelativeImage?(relPath: string): Promise<{ ok: boolean; mime?: string; bytes?: ArrayBuffer; reason?: string }>;
  setRemoteImagesAllowed?(allowed: boolean): Promise<boolean>;
  fetchRemoteImage?(url: string): Promise<{ ok: boolean; mime?: string; bytes?: ArrayBuffer; reason?: string }>;
  print?(): Promise<boolean>;
  onLanguage(handler: (locale: string) => void): void;
  onChanged(handler: (changed: boolean | ExternalChangePayload) => void): void;
  onDropResult?(handler: (res: { opened: number; rejected: string[] }) => void): void;
}

const LOG_PAGE_SIZE = 500;
const CSV_PAGE_SIZE = 300;

function renderJsonTreeNode(key: string | null, value: unknown, depth: number, counter: { count: number }): HTMLElement {
  counter.count += 1;
  if (counter.count > 2500) {
    const truncated = document.createElement("div");
    truncated.className = "ext-json-leaf ext-muted";
    truncated.textContent = "… (tree node limit reached; switch to Raw/Pretty view)";
    return truncated;
  }

  if (value === null || typeof value !== "object") {
    const row = document.createElement("div");
    row.className = "ext-json-leaf";
    if (key !== null) {
      const kSpan = document.createElement("span");
      kSpan.className = "ext-json-key";
      kSpan.textContent = `"${key}": `;
      row.append(kSpan);
    }
    const vSpan = document.createElement("span");
    const kind = value === null ? "null" : typeof value;
    vSpan.className = `ext-json-val is-${kind}`;
    vSpan.textContent = kind === "string" ? JSON.stringify(value) : String(value);
    row.append(vSpan);
    return row;
  }

  const isArr = Array.isArray(value);
  const entries = isArr
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);

  const details = document.createElement("details");
  details.className = "ext-json-branch";
  details.open = depth < 2;
  const summary = document.createElement("summary");
  if (key !== null) {
    const kSpan = document.createElement("span");
    kSpan.className = "ext-json-key";
    kSpan.textContent = `"${key}": `;
    summary.append(kSpan);
  }
  const meta = document.createElement("span");
  meta.className = "ext-json-meta";
  meta.textContent = isArr ? `Array(${entries.length})` : `Object{${entries.length}}`;
  summary.append(meta);
  details.append(summary);

  const children = document.createElement("div");
  children.className = "ext-json-children";
  for (const [childKey, childVal] of entries) {
    children.append(renderJsonTreeNode(isArr ? null : childKey, childVal, depth + 1, counter));
    if (counter.count > 2500) break;
  }
  details.append(children);
  return details;
}

export async function mountExtendedDocument(bridge: ExtendedBridge, initialFile: ExtendedFileSnapshot) {
  let file = initialFile;
  let language = await loadDocumentCopy(file.locale);
  const kind = file.kind;
  const caps = capabilitiesFor(kind, { readOnly: true });
  let theme: ViewerTheme = file.preferences?.theme ?? "system";
  applyViewerTheme(theme);

  let zoom = file.readingPosition?.zoom ?? file.preferences?.defaultZoom ?? 100;
  let sidebarOpen = kind === "epub";
  let sourceView = false;
  let remoteImagesAllowed = false;
  let externalState: ExternalChangePayload = file.externalState ?? { changed: false, status: "unchanged" };
  const activeLogLevels = new Set<LogLevel>(["error", "warn", "info", "debug", "other"]);
  let logPage = 0;
  let csvFilter = "";
  let csvPage = 0;
  let epubChapterIndex = Math.max(0, file.readingPosition?.page ?? 0);
  let customStatusText = "";
  const blobUrls = new Set<string>();
  const searchGuard = createGenerationGuard();
  let searchMatches: SearchMatch[] = [];
  let activeMatchIdx = -1;
  let posTimer: ReturnType<typeof setTimeout> | null = null;

  // 格式解析状态
  let csvTable: ParsedDelimitedTable | null = null;
  let jsonDoc: ParsedJsonDocument | null = null;
  let yamlDoc: ReturnType<typeof parseYamlLines> | null = null;
  let logDoc: ParsedLogDocument | null = null;
  let htmlDoc: SanitizedHtmlResult | null = null;
  let rtfDoc: ParsedRtfDocument | null = null;
  let epubDoc: OpenedEpubDocument | null = null;
  let outline: OutlineItem[] = [];

  document.body.className = "binary ext-doc";
  document.body.innerHTML = `
    <header>
      <span class="doc-brand-icon" aria-hidden="true">${kind.toUpperCase()}</span>
      <button id="toggle-sidebar" class="hide-narrow" aria-expanded="false"></button>
      <strong id="doc-title"></strong>
      <span id="state" data-state="read-only"></span>
      <div class="toolbar-group">
        <button id="open-file" class="hide-narrow"></button>
        <button id="search-btn" class="hide-narrow"></button>
        <button id="source-toggle" hidden></button>
        <button id="ai-btn" class="hide-narrow"></button>
        <button id="print-btn" class="hide-narrow"></button>
        <button id="import"></button>
        <button id="save"></button>
        <div class="more-wrap">
          <button id="more-btn" aria-haspopup="menu" aria-expanded="false">…</button>
          <div id="more-menu" class="more-menu" role="menu" hidden>
            <button id="menu-open" role="menuitem"></button>
            <button id="menu-recent" role="menuitem"></button>
            <button id="menu-search" role="menuitem"></button>
            <button id="menu-ai" role="menuitem"></button>
            <button id="menu-print" role="menuitem"></button>
            <button id="menu-theme" role="menuitem"></button>
            <hr>
            <button id="menu-open-with" role="menuitem"></button>
            <button id="menu-info" role="menuitem"></button>
            <button id="menu-reveal" role="menuitem"></button>
          </div>
        </div>
      </div>
    </header>
    <aside hidden role="alert">
      <span id="warning-text" class="doc-banner-text"></span>
      <div class="doc-banner-actions">
        <button id="reload-external"></button>
      </div>
    </aside>
    <div id="ext-toolbar" class="doc-subnav" hidden></div>
    <div id="search-bar" class="doc-search-bar" hidden role="search">
      <input id="search-input" type="search">
      <span id="search-count" class="doc-search-count"></span>
      <button id="search-prev">‹</button>
      <button id="search-next">›</button>
      <button id="search-close">✕</button>
    </div>
    <div class="doc-workspace">
      <section id="sidebar" class="doc-sidebar" hidden aria-label="Outline">
        <div id="sidebar-list" class="doc-sidebar-list"></div>
      </section>
      <div class="doc-stage">
        <main id="ext-main" tabindex="0"></main>
      </div>
    </div>
    <div id="modal-backdrop" class="doc-modal-backdrop" hidden>
      <div class="doc-modal" role="dialog" aria-modal="true">
        <div class="doc-modal-header">
          <span id="modal-title"></span>
          <button id="modal-close"></button>
        </div>
        <div id="modal-body" class="doc-modal-body"></div>
      </div>
    </div>
    <div id="drop-overlay" class="drop-overlay" hidden>
      <div id="drop-overlay-card" class="drop-overlay-card"></div>
    </div>
    <footer>
      <span role="status"></span>
      <span id="ext-meta" class="hide-narrow"></span>
      <span id="format"></span>
      <span class="footer-zoom hide-narrow">
        <button id="zoom-out">−</button>
        <span id="zoom-label">100%</span>
        <button id="zoom-in">+</button>
      </span>
    </footer>`;

  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => el<HTMLButtonElement>(id);
  const main = el("ext-main");
  const subnav = el("ext-toolbar");
  const warning = document.querySelector<HTMLElement>("aside[role='alert']")!;
  const warningText = el("warning-text");
  const sidebar = el("sidebar");
  const sidebarList = el("sidebar-list");
  const searchBar = el("search-bar");
  const searchInput = el<HTMLInputElement>("search-input");
  const searchCount = el("search-count");
  const statusEl = document.querySelector<HTMLElement>('footer [role="status"]')!;
  const metaEl = el("ext-meta");
  const moreBtn = button("more-btn");
  const moreMenu = el("more-menu");
  const modalBackdrop = el("modal-backdrop");
  const modalTitle = el("modal-title");
  const modalBody = el("modal-body");
  const dropOverlay = el("drop-overlay");

  const setStatus = (text: string) => {
    customStatusText = text;
    statusEl.textContent = text;
  };

  const revokeBlobs = () => {
    for (const url of blobUrls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    blobUrls.clear();
  };

  const scheduleSavePosition = () => {
    if (!bridge.saveReadingPosition) return;
    if (posTimer) clearTimeout(posTimer);
    posTimer = setTimeout(() => {
      posTimer = null;
      void bridge.saveReadingPosition?.({
        page: kind === "epub" ? epubChapterIndex : kind === "log" ? logPage : csvPage,
        scrollTop: Math.round(main.scrollTop),
        zoom,
      });
    }, 350);
  };

  const getLocationLabel = (): string => {
    if (kind === "epub" && epubDoc) {
      const ch = epubDoc.chapters[epubChapterIndex];
      return ch ? `${ch.title} (${epubChapterIndex + 1}/${epubDoc.chapters.length})` : "";
    }
    if (kind === "csv" || kind === "tsv") {
      return `Rows ${csvPage * CSV_PAGE_SIZE + 1}–${Math.min(csvTable?.totalRows ?? 0, (csvPage + 1) * CSV_PAGE_SIZE)}`;
    }
    if (kind === "log") {
      return `Log page ${logPage + 1}`;
    }
    return kind.toUpperCase();
  };

  const getPlainTextSnapshot = async (maxChars = 24_000): Promise<string> => {
    if (kind === "csv" || kind === "tsv") {
      return csvTable ? delimitedToMarkdown(csvTable, 200).slice(0, maxChars) : (file.content || "").slice(0, maxChars);
    }
    if (kind === "json") {
      return (jsonDoc?.pretty || file.content || "").slice(0, maxChars);
    }
    if (kind === "html" || kind === "htm") {
      return (htmlDoc?.plainText || "").slice(0, maxChars);
    }
    if (kind === "rtf") {
      return (rtfDoc?.plainText || "").slice(0, maxChars);
    }
    if (kind === "epub" && epubDoc) {
      const parts: string[] = [];
      let used = 0;
      for (let i = 0; i < epubDoc.chapters.length && used < maxChars; i += 1) {
        const ch = epubDoc.chapters[i];
        const text = await epubDoc.getChapterPlainText(i);
        const chunk = `## ${ch.title}\n\n${text}\n\n`;
        parts.push(chunk.slice(0, maxChars - used));
        used += chunk.length;
      }
      return parts.join("");
    }
    return (file.content || "").slice(0, maxChars);
  };

  const getCurrentPageText = (): string => {
    if (kind === "epub" && epubDoc) {
      return epubDoc.chapters[epubChapterIndex]?.plainText || main.innerText || "";
    }
    return main.innerText || (file.content || "").slice(0, 12_000);
  };

  const assistProvider: AssistContextProvider = {
    format: kind,
    fileName: file.name,
    isDirty: () => false,
    getLocationLabel,
    getSelectedText: () => window.getSelection()?.toString().trim() || "",
    getCurrentPageText,
    getFullExcerptText: (maxChars = 24_000) => {
      if (kind === "csv" || kind === "tsv") return csvTable ? delimitedToMarkdown(csvTable, 160).slice(0, maxChars) : "";
      if (kind === "html" || kind === "htm") return (htmlDoc?.plainText || "").slice(0, maxChars);
      if (kind === "rtf") return (rtfDoc?.plainText || "").slice(0, maxChars);
      if (kind === "epub" && epubDoc) {
        return epubDoc.chapters.map(c => c.plainText).filter(Boolean).join("\n\n").slice(0, maxChars) || main.innerText.slice(0, maxChars);
      }
      return (file.content || "").slice(0, maxChars);
    },
    getImportPayload: async () => file.bytes ?? null,
    getImportMarkdownText: async () => {
      if (kind === "rtf" && rtfDoc) return rtfDoc.markdownText;
      if ((kind === "json" || kind === "yaml" || kind === "yml" || kind === "log") && file.content) {
        return `\`\`\`${kind === "yml" ? "yaml" : kind}\n${file.content.slice(0, 100_000)}\n\`\`\``;
      }
      return getPlainTextSnapshot(100_000);
    },
    getLocale: () => language.locale,
    getCopy: () => language.local as unknown as Record<string, string>,
    onStatus: setStatus,
  };

  const aiDrawer = createDocumentAiDrawer(bridge, assistProvider);
  const detachExcerptBar = attachReadingExcerptBar(main, bridge, assistProvider, {
    onAskAiWithSelection: selected => aiDrawer.open(selected),
  });

  function renderOutline() {
    sidebarList.replaceChildren();
    if (!outline.length) {
      const empty = document.createElement("div");
      empty.className = "doc-sidebar-empty";
      empty.textContent = language.local.noOutline;
      sidebarList.append(empty);
      return;
    }
    for (const item of outline) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "doc-sidebar-item";
      if (kind === "epub" && item.pageIndex === epubChapterIndex) btn.classList.add("is-active");
      btn.style.paddingLeft = `${10 + (item.level - 1) * 12}px`;
      btn.textContent = item.title;
      btn.onclick = () => {
        if (kind === "epub" && item.pageIndex !== undefined) {
          epubChapterIndex = item.pageIndex;
          void renderContent();
          scheduleSavePosition();
        } else if (item.elementId) {
          const target = document.getElementById(item.elementId);
          target?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      };
      sidebarList.append(btn);
    }
  }

  async function hydrateHtmlImages(container: HTMLElement) {
    for (const img of Array.from(container.querySelectorAll<HTMLImageElement>("img[data-local-src]"))) {
      const rel = img.getAttribute("data-local-src") || "";
      if (!bridge.readRelativeImage) continue;
      const res = await bridge.readRelativeImage(rel).catch(() => ({ ok: false as const }));
      if (res.ok && res.bytes && res.mime) {
        const url = URL.createObjectURL(new Blob([res.bytes], { type: res.mime }));
        blobUrls.add(url);
        img.src = url;
        img.removeAttribute("data-local-src");
      } else {
        img.alt = img.alt || language.local.missingImage;
      }
    }
    const remoteImgs = Array.from(container.querySelectorAll<HTMLImageElement>("img[data-remote-src]"));
    if (remoteImgs.length && remoteImagesAllowed && bridge.fetchRemoteImage) {
      for (const img of remoteImgs) {
        const remoteUrl = img.getAttribute("data-remote-src") || "";
        const res = await bridge.fetchRemoteImage(remoteUrl).catch(() => ({ ok: false as const }));
        if (res.ok && res.bytes && res.mime) {
          const url = URL.createObjectURL(new Blob([res.bytes], { type: res.mime }));
          blobUrls.add(url);
          img.src = url;
          img.removeAttribute("data-remote-src");
        }
      }
    }
  }

  function applyZoom() {
    el("zoom-label").textContent = `${zoom}%`;
    main.style.fontSize = `${Math.round((14 * zoom) / 100)}px`;
  }

  async function renderContent() {
    revokeBlobs();
    main.replaceChildren();
    subnav.replaceChildren();
    subnav.hidden = true;

    if (kind === "csv" || kind === "tsv") {
      if (!csvTable) return;
      subnav.hidden = false;
      const filterInput = document.createElement("input");
      filterInput.type = "search";
      filterInput.className = "ext-filter-input";
      filterInput.placeholder = language.local.extFilterPlaceholder || "Filter rows…";
      filterInput.value = csvFilter;
      filterInput.oninput = () => {
        csvFilter = filterInput.value;
        csvPage = 0;
        void renderContent();
      };

      const filteredRows = csvFilter.trim()
        ? csvTable.rows.filter(r => r.some(cell => cell.toLowerCase().includes(csvFilter.trim().toLowerCase())))
        : csvTable.rows;
      const totalPages = Math.max(1, Math.ceil(filteredRows.length / CSV_PAGE_SIZE));
      csvPage = Math.min(csvPage, totalPages - 1);

      const prevBtn = document.createElement("button");
      prevBtn.textContent = "‹";
      prevBtn.disabled = csvPage <= 0;
      prevBtn.onclick = () => { csvPage = Math.max(0, csvPage - 1); void renderContent(); scheduleSavePosition(); };

      const pageSpan = document.createElement("span");
      pageSpan.textContent = `${csvPage + 1} / ${totalPages}`;

      const nextBtn = document.createElement("button");
      nextBtn.textContent = "›";
      nextBtn.disabled = csvPage >= totalPages - 1;
      nextBtn.onclick = () => { csvPage = Math.min(totalPages - 1, csvPage + 1); void renderContent(); scheduleSavePosition(); };

      const cellInspector = document.createElement("span");
      cellInspector.className = "ext-cell-inspector";
      cellInspector.textContent = `${filteredRows.length} rows × ${csvTable.columnCount} cols`;

      subnav.append(filterInput, prevBtn, pageSpan, nextBtn, cellInspector);

      const wrap = document.createElement("div");
      wrap.className = "ext-table-wrap";
      const table = document.createElement("table");
      table.className = "ext-csv-table";

      const thead = document.createElement("thead");
      const headTr = document.createElement("tr");
      const numTh = document.createElement("th");
      numTh.textContent = "#";
      headTr.append(numTh);
      for (let c = 0; c < csvTable.columnCount; c += 1) {
        const th = document.createElement("th");
        th.textContent = csvTable.headers[c] ?? `Col ${c + 1}`;
        headTr.append(th);
      }
      thead.append(headTr);
      table.append(thead);

      const tbody = document.createElement("tbody");
      const start = csvPage * CSV_PAGE_SIZE;
      const slice = filteredRows.slice(start, start + CSV_PAGE_SIZE);
      slice.forEach((row, idx) => {
        const tr = document.createElement("tr");
        const numTd = document.createElement("td");
        numTd.className = "ext-row-num";
        numTd.textContent = String(start + idx + 1);
        tr.append(numTd);
        for (let c = 0; c < csvTable!.columnCount; c += 1) {
          const td = document.createElement("td");
          const val = row[c] ?? "";
          td.textContent = val;
          td.onclick = () => {
            const colName = csvTable!.headers[c] ?? `Col ${c + 1}`;
            cellInspector.textContent = `R${start + idx + 1} · ${colName}: ${val}`;
          };
          tr.append(td);
        }
        tbody.append(tr);
      });
      table.append(tbody);
      wrap.append(table);
      main.append(wrap);
      metaEl.textContent = `${csvTable.totalRows} rows · ${csvTable.columnCount} cols`;
      return;
    }

    if (kind === "json") {
      if (!jsonDoc) return;
      const container = document.createElement("div");
      container.className = "ext-paper";
      if (!jsonDoc.ok) {
        const errBanner = document.createElement("div");
        errBanner.className = "assist-warning-box";
        const loc = jsonDoc.errorLine ? ` (Line ${jsonDoc.errorLine}, Col ${jsonDoc.errorColumn ?? 1})` : "";
        errBanner.textContent = `${language.local.jsonSyntaxError || "Invalid JSON"}${loc}: ${jsonDoc.errorMessage || ""}`;
        container.append(errBanner);
        const pre = document.createElement("pre");
        pre.className = "ext-code-block";
        pre.textContent = file.content || "";
        container.append(pre);
      } else if (sourceView) {
        const pre = document.createElement("pre");
        pre.className = "ext-code-block";
        pre.textContent = jsonDoc.pretty || file.content || "";
        container.append(pre);
      } else {
        const tree = document.createElement("div");
        tree.className = "ext-json-tree";
        const counter = { count: 0 };
        if (jsonDoc.value && typeof jsonDoc.value === "object") {
          const isArr = Array.isArray(jsonDoc.value);
          const entries = isArr
            ? (jsonDoc.value as unknown[]).map((v, i) => [String(i), v] as const)
            : Object.entries(jsonDoc.value as Record<string, unknown>);
          entries.forEach(([k, v], idx) => {
            const node = renderJsonTreeNode(isArr ? null : k, v, 0, counter);
            node.id = `json-node-${idx}`;
            tree.append(node);
          });
        } else {
          tree.append(renderJsonTreeNode(null, jsonDoc.value, 0, counter));
        }
        container.append(tree);
      }
      main.append(container);
      return;
    }

    if (kind === "yaml" || kind === "yml") {
      if (!yamlDoc) return;
      const container = document.createElement("div");
      container.className = "ext-paper ext-yaml-view";
      for (const line of yamlDoc.lines) {
        const row = document.createElement("div");
        row.className = `ext-yaml-row is-${line.kind}`;
        row.id = `yaml-row-${line.lineNumber}`;
        const num = document.createElement("span");
        num.className = "ext-line-num";
        num.textContent = String(line.lineNumber);
        const body = document.createElement("span");
        body.className = "ext-yaml-text";
        if (line.kind === "kv") {
          body.style.paddingLeft = `${line.indent * 7}px`;
          const kSpan = document.createElement("span");
          kSpan.className = "ext-json-key";
          kSpan.textContent = `${line.key}:`;
          const vSpan = document.createElement("span");
          vSpan.className = "ext-yaml-val";
          vSpan.textContent = line.value ? ` ${line.value}` : "";
          body.append(kSpan, vSpan);
        } else {
          body.textContent = line.raw;
        }
        row.append(num, body);
        container.append(row);
      }
      main.append(container);
      metaEl.textContent = `${yamlDoc.lines.length} lines`;
      return;
    }

    if (kind === "log") {
      if (!logDoc) return;
      subnav.hidden = false;
      const levels: Array<{ id: LogLevel; label: string }> = [
        { id: "error", label: `ERROR (${logDoc.counts.error})` },
        { id: "warn", label: `WARN (${logDoc.counts.warn})` },
        { id: "info", label: `INFO (${logDoc.counts.info})` },
        { id: "debug", label: `DEBUG (${logDoc.counts.debug})` },
        { id: "other", label: `OTHER (${logDoc.counts.other})` },
      ];
      for (const lv of levels) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = `ext-log-pill is-${lv.id}`;
        pill.textContent = lv.label;
        pill.setAttribute("aria-pressed", String(activeLogLevels.has(lv.id)));
        pill.onclick = () => {
          if (activeLogLevels.has(lv.id)) activeLogLevels.delete(lv.id);
          else activeLogLevels.add(lv.id);
          logPage = 0;
          void renderContent();
        };
        subnav.append(pill);
      }

      const visible = logDoc.lines.filter(l => activeLogLevels.has(l.level));
      const totalPages = Math.max(1, Math.ceil(visible.length / LOG_PAGE_SIZE));
      logPage = Math.min(logPage, totalPages - 1);

      const prevBtn = document.createElement("button");
      prevBtn.textContent = "‹";
      prevBtn.disabled = logPage <= 0;
      prevBtn.onclick = () => { logPage = Math.max(0, logPage - 1); void renderContent(); scheduleSavePosition(); };
      const pageSpan = document.createElement("span");
      pageSpan.textContent = `${logPage + 1} / ${totalPages}`;
      const nextBtn = document.createElement("button");
      nextBtn.textContent = "›";
      nextBtn.disabled = logPage >= totalPages - 1;
      nextBtn.onclick = () => { logPage = Math.min(totalPages - 1, logPage + 1); void renderContent(); scheduleSavePosition(); };
      subnav.append(prevBtn, pageSpan, nextBtn);

      const list = document.createElement("div");
      list.className = "ext-log-view";
      const slice = visible.slice(logPage * LOG_PAGE_SIZE, (logPage + 1) * LOG_PAGE_SIZE);
      for (const line of slice) {
        const row = document.createElement("div");
        row.className = `ext-log-row is-${line.level}`;
        const num = document.createElement("span");
        num.className = "ext-line-num";
        num.textContent = String(line.lineNumber);
        const badge = document.createElement("span");
        badge.className = `ext-log-badge is-${line.level}`;
        badge.textContent = line.level.toUpperCase();
        const txt = document.createElement("span");
        txt.className = "ext-log-text";
        txt.textContent = line.text;
        row.append(num, badge, txt);
        list.append(row);
      }
      main.append(list);
      metaEl.textContent = `${visible.length} / ${logDoc.lines.length} lines`;
      return;
    }

    if (kind === "html" || kind === "htm") {
      if (!htmlDoc) return;
      if (sourceView) {
        const pre = document.createElement("pre");
        pre.className = "ext-paper ext-code-block";
        pre.textContent = file.content || "";
        main.append(pre);
        return;
      }
      const article = document.createElement("article");
      article.className = "ext-paper ext-article md-preview-pane";
      if (htmlDoc.hasRemoteImages && !remoteImagesAllowed && bridge.setRemoteImagesAllowed) {
        const banner = document.createElement("div");
        banner.className = "remote-image-banner";
        const span = document.createElement("span");
        span.textContent = language.local.remoteImagesBlocked;
        const allowBtn = document.createElement("button");
        allowBtn.type = "button";
        allowBtn.textContent = language.local.allowRemoteImages;
        allowBtn.onclick = async () => {
          remoteImagesAllowed = Boolean(await bridge.setRemoteImagesAllowed?.(true));
          void renderContent();
        };
        banner.append(span, allowBtn);
        article.append(banner);
      }
      const contentDiv = document.createElement("div");
      contentDiv.innerHTML = htmlDoc.html;
      article.append(contentDiv);
      main.append(article);
      await hydrateHtmlImages(contentDiv);
      return;
    }

    if (kind === "rtf") {
      if (!rtfDoc) return;
      const article = document.createElement("article");
      article.className = "ext-paper ext-article";
      for (const para of rtfDoc.paragraphs) {
        const p = document.createElement("p");
        if (!para.runs.length) {
          p.append(document.createElement("br"));
        } else {
          for (const run of para.runs) {
            let node: Node = document.createTextNode(run.text);
            if (run.underline) {
              const u = document.createElement("u");
              u.append(node);
              node = u;
            }
            if (run.italic) {
              const em = document.createElement("em");
              em.append(node);
              node = em;
            }
            if (run.bold) {
              const strong = document.createElement("strong");
              strong.append(node);
              node = strong;
            }
            p.append(node);
          }
        }
        article.append(p);
      }
      main.append(article);
      metaEl.textContent = `${rtfDoc.paragraphs.length} paragraphs`;
      return;
    }

    if (kind === "epub" && epubDoc) {
      const book = epubDoc;
      subnav.hidden = false;
      const prevBtn = document.createElement("button");
      prevBtn.textContent = "‹";
      prevBtn.disabled = epubChapterIndex <= 0;
      prevBtn.onclick = () => { epubChapterIndex = Math.max(0, epubChapterIndex - 1); void renderContent(); scheduleSavePosition(); };

      const chapterLabel = document.createElement("span");
      const ch = book.chapters[epubChapterIndex];
      chapterLabel.textContent = `${epubChapterIndex + 1} / ${book.chapters.length} · ${ch?.title || ""}`;

      const nextBtn = document.createElement("button");
      nextBtn.textContent = "›";
      nextBtn.disabled = epubChapterIndex >= book.chapters.length - 1;
      nextBtn.onclick = () => { epubChapterIndex = Math.min(book.chapters.length - 1, epubChapterIndex + 1); void renderContent(); scheduleSavePosition(); };

      subnav.append(prevBtn, chapterLabel, nextBtn);

      const html = await book.renderChapterHtml(epubChapterIndex);
      const article = document.createElement("article");
      article.className = "ext-paper ext-article md-preview-pane";
      article.innerHTML = html;
      main.append(article);
      main.scrollTop = 0;
      metaEl.textContent = book.creator ? `${book.title || file.name} · ${book.creator}` : (book.title || file.name);
      renderOutline();
    }
  }

  async function parseFile() {
    epubDoc?.dispose();
    epubDoc = null;
    outline = [];
    const text = file.content ?? "";

    if (kind === "csv" || kind === "tsv") {
      csvTable = parseDelimitedText(text, kind);
    } else if (kind === "json") {
      jsonDoc = parseJsonDocument(text);
      outline = jsonDoc.outline;
    } else if (kind === "yaml" || kind === "yml") {
      yamlDoc = parseYamlLines(text);
      outline = yamlDoc.outline;
    } else if (kind === "log") {
      logDoc = parseLogDocument(text);
    } else if (kind === "html" || kind === "htm") {
      htmlDoc = sanitizeLocalHtmlDocument(text);
      outline = htmlDoc.outline;
    } else if (kind === "rtf") {
      rtfDoc = parseRtfDocument(text);
    } else if (kind === "epub") {
      epubDoc = await openEpubDocument(file.bytes);
      outline = epubDoc.outline;
      epubChapterIndex = Math.min(epubChapterIndex, Math.max(0, epubDoc.chapters.length - 1));
    }
  }

  function renderLabels() {
    const { local, locale } = language;
    document.documentElement.lang = locale;
    document.title = `${file.displayTitle || file.name} — Nowen Note`;
    el("doc-title").textContent = file.displayTitle || file.name;
    el("state").textContent = local.viewOnly;
    el("format").textContent = [kind.toUpperCase(), file.encoding ? file.encoding.toUpperCase() : ""].filter(Boolean).join(" · ");

    button("toggle-sidebar").textContent = local.outline;
    button("toggle-sidebar").hidden = !outline.length;
    sidebar.hidden = !sidebarOpen || !outline.length;
    button("toggle-sidebar").setAttribute("aria-expanded", String(!sidebar.hidden));

    button("open-file").textContent = local.openFile;
    button("open-file").hidden = !bridge.openDialog;
    button("search-btn").textContent = local.search;
    button("ai-btn").textContent = local.docAiTitle || "Document AI";
    button("ai-btn").hidden = !bridge.askAi;
    button("print-btn").textContent = local.print;
    button("import").textContent = local.importNote;
    button("save").textContent = local.saveAs;

    const canToggleSource = caps.sourceModeToggle;
    button("source-toggle").hidden = !canToggleSource;
    button("source-toggle").textContent = local.source;
    button("source-toggle").setAttribute("aria-pressed", String(sourceView));

    button("menu-open").textContent = local.openFile;
    button("menu-open").hidden = !bridge.openDialog;
    button("menu-recent").textContent = local.recentFilesTitle || "Recent files";
    button("menu-recent").hidden = !bridge.listRecent || !file.preferences?.recentFilesEnabled;
    button("menu-search").textContent = local.search;
    button("menu-ai").textContent = local.docAiTitle || "Document AI";
    button("menu-ai").hidden = !bridge.askAi;
    button("menu-print").textContent = local.print;
    button("menu-theme").textContent = `${local.themeToggle} (${theme === "light" ? local.themeLight : theme === "dark" ? local.themeDark : local.themeSystem})`;
    button("menu-open-with").textContent = local.openWith;
    button("menu-open-with").hidden = !bridge.openWith;
    button("menu-info").textContent = local.fileInfo;
    button("menu-reveal").textContent = local.revealInFolder;
    button("modal-close").textContent = local.dismiss;
    el("drop-overlay-card").textContent = local.dropHint;
    searchInput.placeholder = local.searchPlaceholder;

    warning.hidden = !externalState.changed;
    warningText.textContent = externalState.status === "deleted" ? local.externalDeleted : local.warning;
    button("reload-external").textContent = local.reloadExternal;
    button("reload-external").hidden = externalState.status === "deleted" || !bridge.reload;

    statusEl.textContent = customStatusText;
    aiDrawer.refreshLabels();
  }

  async function runSearch(query: string) {
    const { token, signal } = searchGuard.next();
    searchMatches = [];
    activeMatchIdx = -1;
    const q = query.trim();
    if (!q) {
      searchCount.textContent = "";
      return;
    }
    searchCount.textContent = language.local.searchSearching;
    if (kind === "epub" && epubDoc) {
      const hits = await epubDoc.search(q, signal);
      if (!searchGuard.isCurrent(token)) return;
      searchMatches = hits;
    } else {
      const hay = (await getPlainTextSnapshot(500_000)).toLowerCase();
      const lower = q.toLowerCase();
      let pos = 0;
      let idx = 0;
      while ((pos = hay.indexOf(lower, pos)) !== -1 && searchMatches.length < 200) {
        searchMatches.push({ pageIndex: 0, index: idx++, label: kind.toUpperCase(), excerpt: hay.slice(Math.max(0, pos - 20), pos + lower.length + 20) });
        pos += lower.length;
      }
    }
    if (!searchMatches.length) {
      searchCount.textContent = language.local.searchNoMatch;
      return;
    }
    jumpToMatch(0);
  }

  function jumpToMatch(nextIdx: number) {
    if (!searchMatches.length) return;
    activeMatchIdx = (nextIdx + searchMatches.length) % searchMatches.length;
    const hit = searchMatches[activeMatchIdx];
    searchCount.textContent = `${activeMatchIdx + 1} / ${searchMatches.length}`;
    if (kind === "epub" && hit.pageIndex !== epubChapterIndex) {
      epubChapterIndex = hit.pageIndex;
      void renderContent();
    } else {
      const finder = (window as Window & { find?: (s: string) => boolean }).find;
      try { finder?.(searchInput.value.trim()); } catch { /* ignore */ }
    }
  }

  const closeMore = () => { moreMenu.hidden = true; moreBtn.setAttribute("aria-expanded", "false"); };
  const closeModal = () => { modalBackdrop.hidden = true; modalBody.replaceChildren(); };

  // 事件绑定
  button("toggle-sidebar").onclick = () => {
    sidebarOpen = !sidebarOpen;
    sidebar.hidden = !sidebarOpen;
    button("toggle-sidebar").setAttribute("aria-expanded", String(sidebarOpen));
  };
  button("source-toggle").onclick = () => {
    sourceView = !sourceView;
    renderLabels();
    void renderContent();
  };
  button("open-file").onclick = () => { void bridge.openDialog?.(); };
  button("menu-open").onclick = () => { closeMore(); void bridge.openDialog?.(); };
  button("menu-recent").onclick = () => { closeMore(); void openRecentFilesModal(bridge, assistProvider, { backdrop: modalBackdrop, title: modalTitle, body: modalBody }); };
  button("ai-btn").onclick = () => aiDrawer.toggle();
  button("menu-ai").onclick = () => { closeMore(); aiDrawer.open(); };
  button("import").onclick = () => { void openRichImportModal(bridge, assistProvider, { backdrop: modalBackdrop, title: modalTitle, body: modalBody }); };
  button("save").onclick = async () => {
    const ok = await bridge.copy(null).catch(() => false);
    if (ok === true) setStatus(language.local.copiedOriginalUntouched);
    else if (ok === false) setStatus(language.local.copyFailed);
  };
  button("print-btn").onclick = () => { if (bridge.print) void bridge.print(); else window.print(); };
  button("menu-print").onclick = () => { closeMore(); button("print-btn").click(); };
  button("menu-theme").onclick = () => {
    closeMore();
    theme = theme === "system" ? "light" : theme === "light" ? "dark" : "system";
    applyViewerTheme(theme);
    void bridge.updateTheme?.(theme);
    renderLabels();
  };
  button("menu-open-with").onclick = () => { closeMore(); void bridge.openWith?.(); };
  button("menu-reveal").onclick = () => { closeMore(); void bridge.revealInFolder?.(); };
  button("menu-info").onclick = async () => {
    closeMore();
    const info = await bridge.getInfo?.().catch(() => null);
    if (!info) return;
    modalTitle.textContent = language.local.fileInfo;
    const dl = document.createElement("dl");
    dl.className = "info-kv";
    const rows: Array<[string, string]> = [
      ["Name", info.name],
      ["Path", info.fullPath],
      ["Format", info.kind.toUpperCase()],
      ["Size", formatBytesCompact(info.size)],
      ["Modified", new Date(info.mtimeMs).toLocaleString(language.locale)],
      ["Access", language.local.viewOnly],
    ];
    for (const [k, v] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
    modalBody.replaceChildren(dl);
    modalBackdrop.hidden = false;
  };
  button("modal-close").onclick = closeModal;
  modalBackdrop.onclick = e => { if (e.target === modalBackdrop) closeModal(); };
  moreBtn.onclick = e => {
    e.stopPropagation();
    const opening = moreMenu.hidden;
    moreMenu.hidden = !opening;
    moreBtn.setAttribute("aria-expanded", String(opening));
  };
  document.addEventListener("click", e => {
    if (!moreMenu.hidden && !moreBtn.parentElement?.contains(e.target as Node)) closeMore();
  });

  const openSearch = () => { searchBar.hidden = false; searchInput.focus(); searchInput.select(); };
  const closeSearch = () => { searchBar.hidden = true; searchGuard.abort(); searchCount.textContent = ""; main.focus(); };
  button("search-btn").onclick = openSearch;
  button("menu-search").onclick = () => { closeMore(); openSearch(); };
  button("search-close").onclick = closeSearch;
  button("search-prev").onclick = () => jumpToMatch(activeMatchIdx - 1);
  button("search-next").onclick = () => jumpToMatch(activeMatchIdx + 1);
  searchInput.oninput = () => { void runSearch(searchInput.value); };
  searchInput.onkeydown = e => {
    if (e.key === "Enter") { e.preventDefault(); jumpToMatch(e.shiftKey ? activeMatchIdx - 1 : activeMatchIdx + 1); }
    else if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
  };

  button("zoom-in").onclick = () => { zoom = Math.min(250, zoom + 10); applyZoom(); scheduleSavePosition(); };
  button("zoom-out").onclick = () => { zoom = Math.max(60, zoom - 10); applyZoom(); scheduleSavePosition(); };

  button("reload-external").onclick = async () => {
    const next = await bridge.reload?.().catch(() => null);
    if (!next) { setStatus(language.local.readFailed); return; }
    file = next;
    externalState = { changed: false, status: "unchanged" };
    await parseFile();
    renderOutline();
    renderLabels();
    await renderContent();
  };

  document.onkeydown = e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === "f") { e.preventDefault(); openSearch(); }
    else if (mod && !e.altKey && e.key.toLowerCase() === "p") { e.preventDefault(); button("print-btn").click(); }
    else if (e.key === "Escape") {
      if (!modalBackdrop.hidden) closeModal();
      else if (!searchBar.hidden) closeSearch();
      else if (!moreMenu.hidden) closeMore();
      else aiDrawer.close();
    }
  };

  let dragDepth = 0;
  window.addEventListener("dragenter", e => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) { dragDepth += 1; dropOverlay.hidden = false; }
  });
  window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) dropOverlay.hidden = true; });
  window.addEventListener("drop", () => { dragDepth = 0; dropOverlay.hidden = true; });

  bridge.onDropResult?.(res => {
    if (res.rejected?.length) setStatus(`${language.local.dropRejected} ${res.rejected.join(", ")}`);
  });
  bridge.onChanged(raw => {
    externalState = normalizeExternalChange(raw);
    renderLabels();
  });
  bridge.onLanguage(async locale => {
    const next = await loadDocumentCopy(locale).catch(() => null);
    if (next) { language = next; renderLabels(); }
  });

  main.addEventListener("scroll", scheduleSavePosition, { passive: true });

  const cleanup = () => {
    searchGuard.abort();
    detachExcerptBar();
    aiDrawer.dispose();
    epubDoc?.dispose();
    revokeBlobs();
  };
  window.addEventListener("beforeunload", cleanup);

  await parseFile();
  renderOutline();
  renderLabels();
  applyZoom();
  await renderContent();
  if (file.readingPosition?.scrollTop) {
    main.scrollTop = file.readingPosition.scrollTop;
  }

  return { dispose: cleanup };
}
