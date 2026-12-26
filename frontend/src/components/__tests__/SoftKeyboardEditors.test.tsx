import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // ProseMirror 加载时就按 userAgent 决定怎么处理输入。
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
  });
});
vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) }, attachments: { upload: vi.fn() } },
  getServerUrl: () => "",
  getBaseUrl: () => "/api",
  getCurrentWorkspace: () => null,
  resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: {} }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("../ResizableImageView", () => ({
  createResizableImageNodeView: () => () => ({ dom: document.createElement("span") }),
}));
vi.mock("@/components/TagInput", () => ({ default: () => null }));

import { TextSelection } from "@tiptap/pm/state";
import type { Editor, JSONContent } from "@tiptap/react";
import type { Note } from "@/types";
import type { VirtualTiptapNode } from "@/lib/virtualRichTextDocument";
import i18n from "@/i18n";
import EncryptedNoteRichTextEditor from "../EncryptedNoteRichTextEditor";
import TaskDescriptionRichEditor from "../tasks/TaskDescriptionRichEditor";
import TiptapEditor from "../TiptapEditor";
import VirtualRichTextSectionEditor from "../VirtualRichTextSectionEditor";
import WordDocumentEditor from "../WordDocumentEditor";

const text = (value: string): JSONContent => ({ type: "text", text: value });
const p = (value: string): JSONContent => ({ type: "paragraph", content: [text(value)] });
const TWO = [p("上面"), p("下面")];
const note = (content: JSONContent[], over: Partial<Note> = {}) => ({
  id: "soft-keyboard", userId: "u", notebookId: "n", workspaceId: null, title: "标题", tags: [], version: 1, isTrashed: 0,
  content: JSON.stringify({ type: "doc", content }), contentText: "", contentFormat: "tiptap-json", ...over,
}) as unknown as Note;

const EDITORS: Array<[string, () => React.ReactElement]> = [
  ["富文本", () => <TiptapEditor note={note(TWO)} onUpdate={() => {}} />],
  ["Word 文档", () => <WordDocumentEditor note={note(TWO, { noteType: "word" })} onUpdate={() => {}} />],
  ["加密笔记", () => <EncryptedNoteRichTextEditor initialContent={JSON.stringify({ type: "doc", content: TWO })} editable onChange={() => {}} />],
  ["任务说明", () => <TaskDescriptionRichEditor taskId="t" value={"上面\n\n下面"} placeholder="" onSave={() => {}} />],
  ["超长笔记的一节", () => (
    <VirtualRichTextSectionEditor
      section={{ id: "s" } as React.ComponentProps<typeof VirtualRichTextSectionEditor>["section"]}
      blocks={TWO as VirtualTiptapNode[]} onSave={() => {}} onCancel={() => {}}
    />
  )],
];

describe("安卓软键盘：每个富文本编辑器都按实体键处理", () => {
  let host: HTMLDivElement;
  let root: Root;

  const wait = (ms = 80) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

  async function mount(element: React.ReactElement) {
    await act(async () => { root.render(element); });
    await wait();
    const editor = (host.querySelector(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
    await act(async () => { editor.view.focus(); });
    await wait();
    return editor;
  }

  async function caretIn(editor: Editor, value: string, offset: number) {
    let at = -1;
    editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === value) at = pos + offset; });
    await act(async () => { editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at))); });
  }

  /** 软键盘的一次输入。编辑器接管回车后浏览器就不改页面，退格则取消不掉；返回编辑器是否接管。 */
  async function type(editor: Editor, inputType: string, browser: () => void) {
    const { dom } = editor.view;
    const event = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true });
    await act(async () => {
      dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", keyCode: 229, bubbles: true, cancelable: true } as KeyboardEventInit));
      dom.dispatchEvent(event);
      if (inputType === "deleteContentBackward" || !event.defaultPrevented) browser();
      await Promise.resolve();
      dom.dispatchEvent(new InputEvent("input", { inputType, bubbles: true }));
    });
    await wait();
    return event.defaultPrevented;
  }

  const lineOf = (value: string) => Array.from(host.querySelectorAll(".ProseMirror *")).find((node) => node.childNodes.length === 1 && node.firstChild!.nodeValue === value)!;

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
    await i18n.changeLanguage("zh-CN");
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  for (const [name, element] of EDITORS) {
    it(`${name}：在段首退格并到上一段`, async () => {
      const editor = await mount(element());
      await caretIn(editor, "下面", 0);
      // 退格取消不掉，Chrome 总会自己合并，并把原来的样式写进页面。
      const taken = await type(editor, "deleteContentBackward", () => {
        const second = lineOf("下面");
        const styled = document.createElement("span");
        styled.setAttribute("style", "color: var(--pm-text); font-size: var(--editor-font-size, inherit);");
        styled.append(...Array.from(second.childNodes));
        lineOf("上面").append(styled);
        second.remove();
      });
      expect(taken).toBe(true);
      expect(editor.getJSON().content!.filter((node) => node.type === "paragraph")[0].content).toEqual([text("上面下面")]);
    });
  }

  it("正文以 HTML 标签开头的 Markdown：任务说明和只读界面仍按 Markdown 显示，再保存也不加反斜杠", async () => {
    const markdown = '<p align="center">封面</p>\n\n[文档](https://example.com/a_b) 与 **重点**';
    const saved = vi.fn();
    const description = await mount(<TaskDescriptionRichEditor taskId="t" value={markdown} placeholder="" onSave={saved} />);
    expect(description.view.dom.querySelector("strong")?.textContent).toBe("重点");
    expect(description.view.dom.textContent).toContain("文档 与 重点");
    await act(async () => { description.commands.insertContentAt(description.state.doc.content.size - 1, "。"); });
    await wait(600);
    expect(saved.mock.calls.pop()?.[0]).toContain("[文档](https://example.com/a_b) 与 **重点。**");

    await act(async () => root.unmount());
    root = createRoot(host);
    const page = await mount(<TiptapEditor note={note([], { content: markdown, contentFormat: "markdown" })} editable={false} isGuest presentationMode onUpdate={() => {}} />);
    expect(page.view.dom.querySelector("strong")?.textContent).toBe("重点");
    expect(page.view.dom.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a_b");
    expect(page.view.dom.textContent).not.toMatch(/\*\*|\]\(/);
  });

  it("在代码块里按回车：换行，光标后面的代码不丢", async () => {
    const editor = await mount(<TiptapEditor note={note([{ type: "codeBlock", content: [text("第一行代码")] }, p("后")])} onUpdate={() => {}} />);
    await caretIn(editor, "第一行代码", 2);
    // Chrome 把代码所在的 div 拆成两个；编辑器只认第一个。
    await type(editor, "insertParagraph", () => {
      const line = lineOf("第一行代码");
      const next = line.cloneNode() as Element;
      next.append("行代码");
      line.replaceChildren("第一");
      line.after(next);
      window.getSelection()?.collapse(next.firstChild, 0);
    });
    expect(editor.state.doc.firstChild!.textContent).toBe("第一\n行代码");
    // 光标在新的一行开头，可以接着输入。
    expect(editor.state.selection.from).toBe(4);
  });
});
