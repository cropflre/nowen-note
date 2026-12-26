import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import i18n from "@/i18n";
import WordDocumentEditor from "@/components/WordDocumentEditor";
import type { Editor, JSONContent } from "@tiptap/core";
import type { NoteEditorHandle } from "@/components/editors/types";
import type { Note } from "@/types";

beforeEach(async () => { await i18n.changeLanguage("zh-CN"); });

function makeWordNote(overrides: Partial<Note> = {}): Note {
  return {
    id: "word-note-1",
    userId: "u1",
    notebookId: "nb1",
    workspaceId: null,
    title: "无障碍测试文档",
    content: JSON.stringify({
      type: "doc",
      content: [
        {
          type: "wordPageSetup",
          attrs: {
            paperSize: "A4",
            orientation: "portrait",
            marginTop: 72,
            marginRight: 72,
            marginBottom: 72,
            marginLeft: 72,
            headerText: "顶部页眉",
            footerText: "底部页脚",
          },
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "你好 Word" }],
        },
      ],
    }),
    contentText: "你好 Word",
    contentFormat: "tiptap-json",
    noteType: "word",
    isPinned: 0,
    isFavorite: 0,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    trashedAt: null,
    version: 1,
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

async function mountWord(note: Note) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const ref = React.createRef<NoteEditorHandle>();
  const onUpdate = vi.fn();
  const onLocalUpdate = vi.fn();
  const show = (next: Note) => act(async () => {
    root.render(<WordDocumentEditor ref={ref} note={next} onUpdate={onUpdate} onLocalUpdate={onLocalUpdate} />);
  });
  await show(note);
  const body = container.querySelector<HTMLElement & { editor: Editor }>(".nowen-word-prosemirror")!;
  return {
    body, editor: body.editor, onUpdate, onLocalUpdate, show, handle: () => ref.current!,
    flush: () => ref.current!.flushSave(),
    unmount: async () => {
      await act(async () => { root.unmount(); });
      container.remove();
    },
  };
}

it("分屏时旁边还有别的编辑器：Word 的快捷键只归正在编辑的那一篇", async () => {
  const left = await mountWord(makeWordNote({ id: "left" }));
  const right = await mountWord(makeWordNote({ id: "right" }));
  const other = document.body.appendChild(document.createElement("textarea"));
  const press = (key: string, target: EventTarget) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true }));
  });
  const setups = () => [left, right].map(({ body }) => !!body.closest("[data-word-editor]")!.querySelector(`section[aria-label="${i18n.t("wordEditorUi.pageSetupPanel")}"]`));
  try {
    other.focus();
    await press("p", other);
    expect(setups()).toEqual([false, false]);
    right.body.focus();
    await press("p", right.body);
    expect(setups()).toEqual([false, true]);
    await press("p", right.body);
    right.body.blur();
    await press("p", document.body);
    expect(setups()).toEqual([true, false]);
  } finally {
    other.remove();
    await left.unmount();
    await right.unmount();
  }
});

