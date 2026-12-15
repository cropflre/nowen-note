// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { markdownToTiptapJSON, tiptapJsonToMarkdown } from "@/lib/contentFormat";
import { tiptapExtensions } from "@/lib/importService";
import { noteContentToExportHtml } from "@/lib/exportServiceCore";
import { backspaceTabSpaces, handleFirstLineTab, insertTabSpaces, removeTabSpaces, TAB_SPACES } from "@/lib/richTextTabSpaces";
import { repairTiptapJson } from "@/lib/tiptapSchemaRepair";

const NBSP = "\u00a0";
const editors: Editor[] = [];
const paragraph = (text: string) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });
const doc = (...content: unknown[]) => ({ type: "doc", content });

afterEach(() => {
  while (editors.length > 0) editors.pop()?.destroy();
});

function createEditor(content: unknown, cursor: number, selectionEnd = cursor): Editor {
  const editor = new Editor({ element: document.createElement("div"), extensions: tiptapExtensions, content: content as JSONContent });
  editors.push(editor);
  editor.commands.setTextSelection({ from: cursor, to: selectionEnd });
  return editor;
}

const run = (editor: Editor, command: typeof insertTabSpaces) => command(editor.state, editor.view.dispatch);
const firstText = (json: JSONContent): string => json.content?.[0]?.content?.[0]?.text ?? "";

