import { describe, expect, it } from "vitest";
import {
  detectSegmentLang,
  extractReadableSegments,
  stripNonReadableContent,
} from "@/lib/readAloud";

describe("readAloud (Issue #336)", () => {
  it("strips fenced mermaid/code blocks, URLs, and markdown syntax", () => {
    const raw = [
      "# 项目计划",
      "",
      "请查看 [官方说明](https://example.com/docs) 与 https://raw.example.com/a.png 。",
      "",
      "```mermaid",
      "flowchart TD",
      "  A[开始] --> B[结束]",
      "```",
      "",
      "- **第一点**：按时交付。",
    ].join("\n");

    const cleaned = stripNonReadableContent(raw);
    expect(cleaned).toContain("项目计划");
    expect(cleaned).toContain("官方说明");
    expect(cleaned).toContain("第一点：按时交付。");
    expect(cleaned).not.toContain("flowchart TD");
    expect(cleaned).not.toContain("https://");
    expect(cleaned).not.toContain("```");
  });

  it("splits long paragraphs into short queueable segments and skips bare mermaid lines", () => {
    const longSentence = "这是一段很长的测试文字，".repeat(18);
    const segments = extractReadableSegments(
      "周报标题",
      `第一句完成！第二句继续？\nflowchart TD\n${longSentence}`,
    );

    expect(segments[0]).toBe("周报标题");
    expect(segments[1]).toBe("第一句完成！");
    expect(segments[2]).toBe("第二句继续？");
    expect(segments.some((s) => s.includes("flowchart"))).toBe(false);
    expect(segments.every((s) => s.length <= 120)).toBe(true);
  });

  it("detects zh-CN vs en-US per segment", () => {
    expect(detectSegmentLang("你好世界 Hello")).toBe("zh-CN");
    expect(detectSegmentLang("Hello world 123")).toBe("en-US");
  });
});
