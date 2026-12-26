import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROW_MENU_BUTTON } from "@/hooks/useTreeRowFocus";

const sidebarSource = readFileSync(path.resolve(__dirname, "../Sidebar.tsx"), "utf8");
const quickPanelSource = readFileSync(path.resolve(__dirname, "../MobileKnowledgeTreePanel.tsx"), "utf8");
const treePanelSource = readFileSync(path.resolve(__dirname, "../KnowledgeTreePanel.tsx"), "utf8");
const treeSortSource = readFileSync(path.resolve(__dirname, "../../lib/knowledgeTreeSort.ts"), "utf8");
const expansionSource = readFileSync(path.resolve(__dirname, "../../lib/knowledgeTreeExpansion.ts"), "utf8");
const preferencesSource = readFileSync(path.resolve(__dirname, "../settings/preferences/PreferencesPanel.tsx"), "utf8");
const layoutPreferencesSource = readFileSync(path.resolve(__dirname, "../settings/preferences/useDeviceLayoutPreferences.ts"), "utf8");
const modeSource = readFileSync(path.resolve(__dirname, "../../lib/mobileKnowledgeTreeViewMode.ts"), "utf8");
const zhSource = readFileSync(path.resolve(__dirname, "../../i18n/locales/zh-CN.json"), "utf8");
// 界面文案已改走 i18n：源码断言翻译键，zh-CN 断言用户看到的中文
const zhAudit = JSON.parse(zhSource).auditI18n as Record<string, string>;

