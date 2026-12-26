import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { detectFormat } from "@/lib/contentFormat";
import { opensInHtmlPreview } from "@/components/HtmlPreviewPane";
import * as contentFormats from "@/lib/detectContentFormat";

const editorPaneSource = readFileSync(
  path.resolve(__dirname, "../EditorPane.tsx"),
  "utf8",
);
const conversionSource = readFileSync(path.resolve(__dirname, "../editorPane/useNoteFormatConversion.ts"), "utf8");
const useYDocSource = readFileSync(
  path.resolve(__dirname, "../../hooks/useYDoc.ts"),
  "utf8",
);

// Execute the actual render gates without mounting the editor's unrelated services.
// AST extraction tolerates formatting and additional safety conditions.
function previewGate(name: string, context: Record<string, unknown>): unknown {
  const source = ts.createSourceFile("EditorPane.tsx", editorPaneSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node)) {
      const names = ts.isArrayBindingPattern(node.name)
        ? node.name.elements.filter(ts.isBindingElement).map((element) => element.name.getText(source))
        : [node.name.getText(source)];
      if (names.includes(name)) expression = node.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!expression) throw new Error(`Missing preview gate: ${name}`);
  const code = name === "htmlPreviewMode" && ts.isCallExpression(expression)
    ? `(${expression.arguments[0].getText(source)})()`
    : expression.getText(source);
  return runInNewContext(code, { ...contentFormats, detectFormat, opensInHtmlPreview, ...context });
}

