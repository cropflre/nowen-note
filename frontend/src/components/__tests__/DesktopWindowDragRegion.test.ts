// @vitest-environment jsdom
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

  it("keeps every clickable floating layer out of the drag areas behind it", () => {
    const rules = [...read("../../index.css").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*-webkit-app-region:\s*(no-drag|drag)[^{}]*)\}/g)];
    /** Electron ignores stacking: a click works only where this element or a layer around it is "no-drag". */
    const clickable = (element: Element | null) => {
      for (let node = element; node; node = node.parentElement) {
        const region = rules.filter(([, selector]) => node.matches(selector.trim())).at(-1)?.[3];
        if (region) return region === "no-drag";
      }
      return false;
    };
    document.documentElement.setAttribute("data-electron", "darwin");
    document.body.innerHTML = `
      <div class="pointer-events-none fixed inset-0"><i id="decoration"></i></div>
      <div class="pointer-events-none fixed left-1/2" role="status"><div class="flex pointer-events-auto"><button id="toast"></button></div></div>
      <div class="fixed z-[89] pointer-events-none"><aside class="pointer-events-auto absolute"><button id="comments"></button></aside></div>
      <div class="fixed inset-0 z-50"><button id="menu"></button></div>
      <div style="position: fixed; top: 8px"><button id="popover"></button></div>`;

    expect(["toast", "comments", "menu", "popover"].filter((id) => !clickable(document.getElementById(id)))).toEqual([]);
    // A decorative layer takes no clicks and must not stop the title bar below it from moving the window.
    expect(clickable(document.getElementById("decoration"))).toBe(false);
    document.documentElement.removeAttribute("data-electron");
    document.body.innerHTML = "";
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
