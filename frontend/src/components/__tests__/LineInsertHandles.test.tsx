// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createSlashExtension, getSlashPluginState } from "@/components/extensions/SlashCommandExtension";
import { triggerQuickInsertAtBlock } from "@/components/RichTextBlockControls";
import { triggerMarkdownLineInsert } from "@/components/MarkdownLineInsertHandle";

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
});
