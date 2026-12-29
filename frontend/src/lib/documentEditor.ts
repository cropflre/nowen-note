import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { closeSearchPanel, openSearchPanel, searchKeymap, searchPanelOpen } from "@codemirror/search";
import { Compartment, EditorState, type Text } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { tagHighlighter, tags } from "@lezer/highlight";
import { normalizeAppLanguage } from "@/i18n/locale";
import { loadLocalePart } from "@/i18n/localeResources";
import { markdownLiveInlineExtension } from "./markdownLiveInline";

type SaveStatus = "saved" | "encoding" | "conflict" | "readonly" | "size" | "error" | "denied";
type ImportStatus = "imported" | "failed" | "unknown" | "login";

export interface DocumentBridge {
  read(): Promise<{ name: string; content: string; encoding: string; hadBom: boolean; locale: string }>;
  dirty(value: boolean): void;
  save(text: string): Promise<SaveStatus>;
  copy(text: string): Promise<boolean | null>;
  importNote(text: string): Promise<ImportStatus>;
  onLanguage(handler: (locale: string) => void): void;
  onChanged(handler: (changed: boolean) => void): void;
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

export async function mountDocument(bridge: DocumentBridge, snapshot?: Awaited<ReturnType<DocumentBridge["read"]>>) {
  const file = snapshot ?? await bridge.read();
  document.documentElement.lang = file.locale;
  let language = await loadDocumentCopy(file.locale);
  const phrases = new Compartment();
  const plain = /\.txt$/i.test(file.name);
  const lines = lineEndings(file.content);
  document.body.innerHTML = `
    <header>
      <strong></strong><span id="state"></span>
      <button id="mode"></button>
      <button id="import"></button>
      <button id="save"></button>
    </header>
    <aside hidden role="alert"></aside>
    <main></main>
    <footer><span role="status"></span><button id="copy"></button><span id="format"></span></footer>`;
  const button = (id: string) => document.querySelector<HTMLButtonElement>("#" + id)!;
  const save = button("save"), mode = button("mode"), add = button("import"), copy = button("copy");
  const status = document.querySelector<HTMLElement>('[role="status"]')!;
  const warning = document.querySelector("aside")!;
  document.querySelector("strong")!.textContent = file.name;
  document.querySelector("#format")!.textContent = [file.encoding.toUpperCase() + (file.hadBom ? " BOM" : ""), lines.label].join(" · ");
  save.title = /Mac/.test(navigator.platform) ? "⌘S" : "Ctrl+S";
  let message: SaveStatus | ImportStatus | "copied" | "copyFailed" | "importing" | null = null;
  function showStatus(key: typeof message) {
    message = key;
    status.textContent = key ? language.local[key] : "";
  }

  function renderLabels() {
    document.documentElement.lang = language.locale;
    const { editor } = language;
    const copyText = language.local;
    save.textContent = editor.save;
    copy.textContent = copyText.copy;
    add.textContent = copyText.importNote;
    add.title = copyText.importHint;
    warning.textContent = copyText.warning;
    mode.title = large ? copyText.large : copyText.switchMode;
    mode.textContent = preview && !large ? editor.livePreview : copyText.source;
    showStatus(message);
    refresh();
  }

  let preview = !plain;
  const large = file.content.length > 350_000;
  const previewMode = new Compartment();
  function previewExtensions() {
    mode.hidden = plain;
    mode.disabled = large;
    const enabled = preview && !mode.disabled;
    mode.setAttribute("aria-pressed", String(enabled));
    return enabled ? live : [];
  }
  const view = new EditorView({
    parent: document.querySelector("main")!,
    doc: file.content,
    extensions: [
      phrases.of(searchPhrases(language)),
      history(), keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      EditorView.lineWrapping, EditorView.contentAttributes.of({ "aria-label": file.name, spellcheck: "false" }),
      ...(!plain && !large ? [markdown({ base: markdownLanguage })] : []),
      previewMode.of(previewExtensions()),
      EditorView.updateListener.of(change => {
        if (!change.docChanged) return;
        lines.update(change);
        showStatus(null);
        refresh();
      }),
    ],
  });
  let baseline = view.state.doc;
  let dirty = false;
  let saving = false;
  function refresh() {
    const changed = !view.state.doc.eq(baseline);
    if (changed !== dirty) bridge.dirty(changed);
    dirty = changed;
    document.title = (dirty ? "● " : "") + file.name + " — Nowen Note";
    document.querySelector("#state")!.textContent = dirty ? language.local.unsaved : language.local.local;
    save.disabled = saving || !dirty;
  }
  function conflict(changed: boolean) {
    warning.hidden = !changed;
    if (changed) showStatus(null);
  }
  bridge.onChanged(conflict);
  mode.onclick = () => {
    preview = !preview;
    renderLabels();
    view.dispatch({ effects: previewMode.reconfigure(previewExtensions()) });
    view.focus();
  };
  save.onclick = async () => {
    if (!dirty || saving) return;
    const snapshot = view.state.doc;
    saving = true;
    refresh();
    try {
      const result = await bridge.save(lines.serialize(snapshot));
      if (result === "saved") {
        baseline = snapshot;
        conflict(false);
      } else if (result === "conflict") conflict(true);
      showStatus(result === "saved" && !snapshot.eq(view.state.doc) ? null : result);
    } catch { showStatus("error"); }
    finally { saving = false; refresh(); }
  };
  document.body.onkeydown = event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save.click();
    }
  };
  copy.onclick = async () => {
    copy.disabled = true;
    try {
      const result = await bridge.copy(lines.serialize(view.state.doc));
      if (result !== null) showStatus(result ? "copied" : "copyFailed");
    } catch { showStatus("error"); }
    finally { copy.disabled = false; }
  };
  add.onclick = async () => {
    add.disabled = true;
    showStatus("importing");
    try { showStatus(await bridge.importNote(view.state.doc.toString())); }
    catch { showStatus("unknown"); }
    finally { add.disabled = false; }
  };
  renderLabels();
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