describe("Tab inserts four spaces in rich-text body (Issue #915)", () => {
  it("inserts four non-breaking spaces at the cursor in paragraphs and headings", () => {
    const editor = createEditor(doc(paragraph("Hello world")), 7);
    expect(run(editor, insertTabSpaces)).toBe(true);
    expect(editor.state.doc.textContent).toBe(`Hello ${TAB_SPACES}world`);
    expect(TAB_SPACES).toBe(NBSP.repeat(4));
    expect(editor.state.selection.from).toBe(11);

    const heading = createEditor(doc({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Title" }] }), 1);
    expect(run(heading, insertTabSpaces)).toBe(true);
    expect(heading.state.doc.textContent).toBe(`${TAB_SPACES}Title`);
  });

  it("leaves selections and code blocks to the existing indentation rules", () => {
    const selected = createEditor(doc(paragraph("Hello world")), 1, 6);
    expect(run(selected, insertTabSpaces)).toBe(false);
    expect(selected.state.doc.textContent).toBe("Hello world");

    const code = createEditor(doc({ type: "codeBlock", content: [{ type: "text", text: "const a = 1;" }] }), 1);
    expect(run(code, insertTabSpaces)).toBe(false);
    expect(run(code, removeTabSpaces)).toBe(false);
    expect(code.state.doc.textContent).toBe("const a = 1;");
  });

  it("Shift+Tab removes the spaces before the cursor, then leading spaces, otherwise reports nothing to do", () => {
    const afterTab = createEditor(doc(paragraph(`Hello ${NBSP.repeat(6)}world`)), 13);
    expect(run(afterTab, removeTabSpaces)).toBe(true);
    expect(afterTab.state.doc.textContent).toBe(`Hello ${NBSP.repeat(2)}world`);

    const leading = createEditor(doc(paragraph(`${TAB_SPACES}Indented paragraph`)), 15);
    expect(run(leading, removeTabSpaces)).toBe(true);
    expect(leading.state.doc.textContent).toBe("Indented paragraph");

    const plain = createEditor(doc(paragraph("word next")), 6);
    expect(run(plain, removeTabSpaces)).toBe(false);
    expect(plain.state.doc.textContent).toBe("word next");
  });

  it("counts inline images as one position when looking back from the cursor", () => {
    const content = doc({ type: "paragraph", content: [
      { type: "text", text: TAB_SPACES },
      { type: "image", attrs: { src: "/api/attachments/inline" } },
      { type: "text", text: "after" },
    ] });
    const editor = createEditor(content, 6);
    expect(run(editor, removeTabSpaces)).toBe(true);
    expect(editor.state.doc.firstChild?.firstChild?.type.name).toBe("image");
    expect(editor.state.doc.textContent).toBe("after");
  });

  it("keeps the indentation through schema repair, Markdown switching and export", () => {
    const content = doc(paragraph(`${TAB_SPACES}First paragraph`), paragraph(`${TAB_SPACES}Second${TAB_SPACES}paragraph`));
    const repaired = repairTiptapJson(repairTiptapJson(content)) as JSONContent;
    expect(firstText(repaired)).toBe(`${TAB_SPACES}First paragraph`);
    expect(repaired.content?.[1]?.content?.[0]?.text).toBe(`${TAB_SPACES}Second${TAB_SPACES}paragraph`);

    const markdown = tiptapJsonToMarkdown(content);
    expect(markdown.startsWith(TAB_SPACES)).toBe(true);
    const back = markdownToTiptapJSON(markdown) as JSONContent;
    expect(back.content?.map((node) => node.type)).toEqual(["paragraph", "paragraph"]);
    expect(firstText(back)).toBe(`${TAB_SPACES}First paragraph`);
    expect(back.content?.[1]?.content?.[0]?.text).toBe(`${TAB_SPACES}Second${TAB_SPACES}paragraph`);

    const html = noteContentToExportHtml(JSON.stringify(content), "", "tiptap-json");
    expect(html).toContain("&nbsp;&nbsp;&nbsp;&nbsp;First paragraph");
  });

  it("documents why plain spaces are not used: schema repair collapses them", () => {
    const repaired = repairTiptapJson(doc(paragraph("    Lead and    middle"))) as JSONContent;
    expect(firstText(repaired)).toBe("Lead and middle");
  });

  it("Backspace deletes a 4-space Tab as a single unit like Vim softtabstop (Issue #953)", () => {
    // 1) 光标紧跟一次 Tab 插入的 4 个不间断空格后，按一次 Backspace 整体删除
    const afterOneTab = createEditor(doc(paragraph(`${TAB_SPACES}Hello`)), 5);
    expect(run(afterOneTab, backspaceTabSpaces)).toBe(true);
    expect(afterOneTab.state.doc.textContent).toBe("Hello");
    expect(afterOneTab.state.selection.from).toBe(1);

    // 2) 行中两次 Tab 后按一次 Backspace 仅删除最近一组 4 格
    const afterTwoTabs = createEditor(doc(paragraph(`A${TAB_SPACES}${TAB_SPACES}B`)), 10);
    expect(run(afterTwoTabs, backspaceTabSpaces)).toBe(true);
    expect(afterTwoTabs.state.doc.textContent).toBe(`A${TAB_SPACES}B`);

    // 3) 段首 6 个空格按 4 格制表位对齐回退 2 格到 4 格，再按一次删光剩余 4 格
    const misaligned = createEditor(doc(paragraph(`${" ".repeat(6)}Text`)), 7);
    expect(run(misaligned, backspaceTabSpaces)).toBe(true);
    expect(misaligned.state.doc.textContent).toBe(`${" ".repeat(4)}Text`);
    expect(run(misaligned, backspaceTabSpaces)).toBe(true);
    expect(misaligned.state.doc.textContent).toBe("Text");

    // 4) 正文单词间的单个普通空格返回 false，走常规单字符删除
    const singleSpace = createEditor(doc(paragraph("Hello world")), 7);
    expect(run(singleSpace, backspaceTabSpaces)).toBe(false);
    expect(singleSpace.state.doc.textContent).toBe("Hello world");

    // 5) 代码块内不接管
    const code = createEditor(doc({ type: "codeBlock", content: [{ type: "text", text: "    code" }] }), 5);
    expect(run(code, backspaceTabSpaces)).toBe(false);
  });
});

describe("Chinese first-line Tab (#972)", () => {
  afterEach(() => document.documentElement.removeAttribute("data-note-tab-indent"));

  it("leaves the default binding alone and inherits explicit indentation on Enter without spaces", () => {
    const editor = createEditor(doc(paragraph("第一段")), 4);
    editor.view.dom.parentElement!.classList.add("note-theme-surface");
    expect(handleFirstLineTab(editor, 1)).toBe(false);
    document.documentElement.setAttribute("data-note-tab-indent", "");
    expect(handleFirstLineTab(editor, 1)).toBe(true);
    expect(editor.state.doc.firstChild?.attrs.firstLineIndent).toBe(2);
    expect(editor.state.doc.textContent).toBe("第一段");
    expect(editor.commands.splitBlock()).toBe(true);
    expect(editor.state.doc.child(1).attrs.firstLineIndent).toBe(2);
    expect(handleFirstLineTab(editor, -1)).toBe(true);
    expect(editor.state.doc.child(1).attrs.firstLineIndent).toBe(0);
    expect(editor.state.doc.firstChild?.attrs.firstLineIndent).toBe(2);
  });

  it("does not intercept selections, nested paragraphs, headings or non-note editors", () => {
    document.documentElement.setAttribute("data-note-tab-indent", "");
    expect(handleFirstLineTab(createEditor(doc(paragraph("内容")), 1), 1)).toBe(false);
    const nested = createEditor(doc({ type: "blockquote", content: [paragraph("引用")] }), 2);
    const selected = createEditor(doc(paragraph("正文")), 1, 3);
    const heading = createEditor(doc({ type: "heading", attrs: { level: 2 } }), 1);
    for (const editor of [nested, selected, heading]) {
      editor.view.dom.parentElement!.classList.add("note-theme-surface");
      expect(handleFirstLineTab(editor, 1)).toBe(false);
    }
  });
});
