// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { PublicKnowledgeResourceContent } from "@/lib/notebookPublicationApi";

vi.mock("@/components/TiptapEditor", () => ({
  default: ({ note, editable, presentationMode }: { note: { content: string; contentFormat: string }; editable: boolean; presentationMode?: boolean }) =>
    createElement("div", { "data-rich-text": note.contentFormat, "data-read-only": String(!editable && presentationMode) }, note.content),
}));

import PublicKnowledgeResourceRenderer from "@/components/PublicKnowledgeResourceRenderer";

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
environment.IS_REACT_ACT_ENVIRONMENT = true;

describe("公开目录里每种笔记的样子", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const show = (note: Partial<PublicKnowledgeResourceContent>) => act(async () => {
    root.render(<PublicKnowledgeResourceRenderer resource={{
      nodeId: "note:n1", parentNodeId: "notebook:b1", resourceType: "note", resourceId: "n1", notebookId: "b1", title: "汇报",
      contentText: "", contentFormat: "tiptap-json", updatedAt: "2026-12-25 08:00:00", sortOrder: 0, depth: 1, version: 1,
      permission: "read", allowDownload: true, allowComment: false, allowEdit: false, ...note,
    }} />);
  });
  const richText = () => host.querySelector("[data-rich-text]");

  it("演示文稿按页显示，不是一堆代码；同步后丢了类型的也一样", async () => {
    const slide = (id: string, title: string) => ({ id, layout: "title-body", title, subtitle: "", bullets: ["要点甲"], rightTitle: "", rightBullets: [], quote: "", quoteAuthor: "", imageUrl: "", imageAlt: "", notes: "" });
    const content = JSON.stringify({ version: 1, aspectRatio: "16:9", theme: "classic-light", slides: [slide("s1", "开场"), slide("s2", "收尾")] });
    for (const noteType of ["ppt", "normal"]) {
      await show({ content, contentFormat: "ppt-json", noteType });
      expect(host.querySelectorAll("section")).toHaveLength(2);
      expect(host.textContent).toContain("收尾");
      expect(host.textContent).not.toContain("\"slides\"");
      expect(richText()).toBeNull();
    }
  });

  it("纯文本原样显示，行首的空格和 # 不当成 Markdown", async () => {
    await show({ content: "第一行\n  缩进\n# 不是标题", contentFormat: "plaintext" });
    expect(host.querySelector("pre")?.textContent).toBe("第一行\n  缩进\n# 不是标题");
    expect(richText()).toBeNull();
  });

  it("富文本、Markdown、Word 和网页仍用只读的正文界面", async () => {
    for (const [contentFormat, noteType, content] of [
      ["tiptap-json", "normal", "{\"type\":\"doc\"}"], ["markdown", "markdown", "# 标题"], ["tiptap-json", "word", "{\"type\":\"doc\"}"], ["html", "normal", "<p>网页</p>"],
    ]) {
      await show({ content, contentFormat, noteType });
      expect(richText()?.getAttribute("data-rich-text")).toBe(contentFormat);
      expect(richText()!.textContent).toBe(content);
      expect(richText()!.getAttribute("data-read-only")).toBe("true");
    }
  });
});