describe("WordDocumentEditor 正文保存", () => {
  it("DCC-002: 新建 Word 文档定位光标和输入后不追加空插件块", async () => {
    const word = await mountWord(makeWordNote({ content: "", contentText: "" }));
    try {
      await act(async () => { word.editor.commands.setTextSelection(2); });
      expect(word.body.textContent).toBe("");
      word.flush();
      expect(word.onUpdate).not.toHaveBeenCalled();
      expect(word.onLocalUpdate).not.toHaveBeenCalled();

      await act(async () => { word.editor.commands.insertContent("新正文"); });
      word.flush();
      expect(word.body.textContent).toBe("新正文");
      const saved = word.onUpdate.mock.calls[0][0];
      expect(JSON.parse(saved.content).content).toMatchObject([
        { type: "wordPageSetup" },
        { type: "paragraph", content: [{ type: "text", text: "新正文" }] },
      ]);
      expect(word.onLocalUpdate.mock.calls[0][0].content).toBe(saved.content);
    } finally {
      await word.unmount();
    }
  });

  it("DCC-011: 打开带旧手机本机路径的 Word 文档不触发保存，编辑后保存成稳定地址", async () => {
    const note = makeWordNote();
    const doc = JSON.parse(note.content);
    doc.content.push({ type: "paragraph", content: [{ type: "image", attrs: { src: "https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/0123456789abcdef/123e4567-e89b-42d3-a456-426614174216" } }] });
    const word = await mountWord({ ...note, content: JSON.stringify(doc) });
    try {
      expect(word.body.querySelector("img:not(.ProseMirror-separator)")?.getAttribute("src")).toContain("/api/attachments/123e4567-e89b-42d3-a456-426614174216");
      word.flush();
      expect(word.onUpdate).not.toHaveBeenCalled();
      await act(async () => { word.editor.commands.insertContentAt(2, "编辑"); });
      word.flush();
      const saved = word.onUpdate.mock.calls[0][0].content;
      expect(saved).toContain('"/api/attachments/123e4567-e89b-42d3-a456-426614174216"');
      expect(saved).not.toContain("_capacitor_file_");
    } finally {
      await word.unmount();
    }
  });

  it("DCC-002: 旧 Word 文档仅在编辑保存时清除空插件块并保留真实插件数据", async () => {
    const note = makeWordNote();
    const doc = JSON.parse(note.content);
    const original = JSON.stringify({ type: "widget", attrs: { count: 3 } });
    doc.content.push(
      { type: "nowenPluginBlock", attrs: { original } },
      { type: "nowenPluginBlock", attrs: { original: null } },
    );
    const word = await mountWord({ ...note, content: JSON.stringify(doc) });
    try {
      expect(word.body.textContent).not.toContain("插件内容「?」");
      expect(word.body.textContent).toContain("插件内容「widget」");
      await act(async () => { word.editor.commands.setTextSelection(3); });
      word.flush();
      expect(word.onUpdate).not.toHaveBeenCalled();
      await act(async () => { word.editor.commands.insertContentAt(2, "编辑"); });
      word.flush();
      const saved: JSONContent = JSON.parse(word.onUpdate.mock.calls[0][0].content);
      expect(saved.content).toMatchObject([
        { type: "wordPageSetup", attrs: { headerText: "顶部页眉" } },
        { type: "paragraph", content: [{ type: "text", text: "编辑你好 Word" }] },
        { type: "nowenPluginBlock", attrs: { original } },
        { type: "paragraph" },
      ]);
    } finally {
      await word.unmount();
    }
  });
});

