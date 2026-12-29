import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { closeSearchPanel, openSearchPanel, searchKeymap, searchPanelOpen } from "@codemirror/search";
import { Compartment, EditorState, type Text } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { tagHighlighter, tags } from "@lezer/highlight";
import { normalizeAppLanguage } from "@/i18n/locale";
import { loadLocalePart } from "@/i18n/localeResources";
import {
  applyViewerTheme,
  buildLineDiff,
  capabilitiesFor,
  countTextStats,
  extractMarkdownOutline,
  formatBytesCompact,
  normalizeExternalChange,
  renderSafeMarkdownHtml,
  type DocumentPreferences,
  type ExternalChangePayload,
  type MarkdownViewMode,
  type ReadingPosition,
  type RecoveryPayload,
  type SaveState,
  type ViewerTheme,
} from "./documentAdapter";
import { markdownLiveInlineExtension } from "./markdownLiveInline";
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

type SaveStatus = "saved" | "encoding" | "conflict" | "readonly" | "size" | "error" | "denied";
type ImportStatus = "imported" | "failed" | "unknown" | "login" | "duplicate";

export interface DocumentSnapshot {
  name: string;
  content: string;
  encoding: string;
  hadBom: boolean;
  locale: string;
  sessionId?: string;
  displayTitle?: string;
  size?: number;
  mtimeMs?: number;
  readOnly?: boolean;
  readOnlyReason?: string | null;
  preferences?: DocumentPreferences;
  readingPosition?: ReadingPosition | null;
  recovery?: RecoveryPayload | null;
  externalState?: ExternalChangePayload;
}

export interface SaveVersionedResult {
  status: SaveStatus;
  revision: number;
  sessionId: string | null;
  encoding?: string;
  hadBom?: boolean;
  readOnly?: boolean;
  readOnlyReason?: string | null;
}

export interface DocumentBridge {
  read(): Promise<DocumentSnapshot>;
  dirty(value: boolean): void;
  save(text: string): Promise<SaveStatus>;
  saveVersioned?(revision: number, text: string): Promise<SaveVersionedResult>;
  copy(text: string, options?: { forceUtf8?: boolean }): Promise<boolean | null>;
  openLastCopy?(): Promise<boolean>;
  importNote(
    text: string | ArrayBuffer | null,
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
  ): Promise<ImportStatus>;
  getLibraryContext?(): Promise<LibraryContextResult>;
  listRecent?(): Promise<RecentLocalFileItem[]>;
  openRecent?(documentKey: string): Promise<{ ok: boolean; reason?: string | null }>;
  removeRecent?(documentKey: string): Promise<boolean>;
  askAi?(payload: { requestId: string; scope: DocAiScope; location: string; prompt: string; content: string }): Promise<DocAiResponse>;
  cancelAi?(requestId: string): Promise<boolean>;
  openDialog?(): Promise<{ opened: number; rejected?: string[]; canceled?: boolean }>;
  openWith?(): Promise<boolean | null>;
  reload?(): Promise<DocumentSnapshot | null>;
  readExternalText?(): Promise<{ content: string; encoding: string; hadBom: boolean } | null>;
  getInfo?(): Promise<{ name: string; directory: string; fullPath: string; size: number; mtimeMs: number; encoding: string | null; hadBom: boolean; kind: string; readOnly: boolean; readOnlyReason: string | null } | null>;
  revealInFolder?(): Promise<boolean>;
  saveRecovery?(payload: { revision: number; content: string; lineEnding: string }): Promise<{ ok: boolean }>;
  discardRecovery?(): Promise<boolean>;
  saveReadingPosition?(pos: ReadingPosition): Promise<boolean>;
  updateTheme?(theme: ViewerTheme): Promise<ViewerTheme | null>;
  readRelativeImage?(relPath: string): Promise<{ ok: boolean; mime?: string; bytes?: ArrayBuffer; reason?: string }>;
  setRemoteImagesAllowed?(allowed: boolean): Promise<boolean>;
  fetchRemoteImage?(url: string): Promise<{ ok: boolean; mime?: string; bytes?: ArrayBuffer; reason?: string }>;
  print?(): Promise<boolean>;
  onLanguage(handler: (locale: string) => void): void;
  onChanged(handler: (changed: boolean | ExternalChangePayload) => void): void;
  onDropResult?(handler: (res: { opened: number; rejected: string[] }) => void): void;
  onSaveAndCloseRequest?(handler: (mode: "save" | "copy") => Promise<boolean>): void;
}

// CodeMirror 内部统一使用 LF。遇到混合换行时，按编辑位置保留未修改的行尾。
function lineEndings(text: string) {
  const first = text.match(/\r\n?|\n/)?.[0] ?? "\n";
  let endings: string[] | null = text.includes("\r") && /[\r\n]/.test(text.replaceAll(first, ""))
    ? text.match(/\r\n?|\n/g) : null;
  return {
    label: endings ? "MIX" : first === "\r\n" ? "CRLF" : first === "\r" ? "CR" : "LF",
    update(change: ViewUpdate) {
      if (!endings) return;
      let offset = 0;
      change.changes.iterChanges((from, to, _a, _b, inserted) => {
        const start = change.startState.doc.lineAt(from).number;
        const removed = change.startState.doc.lineAt(to).number - start;
        const added = inserted.lines - 1;
        if (removed === added || !endings) return;
        const index = start - 1 + offset;
        endings = endings.slice(0, index + Math.min(added, removed))
          .concat(Array(Math.max(0, added - removed)).fill(first), endings.slice(index + removed));
        offset += added - removed;
      });
    },
    serialize(doc: Text) {
      if (!endings) return doc.sliceString(0, doc.length, first);
      let index = 0;
      return doc.toString().replace(/\n/g, () => endings?.[index++] ?? first);
    },
  };
}

