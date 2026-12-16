import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const runtimeSource = readFileSync(path.resolve(__dirname, "../KnowledgeTreeCreateMenuRuntime.tsx"), "utf8");
const menuSource = readFileSync(path.resolve(__dirname, "../KnowledgeTreeCreateDropdown.tsx"), "utf8");
const panelSource = readFileSync(path.resolve(__dirname, "../KnowledgeTreePanel.tsx"), "utf8");
const quickPanelSource = readFileSync(path.resolve(__dirname, "../MobileKnowledgeTreePanel.tsx"), "utf8");
const nodeMenuSource = readFileSync(path.resolve(__dirname, "../KnowledgeTreeNodeMenu.tsx"), "utf8");

describe("knowledge tree create naming", () => {
  it("hands dropdown selections to the inline naming draft before creating", () => {
    expect(runtimeSource).toContain("setCreateRequest({");
    expect(runtimeSource).toContain("<KnowledgeTreePanelBase {...props} createRequest={createRequest}");
    expect(runtimeSource).not.toContain("knowledgeTreeApi.create({");
    expect(panelSource).toContain("createRequest?: KnowledgeTreeInlineCreateRequest;");
    expect(panelSource).toContain("startInlineCreate(parent, createRequest.kind);");
  });

  it("offers Markdown, Word and WeChat article imports from the plus menu", () => {
    expect(menuSource).toContain('label: "knowledgeTreeUi.importMarkdown"');
    expect(menuSource).toContain('label: "knowledgeTreeUi.importWord"');
    expect(menuSource).toContain('label: "knowledgeTreeUi.importPpt"');
    expect(menuSource).toContain('label: "knowledgeTreeUi.importSheet"');
    expect(menuSource).toContain('label: "knowledgeTreeUi.importWechat"');
    expect(menuSource).toContain("knowledgeTreeUi.dropHint");
    expect(runtimeSource).toContain("setImportRequest({");
    expect(runtimeSource).toContain("importRequest={importRequest}");
    expect(panelSource).toContain("importRequest?: KnowledgeTreeImportRequest;");
    expect(panelSource).toContain("importWordIntoKnowledgeTree");
    expect(panelSource).toContain("importPptIntoKnowledgeTree");
    expect(panelSource).toContain("importSheetIntoKnowledgeTree");
    expect(panelSource).toContain("importMarkdownIntoKnowledgeTree");
    expect(panelSource).toContain("importWeChatArticleIntoKnowledgeTree");
    expect(quickPanelSource).toContain("importMarkdownIntoKnowledgeTree");
    expect(quickPanelSource).toContain("importSheetIntoKnowledgeTree");
  });

  it("adds child duplication to the plus menu while preserving the existing sibling duplicate action", () => {
    expect(menuSource).toContain("duplicateKnowledgeTreeNoteAsChild");
    expect(menuSource).toContain("resolveDuplicableKnowledgeTreeNote");
    expect(menuSource).toContain('<span>{t("note.contextMenu.duplicate")}</span>');
    expect(menuSource).toContain('toast.success(t("knowledgeTreeUi.copyCreated"))');
    expect(menuSource).toContain('reason: "note-duplicated-as-child"');

    // `...` / 右键菜单仍然使用原 duplicateNote 调用，保持创建到同级目录的历史行为。
    expect(nodeMenuSource).toContain('id: "duplicate"');
    expect(nodeMenuSource).toContain('case "duplicate": await duplicateCurrentNote(); break;');
    expect(nodeMenuSource).toContain("api.duplicateNote(node.resourceId)");
  });

  it("uses the tree-style anchored menu and inline naming in quick browse", () => {
    expect(menuSource).toContain("export function KnowledgeTreeCreateDropdown");
    expect(quickPanelSource).toContain("<KnowledgeTreeCreateDropdown");
    expect(quickPanelSource).toContain("data-mobile-knowledge-tree-inline-create");
    expect(quickPanelSource).toContain("startInlineCreate");
    expect(quickPanelSource).toContain("commitDraft");
    expect(quickPanelSource).not.toContain("const openCreateMenu = useCallback(async");
  });
});
