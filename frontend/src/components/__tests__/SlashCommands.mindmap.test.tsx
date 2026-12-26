// @vitest-environment jsdom

import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSlashEventHandlers, createSlashExtension, getDefaultSlashCommands, SlashCommandsMenu } from "@/components/SlashCommands";
import en from "@/i18n/locales/en.json";
import zhCN from "@/i18n/locales/zh-CN.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("grouped slash menu command selection", () => {
  let editor: Editor, root: Root, host: HTMLDivElement;
  const opened = vi.fn();
  const scrollIntoView = Element.prototype.scrollIntoView;

  beforeEach(async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const handlers = createSlashEventHandlers();
    editor = new Editor({ extensions: [StarterKit, createSlashExtension(handlers.onActivate, handlers.onDeactivate, handlers.onQueryChange)], content: "<p></p>" });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const items = getDefaultSlashCommands(key => key === "slash.catInsert" ? "插入" : key.startsWith("editorExtra.") ? (zhCN.editorExtra as Record<string,string>)[key.slice(12)] || key : key, undefined, undefined, undefined, vi.fn());
    await act(async () => root.render(<SlashCommandsMenu editor={editor} items={items} />));
    opened.mockClear();
    window.addEventListener("nowen:open-mindmap-insert", opened);
    await act(async () => editor.commands.insertContent("/"));
  });

  afterEach(async () => {
    window.removeEventListener("nowen:open-mindmap-insert", opened);
    await act(async () => { root.unmount(); editor.destroy(); });
    host.remove();
    Element.prototype.scrollIntoView = scrollIntoView;
    vi.restoreAllMocks();
  });

  const key = async (value: string) => act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })));
  const mindmap = () => Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("选择已有脑图"))!;

  it("opens the highlighted mind map after ArrowDown and Enter instead of inserting the timestamp", async () => {
    expect(host.querySelectorAll("button")[1]).toBe(mindmap());
    await key("ArrowDown");
    await key("Enter");
    expect(opened).toHaveBeenCalledTimes(1);
    expect(editor.getText()).toBe("");
  });

  it("executes the hovered mind map through Enter", async () => {
    await act(async () => mindmap().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    await key("Enter");
    expect(opened).toHaveBeenCalledTimes(1);
    expect(editor.getText()).toBe("");
  });

  it("keeps mouse clicks and filtered keyboard selection on the same mind map command", async () => {
    await act(async () => mindmap().click());
    expect(opened).toHaveBeenCalledTimes(1);
    await act(async () => {
      editor.commands.insertContent("/");
      editor.commands.insertContent("思维导图");
    });
    await key("Enter");
    expect(opened).toHaveBeenCalledTimes(2);
    expect(editor.getText()).toBe("");
  });
});

describe("回车紧跟着输入", () => {
  const scrollIntoView = Element.prototype.scrollIntoView;
  let editor: Editor, root: Root, host: HTMLDivElement;

  beforeEach(async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const handlers = createSlashEventHandlers();
    editor = new Editor({ extensions: [StarterKit, createSlashExtension(handlers.onActivate, handlers.onDeactivate, handlers.onQueryChange)], content: "<p></p>" });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<SlashCommandsMenu editor={editor} items={getDefaultSlashCommands((key) => key)} />));
    await act(async () => editor.commands.insertContent("/"));
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); editor.destroy(); });
    host.remove();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  /** 打字和回车之间不给菜单刷新的机会。 */
  const typeThenEnter = async (text: string) => {
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { editor.commands.insertContent(text); document.dispatchEvent(enter); });
    return enter;
  };

  it("执行刚输入的命令，不执行菜单刷新前排在第一的那一项", async () => {
    const enter = await typeThenEnter("h2");
    expect(enter.defaultPrevented).toBe(true);
    expect(editor.getHTML()).toMatch(/^<h2><\/h2>/);
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("往下选过再改输入，也从新结果的第一项开始", async () => {
    for (let index = 0; index < 3; index += 1) {
      await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })));
    }
    await typeThenEnter("h3");
    expect(editor.getHTML()).toMatch(/^<h3><\/h3>/);
  });

  it("没有匹配的命令时不拦回车，照常换行", async () => {
    expect((await typeThenEnter("etc")).defaultPrevented).toBe(false);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { document.dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(false);
    expect(editor.getText()).toBe("/etc");
  });
});

describe("mind map foolproof insertion command", () => {
  it("exposes a searchable /思维导图 command and opens the picker without requiring an ID", () => {
    const commands = getDefaultSlashCommands((key) => key.startsWith("editorExtra.") ? (zhCN.editorExtra as Record<string,string>)[key.slice(12)] || key : key);
    const item = commands.find((command) => command.id === "mindmap");

    expect(item).toBeTruthy();
    expect(item?.label).toBe("思维导图");
    expect(item?.keywords).toEqual(expect.arrayContaining(["脑图", "思维导图", "mindmap"]));

    const handler = vi.fn();
    window.addEventListener("nowen:open-mindmap-insert", handler, { once: true });

    item?.action({} as unknown as Editor);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("keeps the Mermaid code template under a distinct command", () => {
    const commands = getDefaultSlashCommands((key) => key === "slash.mermaidMindMap" ? "Mermaid 脑图（代码块）" : key);
    const item = commands.find((command) => command.id === "mermaidMindMap");
    const editor = new Editor({ extensions: [StarterKit], content: "<p>正文</p>" });
    try {
      expect(item?.label).toBe("Mermaid 脑图（代码块）");
      item?.action(editor);
      const document = editor.getJSON() as { content?: Array<{ type?: string; attrs?: { language?: string }; content?: Array<{ text?: string }> }> };
      expect(document.content?.some((node) =>
        node.type === "codeBlock" && node.attrs?.language === "mermaid" && node.content?.[0]?.text?.startsWith("mindmap"),
      )).toBe(true);
    } finally {
      editor.destroy();
    }
  });
});

it.each([["zh-CN", zhCN, "甘特图"], ["en", en, "Gantt chart"]])("inserts a Mermaid Gantt chart that renders as is (%s)", async (_language, locale, label) => {
  const t = (key: string) => String(key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown>)[part], locale));
  const commands = getDefaultSlashCommands(t);
  const index = commands.findIndex((command) => command.id === "mermaidGantt");
  // 和其他 Mermaid 项排在一起，搜索“甘特图”能找到。
  expect(commands[index - 1].id).toBe("mermaidMindMap");
  expect(commands[index].label).toContain(label);
  expect(commands[index].keywords).toEqual(expect.arrayContaining(["甘特图", "gantt"]));
  const editor = new Editor({ extensions: [StarterKit], content: "<p>正文</p>" });
  try {
    commands[index].action(editor);
    const block = editor.getJSON().content?.find((node) => node.type === "codeBlock");
    expect(block?.attrs?.language).toBe("mermaid");
    const text = String((block?.content?.[0] as { text?: string }).text);
    const { default: mermaid } = await import("mermaid");
    await expect(mermaid.parse(text)).resolves.toMatchObject({ diagramType: "gantt" });
    expect(editor.getText()).toContain("正文");
  } finally {
    editor.destroy();
  }
});

it("offers the AI slash command only when an assistant is available", () => {
  const t = (key: string) => key;
  const openAssistant = vi.fn();
  expect(getDefaultSlashCommands(t).some(({ id }) => id === "ai")).toBe(false);
  const ai = getDefaultSlashCommands(t, undefined, openAssistant).find(({ id }) => id === "ai");
  expect(ai?.label).toBe("slash.ai");
  ai?.action({} as Editor);
  expect(openAssistant).toHaveBeenCalledOnce();
});
