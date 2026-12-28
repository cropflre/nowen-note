// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init() {} }, useTranslation: () => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue || key,
  i18n: { language: "zh-CN", on() {}, off() {} },
}) }));
vi.mock("@/lib/api", () => ({ api: { aiPrompts: { list: async () => ({ items: [] }) } }, resolveAttachmentUrl: (url: string) => url, getServerUrl: () => "", getCurrentWorkspace: () => null }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { markdownDefaultViewMode: "source" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
vi.mock("@/components/NoteLinkExtension", () => ({ NoteLinkMenu: () => null }));
vi.mock("@/lib/markdownAnalysisClient", () => ({
  createMarkdownAnalysisController: () => ({ analyze: () => 1, destroy() {} }),
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
import { useDesktopMenuBridge } from "@/hooks/useDesktopMenuBridge";
import TiptapEditor from "../TiptapEditor";
import MarkdownEditor from "../MarkdownEditorImpl";
import LargeMarkdownSafeEditor from "../LargeMarkdownSafeEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const content = "查找正文";
const note: Note = {
  id: "fold-note", userId: "owner", notebookId: "book", workspaceId: null,
  title: "Guide", content, contentText: content, contentFormat: "markdown",
  isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
  trashedAt: null, version: 1, sortOrder: 0, createdAt: "", updatedAt: "",
};

const globalSearch = vi.fn();
const menu = new Map<string, () => void>();
let root: Root;

function Workspace() {
  useDesktopMenuBridge({ onOpenSearch: globalSearch });
  return <>
    <button id="outside">笔记列表</button>
    <TiptapEditor note={{ ...note, id: "rich", contentFormat: "tiptap-json", content: '{"type":"doc","content":[{"type":"paragraph"}]}' }} onUpdate={vi.fn()} isGuest />
    <MarkdownEditor note={note} onUpdate={vi.fn()} isGuest />
    <LargeMarkdownSafeEditor note={{ ...note, id: "large" }} onUpdate={vi.fn()} isGuest />
  </>;
}

beforeEach(async () => {
  globalSearch.mockClear();
  vi.stubGlobal("nowenDesktop", {
    isDesktop: true,
    on(channel: string, callback: () => void) {
      menu.set(channel, callback);
      return () => menu.delete(channel);
    },
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<Workspace />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function find(source: "menu" | "keyboard") {
  await act(async () => {
    if (source === "menu") menu.get("menu:search")!();
    else document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {
      key: "f", ctrlKey: true, bubbles: true, cancelable: true,
    }));
  });
  await act(async () => { await new Promise(requestAnimationFrame); });
}

describe.each(["menu", "keyboard"] as const)("Ctrl+F (%s)", (source) => {
  it.each([0, 1])("只打开焦点所在的 Markdown 查找框（编辑器 %i）", async (index) => {
    const editor = document.querySelectorAll<HTMLElement>(".cm-editor")[index];
    await act(async () => EditorView.findFromDOM(editor)!.focus());
    await find(source);
    expect(globalSearch).not.toHaveBeenCalled();
    const input = editor.querySelector("input[main-field]");
    expect(input).not.toBeNull();
    // 大文档用 CodeMirror 原生面板，挂载时仅调用 select()，jsdom 不会随之聚焦。
    if (index === 0) expect(document.activeElement).toBe(input);
    expect(document.querySelectorAll("input[main-field]")).toHaveLength(1);
  });

  it("富文本内查找，焦点移到列表后即使面板仍开着也改用全局搜索", async () => {
    const rich = document.querySelector<HTMLElement>(".ProseMirror")!;
    rich.tabIndex = -1;
    await act(async () => rich.focus());
    await find(source);
    expect(globalSearch).not.toHaveBeenCalled();
    expect(document.activeElement).toBeInstanceOf(HTMLInputElement);
    expect(document.querySelector("[data-inline-comment-rich-text-root]")?.contains(document.activeElement)).toBe(true);
    const input = document.activeElement as HTMLInputElement;
    input.value = "周报";
    await act(async () => rich.focus());
    await find(source);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 2]);
    document.getElementById("outside")!.focus();
    await find(source);
    expect(globalSearch).toHaveBeenCalledTimes(1);
  });
});

it("列表获得焦点时富文本编辑器不拦截查找，Dock 也始终打开全局搜索", async () => {
  document.getElementById("outside")!.focus();
  await find("keyboard");
  expect(globalSearch).toHaveBeenCalledTimes(1);
  expect(document.activeElement?.id).toBe("outside");
  await act(async () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!.focus());
  await act(async () => menu.get("dock:search")!());
  expect(globalSearch).toHaveBeenCalledTimes(2);
});

it("在模态弹窗中不唤起背景笔记查找或叠加全局搜索", async () => {
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const input = dialog.appendChild(document.createElement("input"));
  input.focus();
  await find("keyboard");
  await find("menu");
  expect(globalSearch).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
});
