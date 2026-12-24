import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import type { Note } from "@/types";

vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) }, attachments: { upload: vi.fn() } },
  getServerUrl: () => "",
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

import TiptapEditor from "../TiptapEditor";
import i18n from "@/i18n";

function makeNote(content: Record<string, unknown>, id = "ime-note"): Note {
  return {
    id,
    userId: "owner",
    notebookId: "book",
    workspaceId: null,
    title: "IME 测试",
    content: JSON.stringify(content),
    contentText: "",
    contentFormat: "tiptap-json",
    version: 1,
    tags: [],
    isTrashed: 0,
  } as unknown as Note;
}

describe("TiptapEditor 中文输入法回车后首字符保护", () => {
  let host: HTMLDivElement;
  let root: Root;

  const flush = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };

  async function renderEditor(content: Record<string, unknown>, id = "ime-note"): Promise<Editor> {
    await act(async () => {
      root.render(<TiptapEditor note={makeNote(content, id)} onUpdate={() => {}} />);
    });
    await flush();
    const editorEl = host.querySelector(".tiptap") as (HTMLElement & { editor?: Editor }) | null;
    expect(editorEl?.editor).toBeDefined();
    return editorEl!.editor!;
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("移动标题选词不跳焦，普通回车进入正文且保留原光标", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 767px)", addEventListener() {}, removeEventListener() {},
    }));
    const editor = await renderEditor({
      type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "甲乙" }] }],
    });
    const title = host.querySelector<HTMLTextAreaElement>("[data-mobile-editor-title] textarea")!;
    await act(async () => {
      editor.commands.setTextSelection(2);
      title.focus();
      for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
        const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...ime });
        title.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    expect(document.activeElement).toBe(title);
    await act(async () => {
      title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    expect(document.activeElement).toBe(editor.view.dom);
    expect(editor.state.selection.from).toBe(2);
    expect(editor.getText()).toBe("甲乙");
  });

  it("桌面端标题回车也进入正文，按住不放不会在正文里继续换行", async () => {
    const editor = await renderEditor({ type: "doc", content: [{ type: "paragraph" }] });
    const title = host.querySelector<HTMLTextAreaElement>("[data-mobile-editor-title] textarea")!;
    await act(async () => {
      title.focus();
      const held = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, repeat: true });
      title.dispatchEvent(held);
      expect(held.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(title);
      title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    expect(document.activeElement).toBe(editor.view.dom);
    expect(editor.getText()).toBe("");
  });

  it("空文档保留 is-editor-empty 占位提示；非空文档回车产生的新空段落不挂载 is-empty / data-placeholder", async () => {
    const emptyEditor = await renderEditor({
      type: "doc",
      content: [{ type: "paragraph" }],
    }, "ime-empty");
    const firstEmptyParagraph = emptyEditor.view.dom.querySelector("p");
    expect(firstEmptyParagraph?.classList.contains("is-editor-empty")).toBe(true);
    expect(firstEmptyParagraph?.getAttribute("data-placeholder")).toBeTruthy();

    await act(async () => {
      emptyEditor.commands.insertContent("第一行");
      emptyEditor.commands.splitBlock();
    });

    const paragraphs = emptyEditor.view.dom.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    const secondParagraph = paragraphs[1];
    expect(secondParagraph.classList.contains("is-empty")).toBe(false);
    expect(secondParagraph.classList.contains("is-editor-empty")).toBe(false);
    expect(secondParagraph.hasAttribute("data-placeholder")).toBe(false);

    // 模拟中文输入法在新空段落输入首个字符的 composition 事务：宿主 <p> 不应发生属性变更
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(secondParagraph, { attributes: true });

    await act(async () => {
      const pos = emptyEditor.state.selection.from;
      emptyEditor.view.dispatch(
        emptyEditor.state.tr.insertText("s", pos, pos).setMeta("composition", 1),
      );
    });
    await flush();
    observer.disconnect();

    expect(mutations).toHaveLength(0);
    expect(secondParagraph.textContent).toBe("s");
  });

  it("缺失 blockId 的段落在 IME composition 期间不会重建 <p> DOM，compositionend 后补齐 blockId", async () => {
    const editor = await renderEditor({
      type: "doc",
      content: [{ type: "paragraph" }],
    }, "ime-block-id");

    // 模拟段落尚无 blockId 的初始态（例如旧笔记或未回写 blockId 的快照）
    await act(async () => {
      const first = editor.state.doc.firstChild!;
      editor.view.dispatch(
        editor.state.tr
          .setNodeMarkup(0, undefined, { ...first.attrs, blockId: null })
          .setMeta("composition", 1),
      );
    });

    const paragraphBefore = editor.view.dom.querySelector("p");
    expect(paragraphBefore).not.toBeNull();
    expect(editor.state.doc.firstChild?.attrs.blockId).toBeNull();

    // 模拟 IME 组合输入首字符：不得在 composition 事务内通过 setNodeMarkup 销毁并重建 <p>
    await act(async () => {
      editor.view.dispatch(
        editor.state.tr.insertText("s", 1, 1).setMeta("composition", 1),
      );
    });

    const paragraphDuringComposition = editor.view.dom.querySelector("p");
    expect(paragraphDuringComposition).toBe(paragraphBefore);
    expect(editor.state.doc.firstChild?.attrs.blockId).toBeNull();

    // compositionend 后异步补齐 blockId
    await act(async () => {
      editor.view.dom.dispatchEvent(new Event("compositionend", { bubbles: true }));
    });
    await flush();

    expect(editor.state.doc.firstChild?.attrs.blockId).toMatch(/^blk_/);
  });

  it("普通段落选中图片按 Enter 拆出独立新段落，Shift-Enter 与列表内图片保持 hardBreak", async () => {
    const editor = await renderEditor({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "blk_img_para" },
          content: [{ type: "image", attrs: { src: "/api/attachments/a.png" } }],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "image", attrs: { src: "/api/attachments/b.png" } }],
                },
              ],
            },
          ],
        },
      ],
    }, "ime-image-enter");

    // 1. 普通段落选中图片按 Enter -> 拆成两个独立段落（新段落空、无 <br>）
    await act(async () => {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)),
      );
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    const jsonAfterEnter = editor.getJSON();
    expect(jsonAfterEnter.content?.[0]?.type).toBe("paragraph");
    expect(jsonAfterEnter.content?.[0]?.content?.map((n) => n.type)).toEqual(["image"]);
    expect(jsonAfterEnter.content?.[1]?.type).toBe("paragraph");
    expect(jsonAfterEnter.content?.[1]?.content).toBeUndefined();
    expect(jsonAfterEnter.content?.[1]?.attrs?.blockId).toMatch(/^blk_/);
    expect(jsonAfterEnter.content?.[1]?.attrs?.blockId).not.toBe("blk_img_para");

    // 2. 普通段落选中图片按 Shift-Enter -> 段内插入 hardBreak
    await act(async () => {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 1)),
      );
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(editor.getJSON().content?.[0]?.content?.map((n) => n.type)).toEqual(["image", "hardBreak"]);

    // 3. 列表项内选中图片按 Enter -> 保持 hardBreak 不拆断列表项
    let listImgPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "image" && node.attrs.src === "/api/attachments/b.png") {
        listImgPos = pos;
      }
    });
    expect(listImgPos).toBeGreaterThan(0);

    await act(async () => {
      editor.view.dispatch(
        editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, listImgPos)),
      );
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    const bulletList = editor.getJSON().content?.find((n) => n.type === "bulletList") as
      | { content?: Array<{ content?: Array<{ content?: Array<{ type?: string }> }> }> }
      | undefined;
    expect(bulletList?.content).toHaveLength(1);
    expect(bulletList?.content?.[0]?.content?.[0]?.content?.map((n) => n.type)).toEqual([
      "image",
      "hardBreak",
    ]);
  });
});
