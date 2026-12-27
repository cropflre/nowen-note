// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { expect, it } from "vitest";
import { createKeyboardExtension } from "../keyboardExtension";

it("moves across skipped blocks before the next character is entered", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const editor = new Editor({
    element: host,
    extensions: [Document, Paragraph, Text, createKeyboardExtension({ current: () => {} })],
    content: "<p>首段</p><p>中段</p><p>末段</p>",
  });
  const key = (key: string, modifiers: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
    editor.view.dom.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    expect(key("ArrowDown", { metaKey: true })).toBe(false);
    host.classList.add("nowen-tiptap-viewport-opt");
    expect(key("ArrowDown", { metaKey: true, shiftKey: true })).toBe(false);
    expect(key("ArrowDown", { metaKey: true })).toBe(true);
    editor.commands.insertContent("〔");
    editor.commands.insertContent("标记〕");
    expect(editor.state.doc.lastChild?.textContent).toBe("末段〔标记〕");
    expect(key("ArrowUp", { metaKey: true })).toBe(true);
    expect(editor.state.selection.from).toBe(1);
    expect(key("End", { ctrlKey: true })).toBe(true);
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
    expect(key("Home", { ctrlKey: true })).toBe(true);
    expect(editor.state.selection.from).toBe(1);
  } finally {
    editor.destroy();
    host.remove();
  }
});
