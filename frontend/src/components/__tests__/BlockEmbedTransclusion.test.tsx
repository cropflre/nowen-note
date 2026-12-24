import zhCN from "@/i18n/locales/zh-CN.json";
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockEmbedCard, BlockEmbedDepthContext } from "@/components/BlockEmbedExtension";
import { api } from "@/lib/api";
import { subscribeOpenInternalNoteLink } from "@/lib/blockNavigation";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => { const raw = key.startsWith("editorExtra.") ? (zhCN.editorExtra as Record<string,string>)[key.slice(12)] : undefined; return raw?.replace(/{{(\w+)}}/g, (_, field: string) => String(opts?.[field] ?? "")) || key; }, i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" } }),
}));

const NOTE_ID = "11111111-1111-4111-8111-111111111111";
const BLOCK_HREF = `note:${NOTE_ID}#blk:blk_h2_arch`;

async function flush(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

describe("BlockEmbedCard transclusion", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await import("@/components/MarkdownPreview");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("renders rich Markdown heading section, supports collapse/expand and open-source jump", async () => {
    vi.spyOn(api, "resolveNoteLink").mockResolvedValue({
      note: {
        id: NOTE_ID,
        title: "架构文档",
        notebookId: "nb-1",
        notebookName: "研发",
        version: 1,
        updatedAt: "2026-12-12T10:00:00Z",
        excerpt: "",
        contentFormat: "markdown",
      },
      block: {
        blockId: "blk_h2_arch",
        blockType: "heading",
        plainText: "核心设计",
      },
      embed: {
        scope: "section",
        headingLevel: 2,
        markdown: "## 核心设计\n\n这里有**重点内容**和列表：\n\n- 第一项\n- 第二项",
      },
    });

    await act(async () => root.render(<BlockEmbedCard href={BLOCK_HREF} />));
    await flush(6);

    const card = host.querySelector("[data-testid='block-embed-card']");
    expect(card).not.toBeNull();
    expect(card?.getAttribute("data-embed-scope")).toBe("section");
    expect(card?.textContent).toContain("架构文档");
    expect(card?.textContent).toContain("章节");
    expect(card?.textContent).toContain("核心设计");
    expect(card?.textContent).toContain("重点内容");
    expect(card?.textContent).toContain("第一项");

    // Collapse hides body
    const toggle = host.querySelector<HTMLButtonElement>("[data-testid='block-embed-toggle']")!;
    await act(async () => toggle.click());
    expect(card?.textContent).not.toContain("重点内容");

    // Expand restores body
    await act(async () => toggle.click());
    await flush(2);
    expect(card?.textContent).toContain("重点内容");

    // Jump to source fires internal link navigation
    const opened: string[] = [];
    const unsub = subscribeOpenInternalNoteLink((detail) => opened.push(detail.noteId));
    const openBtn = host.querySelector<HTMLButtonElement>("[data-testid='block-embed-open-source']")!;
    await act(async () => openBtn.click());
    await flush(2);
    unsub();
    expect(opened).toEqual([NOTE_ID]);
  });

  it("renders encrypted guard notice when target block is encrypted", async () => {
    vi.spyOn(api, "resolveNoteLink").mockResolvedValue({
      note: { id: NOTE_ID, title: "保密文档", notebookId: "nb-1", notebookName: null, version: 1, updatedAt: "", excerpt: "", contentFormat: "markdown" },
      block: { blockId: "blk_enc", blockType: "codeBlock", plainText: "" },
      embed: { scope: "block", markdown: "", isEncrypted: true },
    });

    await act(async () => root.render(<BlockEmbedCard href={`note:${NOTE_ID}#blk:blk_enc`} />));
    await flush(3);

    expect(host.textContent).toContain("加密内容");
  });

  it("stops recursive transclusion at max embed depth without calling API", async () => {
    const spy = vi.spyOn(api, "resolveNoteLink");
    await act(async () => root.render(
      <BlockEmbedDepthContext.Provider value={2}>
        <BlockEmbedCard href={BLOCK_HREF} />
      </BlockEmbedDepthContext.Provider>,
    ));
    await flush(2);

    expect(spy).not.toHaveBeenCalled();
    expect(host.querySelector("[data-testid='block-embed-depth-limit']")).not.toBeNull();
  });
});
