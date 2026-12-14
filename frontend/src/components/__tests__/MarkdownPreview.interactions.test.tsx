import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback || _key }),
}));

import { MarkdownPreview } from "@/components/MarkdownPreview";
import { MARKDOWN_SEGMENTED_PREVIEW_THRESHOLD } from "@/lib/markdownPreviewSegments";

const SAMPLE_NOTE_ID = "8364a4c8-e0f3-43ed-a504-7158cee754ad";
const SAMPLE_BLOCK_ID = "blk_ebefbf5c-bf7b-434c-b0a3-da131baabeb7";

describe("MarkdownPreview interactions", () => {
  it("renders interactive task lists without a duplicate bullet", () => {
    const output = renderToStaticMarkup(
      <MarkdownPreview markdown={"- [ ] pending\n- [x] done"} onTaskCheckboxChange={() => {}} />,
    );

    expect(output).toContain('type="checkbox"');
    expect(output).not.toContain("disabled");
    expect(output).toContain("list-none");
    expect(output).toContain("task-list-item");
  });

  it("marks each GFM task and renders isolated text for checked and nested items", () => {
    const source = "- [x] finished **bold**\n- [ ] pending\n  - [x] completed child";
    const output = renderToStaticMarkup(<MarkdownPreview markdown={source} />);
    expect(source).toContain("- [x] finished");
    expect(output).toContain('data-checked="true"');
    expect(output).toContain('data-checked="false"');
    expect(output).toContain('class="nowen-task-item-text');
    expect((output.match(/class="nowen-task-item-text/g) || []).length).toBe(3);
    // The nested child must be rendered outside its parent's decorated text span.
    const pendingIndex = output.indexOf('data-checked="false"');
    const parentTextEnd = output.indexOf("</span>", pendingIndex);
    const nestedListStart = output.indexOf("<ul", pendingIndex);
    expect(parentTextEnd).toBeGreaterThan(pendingIndex);
    expect(nestedListStart).toBeGreaterThan(parentTextEnd);
  });

  it("keeps ordinary unordered lists styled with bullets", () => {
    const output = renderToStaticMarkup(<MarkdownPreview markdown={"- alpha\n- beta"} />);
    expect(output).toContain("list-disc");
  });

  it("renders fenced code with language metadata, highlighting and copy action", () => {
    const output = renderToStaticMarkup(
      <MarkdownPreview markdown={"```typescript\nconst total: number = 100\n```"} />,
    );

    expect(output).toContain("TypeScript");
    expect(output).toContain("Copy code");
    expect(output).toContain("hljs-keyword");
    expect(output).toContain("overflow-x-auto");
  });

  it("preserves note: protocol on wiki links, block links, and markdown links without target=_blank", () => {
    const source = [
      `Wiki link: [[note:${SAMPLE_NOTE_ID}|Chapter 02]]`,
      `Block link: [[note:${SAMPLE_NOTE_ID}#blk:${SAMPLE_BLOCK_ID}|Core Card]]`,
      `Markdown link: [Direct Link](note:${SAMPLE_NOTE_ID})`,
    ].join("\n\n");

    const output = renderToStaticMarkup(<MarkdownPreview markdown={source} />);

    expect(output).toContain(`href="note:${SAMPLE_NOTE_ID}"`);
    expect(output).toContain(`href="note:${SAMPLE_NOTE_ID}#blk:${SAMPLE_BLOCK_ID}"`);
    expect(output).toContain("Chapter 02");
    expect(output).toContain("Core Card");
    expect(output).not.toContain('target="_blank"');
  });

  it("preserves note: protocol in segmented long-document preview", () => {
    const padding = `${"a".repeat(200)}\n\n`.repeat(Math.ceil(MARKDOWN_SEGMENTED_PREVIEW_THRESHOLD / 200) + 2);
    const source = `[[note:${SAMPLE_NOTE_ID}|Segmented Target]]\n\n${padding}`;

    const output = renderToStaticMarkup(<MarkdownPreview markdown={source} />);

    expect(output).toContain("data-markdown-segment=");
    expect(output).toContain(`href="note:${SAMPLE_NOTE_ID}"`);
    expect(output).toContain("Segmented Target");
    expect(output).not.toContain('target="_blank"');
  });

  it("still strips invalid note: links, javascript: URLs, and note: image src", () => {
    const source = [
      "[Bad Note](note:not-a-valid-uuid)",
      "[XSS](javascript:alert(1))",
      `![Bad Img](note:${SAMPLE_NOTE_ID})`,
    ].join("\n\n");

    const output = renderToStaticMarkup(<MarkdownPreview markdown={source} />);

    expect(output).not.toContain("note:not-a-valid-uuid");
    expect(output).not.toContain("javascript:alert");
    expect(output).not.toContain(`src="note:${SAMPLE_NOTE_ID}"`);
  });
});
