import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(__dirname, "../../components/TiptapEditor.tsx"), "utf8");

const painter = readFileSync(resolve(__dirname, "../../components/tiptap/useFormatPainter.ts"), "utf8");

describe("format painter UI contract", () => {
  it("integrates one-shot capture and target selection into the rich-text editor", () => {
    expect(source).toContain("useFormatPainter(");
    expect(painter).toContain("captureTextFormat");
    expect(painter).toContain("applyCapturedTextFormat");
    expect(painter).toContain("formatPainterArmed");
    expect(painter).toContain('editor.on("selectionUpdate"');
    expect(painter).toContain('event.key === "Escape"');
  });

  it("exposes the action in the full toolbar and text-selection bubble", () => {
    expect(source.match(/<Paintbrush size=/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain("toggleFormatPainter");
    expect(source).toContain("data-format-painter-active");
  });

  it("binds target-selection listeners when armed instead of skipping on uninitialized mount", () => {
    expect(painter).not.toContain("!editor.isInitialized");
    expect(painter).toContain("if (!formatPainterArmed || !editor || !editable || isGuest || editor.isDestroyed) return;");
    expect(painter).toContain("[cancelFormatPainter, editable, editor, formatPainterArmed, isGuest, noteRef, setBubble, t]");
  });
});
