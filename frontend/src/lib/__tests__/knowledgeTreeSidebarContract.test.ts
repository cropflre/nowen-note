import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(relativeUrl: string) {
  return readFileSync(new URL(relativeUrl, import.meta.url), "utf8");
}

// 界面文案已改走 i18n：源码断言翻译键，zh-CN 断言用户看到的中文
const zhAudit = JSON.parse(source("../../i18n/locales/zh-CN.json")).auditI18n as Record<string, string>;

describe("knowledge tree sidebar contract", () => {
  it("uses the unified tree as the only Sidebar hierarchy", () => {
    const sidebar = source("../../components/Sidebar.tsx");
    expect(sidebar).toContain("import KnowledgeTreePanel");
    expect(sidebar).toContain("<KnowledgeTreePanel");
    expect(sidebar).not.toContain("sidebarTreeMode");
    expect(sidebar).not.toContain("SharedNotebookTree");
    expect(sidebar).not.toContain("getSharedNotebooks");
    expect(sidebar).not.toContain("兼容模式");
    expect(sidebar).not.toContain("buildNotebookTree");
    expect(sidebar).not.toContain("NotebookTreeItem");
  });

  it("does not render the former floating drawer launcher", () => {
    const drawer = source("../../components/KnowledgeTreeDrawer.tsx");
    expect(drawer).not.toContain("createPortal");
    expect(drawer).not.toContain("fixed bottom-4");
    expect(drawer).toContain("must not render a second drawer");
  });

  it("keeps loading recovery inside one embedded panel without a legacy fallback", () => {
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    const mobilePanel = source("../../components/MobileKnowledgeTreePanel.tsx");
    expect(panel).toContain('data-nowen-knowledge-tree="embedded"');
    expect(panel).toContain("useKnowledgeTreeReload(variant, surfaceActive, onTreeLoaded)");
    expect(mobilePanel).toContain("useKnowledgeTreeReload(variant, surfaceActive, onTreeLoaded)");
    expect(source("../../hooks/useKnowledgeTreeReload.ts")).toContain("loadKnowledgeTreeOnEntry(load)");
    expect(panel).toContain('{t("auditI18n.contentUnavailable")}');
    expect(panel).toContain('{t("auditI18n.reload")}');
    expect(zhAudit).toMatchObject({ contentUnavailable: "内容暂时未加载", reload: "重新加载" });
    expect(panel).toContain("return !descendantsOf(source.id, allChildren).has(target.id);");
    expect(panel).not.toContain("onRequestLegacy");
    expect(panel).not.toContain("使用旧树");
    expect(panel).toContain("KnowledgeTreeNodeMenu");
    expect(panel).toContain("onContextMenu");
    expect(panel).toContain("onTouchStart");
  });

  it("loads and focuses only the currently visible desktop or mobile tree", () => {
    const sidebar = source("../../components/Sidebar.tsx");
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    expect(sidebar).toMatch(/(?:sidebarRootRef|rootRef)\.current/);
    expect(sidebar).toContain("root.getClientRects().length === 0");
    expect(panel).toContain("useActiveSidebarSurface");
    expect(panel).toContain('data-sidebar-surface-active={surfaceActive ? "true" : "false"}');
    expect(panel).toContain("if (!surfaceActive) return");
  });

  it("separates folder selection from the disclosure arrow in three-column navigation", () => {
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    const noteList = source("../../components/noteList/useNoteListQuery.ts");

    expect(panel).toContain('action: "select" | "toggle"');
    expect(panel).toContain('setPendingFolderAction({ nodeId: node.id, action: "select" })');
    expect(panel).toContain('setPendingFolderAction({ nodeId: node.id, action: "toggle" })');
    expect(panel).toContain("actions.setSelectedNotebook(node.resourceId)");
    expect(panel).toContain('actions.setViewMode("notebook")');
    expect(panel).toContain("selectFolder(node)");
    expect(panel).toContain("state.selectedNotebookId === node.resourceId");
    expect(panel).toContain("onClick={() => hasChildren && void toggleDisclosure(node)}");
    expect(noteList).toContain('includeDescendants: "0"');
  });

  it("keeps pinned and favorite note states visible beside the tree title", () => {
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    expect(panel).toContain('aria-label={t("auditI18n.pinned")}');
    expect(panel).toContain('aria-label={t("auditI18n.favorited")}');
    expect(zhAudit).toMatchObject({ pinned: "已置顶", favorited: "已收藏" });
    expect(panel).toContain("node.isPinned === 1");
    expect(panel).toContain("node.isFavorite === 1");
  });

  it("updates tree note status immediately after a successful menu action", () => {
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    const menu = source("../../components/KnowledgeTreeNodeMenu.tsx");
    expect(panel).toContain("onNotePatched={patchNoteStatus}");
    expect(menu).toContain("onNotePatched(node.id, patch)");
  });

  it("keeps All Notes in primary navigation and tree creation actions in the toolbar", () => {
    const runtime = source("../../components/KnowledgeTreeCreateMenuRuntime.tsx");
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    const rail = source("../../components/NavRail.tsx");

    expect(runtime).not.toContain("AllNotesEntry");
    expect(runtime).not.toContain("ensureAllNotesHost");
    expect(panel).not.toContain("data-knowledge-tree-all-notes-host");
    expect(panel).toContain("{compactToolbar && compactActionButtons}");
    expect(panel).toContain('title={t("auditI18n.newRootFolder")}');
    expect(panel).toContain('aria-label={t("auditI18n.moreTreeActions")}');
    expect(zhAudit).toMatchObject({ newRootFolder: "新建根文件夹", moreTreeActions: "更多目录操作" });
    // 9618598c9 起全部笔记和其它侧栏入口一样按用户顺序渲染：无条件登记，再统一交给 renderItem。
    expect(rail).toMatch(/^\s*configurableItemById\.set\(id, \{ icon, labelKey, mode: id \}\);$/m);
    expect(rail).toContain("return item ? renderItem(item) : null;");
  });

  it("applies an unmistakably compact mobile density with a safe fallback", () => {
    const main = source("../../main.tsx");
    const compactCss = source("../../mobile-knowledge-tree-compact.css");
    const bridge = source("../../components/SidebarSearchExperienceBridge.tsx");
    const panel = source("../../components/KnowledgeTreePanel.tsx");

    expect(main).toContain('import "./mobile-knowledge-tree-compact.css"');
    expect(main).not.toContain('import "./desktop-knowledge-tree-compact.css"');
    expect(bridge).toContain('variant="mobile"');
    expect(bridge).toContain('className={compact ? "nowen-mobile-tree-density" : undefined}');
    expect(compactCss).toContain(".nowen-mobile-tree-density");

    // Compact rows keep the fixed font while preserving touch-safe targets.
    expect(compactCss).toContain("--nowen-mobile-tree-root-folder-row-height: 32px");
    expect(compactCss).toContain("--nowen-mobile-tree-folder-row-height: 30px");
    expect(compactCss).toContain("--nowen-mobile-tree-note-row-height: 28px");
    expect(compactCss).toContain("font-size: 11px !important");
    expect(compactCss).toContain("line-height: 14px !important");
    expect(compactCss).toContain("padding: 0 !important");

    // Browsers without :has() still receive the compact baseline.
    expect(compactCss).toMatch(/\[data-knowledge-tree-node-id\]\s*\{[\s\S]*min-height:\s*var\(--nowen-mobile-tree-note-row-height\)\s*!important/);
    expect(compactCss).toContain("svg.lucide-folder");
    expect(compactCss).toContain("[data-knowledge-tree-section] > div > [data-knowledge-tree-node-id]:has");
    expect(compactCss).toContain("[data-knowledge-tree-section-heading]");
    expect(compactCss).not.toContain("[data-knowledge-tree-section] > div:first-child");
    expect(compactCss).toContain("touch-action: manipulation");
    expect(compactCss).not.toContain("data-mobile-knowledge-tree-classic-slot");
    expect(compactCss).not.toContain("data-sidebar-variant");
    expect(compactCss).not.toContain("@media (max-width: 767px)");

    // Existing interaction and title/status behavior must remain intact.
    expect(panel).toContain("onClick={() => hasChildren && void toggleDisclosure(node)}");
    expect(panel).toContain('className="flex min-w-0 flex-1 items-center gap-1"');
    expect(panel).toContain("{firstLevelNoteCount}");
    expect(panel).toContain('aria-label={t("knowledgeTreeUi.createUnder", { title: node.title })}');
    expect(panel).toContain('title={t("auditI18n.more")}');
    expect(panel).toContain('aria-label={t("auditI18n.pinned")}');
    expect(panel).toContain('aria-label={t("auditI18n.favorited")}');
    expect(zhAudit.more).toBe("更多");
  });

  it("keeps WorkspaceSwitcher dropdown above embedded tree move panels without trapping ContextMenu", () => {
    const sidebar = source("../../components/Sidebar.tsx");
    const switcher = source("../../components/WorkspaceSwitcher.tsx");
    const desktopTree = source("../../components/KnowledgeTreePanel.tsx");
    const mobileTree = source("../../components/MobileKnowledgeTreePanel.tsx");
    const batchActions = source("../../components/KnowledgeTreeBatchActions.tsx");

    expect(sidebar).not.toContain("z-0 isolate");
    expect(switcher).toContain("z-50");
    expect(desktopTree).toContain('data-knowledge-tree-move-panel="" className="absolute inset-0 z-30');
    expect(mobileTree).toContain('className="absolute inset-0 z-30 flex flex-col bg-app-sidebar"');
    expect(batchActions).toContain('data-knowledge-tree-batch-move-panel="" className="absolute inset-0 z-30');
  });

  it("places desktop directory refresh in the Content header and keeps mobile refresh in the overflow menu", () => {
    const sidebar = source("../../components/Sidebar.tsx");
    const desktopTree = source("../../components/KnowledgeTreePanel.tsx");
    const mobileTree = source("../../components/MobileKnowledgeTreePanel.tsx");

    expect(sidebar).toContain('data-sidebar-refresh-tree=""');
    expect(sidebar).toContain('title={t("auditI18n.refreshDirectory")}');
    expect(zhAudit.refreshDirectory).toBe("刷新目录");
    expect(desktopTree).not.toContain('title={t("auditI18n.refreshTree")}');
    expect(mobileTree).not.toContain('title={t("auditI18n.refreshContent")}');
    expect(desktopTree).toContain('variant === "mobile"\n              ? [\n                { value: "refresh", label: t("auditI18n.refreshDirectory") }');
    expect(mobileTree).toContain('value: "refresh",\n                  label: t("auditI18n.refreshDirectory")');
  });
});
