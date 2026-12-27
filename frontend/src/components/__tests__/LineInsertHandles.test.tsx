// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { foldGutter } from "@codemirror/language";
import { createSlashExtension, getSlashPluginState } from "@/components/extensions/SlashCommandExtension";
import RichTextBlockControls, { triggerQuickInsertAtBlock } from "@/components/RichTextBlockControls";
import MarkdownLineInsertHandle, {
  computeMarkdownLineHandlePosition,
  MARKDOWN_LINE_HANDLE_FOLD_GAP,
  MARKDOWN_LINE_HANDLE_SIZE,
  triggerMarkdownLineInsert,
} from "@/components/MarkdownLineInsertHandle";
import { isEquivalentTiptapDocument } from "@/lib/editorSyncGuards";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// CodeMirror measures text on the next animation frame. jsdom has no range layout.
beforeAll(() => {
  if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect();
});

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

  it("positions Markdown + handle to the left of cm-foldGutter without overlapping the fold toggle", async () => {
    const container = document.createElement("div");
    const editorHost = document.createElement("div");
    const handleHost = document.createElement("div");
    container.appendChild(editorHost);
    container.appendChild(handleHost);
    document.body.appendChild(container);

    const view = new EditorView({
      state: EditorState.create({
        doc: "# 一级标题\n\n## 二级标题\n正文内容",
        extensions: [
          lineNumbers({ formatNumber: () => "" }),
          foldGutter(),
        ],
      }),
      parent: editorHost,
    });

    // 模拟桌面端真实布局：container.left=100, padding-left=32, lineNumbers=20, foldGutter=[152,176], line.from=188
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 40, 800, 600));
    vi.spyOn(view.contentDOM, "getBoundingClientRect").mockReturnValue(new DOMRect(176, 40, 700, 300));
    const foldGutterEl = view.dom.querySelector<HTMLElement>(".cm-foldGutter")!;
    expect(foldGutterEl).not.toBeNull();
    vi.spyOn(foldGutterEl, "getBoundingClientRect").mockReturnValue(new DOMRect(152, 40, 24, 300));

    vi.spyOn(view, "posAtCoords").mockReturnValue(0);
    vi.spyOn(view, "coordsAtPos").mockReturnValue({
      top: 60,
      bottom: 88,
      left: 188,
      right: 196,
    });

    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    const viewRef = { current: view };
    const containerRef = { current: container };
    const root = createRoot(handleHost);
    await act(async () => {
      root.render(
        <MarkdownLineInsertHandle
          viewRef={viewRef}
          containerRef={containerRef}
          enabled={true}
        />,
      );
    });

    await act(async () => {
      container.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 200, clientY: 74 }));
    });

    const plusBtn = handleHost.querySelector<HTMLButtonElement>('[data-testid="markdown-line-plus"]');
    expect(plusBtn).not.toBeNull();
    const match = plusBtn!.style.transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)/);
    expect(match).not.toBeNull();
    const handleX = Number(match![1]);
    const handleRight = handleX + 22;
    const foldLeftRelative = 152 - 100; // 52px

    // + 按钮右缘必须严格落在折叠槽左缘之外并留有间隙，绝不遮挡折叠按钮
    expect(handleRight).toBeLessThanOrEqual(foldLeftRelative - MARKDOWN_LINE_HANDLE_FOLD_GAP);
    expect(handleX).toBeGreaterThanOrEqual(2);

    // 点击 + 按钮后应重置 pointerOnHandle 标志，后续移动鼠标仍可再次唤出
    await act(async () => {
      plusBtn!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      plusBtn!.click();
    });
    expect(handleHost.querySelector('[data-testid="markdown-line-plus"]')).toBeNull();

    await act(async () => {
      container.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 200, clientY: 74 }));
    });
    expect(handleHost.querySelector('[data-testid="markdown-line-plus"]')).not.toBeNull();

    rafSpy.mockRestore();
    await act(async () => root.unmount());
    view.destroy();
    container.remove();
  });

  it("aligns Markdown + handle consistently across indented lines, scroll offsets, and gutterless fallback", () => {
    const containerRect = { top: 40, left: 100, height: 500 };
    const foldGutterRect = { left: 152, width: 24 };

    // 普通行与带左侧缩进（如引用/Callout）的行均对齐在折叠槽左侧同一列
    const headingPos = computeMarkdownLineHandlePosition({
      lineNumber: 1,
      lineCoords: { top: 60, bottom: 88, left: 188 },
      containerRect,
      foldGutterRect,
    });
    const quotePos = computeMarkdownLineHandlePosition({
      lineNumber: 3,
      lineCoords: { top: 120, bottom: 146, left: 204 },
      containerRect,
      foldGutterRect,
    });
    expect(headingPos).not.toBeNull();
    expect(quotePos).not.toBeNull();
    expect(headingPos!.x).toBe(152 - 100 - MARKDOWN_LINE_HANDLE_SIZE - MARKDOWN_LINE_HANDLE_FOLD_GAP);
    expect(quotePos!.x).toBe(headingPos!.x);
    expect(headingPos!.x + MARKDOWN_LINE_HANDLE_SIZE).toBeLessThanOrEqual(
      foldGutterRect.left - containerRect.left - MARKDOWN_LINE_HANDLE_FOLD_GAP,
    );

    // 分屏容器自身滚动时，定位应计入 scrollTop，同时越界行自动隐藏
    const scrolledPos = computeMarkdownLineHandlePosition({
      lineNumber: 10,
      lineCoords: { top: 100, bottom: 124, left: 188 },
      containerRect,
      containerScroll: { top: 240, left: 0 },
      foldGutterRect,
    });
    expect(scrolledPos).toEqual({
      lineNumber: 10,
      x: 26,
      y: 240 + (100 - 40 + (24 - MARKDOWN_LINE_HANDLE_SIZE) / 2),
    });
    expect(
      computeMarkdownLineHandlePosition({
        lineNumber: 1,
        lineCoords: { top: 0, bottom: 20, left: 188 },
        containerRect,
        containerScroll: { top: 240, left: 0 },
        foldGutterRect,
      }),
    ).toBeNull();

    // 无折叠槽时回退到行首文字左侧
    const fallbackPos = computeMarkdownLineHandlePosition({
      lineNumber: 1,
      lineCoords: { top: 60, bottom: 84, left: 160 },
      containerRect,
      foldGutterRect: null,
    });
    expect(fallbackPos?.x).toBe(160 - 100 - 30);
  });
});