describe("EditorPane native Markdown collaboration", () => {
  it("keeps normal saves active until the CRDT document has synced and then joins in place", () => {
    expect(useYDocSource).toContain(
      "doc: initialSynced ? doc : null",
    );
    expect(useYDocSource).toContain('{ ...prev, doc, status: "synced", synced: true }');

    const start = editorPaneSource.indexOf('activeNote.contentFormat === "markdown"');
    const end = editorPaneSource.indexOf(") : shouldRenderHtmlPreview", start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(editorPaneSource.slice(start, end)).toContain("key={`md-native-${activeNote.id}`}");
    expect(editorPaneSource.slice(start, end)).toContain("yDoc={collabYDoc}");
  });
  it("renders clipped HTML in preview on the first frame and while switching notes", () => {
    const activeNote = { id: "html-note", contentFormat: "markdown", content: "<html><body>Clipped page</body></html>" };
    expect(previewGate("htmlPreviewMode", { activeNote })).toBe(true);
    const pending = previewGate("isPendingHtmlNoteSwitch", { activeNote, previewInitializedNoteIdRef: { current: "previous-note" } });
    expect(pending).toBe(true);
    expect(previewGate("shouldRenderHtmlPreview", { activeNote, htmlPreviewMode: false, isPendingHtmlNoteSwitch: pending })).toBe(true);
    expect(previewGate("isPendingHtmlNoteSwitch", { activeNote, previewInitializedNoteIdRef: { current: activeNote.id } })).toBe(false);
    const previewCondition = editorPaneSource.indexOf(") : shouldRenderHtmlPreview ? (");
    const previewComponent = editorPaneSource.indexOf("<HtmlPreviewPane", previewCondition);
    const fallbackTiptap = editorPaneSource.indexOf("<TiptapEditor", previewCondition);
    expect(previewCondition).toBeGreaterThan(-1);
    expect(previewComponent).toBeGreaterThan(previewCondition);
    expect(fallbackTiptap).toBeGreaterThan(previewComponent);
  });

  it("opens clipped HTML fragments in the editor; only full-page clones start in the read-only preview", () => {
    const activeNote = { id: "clip-note", contentFormat: "tiptap-json", content: "<blockquote><p>作者：Nowen开源实验室</p></blockquote><p>你们催的 MCP 来了！</p>" };
    expect(previewGate("htmlPreviewMode", { activeNote })).toBe(false);
    const pending = previewGate("isPendingHtmlNoteSwitch", { activeNote, previewInitializedNoteIdRef: { current: "previous-note" } });
    expect(pending).toBe(false);
    expect(previewGate("shouldRenderHtmlPreview", { activeNote, htmlPreviewMode: false, isPendingHtmlNoteSwitch: pending })).toBe(false);
    // Switching notes re-applies the same rule; the HTML preview stays one click away.
    expect(editorPaneSource).toContain("setHtmlPreviewMode(isFullDoc);");
    expect(editorPaneSource).toContain("setNoteIsHtml(isHtml);");
  });

  it("keeps plaintext containing HTML in its own editor even when the previous note was a preview", () => {
    const activeNote = { id: "plain-note", contentFormat: "plaintext", content: "<html><body>Literal source text</body></html>" };
    expect(previewGate("htmlPreviewMode", { activeNote })).toBe(false);
    expect(previewGate("htmlPreviewMode", { activeNote: null })).toBe(false);
    expect(previewGate("isPendingHtmlNoteSwitch", { activeNote, previewInitializedNoteIdRef: { current: "previous-note" } })).toBe(false);
    expect(previewGate("shouldRenderHtmlPreview", { activeNote, htmlPreviewMode: true, isPendingHtmlNoteSwitch: false })).toBe(false);
  });

  it("does not label a Markdown note as HTML just because it starts with a recording or another tag", () => {
    const content = '<audio controls src="/api/attachments/voice"></audio>\n\n![照片](/api/attachments/photo)';
    const isHtml = (contentFormat: string) => previewGate("isHtml", { activeNote: { id: "note", contentFormat, content }, fmt: detectFormat(content) });
    expect(isHtml("markdown")).toBe(false);
    expect(isHtml("plaintext")).toBe(false);
    expect(isHtml("tiptap-json")).toBe(true);
    expect(isHtml("html")).toBe(true);
  });

  it("always previews contentFormat=html notes, fragments included, until they are converted to rich text", () => {
    const activeNote = { id: "imported-html", contentFormat: "html", content: "<p>导入的 <b>片段</b></p>" };
    expect(previewGate("htmlPreviewMode", { activeNote })).toBe(true);
    expect(previewGate("isPendingHtmlNoteSwitch", { activeNote, previewInitializedNoteIdRef: { current: "previous-note" } })).toBe(true);
    // A stale "edit" flag must not hand an html note to the rich-text editor: its autosave would store JSON as HTML.
    expect(previewGate("shouldRenderHtmlPreview", { activeNote, htmlPreviewMode: false, isPendingHtmlNoteSwitch: false })).toBe(true);

    const converted = { ...activeNote, contentFormat: "tiptap-json", content: JSON.stringify({ type: "doc", content: [] }) };
    expect(previewGate("htmlPreviewMode", { activeNote: converted })).toBe(false);
    expect(previewGate("shouldRenderHtmlPreview", { activeNote: converted, htmlPreviewMode: false, isPendingHtmlNoteSwitch: false })).toBe(false);

    // Leaving the preview converts and saves on the server; it no longer just flips a local flag.
    const confirm = editorPaneSource.indexOf("setShowHtmlEditWarning(false);\n                    void convertHtmlNoteToRichText();");
    expect(confirm).toBeGreaterThan(-1);
    expect(editorPaneSource).toContain("useNoteFormatConversion(");
    const start = conversionSource.indexOf("const convertHtmlNoteToRichText = useCallback");
    expect(start).toBeGreaterThanOrEqual(0);
    const convert = conversionSource.slice(start);
    expect(convert).toContain("await api.getNote(noteId)");
    expect(convert.indexOf("await api.getNote(noteId)")).toBeLessThan(convert.indexOf("htmlNoteRichTextPayload(persisted)"));
    expect(convert.indexOf("htmlNoteRichTextPayload(persisted)")).toBeLessThan(convert.indexOf("await api.updateNoteConfirmed(noteId, payload)"));
    // Converting HTML to tiptap-json must switch editorMode to tiptap so a prior md preference doesn't dump raw HTML tags.
    expect(convert.indexOf("await api.updateNoteConfirmed(noteId, payload)")).toBeLessThan(convert.indexOf('setEditorMode("tiptap")', convert.indexOf("await api.updateNoteConfirmed(noteId, payload)")));
    expect(editorPaneSource).not.toContain("noteIsHtml && !noteIsFullHtmlDoc");
  });

});
