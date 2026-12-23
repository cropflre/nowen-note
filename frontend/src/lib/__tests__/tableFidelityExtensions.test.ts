import { generateHTML, generateJSON, type JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import "@/lib/imageNodeTransformBootstrap";
import { tiptapExtensions } from "@/lib/importService";
import { repairTiptapJson } from "@/lib/tiptapSchemaRepair";

describe("TableFidelityExtension", () => {
  it("normalizes numeric SiYuan alignment values and renders visible cell alignment", () => {
    const input = {
      type: "doc",
      content: [{
        type: "table",
        attrs: {
          tableAligns: [1, 2, 3],
          colgroup: [{ width: 120 }, { width: 180 }, { width: 240 }],
        },
        content: [{
          type: "tableRow",
          content: [{
            type: "tableCell",
            attrs: {
              colspan: 1,
              rowspan: 1,
              colwidth: [120],
              align: 2,
            },
            content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }],
          }],
        }],
      }],
    } as any;

    const repaired = repairTiptapJson(input) as any;
    const table = repaired.content?.[0];
    const cell = table?.content?.[0]?.content?.[0];

    expect(table?.attrs?.tableAligns).toEqual(["left", "center", "right"]);
    expect(table?.attrs?.colgroup).toEqual([{ width: 120 }, { width: 180 }, { width: 240 }]);
    expect(cell?.attrs?.align).toBe("center");

    const html = generateHTML(repaired, tiptapExtensions);
    expect(html).toContain("data-nowen-table-aligns");
    expect(html).toMatch(/text-align:\s*center/i);
    expect(html).not.toContain('align="2"');
  });

  it("round-trips cell backgrounds through repair, HTML and paste parsing", () => {
    const cell = (type: string, attrs: Record<string, unknown>) => ({ type, attrs, content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] });
    const input = { type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [
      cell("tableHeader", { backgroundColor: "blue" }),
      cell("tableCell", { backgroundColor: "#fff2cc" }),
      cell("tableCell", { backgroundColor: "red;position:fixed" }),
      cell("tableCell", {}),
    ] }] }] };
    const backgrounds = (doc: JSONContent) => doc.content?.[0].content?.[0].content?.map((item) => item.attrs?.backgroundColor ?? null);

    const repaired = repairTiptapJson(input) as JSONContent;
    const html = generateHTML(repaired, tiptapExtensions);
    expect(html).toContain('data-nowen-cell-bg="blue"');
    expect(html).toContain("var(--nowen-cell-bg-blue");
    expect(html).not.toContain("position:fixed");
    expect(backgrounds(generateJSON(html, tiptapExtensions))).toEqual(["blue", "#fff2cc", null, null]);

    const pasted = '<table><tr><td style="background:rgb(255, 242, 204)">a</td><td bgcolor="#FFFFFF">b</td><td style="background:url(x)">c</td></tr></table>';
    expect(backgrounds(generateJSON(pasted, tiptapExtensions))).toEqual(["#fff2cc", null, null]);
  });
});
