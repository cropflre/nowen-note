import { describe, expect, it } from "vitest";
import { buildDiaryContentFromSelection } from "../forwardToDiary";

describe("buildDiaryContentFromSelection", () => {
  it("formats trimmed selection with note title attribution", () => {
    expect(buildDiaryContentFromSelection("  第一段\r\n\r\n\r\n第二段  ", "读书笔记")).toBe(
      "第一段\n\n第二段\n\n—— 摘自《读书笔记》",
    );
  });

  it("omits attribution when note title is empty and returns empty for blank selection", () => {
    expect(buildDiaryContentFromSelection("只有正文", "   ")).toBe("只有正文");
    expect(buildDiaryContentFromSelection("   \n\t  ", "任意标题")).toBe("");
  });

  it("truncates overly long selection cleanly", () => {
    const longText = "a".repeat(4500);
    const result = buildDiaryContentFromSelection(longText, null);
    expect(result.length).toBe(4001);
    expect(result.endsWith("…")).toBe(true);
  });
});
