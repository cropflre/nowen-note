// Frontend entry of the kitchen sink: a native ES module, loaded by Nowen and given its own host in onload().
// No build step: React and the editor libraries come from Nowen, so the plugin shares one copy with it.

const PLUGIN_ID = "dev.kitchen-sink";
let streamAbort = null;
const counterListeners = new Set();

/** One event stream for the whole plugin; counter blocks and the page subscribe to it. */
async function readStream(host) {
  streamAbort = new AbortController();
  while (!streamAbort.signal.aborted) {
    try {
      const response = await host.api.extFetch(PLUGIN_ID, "/stream", { signal: streamAbort.signal });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let end;
        while ((end = pending.indexOf("\n\n")) >= 0) {
          const line = pending.slice(0, end).split("\n").find((part) => part.startsWith("data: "));
          pending = pending.slice(end + 2);
          if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === "counter") for (const listener of counterListeners) listener(event.counter);
        }
      }
    } catch { /* unloaded, or the server restarted */ }
    // The server ends the stream when the plugin is reloaded; reconnect to the new code.
    if (!streamAbort.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

const newCounterId = () => Math.random().toString(36).slice(2, 12);
const escapeAttribute = (value) => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export async function onload(host) {
  const { React } = host;
  const h = React.createElement;
  const libraries = await host.editor.libraries();
  const { Node, mergeAttributes } = libraries.tiptap.core;
  const { NodeViewWrapper, ReactNodeViewRenderer } = libraries.tiptap.react;
  const { Decoration, MatchDecorator, ViewPlugin } = libraries.codemirror.view;
  void readStream(host);

  function useCounter(id) {
    const [counter, setCounter] = React.useState(null);
    React.useEffect(() => {
      let active = true;
      host.api.extFetch(PLUGIN_ID, `/counters/${id}`).then((response) => response.json()).then((value) => { if (active) setCounter(value); });
      const listener = (changed) => { if (changed.id === id) setCounter(changed); };
      counterListeners.add(listener);
      return () => { active = false; counterListeners.delete(listener); };
    }, [id]);
    return counter;
  }

  // ---- Tiptap: an interactive block. Its id is stored in the note; its value lives in the plugin's own database. ----
  function CounterView({ node }) {
    const { counterId, label } = node.attrs;
    const counter = useCounter(counterId);
    const increment = () => host.api.extFetch(PLUGIN_ID, `/counters/${counterId}/increment`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label }),
    });
    return h(NodeViewWrapper, { className: "kitchen-counter", "data-drag-handle": "" },
      h("span", { className: "kitchen-counter__label" }, label || "计数器"),
      h("span", { className: "kitchen-counter__value", "data-testid": "kitchen-counter-value" }, counter ? counter.value : "…"),
      h("button", { type: "button", className: "kitchen-counter__button", contentEditable: false, onClick: increment }, "+1"));
  }

  host.editor.registerTiptapExtension({
    id: "counter",
    createExtension: () => Node.create({
      name: "kitchenCounter",
      group: "block",
      atom: true,
      draggable: true,
      addAttributes: () => ({
        counterId: { default: null, parseHTML: (element) => element.getAttribute("data-kitchen-counter"), renderHTML: (attrs) => ({ "data-kitchen-counter": attrs.counterId }) },
        label: { default: "", parseHTML: (element) => element.getAttribute("data-label") || "", renderHTML: (attrs) => ({ "data-label": attrs.label }) },
      }),
      parseHTML: () => [{ tag: "div[data-kitchen-counter]" }],
      renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { class: "kitchen-counter" })],
      addNodeView: () => ReactNodeViewRenderer(CounterView),
    }),
    // Markdown has no counter syntax: keep it as one line of HTML, which parseHTML above reads back.
    markdownRule: {
      name: "kitchenCounter",
      filter: (element) => element.hasAttribute("data-kitchen-counter"),
      replacement: (_content, element) => `\n\n<div data-kitchen-counter="${escapeAttribute(element.getAttribute("data-kitchen-counter"))}" data-label="${escapeAttribute(element.getAttribute("data-label") || "")}"></div>\n\n`,
    },
  });

  host.editor.registerSlashCommand({
    id: "insert-counter",
    label: "插入计数器（Kitchen Sink）",
    description: "可点击的计数器块，数值保存在插件自己的数据库里",
    keywords: ["counter", "jishuqi", "kitchen"],
    run: ({ editor }) => {
      const attrs = { counterId: newCounterId(), label: "计数器" };
      if (editor.kind === "tiptap") editor.tiptap.chain().focus().insertContent({ type: "kitchenCounter", attrs }).run();
      else editor.insertText(`\n<div data-kitchen-counter="${attrs.counterId}" data-label="${attrs.label}"></div>\n`);
    },
  });

  // ---- CodeMirror: highlight TODO in the Markdown editor; applied to open editors without rebuilding them. ----
  host.editor.registerCodeMirrorExtension({
    id: "todo-highlight",
    createExtension: () => {
      const matcher = new MatchDecorator({ regexp: /\bTODO\b/g, decoration: Decoration.mark({ class: "kitchen-todo" }) });
      return ViewPlugin.fromClass(class {
        constructor(view) { this.decorations = matcher.createDeco(view); }
        update(update) { this.decorations = matcher.updateDeco(update, this.decorations); }
      }, { decorations: (plugin) => plugin.decorations });
    },
  });

  // ---- A page of its own, reached from the navigation rail. ----
  function Page() {
    const [counters, setCounters] = React.useState([]);
    const [notes, setNotes] = React.useState(null);
    const load = () => host.api.extFetch(PLUGIN_ID, "/counters").then((response) => response.json()).then(setCounters);
    React.useEffect(() => {
      void load();
      host.api.extFetch(PLUGIN_ID, "/notes/recent").then((response) => response.json()).then(setNotes);
      const listener = () => { void load(); };
      counterListeners.add(listener);
      return () => { counterListeners.delete(listener); };
    }, []);
    return h("div", { className: "kitchen-page" },
      h("h2", null, "计数器（实时，来自插件数据库）"),
      counters.length ? h("ul", null, counters.map((counter) => h("li", { key: counter.id }, `${counter.label || counter.id}: ${counter.value}`)))
        : h("p", null, "还没有计数器。在富文本里输入「/」选择「插入计数器」。"),
      h("h2", null, "最近的笔记（插件后端经 ctx.api.fetch 读取）"),
      notes === null ? h("p", null, "…") : h("ul", null, notes.map((note) => h("li", { key: note.id }, note.title || "（无标题）"))));
  }
  host.ui.registerNavItem({ id: "home", label: "Kitchen Sink", icon: "🧪", route: "home", render: { type: "react", Component: Page } });

  // ---- Editor sidebar: follows the open note and the selection, drawn with plain DOM. ----
  host.ui.registerEditorSidebar({
    id: "inspector",
    title: "Kitchen Sink 检查器",
    icon: "🧪",
    render: {
      type: "dom",
      mount: (container, props) => {
        const paint = (selection = "") => {
          const editor = host.editor.getActiveEditor();
          container.innerHTML = "";
          const rows = [
            ["笔记", props.note.title || props.note.id],
            ["可编辑", props.canWrite ? "是" : "否"],
            ["编辑器", editor ? editor.kind : "—"],
            ["字数", editor ? String(editor.getText().length) : "—"],
            ["选中", selection ? `${selection.length} 个字符` : "无"],
          ];
          for (const [name, value] of rows) {
            const row = document.createElement("p");
            row.className = "kitchen-row";
            row.textContent = `${name}：${value}`;
            container.appendChild(row);
          }
        };
        paint();
        return host.editor.on("selection.change", (payload) => { if (payload.noteId === props.note.id) paint(String(payload.text || "")); });
      },
    },
  });

  host.ui.registerCommand({
    id: "open-page",
    title: "Kitchen Sink：打开示范页面",
    shortcut: "Mod+Alt+K",
    run: () => host.ui.navigate("/ext/dev.kitchen-sink/home"),
  });
}

export function onunload() {
  streamAbort?.abort();
  counterListeners.clear();
}
