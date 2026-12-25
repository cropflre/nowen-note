// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { Note } from "@/types";
import type { NoteEditorHandle, NoteEditorProps, NoteEditorUpdatePayload } from "@/components/editors/types";

vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) }, attachments: { upload: vi.fn() } },
  getServerUrl: () => "",
  getBaseUrl: () => "/api",
  getCurrentWorkspace: () => null,
  resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { markdownDefaultViewMode: "source" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
vi.mock("@/lib/markdownAnalysisClient", () => ({
  createMarkdownAnalysisController: () => ({ analyze: () => 1, destroy() {} }),
}));
vi.mock("../ResizableImageView", () => ({
  createResizableImageNodeView: () => () => ({ dom: document.createElement("span") }),
}));

import LargeMarkdownSafeEditor from "../LargeMarkdownSafeEditor";
import MarkdownEditorImpl from "../MarkdownEditorImpl";
import PlainTextEditor from "../PlainTextEditor";
import TiptapEditor from "../TiptapEditor";
import WordDocumentEditor from "../WordDocumentEditor";

type EditorComponent = React.ComponentType<NoteEditorProps & React.RefAttributes<NoteEditorHandle>>;
const richBody = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "第一段" }] }] });

const EDITORS: Array<[string, EditorComponent, Partial<Note>]> = [
  ["富文本", TiptapEditor as EditorComponent, { content: richBody, contentFormat: "tiptap-json" }],
  ["Markdown", MarkdownEditorImpl as EditorComponent, { content: "第一段", contentFormat: "markdown" }],
  ["大文档 Markdown", LargeMarkdownSafeEditor as EditorComponent, { content: "第一段", contentFormat: "markdown" }],
  ["纯文本", PlainTextEditor as EditorComponent, { content: "第一段", contentFormat: "plaintext" }],
  ["Word", WordDocumentEditor as EditorComponent, { content: richBody, contentFormat: "tiptap-json", noteType: "word" }],
];

describe.each(EDITORS)("%s编辑器拆下来之前", (_name, Component, body) => {
  let container: HTMLDivElement;
  let root: Root;
  let handle: NoteEditorHandle | null;
  let emitted: NoteEditorUpdatePayload[];
  let titleGone: boolean;

  const note = {
    id: "n1", userId: "u1", notebookId: "b1", workspaceId: null, title: "标题", contentText: "第一段", version: 1,
    tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0, trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "", ...body,
  } as unknown as Note;
  type TitleBox = HTMLInputElement | HTMLTextAreaElement;
  const titleBox = () => [...container.querySelectorAll<TitleBox>("input, textarea")].find((box) => box.value === "标题");

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    await i18n.changeLanguage("zh-CN");
    emitted = [];
    titleGone = false;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await show();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const show = (editable = true) => act(async () => root.render(
    <Component
      ref={(next) => { handle = next; }}
      note={note}
      editable={editable}
      onUpdate={(data) => {
        emitted.push(data);
        titleGone ||= !titleBox();
      }}
    />,
  ));
  const leave = () => act(async () => root.render(null));

  it("DCC-002: 交出刚写的字，只交一次", async () => {
    await act(async () => { handle!.insertMarkdownAtCursor!("最后几个字"); });
    expect(emitted).toEqual([]);
    await leave();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ _noteId: "n1", title: "标题" });
    expect(emitted[0].content).toContain("最后几个字");
    expect(emitted[0].contentText).toContain("第一段");
    expect(titleGone).toBe(false);
  });

  it("DCC-002: 打开别的笔记时先变成只读，刚写的字照样交出来", async () => {
    await act(async () => { handle!.insertMarkdownAtCursor!("最后几个字"); });
    await show(false);
    await leave();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].content).toContain("最后几个字");
  });

  it("没有改过就不保存", async () => {
    await leave();
    expect(emitted).toEqual([]);
  });

  it("已经由别处接手的内容不再交出", async () => {
    await act(async () => { handle!.insertMarkdownAtCursor!("最后几个字"); });
    act(() => handle!.discardPending!());
    await leave();
    expect(emitted).toEqual([]);
  });

  it("DCC-002: 刚改的标题也交出来", async () => {
    const box = titleBox()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, "新标题");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await leave();
    expect(emitted.at(-1)).toMatchObject({ _noteId: "n1", title: "新标题" });
  });
});
