// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createSlashExtension, getSlashPluginState } from "@/components/extensions/SlashCommandExtension";
import RichTextBlockControls, { triggerQuickInsertAtBlock } from "@/components/RichTextBlockControls";
import { triggerMarkdownLineInsert } from "@/components/MarkdownLineInsertHandle";
import { isEquivalentTiptapDocument } from "@/lib/editorSyncGuards";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Feishu-style line-start quick insert handles", () => {
  it("RichText + handle inserts / in place on an empty paragraph and activates slash commands", () => {
    const onActivate = vi.fn();
    const editor = new Editor({
      extensions: [
        Document,
        Paragraph,
        Text,
        createSlashExtension(onActivate, vi.fn(), vi.fn()),
      ],
      content: {
        type: "doc",
        content: [{ type: "paragraph" }],
      },
    });

    const ok = triggerQuickInsertAtBlock(editor, 0);
    expect(ok).toBe(true);
    expect(editor.getText()).toBe("/");
    expect(getSlashPluginState(editor).active).toBe(true);
    expect(onActivate).toHaveBeenCalledTimes(1);
    editor.destroy();
  });

  it("RichText + handle inserts a new paragraph below a non-empty block and activates slash commands", () => {
    const onActivate = vi.fn();
    const editor = new Editor({
      extensions: [
        Document,
        Paragraph,
        Text,
        createSlashExtension(onActivate, vi.fn(), vi.fn()),
      ],
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "已有内容" }] }],
      },
    });

    const ok = triggerQuickInsertAtBlock(editor, 0);
    expect(ok).toBe(true);
    const blocks = (editor.getJSON() as JSONContent).content;
    expect(blocks).toHaveLength(2);
    expect(blocks?.[0].content?.[0].text).toBe("已有内容");
    expect(blocks?.[1].content?.[0].text).toBe("/");
    expect(getSlashPluginState(editor).active).toBe(true);
    expect(onActivate).toHaveBeenCalledTimes(1);
    editor.destroy();
  });

  it("Markdown + handle inserts / in place on a blank line and on a new line below non-empty content", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView({
      state: EditorState.create({ doc: "第一行\n\n第三行" }),
      parent: host,
    });

    // Blank line 2 -> in-place "/"
    expect(triggerMarkdownLineInsert(view, 2)).toBe(true);
    expect(view.state.doc.toString()).toBe("第一行\n/\n第三行");
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).to);

    // Non-empty line 1 -> inserts "\n/" below line 1
    expect(triggerMarkdownLineInsert(view, 1)).toBe(true);
    expect(view.state.doc.toString()).toBe("第一行\n/\n/\n第三行");
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).to);

    view.destroy();
    host.remove();
  });

  it("treats Block Patch paragraph JSON omitting default schema attrs as equivalent so slash menu stays open", () => {
    const ExtendedParagraph = Paragraph.extend({
      addAttributes() {
        return {
          ...this.parent?.(),
          textAlign: { default: null },
          indent: { default: 0 },
          blockId: { default: null },
        };
      },
    });
    const editor = new Editor({
      extensions: [Document, ExtendedParagraph, Text],
      content: {
        type: "doc",
        content: [
          { type: "paragraph", attrs: { textAlign: null, indent: 0, blockId: "blk_1" }, content: [{ type: "text", text: "正文" }] },
          { type: "paragraph", attrs: { textAlign: null, indent: 0, blockId: "blk_2" }, content: [{ type: "text", text: "/" }] },
        ],
      },
    });

    const serverPatchDoc = {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { textAlign: null, indent: 0, blockId: "blk_1" }, content: [{ type: "text", text: "正文" }] },
        { type: "paragraph", attrs: { blockId: "blk_2" }, content: [{ type: "text", text: "/" }] },
      ],
    };
    const serverDifferentBlockId = {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { blockId: "blk_serverempty" } },
      ],
    };

    expect(JSON.stringify(editor.getJSON())).not.toBe(JSON.stringify(serverPatchDoc));
    expect(isEquivalentTiptapDocument(editor, serverPatchDoc)).toBe(true);
    expect(isEquivalentTiptapDocument(editor, serverDifferentBlockId)).toBe(false);
    editor.destroy();
  });

  it("renders a non-button drag grip inside DragHandle and resets handle state on dragend", async () => {
    const editor = new Editor({
      extensions: [Document, Paragraph, Text],
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "块一" }] },
          { type: "paragraph", content: [{ type: "text", text: "块二" }] },
        ],
      },
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    host.appendChild(editor.view.dom);
    const controlsHost = document.createElement("div");
    host.appendChild(controlsHost);
    const root = createRoot(controlsHost);

    await act(async () => {
      root.render(<RichTextBlockControls editor={editor} editable={true} isMobile={false} />);
    });

    const handle = host.querySelector<HTMLElement>(".tiptap-drag-handle");
    const plus = host.querySelector<HTMLElement>('[data-testid="rich-text-line-plus"]');
    const grip = host.querySelector<HTMLElement>('[data-testid="rich-text-block-grip"]');
    expect(handle).not.toBeNull();
    expect(plus).not.toBeNull();
    expect(grip).not.toBeNull();
    // 使用 div[role=button] 而非 button，避免浏览器表单控件吞掉外层 draggable=true 的拖拽启动。
    expect(grip?.tagName).toBe("DIV");
    expect(grip?.getAttribute("role")).toBe("button");
    expect(grip?.getAttribute("tabindex")).toBe("0");

    // 按住 + 按钮时显式阻止 dragstart，避免轻微抖动误触块拖拽
    const plusDrag = new Event("dragstart", { bubbles: true, cancelable: true });
    plus?.dispatchEvent(plusDrag);
    expect(plusDrag.defaultPrevented).toBe(true);

    // 拖拽结束后应通过 hideDragHandle 元数据重置句柄内部状态
    const seenHideMeta: unknown[] = [];
    editor.on("transaction", ({ transaction }) => {
      const meta = transaction.getMeta("hideDragHandle");
      if (meta !== undefined) seenHideMeta.push(meta);
    });
    handle?.dispatchEvent(new Event("dragend", { bubbles: true }));
    expect(seenHideMeta).toContain(true);

    await act(async () => root.unmount());
    editor.destroy();
    host.remove();
  });
});
