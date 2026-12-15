import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Mobile note editing", () => {
  it("opens writable notes directly without a separate mobile edit step", () => {
    const editor = readFileSync(path.resolve(__dirname, "../EditorPane.tsx"), "utf8");
    const preferences = readFileSync(path.resolve(__dirname, "../settings/preferences/PreferencesPanel.tsx"), "utf8");

    expect(editor.match(/const editorEditable = (.*);/)?.[1]).toBe("canEditActiveNote && !effectiveLocked && !modeSwitching");
    expect(editor).not.toContain("data-mobile-reading-toggle");
    expect(preferences).not.toContain("mobileAutoReadMode");
  });

  it("hides rich-text toolbar on mobile read-only and places titles inside scrollable containers", () => {
    const tiptapSource = readFileSync(path.resolve(__dirname, "../TiptapEditor.tsx"), "utf8");
    const markdownSource = readFileSync(path.resolve(__dirname, "../MarkdownEditorImpl.tsx"), "utf8");
    const editorPaneSource = readFileSync(path.resolve(__dirname, "../EditorPane.tsx"), "utf8");

    // 富文本移动端只读时隐藏工具栏
    expect(tiptapSource).toContain("{!presentationMode && (editable || !isMobile) && (");

    // 富文本标题位于正文滚动容器内部（标题非固定）
    const tiptapScrollStart = tiptapSource.indexOf('data-note-reading-scroll="richtext"');
    const tiptapTitlePos = tiptapSource.indexOf('data-mobile-editor-title=""');
    expect(tiptapScrollStart).toBeGreaterThan(-1);
    expect(tiptapTitlePos).toBeGreaterThan(tiptapScrollStart);

    // Markdown 移动端只读时自动呈现预览视图并隐藏底部状态栏
    expect(markdownSource).toContain('const effectiveViewMode: MarkdownViewMode = !editable && isMobile ? "preview" : viewMode;');
    expect(markdownSource).toContain('data-markdown-scroll-container={effectiveViewMode !== "split" ? "true" : undefined}');
    expect(markdownSource).toContain('{effectiveViewMode !== "split" && titleBlock}');
    expect(markdownSource).toContain('className={effectiveViewMode === "split" ? "h-full" : "overflow-visible"}');

    expect(editorPaneSource).toContain('[data-markdown-scroll-container="true"]');
  });
});
