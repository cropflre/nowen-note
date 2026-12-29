import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { loadDocumentCopy, type DocumentBridge } from "./documentEditor";
import {
  applyViewerTheme,
  capabilitiesFor,
  createGenerationGuard,
  formatBytesCompact,
  normalizeExternalChange,
  type DegradationWarningCode,
  type DocumentPreferences,
  type ExternalChangePayload,
  type OutlineItem,
  type ReadingPosition,
  type RecoveryPayload,
  type SearchMatch,
  type ViewerTheme,
} from "./documentAdapter";
import type { OfficeCellSelection, OfficeKind, OfficePatch, OpenedOfficeDocument } from "./localOffice";
import {
  attachReadingExcerptBar,
  createDocumentAiDrawer,
  openRecentFilesModal,
  openRichImportModal,
  type AssistContextProvider,
  type DocAiResponse,
  type DocAiScope,
  type LibraryContextResult,
  type RecentLocalFileItem,
  type RichImportMode,
} from "./documentAssist";

interface BinaryFile {
  kind: OfficeKind | "pdf";
  name: string;
  locale: string;
  bytes: ArrayBuffer;
  sessionId?: string;
  displayTitle?: string;
  size?: number;
  mtimeMs?: number;
  readOnly?: boolean;
  readOnlyReason?: string | null;
  convertedFromLegacy?: boolean;
  preferences?: DocumentPreferences;
  readingPosition?: ReadingPosition | null;
  recovery?: RecoveryPayload | null;
  externalState?: ExternalChangePayload;
}

export interface BinaryBridge extends Pick<DocumentBridge, "onChanged" | "onLanguage" | "dirty"> {
  read(): Promise<BinaryFile>;
  openWith(): Promise<boolean | null>;
  copy(bytes: ArrayBuffer | null, options?: { forceUtf8?: boolean }): ReturnType<DocumentBridge["copy"]>;
  openLastCopy?(): Promise<boolean>;
  importNote(
    bytes: string | ArrayBuffer | null,
    options?: {
      requestId?: string;
      allowDuplicate?: boolean;
      mode?: RichImportMode | "auto";
      notebookId?: string;
      title?: string;
      location?: string;
      markdownText?: string;
      excerpt?: boolean;
    },
  ): ReturnType<DocumentBridge["importNote"]>;
  getLibraryContext?(): Promise<LibraryContextResult>;
  listRecent?(): Promise<RecentLocalFileItem[]>;
  openRecent?(documentKey: string): Promise<{ ok: boolean; reason?: string | null }>;
  removeRecent?(documentKey: string): Promise<boolean>;
  askAi?(payload: { requestId: string; scope: DocAiScope; location: string; prompt: string; content: string }): Promise<DocAiResponse>;
  cancelAi?(requestId: string): Promise<boolean>;
  openDialog?(): Promise<{ opened: number; rejected?: string[]; canceled?: boolean }>;
  reload?(): Promise<BinaryFile | null>;
  getInfo?(): Promise<{ name: string; directory: string; fullPath: string; size: number; mtimeMs: number; encoding: string | null; hadBom: boolean; kind: string; readOnly: boolean; readOnlyReason: string | null } | null>;
  revealInFolder?(): Promise<boolean>;
  saveRecovery?(payload: { revision: number; officePatches: OfficePatch[] }): Promise<{ ok: boolean }>;
  discardRecovery?(): Promise<boolean>;
  saveReadingPosition?(pos: ReadingPosition): Promise<boolean>;
  updateTheme?(theme: ViewerTheme): Promise<ViewerTheme | null>;
  print?(): Promise<boolean>;
  onDropResult?(handler: (res: { opened: number; rejected: string[] }) => void): void;
  onSaveAndCloseRequest?(handler: (mode: "save" | "copy") => Promise<boolean>): void;
}

const WARNING_KEY_MAP: Record<DegradationWarningCode, keyof Awaited<ReturnType<typeof loadDocumentCopy>>["local"]> = {
  "floating-objects": "warnFloatingObjects",
  "tracked-changes": "warnTrackedChanges",
  comments: "warnComments",
  "complex-fields": "warnComplexFields",
  "charts-or-smartart": "warnChartsOrSmartart",
  macros: "warnMacros",
  "formula-no-recalc": "warnFormulaNoRecalc",
  "formula-cache-stale": "warnFormulaCacheStale",
  "pivot-tables": "warnPivotTables",
  "conditional-formatting": "warnConditionalFormatting",
  animations: "warnAnimations",
  media: "warnMedia",
  "scanned-pdf": "warnScannedPdf",
};

function makeRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function mountBinaryDocument(bridge: BinaryBridge, initialFile: BinaryFile) {
  let file = initialFile;
  let language = await loadDocumentCopy(file.locale);
  type Message = keyof typeof language.local;
  let status: Message | null = "loading";
  let customStatusText: string | null = null;
  const { kind, name } = file;
  const pdf = kind === "pdf";
  const slides = kind === "pptx";
  const excel = kind === "xlsx";
  const readOnlyDoc = pdf || file.convertedFromLegacy === true;
  const caps = capabilitiesFor(kind, { readOnly: readOnlyDoc });

  let theme: ViewerTheme = file.preferences?.theme ?? "system";
  applyViewerTheme(theme);

  let office: OpenedOfficeDocument | undefined;
  let reader: PDFDocumentProxy | undefined;
  let pdfjsModule: typeof import("pdfjs-dist/legacy/build/pdf.mjs") | undefined;
  let task: RenderTask | undefined;
  const renderGuard = createGenerationGuard();
  const searchGuard = createGenerationGuard();

  let index = Math.max(0, file.readingPosition?.page ?? 0);
  let total = 0;
  let zoom = file.readingPosition?.zoom ?? file.preferences?.defaultZoom ?? 100;
  let rotation = 0;
  let continuousMode = false;
  let version = 0;
  let saved = 0;
  let editing = false;
  let busy = false;
  let failed = false;
  let sidebarOpen = false;
  let sidebarTab: "outline" | "thumbs" = pdf || slides || excel ? "thumbs" : "outline";
  let notesOpen = slides;
  let pdfOutline: OutlineItem[] = [];
  let scannedPdfDetected = false;
  let pendingRecovery: RecoveryPayload | null = file.recovery ?? null;
  let externalState: ExternalChangePayload = file.externalState ?? { changed: false, status: "unchanged" };
  let copyAvailableToOpen = false;
  let lastImportStatus: string | null = null;
  let currentMatches: SearchMatch[] = [];
  let activeMatchIdx = -1;
  let searchQuery = "";
  const pdfTextCache = new Map<number, string>();
  const pdfRenderedPages = new Map<number, HTMLCanvasElement>();
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let posTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  document.body.className = "binary";
  document.body.innerHTML = `
    <header>
      <span class="doc-brand-icon" aria-hidden="true">${kind.toUpperCase()}</span>
      <button id="toggle-sidebar" class="hide-narrow" aria-expanded="false"></button>
      <strong id="doc-title"></strong>
      <span id="state" data-state="clean"></span>
      <div class="toolbar-group">
        <button id="open-file" class="hide-narrow"></button>
        <button id="search-btn" class="hide-narrow"></button>
        <button id="ai-btn" class="hide-narrow" hidden></button>
        <button id="print-btn" class="hide-narrow"></button>
        <button id="open-with" class="hide-narrow"></button>
        <button id="import"></button>
        <button id="save"></button>
        <div class="more-wrap">
          <button id="more-btn" aria-haspopup="menu" aria-expanded="false">…</button>
          <div id="more-menu" class="more-menu" role="menu" hidden>
            <button id="menu-open" role="menuitem"></button>
            <button id="menu-recent" role="menuitem" hidden></button>
            <button id="menu-search" role="menuitem"></button>
            <button id="menu-ai" role="menuitem" hidden></button>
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
    <div id="recovery-banner" class="doc-banner doc-banner-recovery" role="region" aria-live="polite" hidden>
      <span id="recovery-text" class="doc-banner-text"></span>
      <div class="doc-banner-actions">
        <button id="restore-draft" class="btn-primary-inline"></button>
        <button id="view-original"></button>
        <button id="discard-draft"></button>
      </div>
    </div>
    <aside hidden role="alert">
      <span id="warning-text" class="doc-banner-text"></span>
      <div class="doc-banner-actions">
        <button id="reload-external"></button>
      </div>
    </aside>
    <div id="degradation-bar" class="doc-banner doc-banner-degrade" hidden>
      <span id="degradation-text" class="doc-banner-text"></span>
    </div>
    <nav class="doc-subnav" hidden>
      <select hidden aria-label="Sheet"></select>
      <button id="prev">‹</button>
      <input id="page-input" class="page-jump-input" type="text" inputmode="numeric" hidden aria-label="Page">
      <span id="page"></span>
      <button id="next">›</button>
      <button id="minus">−</button><span id="zoom"></span><button id="plus">+</button>
      <button id="fit-width" hidden></button>
      <button id="rotate" hidden></button>
      <button id="scroll-mode" hidden></button>
      <button id="edit"></button>
      <button id="present"></button>
      <button id="notes-toggle" hidden></button>
    </nav>
    <div id="formula-bar" class="formula-bar" hidden>
      <span id="formula-ref" class="formula-bar-ref">—</span>
      <span id="formula-value" class="formula-bar-value"></span>
    </div>
    <div id="search-bar" class="doc-search-bar" hidden role="search">
      <input id="search-input" type="search">
      <span id="search-count" class="doc-search-count"></span>
      <button id="search-prev">‹</button>
      <button id="search-next">›</button>
      <button id="search-close">✕</button>
    </div>
    <div class="doc-workspace">
      <section id="sidebar" class="doc-sidebar" hidden aria-label="Navigation">
        <div id="sidebar-tabs" class="doc-sidebar-tabs" hidden>
          <button id="tab-thumbs"></button>
          <button id="tab-outline"></button>
        </div>
        <div id="sidebar-list" class="doc-sidebar-list"></div>
      </section>
      <div class="doc-stage">
        <main></main>
        <div id="slide-notes" class="slide-notes-panel" hidden>
          <div id="slide-notes-label" class="slide-notes-label"></div>
          <div id="slide-notes-body"></div>
        </div>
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
      <button id="status-action" hidden></button>
      <span id="format"></span>
    </footer>`;

  const element = (id: string) => document.getElementById(id)!;
  const button = (id: string) => element(id) as HTMLButtonElement;
  const main = document.querySelector("main")!;
  const nav = document.querySelector("nav")!;
  const warning = document.querySelector<HTMLElement>("aside")!;
  const warningText = element("warning-text");
  const sheets = document.querySelector("select")!;
  const title = element("doc-title");
  const statusEl = document.querySelector<HTMLElement>('footer [role="status"]')!;
  const statusAction = button("status-action");
  const sidebar = element("sidebar");
  const sidebarTabs = element("sidebar-tabs");
  const sidebarList = element("sidebar-list");
  const searchBar = element("search-bar");
  const searchInput = element("search-input") as HTMLInputElement;
  const searchCount = element("search-count");
  const formulaBar = element("formula-bar");
  const formulaRef = element("formula-ref");
  const formulaValue = element("formula-value");
  const slideNotes = element("slide-notes");
  const slideNotesBody = element("slide-notes-body");
  const degradationBar = element("degradation-bar");
  const degradationText = element("degradation-text");
  const recoveryBanner = element("recovery-banner");
  const recoveryText = element("recovery-text");
  const moreBtn = button("more-btn");
  const moreMenu = element("more-menu");
  const modalBackdrop = element("modal-backdrop");
  const modalTitle = element("modal-title");
  const modalBody = element("modal-body");
  const dropOverlay = element("drop-overlay");
  const pageInput = element("page-input") as HTMLInputElement;

  title.textContent = file.displayTitle || name;
  title.title = name;
  element("format").textContent = kind.toUpperCase();

  function allActiveWarnings(): DegradationWarningCode[] {
    const list = new Set<DegradationWarningCode>(office?.warnings ?? []);
    if (scannedPdfDetected) list.add("scanned-pdf");
    return Array.from(list);
  }

  function renderDegradationBanner() {
    const active = allActiveWarnings();
    const msgs = active.map(code => language.local[WARNING_KEY_MAP[code]]).filter(Boolean);
    if (file.convertedFromLegacy) {
      msgs.unshift(language.local.legacyConvertedBanner || "Read-only preview converted locally by LibreOffice (original file untouched)");
    }
    if (!msgs.length) {
      degradationBar.hidden = true;
      return;
    }
    degradationBar.hidden = false;
    degradationText.textContent = `${language.local.degradationTitle}：${msgs.join("；")}`;
  }

  function renderRecoveryBanner() {
    if (pdf || !pendingRecovery?.officePatches?.length) {
      recoveryBanner.hidden = true;
      return;
    }
    recoveryBanner.hidden = false;
    const when = new Date(pendingRecovery.updatedAt).toLocaleString(language.locale);
    recoveryText.textContent = pendingRecovery.sourceMatchesCurrent
      ? `${language.local.recoveryBanner} (${when})`
      : `${language.local.recoveryBanner} (${when}) · ${language.local.recoveryChangedWarning}`;
    button("restore-draft").textContent = language.local.restoreDraft;
    button("view-original").textContent = language.local.viewOriginal;
    button("discard-draft").textContent = language.local.discardDraft;
  }

  function labels() {
    const { local, editor, locale } = language;
    const dirty = version !== saved;
    document.documentElement.lang = locale;
    document.title = (dirty ? "• " : "") + (file.displayTitle || name) + " — Nowen Note";

    const stateNode = element("state");
    stateNode.textContent = dirty ? local.unsaved : readOnlyDoc ? local.viewOnly : local.local;
    stateNode.dataset.state = dirty ? "dirty" : externalState.changed ? "conflict" : readOnlyDoc ? "read-only" : "clean";

    button("open-file").textContent = local.openFile;
    button("open-file").title = local.openFileHint;
    button("open-file").hidden = !bridge.openDialog;
    button("search-btn").textContent = local.search;
    button("ai-btn").textContent = local.docAiTitle || "Document AI";
    button("ai-btn").hidden = !bridge.askAi;
    button("print-btn").textContent = local.print;
    button("open-with").textContent = local.openWith;
    button("open-with").title = local.original;
    button("save").textContent = local.saveAs;
    button("import").textContent = local.importNote;
    button("import").title = local.importFile;
    button("save").disabled = button("import").disabled = busy || !total;

    button("toggle-sidebar").textContent = slides ? local.thumbnails : excel ? local.sheets : local.outline;
    button("toggle-sidebar").title = local.sidebar;
    button("toggle-sidebar").hidden = !total || (!caps.outline && !caps.thumbnails);
    button("tab-thumbs").textContent = local.thumbnails;
    button("tab-outline").textContent = local.outline;
    button("tab-thumbs").setAttribute("aria-pressed", String(sidebarTab === "thumbs"));
    button("tab-outline").setAttribute("aria-pressed", String(sidebarTab === "outline"));
    sidebarTabs.hidden = !pdf;

    warning.hidden = !externalState.changed;
    warningText.textContent = externalState.status === "deleted"
      ? local.externalDeleted
      : local.warning;
    button("reload-external").hidden = externalState.status === "deleted" || !bridge.reload || dirty;
    button("reload-external").textContent = local.reloadExternal;

    button("prev").title = editor.previous;
    button("next").title = editor.next;
    button("prev").disabled = index === 0;
    button("next").disabled = index >= total - 1;
    element("page").textContent = (index + 1) + " / " + total;
    pageInput.value = String(index + 1);
    pageInput.hidden = !pdf || total <= 1;
    element("zoom").textContent = zoom + "%";
    button("minus").title = local.zoomOut;
    button("plus").title = local.zoomIn;
    button("minus").disabled = zoom <= 50;
    button("plus").disabled = zoom >= 300;
    button("fit-width").hidden = !pdf;
    button("fit-width").textContent = local.fitWidth;
    button("rotate").hidden = !pdf;
    button("rotate").textContent = local.rotate;
    button("scroll-mode").hidden = !pdf || total <= 1;
    button("scroll-mode").textContent = continuousMode ? local.singlePage : local.continuousScroll;
    button("scroll-mode").setAttribute("aria-pressed", String(continuousMode));

    button("edit").hidden = readOnlyDoc;
    button("edit").textContent = excel ? local.editCells : local.editText;
    button("edit").setAttribute("aria-pressed", String(editing));
    button("present").hidden = !slides;
    button("present").textContent = document.fullscreenElement ? local.exitShow : local.present;
    button("notes-toggle").hidden = !slides;
    button("notes-toggle").textContent = local.notes;
    button("notes-toggle").setAttribute("aria-pressed", String(notesOpen));

    nav.hidden = !total;
    button("prev").hidden = button("next").hidden = element("page").hidden = total <= 1;
    formulaBar.hidden = !excel || !total;
    if (excel && !formulaValue.textContent) formulaValue.textContent = local.formulaBarEmpty;

    moreBtn.title = local.moreActions;
    moreBtn.setAttribute("aria-label", local.moreActions);
    button("menu-open").textContent = local.openFile;
    button("menu-open").hidden = !bridge.openDialog;
    button("menu-recent").textContent = local.recentFilesTitle || "Recent files";
    button("menu-recent").hidden = !bridge.listRecent || !file.preferences?.recentFilesEnabled;
    button("menu-search").textContent = local.search;
    button("menu-ai").textContent = local.docAiTitle || "Document AI";
    button("menu-ai").hidden = !bridge.askAi;
    button("menu-print").textContent = local.print;
    const themeLabel = theme === "light" ? local.themeLight : theme === "dark" ? local.themeDark : local.themeSystem;
    button("menu-theme").textContent = `${local.themeToggle}: ${themeLabel}`;
    button("menu-open-with").textContent = local.openWith;
    button("menu-info").textContent = local.fileInfo;
    button("menu-info").hidden = !bridge.getInfo;
    button("menu-reveal").textContent = local.revealInFolder;
    button("menu-reveal").hidden = !bridge.revealInFolder;

    searchInput.placeholder = local.searchPlaceholder;
    button("search-prev").title = editor.previous;
    button("search-next").title = editor.next;
    button("search-close").title = editor.close;
    element("slide-notes-label").textContent = local.notes;
    element("drop-overlay-card").textContent = local.dropHint;
    button("modal-close").textContent = editor.close;

    statusEl.textContent = customStatusText ?? (status ? local[status] :
      excel ? local.sheetHint : pdf ? (scannedPdfDetected ? local.scannedPdfHint : local.viewOnly) : local.limited);
    statusAction.hidden = !((status === "copied" || status === "copiedOriginalUntouched") && copyAvailableToOpen && bridge.openLastCopy);
    if (!statusAction.hidden) {
      statusAction.textContent = local.openCopy;
      statusAction.onclick = () => { void bridge.openLastCopy?.(); };
    }

    renderDegradationBanner();
    renderRecoveryBanner();
    if (failed) {
      main.innerHTML = `<div class="doc-center-card" role="alert"></div>`;
      main.querySelector(".doc-center-card")!.textContent = local.cannotPreview;
    }
  }

  function scheduleOfficeRecoverySave() {
    if (pdf || !office || !bridge.saveRecovery) return;
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (version === saved || !office) return;
      const patches = office.getPatches();
      if (patches.length) {
        void bridge.saveRecovery?.({ revision: version, officePatches: patches });
      }
    }, 1200);
  }

  function scheduleSaveReadingPosition() {
    if (!bridge.saveReadingPosition || !total) return;
    if (posTimer) clearTimeout(posTimer);
    posTimer = setTimeout(() => {
      posTimer = null;
      void bridge.saveReadingPosition?.({
        page: index,
        scrollTop: main.scrollTop,
        zoom,
        sheet: excel ? office?.pages[index]?.sheet : undefined,
      });
    }, 600);
  }

  function change() {
    if (version === saved) bridge.dirty(true);
    version += 1;
    status = null;
    customStatusText = null;
    lastImportStatus = null;
    scheduleOfficeRecoverySave();
    labels();
  }

  function edit(enabled: boolean) {
    editing = enabled;
    for (const run of main.querySelectorAll<HTMLElement>(".office-text")) {
      run.contentEditable = enabled ? "plaintext-only" : "false";
    }
    labels();
  }

  function evictPdfCanvasCache(keepPage: number) {
    if (pdfRenderedPages.size <= 6) return;
    for (const [pg, canvas] of Array.from(pdfRenderedPages.entries())) {
      if (Math.abs(pg - keepPage) <= 2) continue;
      canvas.width = 0;
      canvas.height = 0;
      pdfRenderedPages.delete(pg);
      if (pdfRenderedPages.size <= 6) break;
    }
  }

  async function renderPdfPageInto(
    pageNum: number,
    container: HTMLElement,
    token: number,
    highlightQuery?: string,
  ): Promise<void> {
    if (!reader || !renderGuard.isCurrent(token)) return;
    const page: PDFPageProxy = await reader.getPage(pageNum);
    if (!renderGuard.isCurrent(token)) return;

    const unit = page.getViewport({ scale: 1, rotation });
    const availWidth = Math.max(320, main.clientWidth - 48);
    const baseScale = Math.min(2, Math.max(1, availWidth) / unit.width);
    const scale = baseScale * (zoom / 100);
    const ratio = Math.min(
      (window.devicePixelRatio || 1) * scale,
      6000 / Math.max(unit.width, unit.height),
      Math.sqrt(12_000_000 / Math.max(1, unit.width * unit.height)),
    );
    const viewport = page.getViewport({ scale: ratio, rotation });
    const cssWidth = Math.min(8000, unit.width * scale);
    const cssHeight = cssWidth * (unit.height / unit.width);

    const wrap = document.createElement("div");
    wrap.className = "pdf-page-wrap";
    wrap.dataset.page = String(pageNum);
    wrap.style.width = `${cssWidth}px`;
    wrap.style.height = `${cssHeight}px`;

    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    wrap.append(canvas);

    const textLayerEl = document.createElement("div");
    textLayerEl.className = "pdf-text-layer";
    wrap.append(textLayerEl);
    container.append(wrap);

    const ctx = canvas.getContext("2d");
    if (ctx) {
      task = page.render({ canvasContext: ctx, viewport });
      await task.promise;
    }
    if (!renderGuard.isCurrent(token)) return;
    pdfRenderedPages.set(pageNum, canvas);
    evictPdfCanvasCache(pageNum);

    // 渲染可选文字层（支持选择/复制和搜索高亮），同时检测无文字层的扫描 PDF
    if (typeof page.getTextContent === "function") {
      try {
        const textContent = await page.getTextContent();
        if (!renderGuard.isCurrent(token)) return;
        const items = (textContent?.items || []) as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>;
        const joined = items.map(it => it.str || "").join(" ").trim();
        pdfTextCache.set(pageNum, joined);
        if (!joined && !scannedPdfDetected) {
          scannedPdfDetected = true;
          labels();
        }
        const cssViewport = page.getViewport({ scale: cssWidth / unit.width, rotation });
        const needle = (highlightQuery || "").trim().toLowerCase();
        for (const item of items) {
          if (!item.str) continue;
          const span = document.createElement("span");
          span.textContent = item.str;
          if (needle && item.str.toLowerCase().includes(needle)) {
            span.classList.add("pdf-search-match");
          }
          if (Array.isArray(item.transform) && item.transform.length >= 6) {
            const tx = pdfjsModule?.Util?.transform
              ? pdfjsModule.Util.transform(cssViewport.transform, item.transform)
              : [item.transform[0], item.transform[1], item.transform[2], item.transform[3], item.transform[4] * (cssWidth / unit.width), cssHeight - item.transform[5] * (cssWidth / unit.width)];
            const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(tx[0]) || 12;
            span.style.left = `${tx[4]}px`;
            span.style.top = `${tx[5] - fontHeight}px`;
            span.style.fontSize = `${fontHeight}px`;
          }
          textLayerEl.append(span);
        }
      } catch {
        // 某些测试 mock 未提供 getTextContent，保持 canvas 正常展示
      }
    }
  }

  async function renderSidebar() {
    sidebarList.replaceChildren();
    if (!sidebarOpen || !total) return;

    if (pdf && sidebarTab === "outline") {
      if (!pdfOutline.length) {
        const empty = document.createElement("div");
        empty.className = "doc-sidebar-empty";
        empty.textContent = language.local.noOutline;
        sidebarList.append(empty);
        return;
      }
      for (const item of pdfOutline) {
        const btn = document.createElement("button");
        btn.className = "doc-outline-item";
        btn.style.paddingLeft = `${8 + (item.level - 1) * 12}px`;
        btn.textContent = item.title;
        btn.title = item.title;
        btn.onclick = () => {
          if (typeof item.pageIndex === "number") {
            index = Math.max(0, Math.min(total - 1, item.pageIndex));
            void render();
          }
        };
        sidebarList.append(btn);
      }
      return;
    }

    if (pdf && sidebarTab === "thumbs" && reader) {
      const cap = Math.min(total, 24);
      for (let i = 0; i < cap; i += 1) {
        const btn = document.createElement("button");
        btn.className = "doc-thumb-item";
        btn.setAttribute("aria-current", String(i === index));
        const capEl = document.createElement("span");
        capEl.className = "doc-thumb-caption";
        capEl.textContent = `${i + 1} / ${total}`;
        btn.append(capEl);
        btn.onclick = () => { index = i; void render(); };
        sidebarList.append(btn);
      }
      // 异步低清渲染可见缩略图（不阻塞正文）
      for (let i = 0; i < cap; i += 1) {
        if (!sidebarOpen || disposed) break;
        try {
          const pg = await reader.getPage(i + 1);
          const vp = pg.getViewport({ scale: 0.25, rotation });
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const ctx = canvas.getContext("2d");
          if (ctx) {
            await pg.render({ canvasContext: ctx, viewport: vp }).promise;
            const targetBtn = sidebarList.children[i];
            if (targetBtn) targetBtn.prepend(canvas);
          }
        } catch {
          break;
        }
      }
      return;
    }

    if (office?.kind === "docx") {
      if (!office.outline.length) {
        const empty = document.createElement("div");
        empty.className = "doc-sidebar-empty";
        empty.textContent = language.local.noOutline;
        sidebarList.append(empty);
        return;
      }
      for (const item of office.outline) {
        const btn = document.createElement("button");
        btn.className = "doc-outline-item";
        btn.style.paddingLeft = `${8 + (item.level - 1) * 12}px`;
        btn.textContent = item.title;
        btn.title = item.title;
        btn.onclick = () => {
          if (item.elementId) {
            document.getElementById(item.elementId)?.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        };
        sidebarList.append(btn);
      }
      return;
    }

    if (office?.kind === "xlsx") {
      const seen = new Set<string>();
      office.pages.forEach((p, i) => {
        if (!p.sheet || seen.has(p.sheet)) return;
        seen.add(p.sheet);
        const btn = document.createElement("button");
        btn.className = "doc-outline-item";
        btn.textContent = p.sheet;
        btn.setAttribute("aria-current", String(office!.pages[index]?.sheet === p.sheet));
        btn.onclick = () => { index = i; void render(); };
        sidebarList.append(btn);
      });
      return;
    }

    if (office?.kind === "pptx") {
      office.pages.forEach((p, i) => {
        const btn = document.createElement("button");
        btn.className = "doc-thumb-item";
        btn.setAttribute("aria-current", String(i === index));
        const capEl = document.createElement("span");
        capEl.className = "doc-thumb-caption";
        capEl.textContent = `${i + 1}. ${p.thumbnailText || p.title || `Slide ${i + 1}`}`;
        btn.append(capEl);
        btn.onclick = () => { index = i; void render(); };
        sidebarList.append(btn);
      });
    }
  }

  async function render(highlight?: SearchMatch) {
    const { token } = renderGuard.next();
    task?.cancel();
    failed = false;
    main.replaceChildren();
    main.scrollTop = main.scrollLeft = 0;
    labels();

    if (office) {
      const page = office.pages[index];
      if (!page) return;
      if (page.sheet) sheets.value = page.sheet;
      const surface = page.render();
      surface.style.zoom = String(zoom / 100);
      main.append(surface);
      edit(editing);

      if (slides) {
        slideNotes.hidden = !notesOpen;
        slideNotesBody.textContent = page.notes || language.local.noNotes;
      } else {
        slideNotes.hidden = true;
      }

      if (highlight) {
        const hitEl = highlight.elementId
          ? document.getElementById(highlight.elementId)
          : highlight.ref
            ? surface.querySelector<HTMLElement>(`[data-ref="${highlight.ref}"]`)
            : null;
        if (hitEl) {
          hitEl.classList.add("office-search-hit");
          hitEl.scrollIntoView({ block: "center", inline: "center" });
        }
      }
      if (sidebarOpen) void renderSidebar();
      scheduleSaveReadingPosition();
    } else if (reader) {
      try {
        if (continuousMode && total > 1) {
          const stack = document.createElement("div");
          stack.className = "pdf-pages-stack";
          main.append(stack);
          // 按需渲染当前页前后窗口（最多 5 页）防止大 PDF 一次性耗尽内存
          const start = Math.max(1, index + 1 - 1);
          const end = Math.min(total, index + 1 + 3);
          for (let p = start; p <= end; p += 1) {
            if (!renderGuard.isCurrent(token)) return;
            await renderPdfPageInto(p, stack, token, searchQuery);
          }
        } else {
          await renderPdfPageInto(index + 1, main, token, searchQuery);
        }
        if (sidebarOpen && renderGuard.isCurrent(token)) void renderSidebar();
        scheduleSaveReadingPosition();
      } catch (err) {
        if (renderGuard.isCurrent(token) && (err as Error)?.name !== "RenderingCancelledException") {
          failed = true;
          labels();
        }
      }
    }
  }

  function move(step: number) {
    if (index + step < 0 || index + step >= total) return;
    index += step;
    void render();
  }

  function resize(step: number) {
    const next = Math.max(50, Math.min(300, zoom + step));
    if (next === zoom) return;
    zoom = next;
    if (pdf) void render();
    else {
      const firstChild = main.firstElementChild as HTMLElement | null;
      if (firstChild) firstChild.style.zoom = String(zoom / 100);
      labels();
      scheduleSaveReadingPosition();
    }
  }

  async function runSearch(query: string) {
    searchQuery = query;
    const { token, signal } = searchGuard.next();
    currentMatches = [];
    activeMatchIdx = -1;
    if (!query.trim()) {
      searchCount.textContent = "";
      if (pdf) void render();
      return;
    }
    searchCount.textContent = language.local.searchSearching;
    try {
      if (office) {
        currentMatches = await office.search(query, signal);
      } else if (reader) {
        const needle = query.trim().toLowerCase();
        let anyTextSeen = false;
        for (let p = 1; p <= total; p += 1) {
          if (signal.aborted || !searchGuard.isCurrent(token)) return;
          let text = pdfTextCache.get(p);
          if (text === undefined) {
            const page = await reader.getPage(p);
            if (typeof page.getTextContent === "function") {
              const tc = await page.getTextContent();
              text = ((tc?.items || []) as Array<{ str?: string }>).map(it => it.str || "").join(" ");
            } else {
              text = "";
            }
            pdfTextCache.set(p, text);
          }
          if (text.trim()) anyTextSeen = true;
          if (text.toLowerCase().includes(needle)) {
            currentMatches.push({
              pageIndex: p - 1,
              index: currentMatches.length,
              label: `P${p}`,
              excerpt: text.slice(0, 80),
            });
          }
        }
        if (!anyTextSeen && !currentMatches.length) {
          scannedPdfDetected = true;
          labels();
          searchCount.textContent = language.local.searchUnavailable;
          return;
        }
      }
      if (!searchGuard.isCurrent(token)) return;
      if (!currentMatches.length) {
        searchCount.textContent = language.local.searchNoMatch;
      } else {
        jumpToMatch(0);
      }
    } catch {
      if (searchGuard.isCurrent(token)) searchCount.textContent = "";
    }
  }

  function jumpToMatch(nextIdx: number) {
    if (!currentMatches.length) return;
    activeMatchIdx = (nextIdx + currentMatches.length) % currentMatches.length;
    const match = currentMatches[activeMatchIdx];
    searchCount.textContent = `${activeMatchIdx + 1} / ${currentMatches.length}`;
    index = match.pageIndex;
    void render(match);
  }

  async function send(action: "copy" | "import", allowDuplicate = false): Promise<boolean> {
    if (busy || !total) return false;
    busy = true;
    const atStart = version;
    status = action === "import" ? "importing" : null;
    customStatusText = null;
    labels();
    let ok = false;
    try {
      const data = office ? await office.exportCopy() : null;
      if (action === "copy") {
        const result = await bridge.copy(data);
        if (result) {
          saved = atStart;
          bridge.dirty(version !== saved);
          copyAvailableToOpen = true;
          status = "copiedOriginalUntouched";
          ok = true;
        } else if (result === false) {
          copyAvailableToOpen = false;
          status = "copyFailed";
        }
      } else {
        const requestId = makeRequestId();
        const result = allowDuplicate
          ? await bridge.importNote(data, { requestId, allowDuplicate: true })
          : await bridge.importNote(data);
        lastImportStatus = result;
        status = result === "imported" ? "fileImported" : result;
        ok = result === "imported";
      }
    } catch {
      status = action === "import" ? "failed" : "error";
    } finally {
      busy = false;
      labels();
    }
    return ok;
  }

  async function openInfoModal() {
    if (!bridge.getInfo) return;
    const info = await bridge.getInfo().catch(() => null);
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
      ["Mode", pdf ? language.local.viewOnly : language.local.saveAs],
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
  }

  function runPrint() {
    if (bridge.print) void bridge.print();
    else window.print();
  }

  function closeMoreMenu() {
    moreMenu.hidden = true;
    moreBtn.setAttribute("aria-expanded", "false");
  }

  async function loadPdfWithPassword(password?: string): Promise<void> {
    if (!pdfjsModule) {
      const [pdfjs, worker] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        import("pdfjs-dist/legacy/build/pdf.worker.mjs?url"),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      pdfjsModule = pdfjs;
    }
    try {
      const loadingTask = pdfjsModule.getDocument({
        data: new Uint8Array(file.bytes),
        isEvalSupported: false,
        useSystemFonts: true,
        disableAutoFetch: true,
        ...(password ? { password } : {}),
      });
      reader = await loadingTask.promise;
      total = reader.numPages;
      index = Math.min(index, Math.max(0, total - 1));

      // 加载 PDF 书签目录（可选）
      if (typeof reader.getOutline === "function") {
        try {
          const rawOutline = await reader.getOutline();
          pdfOutline = [];
          type PdfOutlineNode = { title?: string; dest?: string | unknown[] | null; items?: PdfOutlineNode[] };
          const walk = async (items: PdfOutlineNode[], level: number) => {
            for (const item of items || []) {
              let pageIndex: number | undefined;
              try {
                let dest = item.dest;
                if (typeof dest === "string") dest = await reader!.getDestination(dest);
                if (Array.isArray(dest) && dest[0]) {
                  const ref: unknown = dest[0];
                  if (typeof ref === "object" && ref !== null && "num" in ref && "gen" in ref
                    && typeof ref.num === "number" && typeof ref.gen === "number") {
                    pageIndex = await reader!.getPageIndex({ num: ref.num, gen: ref.gen });
                  } else if (typeof ref === "number" && Number.isInteger(ref) && ref >= 0) {
                    pageIndex = ref;
                  }
                }
              } catch { /* ignore */ }
              pdfOutline.push({ id: `pdf-o-${pdfOutline.length}`, title: String(item.title || ""), level, pageIndex });
              if (Array.isArray(item.items) && item.items.length && pdfOutline.length < 300) {
                await walk(item.items, Math.min(6, level + 1));
              }
            }
          };
          await walk(rawOutline || [], 1);
        } catch {
          pdfOutline = [];
        }
      }
      status = null;
      await render();
    } catch (err) {
      if (typeof err === "object" && err !== null && "name" in err && err.name === "PasswordException") {
        status = null;
        failed = false;
        labels();
        const wrong = "code" in err && err.code === 2;
        main.innerHTML = `
          <form class="doc-center-card" id="pdf-pw-form">
            <p>${wrong ? language.local.passwordWrong : language.local.passwordPrompt}</p>
            <input id="pdf-pw-input" type="password" autocomplete="off" placeholder="${language.local.passwordPlaceholder}" required>
            <button type="submit" class="btn-primary-inline">${language.local.passwordUnlock}</button>
          </form>`;
        const form = document.getElementById("pdf-pw-form") as HTMLFormElement;
        const input = document.getElementById("pdf-pw-input") as HTMLInputElement;
        input.focus();
        form.onsubmit = e => {
          e.preventDefault();
          void loadPdfWithPassword(input.value);
        };
        return;
      }
      throw err;
    }
  }

  async function loadContent() {
    office?.dispose();
    office = undefined;
    if (reader) {
      try { await reader.destroy(); } catch { /* ignore */ }
      reader = undefined;
    }
    pdfTextCache.clear();
    pdfRenderedPages.clear();
    scannedPdfDetected = false;
    sheets.replaceChildren();

    if (kind === "pdf") {
      await loadPdfWithPassword();
    } else {
      const { openOffice } = await import("./localOffice");
      office = await openOffice(kind, file.bytes, change, {
        onCellSelect(cell: OfficeCellSelection) {
          formulaRef.textContent = `${cell.sheet}!${cell.ref}`;
          formulaValue.textContent = cell.formula ? `${cell.formula}  →  ${cell.value}` : cell.value;
        },
      });
      total = office.pages.length;
      index = Math.min(index, Math.max(0, total - 1));
      office.pages.forEach(({ sheet }, i) => {
        if (!sheet || sheet === office!.pages[i - 1]?.sheet) return;
        const option = new Option(sheet, sheet);
        option.dataset.index = String(i);
        sheets.add(option);
      });
      sheets.hidden = !excel;
      status = null;
      await render();
    }
  }

  async function extractFullReadableText(maxChars = 24_000): Promise<string> {
    if (pdf && reader) {
      const parts: string[] = [];
      let len = 0;
      for (let p = 1; p <= reader.numPages && len < maxChars; p += 1) {
        let txt = pdfTextCache.get(p);
        if (txt === undefined) {
          try {
            const page = await reader.getPage(p);
            const tc = await page.getTextContent();
            txt = tc.items.map(it => ("str" in it ? it.str : "")).join(" ").trim();
            pdfTextCache.set(p, txt);
          } catch {
            txt = "";
          }
        }
        if (txt) {
          const chunk = `## Page ${p}\n\n${txt}\n\n`;
          parts.push(chunk.slice(0, maxChars - len));
          len += chunk.length;
        }
      }
      return parts.join("").trim();
    }
    if (office) {
      const parts: string[] = [];
      let len = 0;
      for (let i = 0; i < office.pages.length && len < maxChars; i += 1) {
        const pg = office.pages[i];
        const heading = pg.sheet || pg.title || `Page ${i + 1}`;
        const dom = pg.render();
        const body = (dom.innerText || dom.textContent || "").replace(/\s+\n/g, "\n").trim();
        if (body) {
          const chunk = `## ${heading}\n\n${body}${pg.notes ? `\n\n> Notes: ${pg.notes}` : ""}\n\n`;
          parts.push(chunk.slice(0, maxChars - len));
          len += chunk.length;
        }
      }
      return parts.join("").trim();
    }
    return (main.innerText || main.textContent || "").trim().slice(0, maxChars);
  }

  const assistProvider: AssistContextProvider = {
    format: kind,
    fileName: name,
    isDirty: () => version !== saved,
    getLocationLabel: () => {
      if (excel && office?.pages[index]?.sheet) return `Sheet: ${office.pages[index].sheet}`;
      if (slides) return `Slide ${index + 1}/${Math.max(1, total)}`;
      return `Page ${index + 1}/${Math.max(1, total)}`;
    },
    getSelectedText: () => window.getSelection()?.toString().trim() || "",
    getCurrentPageText: () => {
      if (pdf) return (pdfTextCache.get(index + 1) || main.innerText || "").trim();
      const notes = slides && office?.pages[index]?.notes ? `\n\nNotes: ${office.pages[index].notes}` : "";
      return `${(main.innerText || main.textContent || "").trim()}${notes}`;
    },
    getFullExcerptText: (maxChars = 24_000) => {
      if (pdf) {
        const cached = Array.from(pdfTextCache.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([p, txt]) => (txt ? `## Page ${p}\n\n${txt}` : ""))
          .filter(Boolean)
          .join("\n\n");
        return (cached || main.innerText || "").slice(0, maxChars);
      }
      if (office) {
        const parts = office.pages.map((pg, i) => {
          const dom = pg.render();
          const heading = pg.sheet || pg.title || `Page ${i + 1}`;
          return `## ${heading}\n\n${(dom.textContent || "").trim()}`;
        });
        return parts.join("\n\n").slice(0, maxChars);
      }
      return (main.innerText || "").slice(0, maxChars);
    },
    getImportPayload: async () => (office && !readOnlyDoc ? await office.exportCopy() : null),
    getImportMarkdownText: async () => extractFullReadableText(80_000),
    getLocale: () => language.locale,
    getCopy: () => language.local as unknown as Record<string, string>,
    onStatus: msg => { customStatusText = msg; labels(); },
  };

  const aiDrawer = createDocumentAiDrawer(bridge, assistProvider);
  const detachExcerptBar = attachReadingExcerptBar(
    main,
    bridge,
    assistProvider,
    bridge.askAi ? { onAskAiWithSelection: selected => aiDrawer.open(selected) } : {},
  );

  // 事件绑定
  button("open-with").onclick = async () => {
    const opened = await bridge.openWith().catch(() => false);
    if (opened === false) { status = "readFailed"; labels(); }
  };
  button("open-file").onclick = () => { void bridge.openDialog?.(); };
  button("ai-btn").onclick = () => aiDrawer.toggle();
  button("menu-ai").onclick = () => { closeMoreMenu(); aiDrawer.open(); };
  button("menu-recent").onclick = () => {
    closeMoreMenu();
    void openRecentFilesModal(bridge, assistProvider, { backdrop: modalBackdrop, title: modalTitle, body: modalBody });
  };
  button("save").onclick = () => void send("copy");
  button("import").onclick = () => {
    if (bridge.getLibraryContext) {
      void openRichImportModal(bridge, assistProvider, { backdrop: modalBackdrop, title: modalTitle, body: modalBody });
      return;
    }
    if (lastImportStatus === "duplicate") {
      if (window.confirm(language.local.duplicateConfirm)) void send("import", true);
      return;
    }
    void send("import");
  };
  button("edit").onclick = () => edit(!editing);
  button("prev").onclick = () => move(-1);
  button("next").onclick = () => move(1);
  button("minus").onclick = () => resize(-25);
  button("plus").onclick = () => resize(25);
  button("fit-width").onclick = () => { zoom = 100; void render(); };
  button("rotate").onclick = () => { rotation = (rotation + 90) % 360; void render(); };
  button("scroll-mode").onclick = () => { continuousMode = !continuousMode; void render(); };
  button("notes-toggle").onclick = () => {
    notesOpen = !notesOpen;
    slideNotes.hidden = !notesOpen;
    labels();
  };
  pageInput.onchange = () => {
    const target = Number.parseInt(pageInput.value, 10) - 1;
    if (Number.isFinite(target) && target >= 0 && target < total) {
      index = target;
      void render();
    } else {
      pageInput.value = String(index + 1);
    }
  };
  sheets.onchange = () => {
    const opt = sheets.selectedOptions[0];
    if (!opt) return;
    index = Number(opt.dataset.index);
    void render();
  };
  button("present").onclick = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else {
      edit(false);
      zoom = 100;
      const firstChild = main.firstElementChild as HTMLElement | null;
      if (firstChild) firstChild.style.zoom = "1";
      await document.body.requestFullscreen();
    }
  };

  button("toggle-sidebar").onclick = () => {
    sidebarOpen = !sidebarOpen;
    sidebar.hidden = !sidebarOpen;
    button("toggle-sidebar").setAttribute("aria-expanded", String(sidebarOpen));
    if (sidebarOpen) void renderSidebar();
  };
  button("tab-thumbs").onclick = () => { sidebarTab = "thumbs"; labels(); void renderSidebar(); };
  button("tab-outline").onclick = () => { sidebarTab = "outline"; labels(); void renderSidebar(); };

  const openSearch = () => {
    searchBar.hidden = false;
    searchInput.focus();
    searchInput.select();
  };
  const closeSearch = () => {
    searchBar.hidden = true;
    searchGuard.abort();
    searchQuery = "";
    currentMatches = [];
    activeMatchIdx = -1;
    searchCount.textContent = "";
    if (pdf) void render();
    main.focus();
  };
  button("search-btn").onclick = openSearch;
  button("search-close").onclick = closeSearch;
  button("search-prev").onclick = () => jumpToMatch(activeMatchIdx - 1);
  button("search-next").onclick = () => jumpToMatch(activeMatchIdx + 1);
  searchInput.oninput = () => { void runSearch(searchInput.value); };
  searchInput.onkeydown = e => {
    if (e.key === "Enter") {
      e.preventDefault();
      jumpToMatch(e.shiftKey ? activeMatchIdx - 1 : activeMatchIdx + 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeSearch();
    }
  };

  button("print-btn").onclick = runPrint;
  moreBtn.onclick = e => {
    e.stopPropagation();
    const opening = moreMenu.hidden;
    moreMenu.hidden = !opening;
    moreBtn.setAttribute("aria-expanded", String(opening));
  };
  document.addEventListener("click", e => {
    if (!moreMenu.hidden && !moreBtn.parentElement?.contains(e.target as Node)) closeMoreMenu();
  });
  button("menu-open").onclick = () => { closeMoreMenu(); void bridge.openDialog?.(); };
  button("menu-search").onclick = () => { closeMoreMenu(); openSearch(); };
  button("menu-print").onclick = () => { closeMoreMenu(); runPrint(); };
  button("menu-theme").onclick = () => {
    closeMoreMenu();
    theme = theme === "system" ? "light" : theme === "light" ? "dark" : "system";
    applyViewerTheme(theme);
    void bridge.updateTheme?.(theme);
    labels();
  };
  button("menu-open-with").onclick = () => { closeMoreMenu(); button("open-with").click(); };
  button("menu-info").onclick = () => { closeMoreMenu(); void openInfoModal(); };
  button("menu-reveal").onclick = () => { closeMoreMenu(); void bridge.revealInFolder?.(); };
  button("modal-close").onclick = () => { modalBackdrop.hidden = true; modalBody.replaceChildren(); };
  modalBackdrop.onclick = e => { if (e.target === modalBackdrop) { modalBackdrop.hidden = true; modalBody.replaceChildren(); } };

  button("reload-external").onclick = async () => {
    if (!bridge.reload) return;
    const next = await bridge.reload().catch(() => null);
    if (!next) { status = "readFailed"; labels(); return; }
    file = next;
    externalState = { changed: false, status: "unchanged" };
    version = saved = 0;
    bridge.dirty(false);
    await loadContent();
  };

  button("restore-draft").onclick = () => {
    if (!office || !pendingRecovery?.officePatches?.length) return;
    const applied = office.applyPatches(pendingRecovery.officePatches);
    pendingRecovery = null;
    if (applied > 0) {
      version += 1;
      bridge.dirty(true);
      status = "draftRestored";
    }
    labels();
    void render();
  };
  button("view-original").onclick = () => { pendingRecovery = null; labels(); };
  button("discard-draft").onclick = () => { pendingRecovery = null; void bridge.discardRecovery?.(); labels(); };

  document.onfullscreenchange = labels;
  main.onclick = () => { if (document.fullscreenElement && slides) move(1); };
  document.onkeydown = e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void send("copy");
    } else if (mod && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openSearch();
    } else if (mod && !e.altKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      runPrint();
    } else if (mod && !e.altKey && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      resize(25);
    } else if (mod && !e.altKey && e.key === "-") {
      e.preventDefault();
      resize(-25);
    } else if (mod && !e.altKey && e.key === "0") {
      e.preventDefault();
      zoom = 100;
      void render();
    } else if (e.key === "Escape") {
      if (!modalBackdrop.hidden) { modalBackdrop.hidden = true; modalBody.replaceChildren(); }
      else if (!searchBar.hidden) closeSearch();
      else if (!moreMenu.hidden) closeMoreMenu();
      else aiDrawer.close();
    } else if (!editing && e.target !== sheets && e.target !== searchInput && e.target !== pageInput && !e.isComposing) {
      if (total < 2) return;
      const forward = ["ArrowRight", "PageDown"].includes(e.key) || (document.fullscreenElement && e.key === " ");
      const backward = ["ArrowLeft", "PageUp"].includes(e.key);
      if (forward || backward) {
        e.preventDefault();
        move(forward ? 1 : -1);
      }
    }
  };

  let dragDepth = 0;
  window.addEventListener("dragenter", e => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files")) {
      dragDepth += 1;
      dropOverlay.hidden = false;
    }
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  });
  window.addEventListener("drop", () => {
    dragDepth = 0;
    dropOverlay.hidden = true;
  });

  bridge.onDropResult?.(res => {
    if (res.rejected?.length) {
      customStatusText = `${language.local.dropRejected} ${res.rejected.join(", ")}`;
      labels();
    }
  });

  bridge.onSaveAndCloseRequest?.(async () => send("copy"));

  bridge.onChanged(raw => {
    externalState = normalizeExternalChange(raw);
    button("open-with").disabled = externalState.changed;
    labels();
  });

  let langRevision = 0;
  bridge.onLanguage(async locale => {
    const id = ++langRevision;
    const next = await loadDocumentCopy(locale).catch(() => null);
    if (next && id === langRevision) { language = next; labels(); }
  });

  const cleanup = () => {
    disposed = true;
    renderGuard.abort();
    searchGuard.abort();
    detachExcerptBar();
    aiDrawer.dispose();
    task?.cancel();
    office?.dispose();
    for (const canvas of pdfRenderedPages.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    pdfRenderedPages.clear();
    if (reader && typeof reader.destroy === "function") {
      void reader.destroy().catch(() => {});
    }
  };
  window.addEventListener("beforeunload", cleanup);

  labels();
  try {
    await loadContent();
  } catch {
    failed = true;
    status = "readFailed";
    labels();
  }
  return { dispose: cleanup };
}
