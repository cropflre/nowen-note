import { beforeEach, describe, expect, it } from "vitest";
import {
  clearCopilotHistory,
  computeInlineDiffSegments,
  deriveTitleFromMarkdown,
  extractTodosFromMarkdown,
  loadCopilotHistory,
  parseTitleAndTagsSuggestion,
  saveCopilotHistory,
  unwrapAssistantContentForInsert,
} from "@/lib/editorCopilot";

describe("editorCopilot helpers", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("parses Chinese and English title & tags suggestions", () => {
    expect(parseTitleAndTagsSuggestion("标题：性能优化实战指南\n标签：前端, 性能, Tiptap")).toEqual({
      title: "性能优化实战指南",
      tags: ["前端", "性能", "Tiptap"],
    });
    expect(parseTitleAndTagsSuggestion("Title: \"Release Notes\"\nTags: #mcp, #editor")).toEqual({
      title: "Release Notes",
      tags: ["mcp", "editor"],
    });
    expect(parseTitleAndTagsSuggestion("这是一段普通回复，没有标题和标签")).toBeNull();
  });

  it("unwraps outer markdown code fences cleanly when inserting into editor", () => {
    expect(unwrapAssistantContentForInsert("```markdown\n## 小结\n- 要点 1\n```")).toBe("## 小结\n- 要点 1");
    expect(unwrapAssistantContentForInsert("普通正文\n```ts\nconst a = 1;\n```")).toBe("普通正文\n```ts\nconst a = 1;\n```");
  });

  it("isolates persisted copilot history by account scope and noteId", () => {
    saveCopilotHistory("scope-a", "note-1", [
      { id: "1", role: "user", content: "润色一下", createdAt: 1 },
      { id: "2", role: "assistant", content: "润色结果", createdAt: 2 },
    ]);
    expect(loadCopilotHistory("scope-a", "note-1")).toHaveLength(2);
    expect(loadCopilotHistory("scope-b", "note-1")).toHaveLength(0);
    expect(loadCopilotHistory("scope-a", "note-2")).toHaveLength(0);
    clearCopilotHistory("scope-a", "note-1");
    expect(loadCopilotHistory("scope-a", "note-1")).toHaveLength(0);
  });

  it("extracts unchecked todos, derives titles and computes inline diff segments", () => {
    const md = [
      "## 行动清单",
      "- [ ] 完善 **AI 副驾** 单元测试",
      "- [x] 已完成事项应忽略",
      "* [ ] 补齐 `Cmd+J` 快捷键说明",
      "- [ ] 完善 **AI 副驾** 单元测试",
    ].join("\n");
    expect(extractTodosFromMarkdown(md)).toEqual([
      "完善 AI 副驾 单元测试",
      "补齐 Cmd+J 快捷键说明",
    ]);
    expect(deriveTitleFromMarkdown(md, "默认标题")).toBe("行动清单");

    const diff = computeInlineDiffSegments("第一行\n旧内容\n结尾", "第一行\n新内容\n结尾");
    expect(diff).toEqual([
      { type: "equal", text: "第一行" },
      { type: "del", text: "旧内容" },
      { type: "add", text: "新内容" },
      { type: "equal", text: "结尾" },
    ]);
  });
});
