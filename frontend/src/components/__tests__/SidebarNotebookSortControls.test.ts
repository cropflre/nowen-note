import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import zhCNMessages from "@/i18n/locales/zh-CN.json";

const sidebarSource = fs.readFileSync(
  path.resolve(__dirname, "..", "KnowledgeTreePanel.tsx"),
  "utf8",
);

describe("sidebar notebook sort controls", () => {
  it("keeps only the top-level sort control", () => {
    expect(zhCNMessages.noteList.sortBy).toBe("排序方式");
    expect(sidebarSource).toContain('sectionLabel: index === 0 ? t("noteList.sortBy") : undefined');
    expect(sidebarSource).toContain("saveKnowledgeTreeSortMode(option.value)");
    expect(sidebarSource).not.toContain("onSortMenuToggle");
    expect(sidebarSource).not.toContain("getNotebookSortPrefForParent");
  });
});