describe("WordDocumentEditor 与保存结果、其他设备的配合", () => {
  const word = (...paragraphs: string[]) => JSON.stringify({
    type: "doc",
    content: [JSON.parse(makeWordNote().content).content[0], ...paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }))],
  });
  const text = (editor: Editor) => editor.getText({ blockSeparator: "|" }).replace(/^\|/, "");
  /** 在第一段的第 offset 个字后面打字，像真实输入那样逐字进行。 */
  const type = (editor: Editor, offset: number, letters: string) => act(async () => {
    editor.commands.setTextSelection(2 + offset);
    for (const letter of letters) editor.view.dispatch(editor.state.tr.insertText(letter));
  });
  /** 之后整篇被重新载入的次数。 */
  const countReloads = (editor: Editor) => {
    const reload = vi.fn();
    editor.on("transaction", ({ transaction }) => { if (transaction.getMeta("preventUpdate")) reload(); });
    return reload;
  };
  const saved = (onUpdate: ReturnType<typeof vi.fn>) => onUpdate.mock.calls.at(-1)![0] as { content: string; title: string; _saveGeneration: number };

  it("DCC-004: 手机保存后原样写回的正文不重新载入，光标留在原处", async () => {
    const note = makeWordNote({ content: word("甲乙丙丁", "第二段") });
    const { editor, onUpdate, show, handle, flush, unmount } = await mountWord(note);
    try {
      await type(editor, 2, "ab");
      const caret = editor.state.selection.from;
      const reload = countReloads(editor);
      await act(async () => flush());
      const { content, _saveGeneration } = saved(onUpdate);
      await act(async () => handle().acknowledgeSave!({ noteId: note.id, version: 2, content, saveGeneration: _saveGeneration, preserveLocalEditor: true }));
      await show({ ...note, content, version: 2 });
      expect(reload).not.toHaveBeenCalled();
      expect(editor.state.selection.from).toBe(caret);
      expect(text(editor)).toBe("甲乙ab丙丁|第二段");
    } finally {
      await unmount();
    }
  });

  it("DCC-004: Word 正文冲突处理后显示服务器上的内容，接着写不会盖掉它", async () => {
    const note = makeWordNote({ content: word("甲乙丙丁") });
    const { editor, onUpdate, show, handle, flush, unmount } = await mountWord(note);
    try {
      await type(editor, 4, "本机写的");
      await act(async () => flush());
      // 保存遇到冲突：本机内容另存为副本，编辑器改为显示服务器的版本。
      await act(async () => handle().discardPending!());
      await show({ ...note, content: word("甲乙丙丁", "另一台设备写的"), version: 5 });
      expect(text(editor)).toBe("甲乙丙丁|另一台设备写的");

      await type(editor, 4, "再写");
      await act(async () => flush());
      expect(saved(onUpdate).content).toContain("另一台设备写的");
    } finally {
      await unmount();
    }
  });

  it("DCC-004: 其他设备改了 Word 正文时载入新内容，光标留在原来的位置", async () => {
    const note = makeWordNote({ content: word("甲乙丙丁", "第二段") });
    const { editor, show, unmount } = await mountWord(note);
    try {
      await act(async () => { editor.commands.setTextSelection(4); });
      await show({ ...note, content: word("甲乙丙丁", "第二段", "另一台设备写的"), version: 2 });
      expect(text(editor)).toBe("甲乙丙丁|第二段|另一台设备写的");
      expect(editor.state.selection.from).toBe(4);
      // 桌面端推送确认会改小版本号，内容仍以收到的为准。
      await show({ ...note, content: word("甲乙丙丁", "第二段改过"), version: 1 });
      expect(text(editor)).toBe("甲乙丙丁|第二段改过");
      expect(editor.state.selection.from).toBe(4);
    } finally {
      await unmount();
    }
  });

  it("DCC-004: 置顶等请求带回早先的 Word 正文时，后写的内容还在", async () => {
    const note = makeWordNote({ content: word("甲乙") });
    const { editor, onUpdate, show, handle, flush, unmount } = await mountWord(note);
    try {
      await type(editor, 2, "一");
      await act(async () => flush());
      const first = saved(onUpdate);
      await act(async () => handle().acknowledgeSave!({ noteId: note.id, version: 2, content: first.content, saveGeneration: first._saveGeneration, preserveLocalEditor: false }));
      await show({ ...note, content: first.content, version: 2 });
      await type(editor, 3, "二");
      await act(async () => flush());
      const second = saved(onUpdate);
      await show({ ...note, content: second.content, version: 2 });
      await show({ ...note, content: first.content, version: 3, isPinned: 1 });
      expect(text(editor)).toBe("甲乙一二");
    } finally {
      await unmount();
    }
  });

  it("服务器补上隐藏块编号后的 Word 正文不重新载入；恢复历史版本照常显示", async () => {
    const note = makeWordNote({ content: word("甲乙") });
    const { editor, onUpdate, show, handle, flush, unmount } = await mountWord(note);
    const numbered = (content: string) => content.replace(/"type":"paragraph"/g, '"type":"paragraph","attrs":{"blockId":"blk_1"}');
    try {
      await type(editor, 2, "一");
      await act(async () => flush());
      const first = saved(onUpdate), stored = numbered(word("甲乙一"));
      const reload = countReloads(editor);
      await act(async () => handle().acknowledgeSave!({ noteId: note.id, version: 2, content: stored, saveGeneration: first._saveGeneration, preserveLocalEditor: false }));
      await show({ ...note, content: stored, version: 2 });
      expect(reload).not.toHaveBeenCalled();

      await type(editor, 3, "二");
      await act(async () => flush());
      const second = saved(onUpdate), storedSecond = numbered(word("甲乙一二"));
      await act(async () => handle().acknowledgeSave!({ noteId: note.id, version: 3, content: storedSecond, saveGeneration: second._saveGeneration, preserveLocalEditor: false }));
      await show({ ...note, content: storedSecond, version: 3 });
      await show({ ...note, content: stored, version: 4 });
      expect(text(editor)).toBe("甲乙一");
    } finally {
      await unmount();
    }
  });
});

