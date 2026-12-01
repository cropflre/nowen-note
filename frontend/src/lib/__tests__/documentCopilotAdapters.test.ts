import { describe, expect, it } from "vitest";
import {
  appendChildrenToMindMapNode,
  applyMarkdownTableToExcelSnapshot,
  parseMarkdownOutlineToMindMapChildren,
  parseMarkdownTableRows,
  serializeMindMapToOutline,
  summarizeExcelSnapshotForAi,
} from "@/lib/documentCopilotAdapters";
import type { ExcelSnapshot } from "@/lib/excelSaveController";
import type { MindMapNode } from "@/types";

describe("Excel copilot adapters", () => {
  const sampleWorkbook: ExcelSnapshot = {
    id: "wb-1",
    name: "预算表",
    sheetOrder: ["s1"],
    sheets: {
      s1: {
        id: "s1",
        name: "Q1",
        rowCount: 50,
        columnCount: 10,
        cellData: {
          "0": { "0": { v: "项目" }, "1": { v: "预算" } },
          "1": { "0": { v: "服务器" }, "1": { v: 1200 } },
        },
        mergeData: [],
      },
    },
  };

  it("summarizes Univer snapshot into readable Markdown preview for AI", () => {
    const md = summarizeExcelSnapshotForAi(sampleWorkbook);
    expect(md).toContain("### 工作表：Q1");
    expect(md).toContain("| 项目 | 预算 |");
    expect(md).toContain("| 服务器 | 1200 |");
  });

  it("parses Markdown tables and writes numbers and formulas into ExcelSnapshot", () => {
    const aiReply = [
      "以下是补全后的预算表：",
      "| 项目 | 金额 | 备注 |",
      "| --- | ---: | --- |",
      "| 域名 | 150 | 年费 |",
      "| 合计 | =SUM(B2:B3) | 自动汇总 |",
    ].join("\n");

    const rows = parseMarkdownTableRows(aiReply);
    expect(rows).toEqual([
      ["项目", "金额", "备注"],
      ["域名", "150", "年费"],
      ["合计", "=SUM(B2:B3)", "自动汇总"],
    ]);

    const appended = applyMarkdownTableToExcelSnapshot(sampleWorkbook, rows, "append", "s1") as any;
    expect(appended.sheets.s1.cellData["3"]["0"]).toEqual({ v: "项目" });
    expect(appended.sheets.s1.cellData["4"]["1"]).toEqual({ v: 150 });
    expect(appended.sheets.s1.cellData["5"]["1"]).toEqual({ f: "=SUM(B2:B3)" });

    const withNewSheet = applyMarkdownTableToExcelSnapshot(sampleWorkbook, rows, "new_sheet") as any;
    expect(withNewSheet.sheetOrder).toHaveLength(2);
    const createdId = withNewSheet.sheetOrder[1];
    expect(withNewSheet.sheets[createdId].cellData["2"]["1"]).toEqual({ f: "=SUM(B2:B3)" });
  });
});

describe("MindMap copilot adapters", () => {
  const root: MindMapNode = {
    id: "root",
    text: "产品规划",
    children: [
      { id: "n1", text: "核心功能", children: [] },
      { id: "n2", text: "推广计划", children: [] },
    ],
  };

  it("serializes mind map tree with selected node marker", () => {
    const outline = serializeMindMapToOutline(root, "n1");
    expect(outline).toContain("- 产品规划");
    expect(outline).toContain("  - 核心功能 [当前选中]");
    expect(outline).toContain("  - 推广计划");
  });

  it("parses indented Markdown lists into nested MindMapNode branches and appends cleanly", () => {
    const md = [
      "- **多文档协作**",
      "  - Word 排版增强",
      "  - Excel 公式分析",
      "- AI 副驾",
      "  - 划词润色",
    ].join("\n");

    const branches = parseMarkdownOutlineToMindMapChildren(md);
    expect(branches).toHaveLength(2);
    expect(branches[0].text).toBe("多文档协作");
    expect(branches[0].children.map((c) => c.text)).toEqual(["Word 排版增强", "Excel 公式分析"]);
    expect(branches[1].text).toBe("AI 副驾");

    const updated = appendChildrenToMindMapNode(root, "n1", branches);
    expect(updated.children[0].children).toHaveLength(2);
    expect(updated.children[0].children[0].text).toBe("多文档协作");
    // 原树保持不可变
    expect(root.children[0].children).toHaveLength(0);
  });
});
