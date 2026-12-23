import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(__dirname, rel), "utf8");

describe("macOS desktop window drag regions", () => {
  it("marks note list, editor header, and note tabs bar as draggable regions on macOS Electron", () => {
    const css = read("../../index.css");
    const noteList = read("../NoteList.tsx");
    const editorPane = read("../EditorPane.tsx");
    const tabsBar = read("../NoteTabsBar.tsx");

    expect(css).toContain('html[data-electron="darwin"]:not([data-fullscreen="1"]) [data-desktop-drag-region]');
    expect(css).toContain("-webkit-app-region: drag;");
    expect(css).toContain('[data-desktop-drag-region] button');
    expect(css).toContain('[data-desktop-drag-region] .fixed');
    expect(css).toContain("-webkit-app-region: no-drag;");

    expect(noteList).toContain('data-desktop-drag-region=""');
    expect(editorPane).toContain('data-desktop-drag-region=""');
    expect(tabsBar).toContain('data-desktop-drag-region=""');
  });
});
