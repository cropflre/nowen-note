// @vitest-environment jsdom

import React, { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Editor, type JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Link from "@tiptap/extension-link";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { EditorContent } from "@tiptap/react";
import i18n from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({
    t: (key: string, options?: { time?: string }) => (options?.time ? `${key}:${options.time}` : key),
  }),
}));

import { BlockEmbedCard, BlockEmbedExtension } from "@/components/BlockEmbedExtension";
import { api } from "@/lib/api";
import { subscribeOpenInternalNoteLink } from "@/lib/blockNavigation";
import { markdownToTiptapJSON, tiptapJsonToMarkdown } from "@/lib/contentFormat";
import { hydrateNoteCardEmbedsForExport } from "@/lib/noteCardExport";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE_ID = "22222222-2222-4222-8222-222222222222";
const COVER_ID = "33333333-3333-4333-8333-333333333333";
const HREF = `note:${NOTE_ID}`;

function resolved(overrides: Record<string, unknown> = {}) {
  return {
    note: {
      id: NOTE_ID,
      title: "0001-国际法的渊源",
      notebookId: "nb",
      notebookName: "三国法学习笔记",
      version: 3,
      updatedAt: "2026-12-01 08:00:00",
      excerpt: "国际法的渊源包括国际条约、国际习惯和一般法律原则。",
      contentFormat: "tiptap-json",
      coverImage: `/api/attachments/${COVER_ID}`,
      ...overrides,
    },
    block: null,
  };
}

async function flush(times = 4) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => { await Promise.resolve(); });
  }
}

describe("笔记摘要卡片", () => {
  let host: HTMLDivElement;
  let root: Root;
  let resolveNoteLink: MockInstance<[link: string], ReturnType<typeof api.resolveNoteLink>>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    resolveNoteLink = vi.spyOn(api, "resolveNoteLink");
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("笔记摘要卡片：展示标题、目录、摘要、更新时间和封面缩略图，点击打开对应笔记", async () => {
    resolveNoteLink.mockResolvedValue(resolved());
    const opened: string[] = [];
    const unsubscribe = subscribeOpenInternalNoteLink((detail) => opened.push(detail.noteId));

    await act(async () => root.render(<BlockEmbedCard href={HREF} />));
    await flush();

    const card = host.querySelector<HTMLButtonElement>("[data-testid='note-summary-card']");
    expect(card).not.toBeNull();
    expect(resolveNoteLink).toHaveBeenCalledWith(HREF);
    expect(card!.textContent).toContain("0001-国际法的渊源");
    expect(card!.textContent).toContain("三国法学习笔记");
    expect(card!.textContent).toContain("国际法的渊源包括国际条约");
    expect(card!.textContent).toContain("noteSummaryCard.updatedAt:");
    const cover = card!.querySelector("img");
    expect(cover?.getAttribute("src")).toContain(`/attachments/${COVER_ID}`);
    expect(cover?.getAttribute("src")).toContain("w=240");

    await act(async () => card!.click());
    unsubscribe();
    expect(opened).toEqual([NOTE_ID]);
  });

  it("笔记摘要卡片：没有封面时不渲染图片，笔记删除或无权访问时显示不可用", async () => {
    resolveNoteLink.mockResolvedValueOnce(resolved({ coverImage: null, excerpt: "" }));
    await act(async () => root.render(<BlockEmbedCard href={HREF} />));
    await flush();
    const card = host.querySelector("[data-testid='note-summary-card']");
    expect(card?.querySelector("img")).toBeNull();
    expect(card?.textContent).toContain("noteSummaryCard.noExcerpt");

    resolveNoteLink.mockRejectedValueOnce(new Error("404"));
    await act(async () => root.render(<BlockEmbedCard key="denied" href={`note:${COVER_ID}`} />));
    await flush();
    expect(host.querySelector("[data-testid='note-summary-card']")).toBeNull();
    expect(host.textContent).toContain("noteSummaryCard.unavailable");
  });

  it("笔记摘要卡片 Markdown 往返：![[note:id]] 解析为卡片节点并原样导出", () => {
    const doc: JSONContent = markdownToTiptapJSON(`目录\n\n![[${HREF}]]\n\n结尾`);
    const embeds = (doc.content || []).filter((node) => node.type === "blockEmbed");
    expect(embeds).toEqual([{ type: "blockEmbed", attrs: expect.objectContaining({ href: HREF }) }]);

    const markdown = tiptapJsonToMarkdown(doc);
    expect(markdown).toContain(`![[${HREF}]]`);
    expect(markdown).toContain("目录");
    expect(markdown).toContain("结尾");
  });

  it("编辑器中的笔记摘要卡片可转为行内笔记链接，也可删除", async () => {
    resolveNoteLink.mockResolvedValue(resolved());
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, Link.configure({ protocols: ["note"] }), BlockEmbedExtension],
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "目录" }] },
          { type: "blockEmbed", attrs: { href: HREF } },
          { type: "blockEmbed", attrs: { href: `note:${COVER_ID}` } },
        ],
      },
    });
    await act(async () => root.render(createElement(EditorContent, { editor })));
    await flush(6);

    const buttons = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>(`button[aria-label='${label}']`));
    expect(buttons("noteSummaryCard.convertToLink")).toHaveLength(2);

    await act(async () => buttons("noteSummaryCard.convertToLink")[0].click());
    let json = editor.getJSON();
    expect(json.content?.[1]).toEqual({
      type: "paragraph",
      content: [{
        type: "text",
        text: "0001-国际法的渊源",
        marks: [{
          type: "link",
          attrs: expect.objectContaining({ href: HREF, rel: "noopener noreferrer nofollow nowen-title-auto" }),
        }],
      }],
    });

    await act(async () => buttons("noteSummaryCard.remove")[0].click());
    json = editor.getJSON();
    expect(json.content?.some((node) => node.type === "blockEmbed")).toBe(false);
    expect(json.content).toHaveLength(2);

    editor.setEditable(false);
    editor.commands.setContent({ type: "doc", content: [{ type: "blockEmbed", attrs: { href: HREF } }] });
    await flush(6);
    expect(buttons("noteSummaryCard.remove")).toHaveLength(0);
    editor.destroy();
  });

  it("导出时笔记摘要卡片冻结为标题和摘要，无权访问时降级为关联笔记文字", async () => {
    const html = [
      `<p>目录</p>`,
      `<div data-nowen-block-embed="${HREF}">引用块</div>`,
      `<div data-nowen-block-embed="note:${COVER_ID}">引用块</div>`,
      `<div data-nowen-block-embed="${HREF}#blk:blk_abcdef">引用块</div>`,
    ].join("");
    vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as unknown as typeof i18n.t);
    const loader = vi.fn(async (href: string) => {
      if (href === HREF) return resolved({ title: "<国际法>", excerpt: "摘要" });
      throw new Error("forbidden");
    });

    const output = await hydrateNoteCardEmbedsForExport(html, loader);

    expect(loader).toHaveBeenCalledTimes(2);
    expect(output).not.toContain(`data-nowen-block-embed="${HREF}"`);
    expect(output).not.toContain(`data-nowen-block-embed="note:${COVER_ID}"`);
    expect(output).toContain("<strong>&lt;国际法&gt;</strong>");
    expect(output).toContain("摘要");
    expect(output).toContain("noteSummaryCard.exportLabel");
    // 块引用不属于摘要卡片，保持原样交给原有逻辑。
    expect(output).toContain(`data-nowen-block-embed="${HREF}#blk:blk_abcdef"`);
  });
});
