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

  it("excludes settings and portalled dialogs from drag areas behind them", () => {
    const css = read("../../index.css");
    expect(css).toMatch(/\.nowen-settings-shell,[^{]*\[role="dialog"\]\s*\{\s*-webkit-app-region: no-drag;/);
  });

  it("keeps the backlinks overlay and its close button out of the editor drag area", () => {
    expect(read("../BacklinksPanel.tsx")).toContain('role="dialog"');
    expect(read("../BacklinksPanel.tsx")).toContain('aria-label={t("common.close")}');
  });

  it("limits macOS drag areas to headers so main content and file buttons stay clickable", () => {
    const css = read("../../index.css");
    expect(css).not.toMatch(/main::before\s*\{[^}]*-webkit-app-region:\s*drag/);
    for (const page of [
      "../fileExplorer/FileExplorer.tsx",
      "../../features/favorites/FavoritesPage.tsx",
      "../../features/trash/TrashPage.tsx",
      "../../features/finance/FinancePage.tsx",
    ]) {
      expect(read(page)).toMatch(/<header\s+data-desktop-drag-region=""/);
    }
  });
});
