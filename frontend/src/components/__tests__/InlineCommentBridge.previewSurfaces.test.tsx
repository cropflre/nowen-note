import zhCN from "@/i18n/locales/zh-CN.json";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note, ShareComment } from "@/types";
import {
  buildTextCommentAnchor,
  parseTextCommentAnchor,
  serializeTextCommentAnchor,
} from "@/lib/inlineCommentAnchor";
import { openInlineCommentPanel } from "@/lib/inlineCommentEvents";

const mocks = vi.hoisted(() => ({
  getNote: vi.fn(),
  getNoteComments: vi.fn(),
  addNoteComment: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  api: {
    getNote: mocks.getNote,
    getNoteComments: mocks.getNoteComments,
    addNoteComment: mocks.addNoteComment,
  },
}));
vi.mock("@/lib/mobileLocalMode", () => ({ isMobileLocalMode: () => false }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => { const raw = key.startsWith("editorExtra.") ? (zhCN.editorExtra as Record<string,string>)[key.slice(12)] : undefined; return raw?.replace(/{{(\w+)}}/g, (_, field: string) => String(opts?.[field] ?? "")) || opts?.defaultValue || key; }, i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" } }) }));

import InlineCommentBridge from "../InlineCommentBridge";

class FakeHighlight {
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

describe("InlineCommentBridge HTML & Markdown preview surfaces", () => {
  let root: Root;
  let host: HTMLDivElement;
  let mainHighlights: Map<string, FakeHighlight>;

  async function flushFrames() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25);
    });
  }

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    mainHighlights = new Map();
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { highlights: mainHighlights });
    Element.prototype.scrollIntoView = vi.fn();
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("creates, highlights, and locates inline comments on read-only HTML snippet preview without mutating HTML", async () => {
    const htmlNote = {
      id: "html-snippet-1",
      title: "HTML 报告",
      content: "<article><p>前文内容，关键数据 42% 需要复核，后文说明。</p></article>",
      contentText: "前文内容，关键数据 42% 需要复核，后文说明。",
      contentFormat: "html",
      permission: "write",
    } as Note;
    mocks.getNote.mockResolvedValue(htmlNote);
    mocks.getNoteComments.mockResolvedValue([]);
    mocks.addNoteComment.mockImplementation(async (noteId: string, body: { content: string; anchorData?: string }) => ({
      id: "c-html-1",
      noteId,
      userId: "u1",
      content: body.content,
      anchorData: body.anchorData || null,
      isResolved: 0,
      createdAt: "2026-12-07T00:00:00.000Z",
    } as ShareComment));

    const surface = document.createElement("div");
    surface.setAttribute("data-inline-comment-surface", "html");
    surface.setAttribute("data-inline-comment-note-id", htmlNote.id);
    surface.innerHTML = htmlNote.content;
    document.body.appendChild(surface);

    await act(async () => {
      root.render(<InlineCommentBridge />);
    });
    const { api } = await import("@/lib/api");
    await act(async () => {
      await api.getNote(htmlNote.id);
    });
    await flushFrames();

    const textNode = surface.querySelector("p")!.firstChild as Text;
    const range = document.createRange();
    const start = textNode.data.indexOf("关键数据 42%");
    range.setStart(textNode, start);
    range.setEnd(textNode, start + "关键数据 42%".length);
    range.getBoundingClientRect = () => ({ left: 100, right: 200, top: 120, bottom: 140, width: 100, height: 20, x: 100, y: 120, toJSON: () => ({}) } as DOMRect);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    document.dispatchEvent(new Event("selectionchange"));
    await flushFrames();

    const addButton = document.querySelector<HTMLButtonElement>('button[aria-label="添加批注"]');
    expect(addButton).not.toBeNull();
    await act(async () => { addButton!.click(); });
    await flushFrames();

    const textarea = document.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "请核对口径");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendButton = document.querySelector<HTMLButtonElement>('button[title*="发送"]')!;
    await act(async () => { sendButton.click(); });
    await flushFrames();

    expect(mocks.addNoteComment).toHaveBeenCalledTimes(1);
    const anchor = parseTextCommentAnchor(mocks.addNoteComment.mock.calls[0][1].anchorData);
    expect(anchor).toMatchObject({ editor: "html", quote: "关键数据 42%" });
    expect(surface.innerHTML).toBe(htmlNote.content);
    expect(mainHighlights.get("nowen-comment-active")?.ranges).toHaveLength(1);
  });

  it("hides the add-comment button while table cells are selected, but keeps it for text inside a cell", async () => {
    const note = {
      id: "table-cells-1", title: "表格", content: "<table><tbody><tr><td>甲方单位</td><td>乙方单位</td></tr></tbody></table>",
      contentText: "甲方单位乙方单位", contentFormat: "html", permission: "write",
    } as Note;
    mocks.getNote.mockResolvedValue(note);
    mocks.getNoteComments.mockResolvedValue([]);
    const surface = document.createElement("div");
    surface.setAttribute("data-inline-comment-surface", "html");
    surface.setAttribute("data-inline-comment-note-id", note.id);
    surface.innerHTML = note.content;
    document.body.appendChild(surface);
    await act(async () => { root.render(<InlineCommentBridge />); });
    const { api } = await import("@/lib/api");
    await act(async () => { await api.getNote(note.id); });
    await flushFrames();

    const cell = surface.querySelector("td")!;
    const range = document.createRange();
    range.selectNodeContents(cell.firstChild!);
    range.getBoundingClientRect = () => new DOMRect(100, 120, 100, 20);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const addButton = () => document.querySelector('button[aria-label="添加批注"]');

    cell.classList.add("selectedCell");
    document.dispatchEvent(new Event("selectionchange"));
    await flushFrames();
    expect(addButton()).toBeNull();

    cell.classList.remove("selectedCell");
    document.dispatchEvent(new Event("selectionchange"));
    await flushFrames();
    expect(addButton()).not.toBeNull();
  });

  it("supports selection, coordinate offset, style injection, and highlight rendering inside same-origin HTML iframe", async () => {
    const htmlNote = {
      id: "html-full-1",
      title: "完整网页",
      content: "<!doctype html><html><body><main><p>网页正文中的重点结论在这里。</p></main></body></html>",
      contentText: "网页正文中的重点结论在这里。",
      contentFormat: "html",
      permission: "write",
    } as Note;
    const existingAnchor = buildTextCommentAnchor({
      editor: "html",
      documentText: "网页正文中的重点结论在这里。",
      start: 6,
      end: 10,
    })!;
    mocks.getNote.mockResolvedValue(htmlNote);
    mocks.getNoteComments.mockResolvedValue([
      {
        id: "c-iframe-1",
        noteId: htmlNote.id,
        userId: "u1",
        content: "iframe 批注",
        anchorData: serializeTextCommentAnchor(existingAnchor),
        isResolved: 0,
        createdAt: "2026-12-07T00:00:00.000Z",
      } as ShareComment,
    ]);

    const iframe = document.createElement("iframe");
    iframe.setAttribute("data-inline-comment-iframe", "html");
    iframe.setAttribute("data-inline-comment-note-id", htmlNote.id);
    iframe.getBoundingClientRect = () => ({ left: 240, right: 900, top: 80, bottom: 700, width: 660, height: 620, x: 240, y: 80, toJSON: () => ({}) } as DOMRect);
    document.body.appendChild(iframe);

    const iframeDoc = iframe.contentDocument!;
    iframeDoc.open();
    iframeDoc.write(htmlNote.content);
    iframeDoc.close();
    const iframeHighlights = new Map<string, FakeHighlight>();
    const iframeWin = iframe.contentWindow as unknown as Window & { CSS?: unknown; Highlight?: unknown };
    iframeWin.CSS = { highlights: iframeHighlights };
    iframeWin.Highlight = FakeHighlight;

    await act(async () => {
      root.render(<InlineCommentBridge />);
    });
    const { api } = await import("@/lib/api");
    await act(async () => {
      await api.getNote(htmlNote.id);
      window.dispatchEvent(new Event("nowen:inline-comment-surface-ready"));
    });
    await flushFrames();

    expect(iframeDoc.querySelector("style[data-nowen-inline-comment-style]")).not.toBeNull();
    expect(iframeHighlights.get("nowen-comment-anchor")?.ranges).toHaveLength(1);

    const pText = iframeDoc.querySelector("p")!.firstChild as Text;
    const range = iframeDoc.createRange();
    range.setStart(pText, 0);
    range.setEnd(pText, 4);
    range.getBoundingClientRect = () => ({ left: 20, right: 80, top: 50, bottom: 70, width: 60, height: 20, x: 20, y: 50, toJSON: () => ({}) } as DOMRect);
    const iframeSelection = iframeWin.getSelection()!;
    iframeSelection.removeAllRanges();
    iframeSelection.addRange(range);
    iframeDoc.dispatchEvent(new Event("selectionchange"));
    await flushFrames();

    const addButton = document.querySelector<HTMLButtonElement>('button[aria-label="添加批注"]');
    expect(addButton).not.toBeNull();
    // 240 (iframe.left) + 80 (range.right) + 8 = 328
    expect(addButton!.style.left).toBe("328px");
    // 80 (iframe.top) + 50 (range.top) - 42 = 88
    expect(addButton!.style.top).toBe("88px");
  });

  it("highlights and locates source-created markdown comments in markdown preview mode while ignoring hidden CodeMirror", async () => {
    const mdNote = {
      id: "md-1",
      title: "MD 笔记",
      content: "# 标题\n\n这是 Markdown 预览中的关键段落。",
      contentText: "标题 这是 Markdown 预览中的关键段落。",
      contentFormat: "markdown",
      permission: "write",
    } as Note;
    const sourceAnchor = buildTextCommentAnchor({
      editor: "markdown",
      documentText: mdNote.content,
      start: mdNote.content.indexOf("关键段落"),
      end: mdNote.content.indexOf("关键段落") + "关键段落".length,
    })!;
    mocks.getNote.mockResolvedValue(mdNote);
    mocks.getNoteComments.mockResolvedValue([
      {
        id: "c-md-1",
        noteId: mdNote.id,
        userId: "u1",
        content: "跨视图批注",
        anchorData: serializeTextCommentAnchor(sourceAnchor),
        isResolved: 0,
        createdAt: "2026-12-07T00:00:00.000Z",
      } as ShareComment,
    ]);

    const hiddenEditorHost = document.createElement("div");
    hiddenEditorHost.className = "hidden";
    hiddenEditorHost.innerHTML = '<div class="cm-content">hidden</div>';
    document.body.appendChild(hiddenEditorHost);

    const preview = document.createElement("div");
    preview.setAttribute("data-inline-comment-surface", "markdown-preview");
    preview.setAttribute("data-inline-comment-note-id", mdNote.id);
    preview.innerHTML = "<h1>标题</h1><p>这是 Markdown 预览中的关键段落。</p>";
    document.body.appendChild(preview);

    await act(async () => {
      root.render(<InlineCommentBridge />);
    });
    await act(async () => {
      openInlineCommentPanel({ noteId: mdNote.id });
    });
    await flushFrames();

    expect(mainHighlights.get("nowen-comment-anchor")?.ranges).toHaveLength(1);

    const quoteButton = Array.from(document.querySelectorAll<HTMLButtonElement>("article button"))
      .find((btn) => btn.textContent?.includes("关键段落"))!;
    await act(async () => { quoteButton.click(); });
    await flushFrames();

    expect(window.getSelection()?.toString()).toBe("关键段落");
    expect(mainHighlights.get("nowen-comment-active")?.ranges).toHaveLength(1);
  });
});
