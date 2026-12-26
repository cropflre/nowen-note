import { mountStudio } from "./studio.js";

const label = "公众号排版助手";

export function onload(host) {
  function open(noteId) {
    if (!noteId) return host.ui.showToast("请先打开要排版的笔记", "info");
    host.ui.openModal({
      title: label, width: 1140,
      render: {
        type: "dom",
        mount(container, { close }) {
          const { userId, workspaceId } = host.context.getState();
          const controller = new AbortController();
          const { signal } = controller;
          const unsubscribe = host.context.subscribe(() => {
            const current = host.context.getState();
            if (current.userId !== userId || current.workspaceId !== workspaceId) close();
          });
          container.textContent = "正在读取笔记…";
          async function load() {
            const response = await host.api.fetch("/api/notes/" + encodeURIComponent(noteId), { signal, cache: "no-store" });
            if (!response.ok) throw new Error();
            const note = await response.json();
            if (signal.aborted) return;
            if (note.id !== noteId || note.isLocked || note.isTrashed || !["markdown", "tiptap-json", "html"].includes(note.contentFormat)
              || /nowen-encrypted/i.test(note.content)) {
              container.textContent = "仅支持普通 Markdown、富文本和 HTML 笔记。锁定、加密或已删除的内容无法排版。";
              return;
            }
            // Prefer an unsaved editor snapshot only for the exact note the user chose.
            const editor = host.editor.getActiveEditor();
            if (editor?.noteId === noteId) {
              if (editor.kind === "markdown") {
                note.content = editor.getText();
                note.contentFormat = "markdown";
              } else if (editor.tiptap && !editor.tiptap.isDestroyed) {
                note.content = JSON.stringify(editor.tiptap.getJSON());
                note.contentFormat = "tiptap-json";
              }
            }
            if (/nowen-encrypted/i.test(note.content)) {
              container.textContent = "笔记含加密块，无法排版。";
              return;
            }
            mountStudio(container, note);
          }
          load().catch(() => {
            if (!signal.aborted) container.textContent = "无法读取或解析笔记，请检查网络、访问权限和笔记格式后重试。";
          });
          return () => { controller.abort(); unsubscribe(); };
        },
      },
    });
  }
  host.ui.registerCommand({ id: "publish", title: label, run: () => open(host.context.getState().activeNoteId) });
  host.ui.registerContextMenuItem({ id: "editor-publish", target: "editor", label, onClick: ({ noteId }) => open(noteId) });
  host.ui.registerContextMenuItem({ id: "note-publish", target: "note", label, onClick: ({ id }) => open(id) });
}
