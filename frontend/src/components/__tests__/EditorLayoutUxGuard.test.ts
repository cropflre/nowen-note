import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import zhCN from "@/i18n/locales/zh-CN.json";

const source = readFileSync(
  path.resolve(__dirname, "../TiptapEditor.tsx"),
  "utf8",
);
const extensions = readFileSync(path.resolve(__dirname, "../tiptap/editorExtensions.ts"), "utf8");
const tableFile = (name: string) => readFileSync(path.resolve(__dirname, "../tiptap", name), "utf8");
const table = tableFile("TableControls.tsx");
const tableMenu = tableFile("TableMenu.tsx");
const tableActions = tableFile("tableActions.ts");
const css = readFileSync(
  path.resolve(__dirname, "../../index.css"),
  "utf8",
);

describe("editor layout UX guards (#772)", () => {
  it("keeps first-line indent separate from block indent", () => {
    expect(source).toContain("toggleFirstLineIndent()");
    expect(source).toContain('firstLineIndent: 2');
    expect(source).toContain("changeIndent(1)");
    expect(source).toContain("changeIndent(-1)");
    expect(source).toContain('t("editorExtra.indentShort")');
    expect(zhCN.editorExtra.indentShort).toBe("首2");
  });

  it("keeps desktop table resize and whole-table layout controls", () => {
    expect(source).toContain("<TableControls");
    expect(extensions).toContain("resizable: true");
    expect(extensions).toContain("cellMinWidth: 60");
    expect(extensions).toContain("View: TableLayoutView");
    expect(table).toContain("<LayoutSection");
    expect(tableActions).toContain("setTableLayoutAlign(align)");
    expect(tableActions).toContain("setTableWidthMode(mode)");
    for (const align of ["Left", "Center", "Right"]) expect(tableMenu).toContain(`t("tiptap.tableAlign${align}")`);
    expect(tableMenu).toContain('{ value: "auto", label: t("tiptap.tableAuto") }, { value: "full", label: "100%" }');
    expect(css).toContain(".column-resize-handle");
    expect(css).toContain("cursor: col-resize");
  });

  it("offers touch-friendly column width presets instead of a tiny resize handle", () => {
    expect(tableActions).toContain("setCurrentTableColumnWidth");
    expect(tableMenu).toContain("actions.setCurrentTableColumnWidth(preset)");
    for (const preset of ["Narrow", "Medium", "Wide"]) expect(tableMenu).toContain(`t("tiptap.tableWidth${preset}")`);
    expect(tableMenu).toContain("actions.distributeColumns()");
  });

  it("uses distinct Lucide icons instead of flipped duplicates or emoji in table controls", () => {
    for (const file of ["TableControls.tsx", "TableMenu.tsx", "TableEdgeControls.tsx", "TableContextMenu.tsx"]) {
      const code = tableFile(file);
      expect(code).not.toMatch(/rotate-180|-scale-x-100/);
      expect(code).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("lets oversized resized tables scroll instead of stretching the editor", () => {
    expect(css).toContain(".ProseMirror .tableWrapper");
    expect(css).toContain("overflow-x: auto");
    expect(css).toContain("max-width: none");
  });
});
