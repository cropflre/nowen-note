// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { subscribeOpenInternalNoteLink } from "@/lib/blockNavigation";
import { NoteLinkPreviewAnchor, type ResolvedNoteLink } from "../NoteLinkPreview";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_NOTE_ID = "8364a4c8-e0f3-43ed-a504-7158cee754ad";
const SAMPLE_HREF = `note:${SAMPLE_NOTE_ID}`;

function createResolvedNote(): ResolvedNoteLink {
  return {
    note: {
      id: SAMPLE_NOTE_ID,
      title: "目标笔记标题",
      notebookId: "nb-1",
      notebookName: "知识库",
      version: 1,
      updatedAt: "2026-12-08T00:00:00.000Z",
      excerpt: "这是一段用于悬浮预览卡片展示的摘要内容。",
      contentFormat: "markdown",
    },
    block: null,
  };
}

describe("NoteLinkPreviewAnchor", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("renders inline inside <p> without block nesting warnings and resolves note link only once", async () => {
    const resolveSpy = vi.spyOn(api, "resolveNoteLink").mockResolvedValue(createResolvedNote());
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await act(async () => {
      root.render(
        <p>
          查看 <NoteLinkPreviewAnchor href={SAMPLE_HREF} titleMode="alias">自定义别名</NoteLinkPreviewAnchor>
        </p>,
      );
      await Promise.resolve();
    });

    const paragraph = host.querySelector("p");
    expect(paragraph).not.toBeNull();
    expect(paragraph?.querySelector("div")).toBeNull();
    expect(paragraph?.querySelector("p")).toBeNull();
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();

    const anchor = paragraph?.querySelector<HTMLAnchorElement>(`a[href="${SAMPLE_HREF}"]`);
    expect(anchor).not.toBeNull();
    expect(anchor?.textContent).toBe("自定义别名");

    await act(async () => {
      anchor?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });

    // Hover card renders via portal on document.body (outside <p>) and reuses resolved state
    expect(paragraph?.querySelector("div")).toBeNull();
    expect(document.body.textContent).toContain("目标笔记标题");
    expect(document.body.textContent).toContain("这是一段用于悬浮预览卡片展示的摘要内容。");
    expect(resolveSpy).toHaveBeenCalledTimes(1);
  });

  it("opens internal note link in-app and closes hover portal on click", async () => {
    vi.spyOn(api, "resolveNoteLink").mockResolvedValue(createResolvedNote());
    const opened: Array<{ noteId: string; blockId: string | null; href: string }> = [];
    const unsubscribe = subscribeOpenInternalNoteLink((detail) => opened.push(detail));

    try {
      await act(async () => {
        root.render(
          <p>
            <NoteLinkPreviewAnchor href={SAMPLE_HREF} titleMode="auto">关联笔记</NoteLinkPreviewAnchor>
          </p>,
        );
        await Promise.resolve();
      });

      const anchor = host.querySelector<HTMLAnchorElement>(`a[href="${SAMPLE_HREF}"]`);
      expect(anchor?.textContent).toBe("目标笔记标题");

      await act(async () => {
        anchor?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      expect(document.body.textContent).toContain("这是一段用于悬浮预览卡片展示的摘要内容。");

      const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
      await act(async () => {
        anchor?.dispatchEvent(clickEvent);
      });

      expect(clickEvent.defaultPrevented).toBe(true);
      expect(opened).toEqual([
        { noteId: SAMPLE_NOTE_ID, blockId: null, href: SAMPLE_HREF, redirected: false },
      ]);
      expect(document.body.textContent).not.toContain("这是一段用于悬浮预览卡片展示的摘要内容。");
    } finally {
      unsubscribe();
    }
  });
});