describe("desktop knowledge tree browsing mode", () => {
  it("defaults desktop to the recursive tree and persists independently from mobile", () => {
    expect(modeSource).toContain('export type DesktopKnowledgeTreeViewMode = "quick" | "tree"');
    expect(modeSource).toContain('DESKTOP_KNOWLEDGE_TREE_VIEW_MODE_STORAGE_KEY = "nowen.desktopKnowledgeTree.viewMode.v1"');
    expect(modeSource).toContain('return value && DESKTOP_VALID_MODES.has(value) ? value : "tree"');
    expect(modeSource).toContain("DESKTOP_KNOWLEDGE_TREE_VIEW_MODE_CHANGED_EVENT");
  });

  it("places the desktop quick-browse switch in Settings → Preferences → Interface & layout", () => {
    expect(layoutPreferencesSource).toContain('const nextMode: DesktopKnowledgeTreeViewMode = quickEnabled ? "quick" : "tree"');
    expect(layoutPreferencesSource).toContain("saveDesktopKnowledgeTreeViewMode(nextMode)");
    expect(preferencesSource).toContain('anchorId="desktopKnowledgeTreeMode"');
    expect(preferencesSource).toContain("checked={device.desktopQuickBrowse}");
    expect(JSON.parse(zhSource).preferences.items.desktopKnowledgeTreeMode.title).toBe("快捷浏览");
  });

  it("switches only the desktop sidebar surface", () => {
    expect(sidebarSource).toContain("loadDesktopKnowledgeTreeViewMode");
    expect(sidebarSource).toContain('desktopKnowledgeTreeMode === "quick"');
    expect(sidebarSource).toContain('<MobileKnowledgeTreePanel variant="desktop" />');
    expect(sidebarSource).toContain('<KnowledgeTreePanel variant="desktop" />');
    expect(quickPanelSource).toContain('variant = "mobile"');
    expect(quickPanelSource).toContain('data-nowen-desktop-knowledge-tree={variant === "desktop" ? "quick-navigation" : undefined}');
  });

  it("keeps user expansion state authoritative across refreshes and remounts", () => {
    expect(treePanelSource).toContain("useSyncExternalStore");
    expect(treePanelSource).toContain("initializeKnowledgeTreeExpansion");
    expect(treePanelSource).not.toContain("ancestorIds.add(parent.id)");
    expect(expansionSource).toContain("hasUserHistory");
    expect(expansionSource).toContain("getKnowledgeTreeExpansionScope");
    expect(expansionSource).toContain("saveKnowledgeTreeExpansion");
  });

  it("supports choosing how many tree levels are visible", () => {
    expect(treePanelSource).toContain("buildKnowledgeTreeExpandedIdsForDepth");
    expect(treePanelSource).toContain('data-knowledge-tree-depth-control=""');
    expect(treePanelSource).toContain('value: "depth:1"');
    expect(treePanelSource).toContain('value: "depth:2"');
    expect(treePanelSource).toContain('value: "depth:3"');
    expect(treePanelSource).toContain('value: "depth:all"');
    expect(expansionSource).toContain("buildKnowledgeTreeExpandedIdsForDepth");
  });

  it("records tree-view opens for the shared recent list", () => {
    expect(treePanelSource).toContain("saveMobileKnowledgeTreeRecentEntries");
    expect(treePanelSource).toContain("rememberOpened(node.id)");
  });

  it("shows the Ctrl+K search hint only in desktop quick browse", () => {
    expect(quickPanelSource).toContain('variant === "desktop" && (');
    expect(quickPanelSource).toContain('aria-label={t("auditI18n.searchShortcut")}');
    expect(zhAudit.searchShortcut).toBe("快捷键 Ctrl+K");
    expect(quickPanelSource).toContain("Ctrl K");
  });

  it("reveals quick-browse row actions only on hover or keyboard focus outside mobile", () => {
    expect(quickPanelSource).toContain('const actionVisibility = variant === "mobile" ? "flex" : "hidden group-hover:flex";');
    expect(quickPanelSource).toContain('const effectiveActionVisibility = multiSelectMode ? "hidden" : actionVisibility;');
    expect(quickPanelSource.match(/effectiveActionVisibility/g)?.length).toBeGreaterThanOrEqual(2);
    // “更多”平时收成看不见的一点，不能不渲染，否则键盘走不到。
    expect(quickPanelSource).toContain('multiSelectMode ? "hidden" : variant === "mobile" ? "flex" : ROW_MENU_BUTTON');
    expect(ROW_MENU_BUTTON).toContain("group-[:not(:hover):not(:focus-within)]:sr-only");
  });

  it("keeps desktop quick-browse hover rows limited to create and more actions", () => {
    expect(quickPanelSource).toContain('const desktopHoverHidden = variant === "desktop" ? "[@media(hover:hover)]:group-hover:hidden" : "";');
    expect(quickPanelSource.match(/desktopHoverHidden/g)?.length).toBeGreaterThanOrEqual(6);
  });

  it("applies pinned priority while building recursive tree sibling groups", () => {
    // 同级排序已统一到 compareKnowledgeTreeManualOrder（目录树、笔记列表与公开笔记本共用），其内部先比较置顶优先级
    expect(treePanelSource).toContain("siblings.sort(compareKnowledgeTreeManualOrder)");
    expect(treeSortSource).toMatch(/export function compareKnowledgeTreeManualOrder[\s\S]*?compareKnowledgeTreePinnedPriority\(a, b\)/);
  });

  it("shows the current workspace notebook count in both desktop tree modes", () => {
    expect(treePanelSource).toContain('data-knowledge-tree-notebook-count=""');
    expect(quickPanelSource).toContain('data-mobile-knowledge-tree-notebook-count=""');
    expect(treePanelSource).toContain('aria-label={t("auditI18n.notebookCount", { count: ownedNotebookCount })}');
    expect(quickPanelSource).toContain('aria-label={t("auditI18n.notebookCount", { count: ownedNotebookCount })}');
    expect(zhAudit.notebookCount).toBe("当前空间共 {{count}} 个笔记本");
  });

  it("shows descendant note counts on first-level directory rows", () => {
    expect(treePanelSource).toContain('data-knowledge-tree-first-level-note-count=""');
    expect(quickPanelSource).toContain('data-mobile-knowledge-tree-first-level-note-count=""');
    expect(treePanelSource).toContain("buildFirstLevelNoteCounts(nodes)");
    expect(quickPanelSource).toContain("buildFirstLevelNoteCounts(nodes)");
  });

  it("hides first-level note counts on mouse hover only", () => {
    expect(treePanelSource).toContain("[@media(hover:hover)]:group-hover:opacity-0");
    expect(quickPanelSource).toContain("[@media(hover:hover)]:group-hover:opacity-0");
  });

  it("uses tighter spacing for the mobile recursive tree", () => {
    expect(treePanelSource).toContain('const treeIndent = variant === "mobile" ? 12 : 16;');
    expect(treePanelSource).toContain('variant === "mobile" ? "h-8 w-5" : "h-7 w-5"');
    expect(treePanelSource).toContain('variant === "mobile" ? "gap-1.5 py-1 text-[13px] leading-5" : classicText ? "gap-1.5 py-1.5 text-xs" : "gap-1.5 py-1.5 text-sm leading-5"');
  });
});
