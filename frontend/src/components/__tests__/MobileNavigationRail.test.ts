import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { BUILTIN_MODULES } from "@/lib/builtinModules";

const source = (relativePath: string) => readFileSync(path.resolve(__dirname, relativePath), "utf8");

describe("mobile navigation rail contract", () => {
  const appSource = source("../../App.tsx");
  const railSource = source("../NavRail.tsx");
  const sidebarSource = source("../Sidebar.tsx");
  const preferencesSource = source("../settings/preferences/PreferencesPanel.tsx");
  const preferenceSource = source("../../hooks/useMobileRailHidden.ts");
  const controlsSource = source("../../hooks/useMobileSidebarControlsCollapsed.ts");
  const quickTreeSource = source("../MobileKnowledgeTreePanel.tsx");
  const recursiveTreeSource = source("../KnowledgeTreePanel.tsx");

  it("uses a full-width mobile drawer and shows the shortcut rail by default", () => {
    expect(appSource).toContain("w-screen max-w-none");
    expect(appSource).toMatch(/!mobileRailHidden && <NavRail variant="mobile"(?:\s|\/)/);
    expect(preferenceSource).toContain("return stored === null ? false");
    expect(preferenceSource).toContain("return false");
    expect(preferenceSource).toContain('nowen-mobile-rail-hidden');
  });

  it("uses the title icon to collapse the controls below it", () => {
    expect(railSource).toContain('const effectiveMode = variant === "mobile" ? "label" : railMode');
    expect(sidebarSource).toContain("setMobileControlsCollapsed(!mobileControlsCollapsed)");
    expect(sidebarSource).toContain('mobileControlsCollapsed ? <PanelTopOpen size={16} /> : <PanelTopClose size={16} />');
    expect(sidebarSource.indexOf("setMobileControlsCollapsed(!mobileControlsCollapsed)")).toBeLessThan(
      sidebarSource.indexOf('data-sidebar-title=""'),
    );
    expect(sidebarSource).toContain('variant !== "mobile" || !mobileControlsCollapsed');
    expect(controlsSource).toContain("let collapsed = true");
    expect(quickTreeSource).toContain('controlsCollapsed && "hidden"');
    expect(recursiveTreeSource).toContain('controlsCollapsed && "hidden"');
    expect(quickTreeSource).toContain('(!controlsCollapsed || currentFolder)');
    expect(quickTreeSource).toContain('controlsCollapsed && "pt-1.5"');
    expect(recursiveTreeSource).toContain('controlsCollapsed && "pt-1.5"');
    expect(quickTreeSource).toContain('data-mobile-knowledge-tree-section-heading=""');
    expect(recursiveTreeSource).toContain('data-knowledge-tree-section-heading=""');
  });

  it("exposes the mobile rail preference in Settings → Preferences → Interface & layout", () => {
    expect(preferencesSource).toContain('anchorId="mobileRailHidden"');
    expect(preferencesSource).toContain("checked={device.mobileRailHidden}");
    expect(preferencesSource).toContain("onChange={device.setMobileRailHidden}");
  });

  it("shows the complete labeled shortcut rail in Android local mode", () => {
    // 模块清单在 builtinModules.ts，侧栏只按用户的顺序登记和渲染。
    expect(railSource).toContain("configurableItemById.set(id, { icon, labelKey, mode: id });");
    expect(railSource).not.toContain('item.mode === "favorites" || item.mode === "trash"');
    for (const mode of ["favorites", "files", "trash", "diary", "tasks", "mindmaps", "ai-chat", "shares"]) {
      expect(BUILTIN_MODULES).toHaveProperty([mode]);
    }
    expect(railSource).toContain('t("sidebar.loginAndSync")');
  });

  it("allows navigation sorting pointer events through Settings while retaining the drawer guard", () => {
    const settings = source("../SettingsModal.tsx");
    expect(settings).toContain('target.closest("[data-navigation-module-order-item]")');
    expect(settings).toContain('!target.closest("button,input,[role=switch]")');
    expect(settings).toContain("if (!sortable) e.stopPropagation();");
    expect(settings).toContain("onPointerDown={(e) => e.stopPropagation()}");
    expect(settings).toContain('data-swipe-blocker="settings-modal"');
  });

  it("keeps Settings reachable when the mobile rail is hidden", () => {
    expect(sidebarSource).toContain("const [mobileRailHidden, setMobileRailHidden] = useMobileRailHidden()");
    expect(sidebarSource).toContain("{mobileRailHidden && (");
    expect(sidebarSource).toContain('data-mobile-sidebar-settings=""');
    expect(sidebarSource).toContain('window.dispatchEvent(new CustomEvent("nowen:open-settings"))');
    expect(appSource).toContain('window.addEventListener("nowen:open-settings", onOpen)');
    // 9618598c9 给设置弹窗加了直达「导航与模块」的参数，JSX 拆成多行；这里只守住打开与关闭。
    expect(appSource).toMatch(/\{settingsOpen && \(?\s*<LoadOnDemand<SettingsModalProps>\s+id="settings"/);
    expect(appSource).toMatch(/onClose=\{\(\) => \{?\s*setSettingsOpen\(false\)/);
  });
});