describe("WordDocumentEditor 渲染与无障碍体验", () => {
  it("渲染工具栏、页眉页脚、状态播报区，并支持页面设置与无障碍增强模式切换", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const onUpdate = vi.fn();

    await act(async () => {
      root.render(
        <WordDocumentEditor
          note={makeWordNote()}
          onUpdate={onUpdate}
          editable={true}
        />,
      );
    });

    // 无障碍结构：工具栏、状态播报区、跳过链接、页眉页脚
    expect(container.querySelector('[role="toolbar"][aria-label="Word 文档编辑工具栏"]')).not.toBeNull();
    expect(container.querySelector('[role="status"][aria-live="polite"]')).not.toBeNull();
    expect(container.querySelector(".nowen-word-skip-link")?.textContent).toContain("跳到文档正文编辑区");
    expect(container.textContent).toContain("顶部页眉");
    expect(container.textContent).toContain("底部页脚");

    // 点击“页面设置”展开页面设置面板
    const pageSetupBtn = container.querySelector('button[aria-label="页面设置"]') as HTMLButtonElement;
    expect(pageSetupBtn).not.toBeNull();
    await act(async () => {
      pageSetupBtn.click();
    });
    expect(container.querySelector('section[aria-label="页面设置面板"]')).not.toBeNull();

    // 切换“无障碍增强”高对比大字模式
    const contrastBtn = container.querySelector('button[aria-label="无障碍高对比大字模式"]') as HTMLButtonElement;
    expect(contrastBtn).not.toBeNull();
    await act(async () => {
      contrastBtn.click();
    });
    const shell = container.querySelector('[data-word-editor="true"]');
    expect(shell?.getAttribute("data-high-contrast")).toBe("true");

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});


describe("WordDocumentEditor localization", () => {
  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])("localizes toolbar, page controls and accessibility without rewriting document (%s)", async (language) => {
    const note = makeWordNote();
    const word = await mountWord(note);
    const container = word.body.closest('[data-word-editor="true"]')!;
    const originalEditor = word.editor;
    const originalJson = word.editor.getJSON();
    try {
      await act(async () => { await i18n.changeLanguage(language); });
      const t = i18n.getFixedT(language);
      for (const key of ["toolbar", "pageSetup", "statusbar", "bodyEditor", "undo", "indent", "font", "fontSize", "paragraphLine", "zoomControls"]) {
        expect(i18n.exists(`wordEditorUi.${key}`, { lng: language, fallbackLng: false })).toBe(true);
        expect(container.querySelector(`[aria-label="${t(`wordEditorUi.${key}`)}"]`)).not.toBeNull();
      }
      const pageSetupButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t("wordEditorUi.pageSetup")}"]`)!;
      await act(async () => pageSetupButton.click());
      for (const key of ["pageSetupPanel", "paperSize", "marginPresets", "headerLabel", "footerLabel", "pageSetupDone"]) {
        expect(key === "pageSetupPanel" ? container.querySelector(`[aria-label="${t(`wordEditorUi.${key}`)}"]`) : container.textContent?.includes(t(`wordEditorUi.${key}`))).toBeTruthy();
      }
      expect(word.body.textContent).toBe("你好 Word");
      expect(container.textContent).toContain("顶部页眉");
      expect(container.textContent).toContain("底部页脚");
      expect(word.body.editor).toBe(originalEditor);
      expect(word.editor.getJSON()).toEqual(originalJson);
      word.flush();
      expect(word.onUpdate).not.toHaveBeenCalled();
      expect(word.onLocalUpdate).not.toHaveBeenCalled();
    } finally {
      await word.unmount();
      await i18n.changeLanguage("zh-CN");
    }
  });
});