const live = [
  markdownLiveInlineExtension(state => [{ from: 0, to: state.doc.length }]),
  syntaxHighlighting(tagHighlighter([
    { tag: tags.strong, class: "doc-strong" },
    { tag: tags.emphasis, class: "doc-emphasis" },
    { tag: tags.strikethrough, class: "doc-strike" },
  ])),
];

type EditorCopy = typeof import("../i18n/locales/en/editor.json");

export async function loadDocumentCopy(language: string) {
  const locale = normalizeAppLanguage(language);
  const { editorExtra, localDocument } = await loadLocalePart(locale) as EditorCopy;
  return { locale, editor: editorExtra, local: localDocument };
}

function searchPhrases({ editor, local }: Awaited<ReturnType<typeof loadDocumentCopy>>) {
  return EditorState.phrases.of({
    Find: editor.find, Replace: editor.replace, next: editor.next, previous: editor.previous,
    all: editor.all, "match case": editor.matchCase, regexp: editor.regexp, "by word": editor.wholeWord,
    replace: editor.replace, "replace all": editor.replaceAll, close: editor.close,
    "Go to line": local.goToLine, go: local.go, "current match": local.currentMatch,
    "on line": local.onLine, "replaced match on line $": local.replacedLine, "replaced $ matches": local.replacedAll,
  });
}

function makeRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function mountDocument(bridge: DocumentBridge, snapshot?: DocumentSnapshot) {
  let file = snapshot ?? await bridge.read();
  document.documentElement.lang = file.locale;
  let language = await loadDocumentCopy(file.locale);
  const phrases = new Compartment();
  const wrapCompartment = new Compartment();
  const plain = /\.txt$/i.test(file.name);
  const format = plain ? "txt" : "md";
  let lines = lineEndings(file.content);
  let large = file.content.length > 350_000;
  let readOnly = file.readOnly === true;
  const sessionId = file.sessionId ?? null;
  let zoom = file.readingPosition?.zoom ?? file.preferences?.defaultZoom ?? 100;
  let theme: ViewerTheme = file.preferences?.theme ?? "system";
  applyViewerTheme(theme);

  let viewMode: MarkdownViewMode = plain || large
    ? "source"
    : (file.readingPosition?.viewMode ?? file.preferences?.defaultMarkdownMode ?? "live");
  if (plain) document.body.classList.add("doc-plain");

  const caps = capabilitiesFor(format, { readOnly, large });
  let sidebarOpen = false;
  let wordWrap = true;
  let focusMode = false;
  let remoteImagesAllowed = false;
  let pendingRecovery: RecoveryPayload | null = file.recovery ?? null;
  let externalState: ExternalChangePayload = file.externalState ?? { changed: false, status: "unchanged" };
  let lastImportStatus: ImportStatus | null = null;
  let encodingErrorActive = false;
  let copyAvailableToOpen = false;
  const blobUrls = new Set<string>();

  document.body.innerHTML = `
    <header>
      <span class="doc-brand-icon" aria-hidden="true">${plain ? "TXT" : "MD"}</span>
      <button id="toggle-sidebar" class="hide-narrow" aria-expanded="false"></button>
      <strong id="doc-title"></strong>
      <span id="state" data-state="clean"></span>
      <div class="toolbar-group">
        <button id="open-file" class="hide-narrow"></button>
        <button id="search-btn" class="hide-narrow"></button>
        <button id="mode"></button>
        <button id="split" class="hide-narrow"></button>
        <button id="ai-btn" class="hide-narrow" hidden></button>
        <button id="print-btn" class="hide-narrow"></button>
        <button id="import"></button>
        <button id="save"></button>
        <div class="more-wrap">
          <button id="more-btn" aria-haspopup="menu" aria-expanded="false">…</button>
          <div id="more-menu" class="more-menu" role="menu" hidden>
            <button id="menu-open" role="menuitem"></button>
            <button id="menu-recent" role="menuitem" hidden></button>
            <button id="menu-search" role="menuitem"></button>
            <button id="menu-split" role="menuitem"></button>
            <button id="menu-ai" role="menuitem" hidden></button>
            <button id="menu-focus" role="menuitem"></button>
            <button id="menu-wrap" role="menuitem"></button>
            <button id="menu-theme" role="menuitem"></button>
            <button id="menu-print" role="menuitem"></button>
            <hr>
            <button id="menu-copy" role="menuitem"></button>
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
      <div id="warning-actions" class="doc-banner-actions">
        <button id="reload-external"></button>
        <button id="compare-diff"></button>
        <button id="keep-local"></button>
        <button id="save-local-copy"></button>
        <button id="dismiss-warning"></button>
      </div>
    </aside>
    <div class="doc-workspace">
      <section id="sidebar" class="doc-sidebar" hidden aria-label="Outline">
        <div id="sidebar-list" class="doc-sidebar-list"></div>
      </section>
      <div class="doc-stage">
        <main>
          <div id="editor-host" class="editor-host"></div>
          <article id="md-preview" class="md-preview-pane" hidden></article>
        </main>
      </div>
    </div>
    <div id="print-host" class="print-host" aria-hidden="true"></div>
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
      <span id="stats" class="hide-narrow"></span>
      <button id="copy"></button>
      <span id="format"></span>
      <span class="footer-zoom hide-narrow">
        <button id="zoom-out">−</button>
        <span id="zoom-label">100%</span>
        <button id="zoom-in">+</button>
      </span>
    </footer>`;

  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => el<HTMLButtonElement>(id);
  const save = button("save");
  const mode = button("mode");
  const splitBtn = button("split");
  const add = button("import");
  const copy = button("copy");
  const status = document.querySelector<HTMLElement>('footer [role="status"]')!;
  const statusAction = button("status-action");
  const warning = document.querySelector<HTMLElement>("aside")!;
  const warningText = el("warning-text");
  const recoveryBanner = el("recovery-banner");
  const recoveryText = el("recovery-text");
  const sidebar = el("sidebar");
  const sidebarList = el("sidebar-list");
  const previewPane = el("md-preview");
  const moreBtn = button("more-btn");
  const moreMenu = el("more-menu");
  const modalBackdrop = el("modal-backdrop");
  const modalTitle = el("modal-title");
  const modalBody = el("modal-body");
  const dropOverlay = el("drop-overlay");
  const docTitle = el("doc-title");

  docTitle.textContent = file.displayTitle || file.name;
  docTitle.title = file.name;
  save.title = /Mac/.test(navigator.platform) ? "⌘S" : "Ctrl+S";

  let message: SaveStatus | ImportStatus | "copied" | "copyFailed" | "importing" | "draftRestored" | "copiedOriginalUntouched" | "readFailed" | null = null;
  let customStatusText: string | null = null;

  function showStatus(key: typeof message, custom?: string) {
    message = key;
    customStatusText = custom ?? null;
    if (customStatusText) status.textContent = customStatusText;
    else status.textContent = key ? language.local[key] : "";

    statusAction.hidden = true;
    statusAction.onclick = null;
    if (key === "encoding") {
      encodingErrorActive = true;
      statusAction.hidden = false;
      statusAction.textContent = language.local.saveUtf8Copy;
      statusAction.onclick = () => void runCopy({ forceUtf8: true });
    } else if ((key === "copied" || key === "copiedOriginalUntouched") && copyAvailableToOpen && bridge.openLastCopy) {
      statusAction.hidden = false;
      statusAction.textContent = language.local.openCopy;
      statusAction.onclick = () => { void bridge.openLastCopy?.(); };
    }
  }

  function formatBadge() {
    el("format").textContent = [file.encoding.toUpperCase() + (file.hadBom ? " BOM" : ""), lines.label].join(" · ");
  }
  formatBadge();

  let revision = 0;
  let savedRevision = 0;
  let saveState: SaveState = readOnly ? "read-only" : pendingRecovery ? "recoverable" : "clean";
  let dirty = false;
  let saving = false;
  let queuedSave = false;
  let baseline: Text;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let posTimer: ReturnType<typeof setTimeout> | null = null;

  const previewMode = new Compartment();
  function previewExtensions() {
    mode.hidden = plain;
    mode.disabled = large;
    splitBtn.hidden = plain || large;
    el("menu-split").hidden = plain || large;
    el("toggle-sidebar").hidden = plain;
    const isLive = !plain && !large && viewMode === "live";
    mode.setAttribute("aria-pressed", String(isLive));
    splitBtn.setAttribute("aria-pressed", String(viewMode === "split" && !plain && !large));
    previewPane.hidden = plain || large || viewMode !== "split";
    return isLive ? live : [];
  }

  const view = new EditorView({
    parent: el("editor-host"),
    doc: file.content,
    extensions: [
      phrases.of(searchPhrases(language)),
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      wrapCompartment.of(EditorView.lineWrapping),
      EditorView.contentAttributes.of({ "aria-label": file.name, spellcheck: "false" }),
      ...(!plain && !large ? [markdown({ base: markdownLanguage })] : []),
      previewMode.of(previewExtensions()),
      EditorView.updateListener.of(change => {
        if (change.docChanged) {
          lines.update(change);
          revision += 1;
          encodingErrorActive = false;
          lastImportStatus = null;
          showStatus(null);
          refresh();
          scheduleRecoverySave();
          if (viewMode === "split" && !plain && !large) scheduleSplitPreview();
          if (sidebarOpen && !plain) renderOutline();
        }
        if (change.docChanged || change.selectionSet) {
          updateStats();
        }
      }),
    ],
  });
  baseline = view.state.doc;

  function applyEditorZoom() {
    el("zoom-label").textContent = `${zoom}%`;
    const scroller = view.dom.querySelector<HTMLElement>(".cm-scroller");
    if (scroller) scroller.style.fontSize = `${(plain ? 14 : 15.5) * (zoom / 100)}px`;
    previewPane.style.fontSize = `${15.5 * (zoom / 100)}px`;
    scheduleSaveReadingPosition();
  }

  function updateStats() {
    const text = view.state.doc.toString();
    const s = countTextStats(text);
    const tpl = language.local.statsFormat || "{{words}} · {{chars}} · {{lines}}";
    el("stats").textContent = tpl
      .replace("{{words}}", String(s.words))
      .replace("{{chars}}", String(s.chars))
      .replace("{{lines}}", String(s.lines));
  }

  function revokeBlobs() {
    for (const url of blobUrls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    blobUrls.clear();
  }

  async function renderSplitPreview() {
    if (plain || large || viewMode !== "split") return;
    revokeBlobs();
    previewPane.innerHTML = renderSafeMarkdownHtml(view.state.doc.toString());

    // 处理相对本地图片（会话授权 IPC）
    for (const img of Array.from(previewPane.querySelectorAll<HTMLImageElement>("img[data-local-src]"))) {
      const rel = img.getAttribute("data-local-src") || "";
      const res: { ok: boolean; mime?: string; bytes?: ArrayBuffer; reason?: string } = bridge.readRelativeImage
        ? await bridge.readRelativeImage(rel).catch(() => ({ ok: false }))
        : { ok: false };
      if (res.ok && res.bytes && res.mime) {
        const url = URL.createObjectURL(new Blob([res.bytes], { type: res.mime }));
        blobUrls.add(url);
        img.src = url;
      } else {
        const box = document.createElement("span");
        box.className = "md-img-placeholder";
        box.textContent = `${language.local.missingImage}: ${rel}`;
        img.replaceWith(box);
      }
    }

    // 处理远程图片（默认拦截，允许用户显式开启）
    for (const img of Array.from(previewPane.querySelectorAll<HTMLImageElement>("img[data-remote-src]"))) {
      const remoteUrl = img.getAttribute("data-remote-src") || "";
      if (remoteImagesAllowed && bridge.fetchRemoteImage) {
        const res: { ok: boolean; mime?: string; bytes?: ArrayBuffer; reason?: string } = await bridge.fetchRemoteImage(remoteUrl).catch(() => ({ ok: false }));
        if (res.ok && res.bytes && res.mime) {
          const url = URL.createObjectURL(new Blob([res.bytes], { type: res.mime }));
          blobUrls.add(url);
          img.src = url;
          continue;
        }
      }
      const box = document.createElement("span");
      box.className = "md-img-placeholder";
      const label = document.createElement("span");
      label.textContent = language.local.remoteImagesBlocked;
      box.append(label);
      if (bridge.setRemoteImagesAllowed && bridge.fetchRemoteImage) {
        const allowBtn = document.createElement("button");
        allowBtn.textContent = language.local.allowRemoteImages;
        allowBtn.onclick = async () => {
          remoteImagesAllowed = await bridge.setRemoteImagesAllowed!(true);
          void renderSplitPreview();
        };
        box.append(allowBtn);
      }
      img.replaceWith(box);
    }
  }

  function scheduleSplitPreview() {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      previewTimer = null;
      void renderSplitPreview();
    }, 180);
  }

  function renderOutline() {
    if (plain) return;
    const items = extractMarkdownOutline(view.state.doc.toString());
    sidebarList.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "doc-sidebar-empty";
      empty.textContent = language.local.noOutline;
      sidebarList.append(empty);
      return;
    }
    for (const item of items) {
      const btn = document.createElement("button");
      btn.className = "doc-outline-item";
      btn.style.paddingLeft = `${8 + (item.level - 1) * 12}px`;
      btn.textContent = item.title;
      btn.title = item.title;
      btn.onclick = () => {
        if (!item.line) return;
        const lineInfo = view.state.doc.line(Math.min(item.line, view.state.doc.lines));
        view.dispatch({
          selection: { anchor: lineInfo.from },
          effects: EditorView.scrollIntoView(lineInfo.from, { y: "start" }),
        });
        view.focus();
      };
      sidebarList.append(btn);
    }
  }

  function scheduleRecoverySave() {
    if (!bridge.saveRecovery) return;
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (!dirty) return;
      void bridge.saveRecovery?.({
        revision,
        content: lines.serialize(view.state.doc),
        lineEnding: lines.label,
      });
    }, 1200);
  }

  function scheduleSaveReadingPosition() {
    if (!bridge.saveReadingPosition) return;
    if (posTimer) clearTimeout(posTimer);
    posTimer = setTimeout(() => {
      posTimer = null;
      const scroller = view.dom.querySelector<HTMLElement>(".cm-scroller");
      void bridge.saveReadingPosition?.({
        page: 0,
        scrollTop: scroller?.scrollTop ?? 0,
        zoom,
        viewMode,
      });
    }, 600);
  }

  function renderRecoveryBanner() {
    if (!pendingRecovery || typeof pendingRecovery.content !== "string") {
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

  function renderExternalWarning() {
    warning.hidden = !externalState.changed;
    if (!externalState.changed) return;
    const isDeleted = externalState.status === "deleted";
    warningText.textContent = isDeleted
      ? language.local.externalDeleted
      : dirty
        ? language.local.externalModifiedDirty
        : (bridge.reload ? language.local.externalModifiedClean : language.local.warning);
    button("reload-external").hidden = isDeleted || !bridge.reload;
    button("compare-diff").hidden = isDeleted || !dirty || !bridge.readExternalText;
    button("keep-local").hidden = isDeleted || !dirty;
    button("save-local-copy").hidden = !dirty && !isDeleted;
    button("dismiss-warning").hidden = isDeleted || dirty;

    button("reload-external").textContent = language.local.reloadExternal;
    button("compare-diff").textContent = language.local.compareDiff;
    button("keep-local").textContent = language.local.keepLocal;
    button("save-local-copy").textContent = language.local.saveLocalCopy;
    button("dismiss-warning").textContent = language.local.dismiss;
  }

  function computeSaveState(): SaveState {
    if (saving) return "saving";
    if (externalState.changed) return "conflict";
    if (readOnly) return "read-only";
    if (pendingRecovery) return "recoverable";
    if (message === "error" || message === "encoding" || message === "size" || message === "denied") return "error";
    return dirty ? "dirty" : "clean";
  }

  function refresh() {
    const changed = !view.state.doc.eq(baseline);
    if (changed !== dirty) bridge.dirty(changed);
    dirty = changed;
    saveState = computeSaveState();
    const stateEl = el("state");
    stateEl.dataset.state = saveState;
    document.title = (dirty ? "● " : "") + (file.displayTitle || file.name) + " — Nowen Note";

    if (dirty) {
      stateEl.textContent = saving ? language.local.saving : language.local.unsaved;
    } else if (saveState === "read-only") {
      stateEl.textContent = language.local.stateReadOnly;
    } else if (saveState === "conflict") {
      stateEl.textContent = language.local.stateConflict;
    } else if (saveState === "recoverable") {
      stateEl.textContent = language.local.stateRecoverable;
    } else {
      stateEl.textContent = language.local.local;
    }
    save.disabled = saving || !dirty || readOnly;
    renderExternalWarning();
  }

  function renderLabels() {
    document.documentElement.lang = language.locale;
    const { editor, local } = language;
    save.textContent = editor.save;
    copy.textContent = local.copy;
    add.textContent = local.importNote;
    add.title = local.importHint;
    mode.title = large ? local.large : local.switchMode;
    mode.textContent = viewMode === "live" && !large ? editor.livePreview : local.source;
    splitBtn.textContent = local.splitView;
    button("open-file").textContent = local.openFile;
    button("open-file").title = local.openFileHint;
    button("open-file").hidden = !bridge.openDialog;
    button("search-btn").textContent = local.search;
    button("ai-btn").textContent = local.docAiTitle || "Document AI";
    button("ai-btn").hidden = !bridge.askAi;
    button("print-btn").textContent = local.print;
    button("toggle-sidebar").textContent = local.outline;
    button("toggle-sidebar").title = local.sidebar;
    moreBtn.title = local.moreActions;
    moreBtn.setAttribute("aria-label", local.moreActions);

    button("menu-open").textContent = local.openFile;
    button("menu-open").hidden = !bridge.openDialog;
    button("menu-recent").textContent = local.recentFilesTitle || "Recent files";
    button("menu-recent").hidden = !bridge.listRecent || !file.preferences?.recentFilesEnabled;
    button("menu-search").textContent = local.search;
    button("menu-split").textContent = local.splitView;
    button("menu-ai").textContent = local.docAiTitle || "Document AI";
    button("menu-ai").hidden = !bridge.askAi;
    button("menu-focus").textContent = local.focusMode;
    button("menu-wrap").textContent = local.wordWrap;
    const themeLabel = theme === "light" ? local.themeLight : theme === "dark" ? local.themeDark : local.themeSystem;
    button("menu-theme").textContent = `${local.themeToggle}: ${themeLabel}`;
    button("menu-print").textContent = local.print;
    button("menu-copy").textContent = local.copy;
    button("menu-open-with").textContent = local.openWith;
    button("menu-open-with").hidden = !bridge.openWith;
    button("menu-info").textContent = local.fileInfo;
    button("menu-info").hidden = !bridge.getInfo;
    button("menu-reveal").textContent = local.revealInFolder;
    button("menu-reveal").hidden = !bridge.revealInFolder;

    button("zoom-in").title = local.zoomIn;
    button("zoom-out").title = local.zoomOut;
    el("drop-overlay-card").textContent = local.dropHint;
    button("modal-close").textContent = editor.close;

    renderRecoveryBanner();
    showStatus(message, customStatusText ?? undefined);
    updateStats();
    refresh();
  }

  function applyExternalState(raw: boolean | ExternalChangePayload) {
    externalState = normalizeExternalChange(raw);
    if (externalState.changed) showStatus(null);
    refresh();
  }
  bridge.onChanged(applyExternalState);

  function closeMoreMenu() {
    moreMenu.hidden = true;
    moreBtn.setAttribute("aria-expanded", "false");
  }
  moreBtn.onclick = e => {
    e.stopPropagation();
    const opening = moreMenu.hidden;
    moreMenu.hidden = !opening;
    moreBtn.setAttribute("aria-expanded", String(opening));
  };
  document.addEventListener("click", e => {
    if (!moreMenu.hidden && !el("more-btn").parentElement?.contains(e.target as Node)) {
      closeMoreMenu();
    }
  });

  function closeModal() {
    modalBackdrop.hidden = true;
    modalBody.replaceChildren();
    view.focus();
  }
  button("modal-close").onclick = closeModal;
  modalBackdrop.onclick = e => { if (e.target === modalBackdrop) closeModal(); };

  async function runSave(): Promise<boolean> {
    if (!dirty || readOnly) return !dirty;
    if (saving) {
      queuedSave = true;
      return false;
    }
    const targetRev = revision;
    const snapDoc = view.state.doc;
    const serialized = lines.serialize(snapDoc);
    saving = true;
    refresh();
    let ok = false;
    try {
      let resultStatus: SaveStatus;
      let ackMatchesSession = true;
      if (bridge.saveVersioned) {
        const res = await bridge.saveVersioned(targetRev, serialized);
        resultStatus = res.status;
        if (sessionId && res.sessionId && res.sessionId !== sessionId) ackMatchesSession = false;
        if (typeof res.readOnly === "boolean") readOnly = res.readOnly;
      } else {
        resultStatus = await bridge.save(serialized);
      }

      if (resultStatus === "saved" && ackMatchesSession) {
        baseline = snapDoc;
        savedRevision = targetRev;
        externalState = { changed: false, status: "unchanged" };
        pendingRecovery = null;
        renderRecoveryBanner();
        ok = revision === targetRev;
      } else if (resultStatus === "conflict") {
        externalState = { changed: true, status: "modified" };
      } else if (resultStatus === "readonly") {
        readOnly = true;
      }
      // 仅当没有更新编辑且 ACK 匹配当前版本时才显示“已保存”；保存途中继续输入绝不误报干净。
      showStatus(resultStatus === "saved" && !snapDoc.eq(view.state.doc) ? null : resultStatus);
    } catch {
      showStatus("error");
    } finally {
      saving = false;
      refresh();
      if (queuedSave && dirty && !readOnly && !externalState.changed) {
        queuedSave = false;
        void runSave();
      } else {
        queuedSave = false;
      }
    }
    return ok;
  }

  async function runCopy(opts?: { forceUtf8?: boolean }): Promise<boolean> {
    copy.disabled = true;
    try {
      const result = opts?.forceUtf8
        ? await bridge.copy(lines.serialize(view.state.doc), { forceUtf8: true })
        : await bridge.copy(lines.serialize(view.state.doc));
      if (result === true) {
        copyAvailableToOpen = true;
        showStatus("copiedOriginalUntouched");
        return true;
      }
      if (result === false) {
        copyAvailableToOpen = false;
        showStatus("copyFailed");
      }
      return false;
    } catch {
      showStatus("error");
      return false;
    } finally {
      copy.disabled = false;
    }
  }

  async function runImport(allowDuplicate = false) {
    add.disabled = true;
    showStatus("importing");
    try {
      const requestId = makeRequestId();
      const text = view.state.doc.toString();
      const res = allowDuplicate
        ? await bridge.importNote(text, { requestId, allowDuplicate: true })
        : await bridge.importNote(text);
      lastImportStatus = res;
      if (res === "duplicate") {
        showStatus("duplicate");
      } else {
        showStatus(res);
      }
    } catch {
      showStatus("unknown");
    } finally {
      add.disabled = false;
    }
  }

  async function runReload(requireConfirm: boolean) {
    if (!bridge.reload) return;
    if (requireConfirm && dirty && !window.confirm(language.local.reloadConfirm)) return;
    const next = await bridge.reload().catch(() => null);
    if (!next) {
      showStatus("readFailed");
      return;
    }
    file = next;
    lines = lineEndings(next.content);
    large = next.content.length > 350_000;
    readOnly = next.readOnly === true;
    externalState = { changed: false, status: "unchanged" };
    pendingRecovery = null;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next.content } });
    baseline = view.state.doc;
    savedRevision = revision;
    formatBadge();
    renderRecoveryBanner();
    showStatus(null);
    refresh();
    if (viewMode === "split") void renderSplitPreview();
    if (sidebarOpen) renderOutline();
  }

  async function openDiffModal() {
    if (!bridge.readExternalText) return;
    const ext = await bridge.readExternalText().catch(() => null);
    if (!ext) {
      showStatus("readFailed");
      return;
    }
    const { lines: diffLines, truncated } = buildLineDiff(ext.content, view.state.doc.toString());
    modalTitle.textContent = language.local.diffTitle;
    modalBody.replaceChildren();
    if (truncated) {
      const note = document.createElement("p");
      note.textContent = language.local.diffTruncated;
      modalBody.append(note);
    }
    const table = document.createElement("table");
    table.className = "diff-table";
    for (const row of diffLines) {
      const tr = table.insertRow();
      if (row.kind === "added") tr.className = "diff-line-added";
      else if (row.kind === "removed") tr.className = "diff-line-removed";
      const n1 = tr.insertCell();
      n1.className = "diff-line-num";
      n1.textContent = row.externalLine ? String(row.externalLine) : "";
      const n2 = tr.insertCell();
      n2.className = "diff-line-num";
      n2.textContent = row.localLine ? String(row.localLine) : "";
      const sign = tr.insertCell();
      sign.textContent = row.kind === "added" ? "+" : row.kind === "removed" ? "−" : " ";
      const txt = tr.insertCell();
      txt.textContent = row.text;
    }
    modalBody.append(table);
    modalBackdrop.hidden = false;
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
      ["Size", formatBytesCompact(info.size)],
      ["Encoding", `${(info.encoding || "utf-8").toUpperCase()}${info.hadBom ? " BOM" : ""} · ${lines.label}`],
      ["Modified", new Date(info.mtimeMs).toLocaleString(language.locale)],
      ["Access", info.readOnly ? language.local.stateReadOnly : language.local.local],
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
    // 打印只生成只读打印宿主内容，绝不写入原文件、不丢失未保存编辑。
    const host = el("print-host");
    host.replaceChildren();
    if (plain) {
      const pre = document.createElement("pre");
      pre.textContent = view.state.doc.toString();
      host.append(pre);
    } else {
      const article = document.createElement("article");
      article.innerHTML = renderSafeMarkdownHtml(view.state.doc.toString());
      host.append(article);
    }
    document.body.classList.add("has-print-host");
    const cleanup = () => {
      document.body.classList.remove("has-print-host");
      host.replaceChildren();
    };
    if (bridge.print) {
      void bridge.print().finally(cleanup);
    } else {
      try { window.print(); } finally { cleanup(); }
    }
  }

  function setMarkdownMode(next: MarkdownViewMode) {
    if (plain || large) return;
    viewMode = next;
    renderLabels();
    view.dispatch({ effects: previewMode.reconfigure(previewExtensions()) });
    if (viewMode === "split") void renderSplitPreview();
    scheduleSaveReadingPosition();
    view.focus();
  }

  const assistProvider: AssistContextProvider = {
    format,
    fileName: file.name,
    isDirty: () => dirty,
    getLocationLabel: () => {
      const sel = view.state.selection.main;
      const lineNo = view.state.doc.lineAt(sel.from).number;
      return `Line ${lineNo}`;
    },
    getSelectedText: () => {
      const sel = view.state.selection.main;
      if (!sel.empty) return view.state.sliceDoc(sel.from, sel.to);
      return window.getSelection()?.toString().trim() || "";
    },
    getCurrentPageText: () => {
      const docStr = view.state.doc.toString();
      const sel = view.state.selection.main;
      const start = Math.max(0, sel.from - 4000);
      return docStr.slice(start, start + 12_000);
    },
    getFullExcerptText: (maxChars = 24_000) => view.state.doc.toString().slice(0, maxChars),
    getImportPayload: async () => view.state.doc.toString(),
    getImportMarkdownText: async () => view.state.doc.toString(),
    getLocale: () => language.locale,
    getCopy: () => language.local as unknown as Record<string, string>,
    onStatus: text => showStatus(null, text),
  };

  const aiDrawer = createDocumentAiDrawer(bridge, assistProvider);
  const detachExcerptBar = attachReadingExcerptBar(
    document.querySelector("main")!,
    bridge,
    assistProvider,
    bridge.askAi ? { onAskAiWithSelection: selected => aiDrawer.open(selected) } : {},
  );

  // 事件绑定
  mode.onclick = () => setMarkdownMode(viewMode === "live" ? "source" : "live");
  splitBtn.onclick = () => setMarkdownMode(viewMode === "split" ? "live" : "split");
  button("menu-split").onclick = () => { closeMoreMenu(); setMarkdownMode(viewMode === "split" ? "live" : "split"); };
  button("ai-btn").onclick = () => aiDrawer.toggle();
  button("menu-ai").onclick = () => { closeMoreMenu(); aiDrawer.open(); };
  button("menu-recent").onclick = () => {
    closeMoreMenu();
    void openRecentFilesModal(bridge, assistProvider, { backdrop: modalBackdrop, title: modalTitle, body: modalBody });
  };
  button("toggle-sidebar").onclick = () => {
    sidebarOpen = !sidebarOpen;
    sidebar.hidden = !sidebarOpen;
    button("toggle-sidebar").setAttribute("aria-expanded", String(sidebarOpen));
    if (sidebarOpen) renderOutline();
  };
  button("open-file").onclick = () => { void bridge.openDialog?.(); };
  button("menu-open").onclick = () => { closeMoreMenu(); void bridge.openDialog?.(); };
  button("search-btn").onclick = () => { openSearchPanel(view); };
  button("menu-search").onclick = () => { closeMoreMenu(); openSearchPanel(view); };
  button("print-btn").onclick = runPrint;
  button("menu-print").onclick = () => { closeMoreMenu(); runPrint(); };
  button("menu-focus").onclick = () => {
    closeMoreMenu();
    focusMode = !focusMode;
    document.body.classList.toggle("focus-mode", focusMode);
  };
  button("menu-wrap").onclick = () => {
    closeMoreMenu();
    wordWrap = !wordWrap;
    view.dispatch({ effects: wrapCompartment.reconfigure(wordWrap ? EditorView.lineWrapping : []) });
  };
  button("menu-theme").onclick = () => {
    closeMoreMenu();
    theme = theme === "system" ? "light" : theme === "light" ? "dark" : "system";
    applyViewerTheme(theme);
    void bridge.updateTheme?.(theme);
    renderLabels();
  };
  button("menu-copy").onclick = () => { closeMoreMenu(); void runCopy({ forceUtf8: encodingErrorActive }); };
  button("menu-open-with").onclick = () => { closeMoreMenu(); void bridge.openWith?.(); };
  button("menu-info").onclick = () => { closeMoreMenu(); void openInfoModal(); };
  button("menu-reveal").onclick = () => { closeMoreMenu(); void bridge.revealInFolder?.(); };

  save.onclick = () => { void runSave(); };
  copy.onclick = () => { void runCopy({ forceUtf8: encodingErrorActive }); };
  add.onclick = () => {
    if (bridge.getLibraryContext) {
      void openRichImportModal(bridge, assistProvider, { backdrop: modalBackdrop, title: modalTitle, body: modalBody });
      return;
    }
    if (lastImportStatus === "duplicate") {
      if (window.confirm(language.local.duplicateConfirm)) void runImport(true);
      return;
    }
    void runImport(false);
  };

  button("restore-draft").onclick = () => {
    if (!pendingRecovery || typeof pendingRecovery.content !== "string") return;
    const restored = pendingRecovery.content;
    pendingRecovery = null;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: restored } });
    renderRecoveryBanner();
    showStatus("draftRestored");
    refresh();
  };
  button("view-original").onclick = () => {
    // 保留恢复记录在磁盘上，仅关闭当前横幅让用户先看原文件。
    pendingRecovery = null;
    renderRecoveryBanner();
    refresh();
  };
  button("discard-draft").onclick = () => {
    pendingRecovery = null;
    void bridge.discardRecovery?.();
    renderRecoveryBanner();
    refresh();
  };

  button("reload-external").onclick = () => { void runReload(true); };
  button("compare-diff").onclick = () => { void openDiffModal(); };
  button("keep-local").onclick = () => { warning.hidden = true; };
  button("save-local-copy").onclick = () => { void runCopy({ forceUtf8: false }); };
  button("dismiss-warning").onclick = () => { externalState = { changed: false, status: "unchanged" }; refresh(); };

  button("zoom-in").onclick = () => { zoom = Math.min(250, zoom + 10); applyEditorZoom(); };
  button("zoom-out").onclick = () => { zoom = Math.max(60, zoom - 10); applyEditorZoom(); };

  document.body.onkeydown = event => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save.click();
    } else if (mod && !event.altKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      runPrint();
    } else if (mod && !event.altKey && (event.key === "=" || event.key === "+")) {
      event.preventDefault();
      zoom = Math.min(250, zoom + 10);
      applyEditorZoom();
    } else if (mod && !event.altKey && event.key === "-") {
      event.preventDefault();
      zoom = Math.max(60, zoom - 10);
      applyEditorZoom();
    } else if (mod && !event.altKey && event.key === "0") {
      event.preventDefault();
      zoom = 100;
      applyEditorZoom();
    } else if (event.key === "Escape") {
      if (!modalBackdrop.hidden) closeModal();
      else if (!moreMenu.hidden) closeMoreMenu();
      else aiDrawer.close();
    }
  };

  // 拖放提示蒙层（实际路径解析由 preload 受信任监听处理）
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
    if (res.rejected && res.rejected.length) {
      showStatus(null, `${language.local.dropRejected} ${res.rejected.join(", ")}`);
    }
  });

  bridge.onSaveAndCloseRequest?.(async reqMode => {
    if (reqMode === "save" && caps.editable && !readOnly && !externalState.changed) {
      return runSave();
    }
    return runCopy({ forceUtf8: encodingErrorActive });
  });

  const flushOnHide = () => {
    if (dirty && bridge.saveRecovery) {
      void bridge.saveRecovery({ revision, content: lines.serialize(view.state.doc), lineEnding: lines.label });
    }
    if (bridge.saveReadingPosition) {
      const scroller = view.dom.querySelector<HTMLElement>(".cm-scroller");
      void bridge.saveReadingPosition({ page: 0, scrollTop: scroller?.scrollTop ?? 0, zoom, viewMode });
    }
  };
  window.addEventListener("beforeunload", () => {
    flushOnHide();
    detachExcerptBar();
    aiDrawer.dispose();
    revokeBlobs();
  });

  renderLabels();
  applyEditorZoom();
  if (viewMode === "split" && !plain && !large) void renderSplitPreview();
  if (file.readingPosition?.scrollTop) {
    const scroller = view.dom.querySelector<HTMLElement>(".cm-scroller");
    if (scroller) scroller.scrollTop = file.readingPosition.scrollTop;
  }
  view.focus();

  // 只替换文案和查找面板，正文、选区、撤销历史和保存基线留在原来的视图中。
  let request = 0;
  bridge.onLanguage(async locale => {
    const id = ++request;
    const next = await loadDocumentCopy(locale).catch(() => null);
    if (!next || id !== request || next.locale === language.locale) return;
    language = next;
    const searching = searchPanelOpen(view.state);
    if (searching) closeSearchPanel(view);
    view.dispatch({ effects: phrases.reconfigure(searchPhrases(language)) });
    if (searching) openSearchPanel(view);
    renderLabels();
  });
  return view;
}
