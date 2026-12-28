import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { Compartment, type Text } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { tagHighlighter, tags } from "@lezer/highlight";
import { markdownLiveInlineExtension } from "./markdownLiveInline";

type SaveStatus = "saved" | "encoding" | "conflict" | "readonly" | "size" | "error" | "denied";
type ImportStatus = "imported" | "failed" | "unknown" | "login";

export interface DocumentBridge {
  read(): Promise<{ name: string; content: string; encoding: string; hadBom: boolean; locale: string }>;
  dirty(value: boolean): void;
  save(text: string): Promise<SaveStatus>;
  copy(text: string): Promise<boolean | null>;
  importNote(text: string): Promise<ImportStatus>;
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

export async function mountDocument(bridge: DocumentBridge) {
  const file = await bridge.read();
  const zh = file.locale.startsWith("zh");
  const t = (cn: string, en: string) => zh ? cn : en;
  const plain = /\.txt$/i.test(file.name);
  const lines = lineEndings(file.content);
  document.documentElement.lang = file.locale;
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
  save.textContent = t("保存", "Save");
  save.title = /Mac/.test(navigator.platform) ? "⌘S" : "Ctrl+S";
  copy.textContent = t("另存 UTF-8 副本", "Save UTF-8 copy");
  add.textContent = t("导入弄文笔记", "Import to Nowen Note");
  add.title = t("把当前内容复制到笔记库，不修改原文件", "Copy current text to the library without saving the file");
  warning.textContent = t("磁盘文件已更改或移走。为避免覆盖，请另存副本。", "File changed or moved. Save a copy to keep your edits.");
  warning.hidden = true;
  const messages = {
    saved: t("已保存到原文件", "Saved to disk"),
    encoding: t("原编码无法无损保存，请另存副本", "Encoding would lose data. Save a copy."),
    readonly: t("文件只读或有硬链接，请另存副本", "Read-only or hard-linked. Save a copy."),
    size: t("文件超过 10 MB", "File exceeds 10 MB"),
    conflict: t("未覆盖原文件", "Original left untouched"),
    error: t("保存失败，修改仍在窗口中", "Save failed. Edits kept in this window."),
    denied: t("无权写入", "Access denied"),
    imported: t("已导入当前内容", "Imported current text"),
    failed: t("导入失败，请检查登录状态", "Import failed. Check sign-in."),
    unknown: t("未能确认导入结果，请先检查笔记库", "Import unconfirmed. Check the library first."),
    login: t("请在主窗口登录后重试", "Sign in to the main window and retry."),
  };

  let preview = !plain;
  const large = file.content.length > 350_000;
  const previewMode = new Compartment();
  function previewExtensions() {
    mode.hidden = plain;
    mode.disabled = large;
    const enabled = preview && !mode.disabled;
    mode.setAttribute("aria-pressed", String(enabled));
    mode.textContent = enabled ? t("实时预览", "Live preview") : t("源码", "Source");
    mode.title = mode.disabled ? t("大文件使用源码模式", "Source mode for large files") : t("切换预览和源码", "Toggle preview and source");
    return enabled ? live : [];
  }
  const view = new EditorView({
    parent: document.querySelector("main")!,
    doc: file.content,
    extensions: [
      history(), keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      EditorView.lineWrapping, EditorView.contentAttributes.of({ "aria-label": file.name, spellcheck: "false" }),
      ...(!plain && !large ? [markdown({ base: markdownLanguage })] : []),
      previewMode.of(previewExtensions()),
      EditorView.updateListener.of(change => {
        if (!change.docChanged) return;
        lines.update(change);
        status.textContent = "";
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
    document.querySelector("#state")!.textContent = dirty ? t("未保存", "Unsaved") : t("本地文件", "Local file");
    save.disabled = saving || !dirty;
  }
  function conflict(changed: boolean) {
    warning.hidden = !changed;
    if (changed) status.textContent = "";
  }
  bridge.onChanged(conflict);
  mode.onclick = () => {
    preview = !preview;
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
      status.textContent = result === "saved" && !snapshot.eq(view.state.doc) ? "" : messages[result];
    } catch { status.textContent = messages.error; }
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
      if (result !== null) status.textContent = result ? t("已另存副本", "Copy saved") : t("请选择未占用的可写文件名", "Choose a new writable file name");
    } catch { status.textContent = messages.error; }
    finally { copy.disabled = false; }
  };
  add.onclick = async () => {
    add.disabled = true;
    status.textContent = t("正在导入…", "Importing…");
    try { status.textContent = messages[await bridge.importNote(view.state.doc.toString())]; }
    catch { status.textContent = messages.unknown; }
    finally { add.disabled = false; }
  };
  refresh();
  view.focus();
  return view;
}
