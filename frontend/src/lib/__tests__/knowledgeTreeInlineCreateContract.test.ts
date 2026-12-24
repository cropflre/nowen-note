import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(relativeUrl: string) {
  return readFileSync(new URL(relativeUrl, import.meta.url), "utf8");
}

const zhCN = JSON.parse(source("../../i18n/locales/zh-CN.json"));

describe("knowledge tree inline create contract", () => {
  it("uses the row plus button for direct document creation", () => {
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    expect(panel).toContain('startInlineCreate(node, "note")');
    expect(panel).toContain('data-knowledge-tree-inline-create=""');
    expect(panel).toContain('title={t("auditI18n.newDocument")}');
    expect(zhCN.auditI18n.newDocument).toBe("新建文档");
    expect(panel).not.toContain('title: parent ? `在“${parent.title}”下新建`');
  });

  it("scrolls the inline create input into view after creation", () => {
    const panel = source("../../components/KnowledgeTreePanel.tsx");
    expect(panel).toContain('draftInputRef.current?.scrollIntoView({ block: "nearest" })');
  });

  it("keeps secondary creation and imports in compact submenus", () => {
    const menu = source("../../components/KnowledgeTreeNodeMenu.tsx");
    expect(menu).toContain('id: "create", label: t("note.contextMenu.create")');
    expect(zhCN.note.contextMenu.create).toBe("新建");
    expect(menu).toContain('id: "import", label: t("knowledgeTreeMenu.import")');
    expect(zhCN.knowledgeTreeMenu.import).toBe("导入");
    expect(menu).toContain('id: "import_word"');
    expect(menu).toContain('onCreate(node, "markdown")');
    expect(menu).not.toContain('title: "新建子文件夹"');
    expect(menu).not.toContain("newSubfolder");
  });
});
