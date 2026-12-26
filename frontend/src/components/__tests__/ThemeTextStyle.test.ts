import { generateJSON, type JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { getTiptapExtensions, tiptapJsonToMarkdown } from "@/lib/contentFormat";
import { repairTiptapJson } from "@/lib/tiptapSchemaRepair";
import { tiptapToIr } from "@/office/serializers/tiptap-to-ir";

/** 旧版安卓上合并段落后，正文里留下的样式。 */
const THEME = { color: "var(--pm-text)", fontFamily: "var(--editor-font-family)", fontSize: "var(--editor-font-size, inherit)" };
const styled = (attrs: Record<string, string>) => ({
  type: "doc",
  content: [{
    type: "paragraph",
    content: [
      { type: "text", text: "上面" },
      { type: "text", text: "下面", marks: [{ type: "textStyle", attrs }] },
    ],
  }],
});

describe("正文里的主题样式", () => {
  it("转成 Markdown 时不带出主题的颜色和字号", () => {
    expect(tiptapJsonToMarkdown(styled(THEME)).trim()).toBe("上面下面");
  });

  it("打开笔记后不再保留，用户自己选的样式不受影响", () => {
    const opened = (attrs: Record<string, string>) => (repairTiptapJson(styled(attrs)) as JSONContent).content![0].content;
    expect(opened(THEME)).toEqual([{ type: "text", text: "上面下面" }]);
    const own = opened({ ...THEME, fontSize: "20px" })![1].marks![0].attrs!;
    expect(own.fontSize).toBe("20px");
    expect([own.color, own.fontFamily].filter(Boolean)).toEqual([]);
  });

  it("从网页内容读入时忽略主题样式", () => {
    const html = '<p>上面<span style="color: var(--pm-text); font-family: var(--editor-font-family); font-size: 20px;">下面</span></p>';
    const read = generateJSON(html, getTiptapExtensions()) as JSONContent;
    expect(read.content![0].content![1].marks).toEqual([{ type: "textStyle", attrs: { color: null, fontFamily: null, fontSize: "20px" } }]);
  });

  it("导出 Word 时不把主题变量当成字体名", async () => {
    const document = await tiptapToIr(styled(THEME));
    expect(JSON.stringify(document)).not.toContain("var(");
    expect(JSON.stringify(await tiptapToIr(styled({ fontFamily: "KaiTi" })))).toContain("KaiTi");
  });
});
