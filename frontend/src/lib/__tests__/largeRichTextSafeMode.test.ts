import { beforeEach, describe, expect, it } from "vitest";
import type { Note } from "@/types";
import {
  clearEditorRuntimeDecisionCache,
  getEditorRuntimeDecisionForNote,
  isLargeRichTextSafeNote,
  LARGE_RICH_TEXT_THRESHOLDS,
  prepareLargeRichTextNoteForDisplay,
} from "@/lib/largeRichTextSafeMode";

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: "note-large-rich",
    userId: "user-1",
    notebookId: "notebook-1",
    workspaceId: null,
    title: "Large import",
    content: "{}",
    contentText: "plain text",
    contentFormat: "tiptap-json",
    isPinned: 0,
    isFavorite: 0,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    trashedAt: null,
    version: 1,
    sortOrder: 0,
    createdAt: "2026-07-21T00:00:00.000Z",
    updatedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

function tiptapText(length: number): string {
  return `{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"${"x".repeat(length)}"}]}]}`;
}

beforeEach(() => {
  clearEditorRuntimeDecisionCache();
});

describe("large rich-text runtime safety", () => {
  it("keeps an ordinary compact 18 KB Tiptap document editable", () => {
    const rawContent = tiptapText(18_000);
    const original = makeNote({ content: rawContent });

    const prepared = prepareLargeRichTextNoteForDisplay(original);

    expect(rawContent.length).toBeGreaterThan(17 * 1024);
    expect(rawContent.length).toBeLessThan(20 * 1024);
    expect(prepared).toBe(original);
    expect(isLargeRichTextSafeNote(prepared)).toBe(false);
    expect(getEditorRuntimeDecisionForNote(prepared)?.mode).toBe("normal");
  });

  it("reuses the full-document complexity decision when reopening the same note version", () => {
    const first = makeNote({
      id: "note-runtime-cache",
      content: tiptapText(120_000),
    });
    const prepared = prepareLargeRichTextNoteForDisplay(first);
    const firstDecision = getEditorRuntimeDecisionForNote(prepared);

    const reopened = makeNote({
      ...first,
      content: `${first.content}`,
    });
    const reopenedDecision = getEditorRuntimeDecisionForNote(reopened);

    expect(reopenedDecision).toBe(firstDecision);

    const changedDecision = getEditorRuntimeDecisionForNote({
      ...reopened,
      version: reopened.version + 1,
      updatedAt: "2026-07-21T00:01:00.000Z",
    });
    expect(changedDecision).not.toBe(firstDecision);
  });

  it("marks medium rich text for viewport optimization without changing content format", () => {
    const original = makeNote({ id: "note-viewport", content: tiptapText(120_000) });
    const prepared = prepareLargeRichTextNoteForDisplay(original);

    expect(prepared).not.toBe(original);
    expect(prepared.content).toBe(original.content);
    expect(prepared.contentFormat).toBe("tiptap-json");
    expect(getEditorRuntimeDecisionForNote(prepared)?.mode).toBe("viewport-optimized");
    expect(isLargeRichTextSafeNote(prepared)).toBe(false);
  });

  it("keeps larger rich text editable in lightweight mode", () => {
    const original = makeNote({ id: "note-lightweight", content: tiptapText(400_000) });
    const prepared = prepareLargeRichTextNoteForDisplay(original);
    const decision = getEditorRuntimeDecisionForNote(prepared);

    expect(prepared.contentFormat).toBe("tiptap-json");
    expect(decision?.mode).toBe("lightweight-edit");
    expect(decision?.capabilities.editable).toBe(true);
    expect(decision?.capabilities.syntaxHighlight).toBe(false);
    expect(isLargeRichTextSafeNote(prepared)).toBe(false);
  });

  it("DCC-002: 超长富文本换用大文档界面，正文和格式都不变，存回去的还是富文本", () => {
    const rawContent = tiptapText(LARGE_RICH_TEXT_THRESHOLDS.serializedCharacters);
    const original = makeNote({ content: rawContent });

    const prepared = prepareLargeRichTextNoteForDisplay(original);

    expect(prepared).not.toBe(original);
    expect(prepared.content).toBe(rawContent);
    expect(prepared.contentText).toBe(original.contentText);
    expect(prepared.contentFormat).toBe("tiptap-json");
    expect(isLargeRichTextSafeNote(prepared)).toBe(true);
    expect(getEditorRuntimeDecisionForNote(prepared)?.mode).toBe("emergency-readonly");
  });

  it("DCC-002: 演示文稿、加密笔记和网页再大也用各自的界面，不当成超长富文本", () => {
    const filler = "x".repeat(LARGE_RICH_TEXT_THRESHOLDS.serializedCharacters);
    for (const [contentFormat, content] of [
      ["ppt-json", `{"version":1,"slides":[{"id":"s1","notes":"${filler}"}]}`],
      ["encrypted-note-v1", `{"version":1,"payload":{"ciphertext":"${filler}"}}`],
      ["encrypted-note-v2", `{"version":2,"payload":{"ciphertext":"${filler}"}}`],
      ["html", `<!DOCTYPE html><html><body>${filler}</body></html>`],
      // 早期剪藏把整页网页按富文本格式存下，打开时同样是网页预览。
      ["tiptap-json", `<!-- clipper --><!DOCTYPE html><html><body>${filler}</body></html>`],
    ]) {
      const prepared = prepareLargeRichTextNoteForDisplay(makeNote({ id: `own-${contentFormat}-${content.length}`, content, contentFormat }));
      expect(isLargeRichTextSafeNote(prepared), contentFormat).toBe(false);
      expect(prepared.contentFormat).toBe(contentFormat);
    }
  });

  it("DCC-002: 开着的超长富文本在别处换了格式，就不再用大文档界面打开它", () => {
    const large = makeNote({ content: tiptapText(LARGE_RICH_TEXT_THRESHOLDS.serializedCharacters) });
    const shown = prepareLargeRichTextNoteForDisplay(large);
    expect(isLargeRichTextSafeNote({ ...shown, content: "# 标题", contentFormat: "markdown", version: 2 })).toBe(false);
    expect(isLargeRichTextSafeNote({ ...shown, title: "改了标题", version: 2 })).toBe(true);
  });

  it("protects structurally extreme Tiptap JSON even below the size threshold", () => {
    const nodes = Array.from(
      { length: LARGE_RICH_TEXT_THRESHOLDS.approximateNodes },
      () => '{"type":"x"}',
    ).join(",");
    const rawContent = `{"type":"doc","content":[${nodes}]}`;
    const original = makeNote({ id: "note-node-heavy", content: rawContent });

    expect(rawContent.length).toBeLessThan(LARGE_RICH_TEXT_THRESHOLDS.serializedCharacters);
    expect(isLargeRichTextSafeNote(prepareLargeRichTextNoteForDisplay(original))).toBe(true);
  });

  it("does not apply compact-JSON line heuristics to legacy HTML", () => {
    const html = `<p>${"x".repeat(18_000)}</p>`;
    const original = makeNote({
      id: "note-html",
      content: html,
      contentFormat: "html",
    });

    expect(prepareLargeRichTextNoteForDisplay(original)).toBe(original);
  });

  it("leaves native Markdown on an editable progressive path", () => {
    const markdown = makeNote({
      id: "note-native-markdown",
      content: "x".repeat(800_000),
      contentText: "x".repeat(800_000),
      contentFormat: "markdown",
    });

    const prepared = prepareLargeRichTextNoteForDisplay(markdown);

    expect(isLargeRichTextSafeNote(prepared)).toBe(false);
    expect(getEditorRuntimeDecisionForNote(prepared)?.mode).toBe("lightweight-edit");
    expect(getEditorRuntimeDecisionForNote(prepared)?.capabilities.editable).toBe(true);
  });

  it("leaves the large-document view after the note becomes small again", () => {
    const large = makeNote({
      id: "note-resized",
      content: tiptapText(LARGE_RICH_TEXT_THRESHOLDS.serializedCharacters),
    });
    const protectedNote = prepareLargeRichTextNoteForDisplay(large);
    expect(isLargeRichTextSafeNote(protectedNote)).toBe(true);

    const small = makeNote({
      id: large.id,
      content: '{"type":"doc","content":[]}',
      contentFormat: protectedNote.contentFormat,
    });
    const prepared = prepareLargeRichTextNoteForDisplay(small);

    expect(prepared).toBe(small);
    expect(isLargeRichTextSafeNote(prepared)).toBe(false);
    expect(isLargeRichTextSafeNote(prepareLargeRichTextNoteForDisplay({ ...protectedNote, content: small.content }))).toBe(false);
  });
});
