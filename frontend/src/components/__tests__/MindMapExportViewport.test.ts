import { createAiProvenance } from "@/lib/aiContentProvenance";
import { assignMindMapNodeIds, markdownToMindMapData, mindMapDataToMarkdown, normalizeMindMapData } from "@/lib/mindmapTransform";
import { describe, expect, it } from "vitest";
import type { MindMapData } from "@/types";
import { buildMindMapExportSvg } from "../MindMapEditor";

describe("mind map export viewport", () => {
  it("exports every node and edge even when the saved viewport points at blank space", () => {
    const data: MindMapData = {
      root: {
        id: "root",
        text: "中心主题",
        children: [
          { id: "one", text: "主题一", children: [{ id: "child", text: "子主题", children: [] }] },
          { id: "two", text: "主题二", children: [] },
        ],
      },
      viewport: { x: 100_000, y: -100_000, zoom: 0.6, userSet: true },
    };
    const before = structuredClone(data);

    const offscreen = buildMindMapExportSvg(data);
    const centered = buildMindMapExportSvg({ ...data, viewport: { x: 0, y: 0, zoom: 1 } });

    expect(offscreen).toEqual(centered);
    expect(offscreen?.width).toBeGreaterThan(0);
    expect(offscreen?.height).toBeGreaterThan(0);
    expect(offscreen?.svgContent.match(/<rect /g)).toHaveLength(4);
    expect(offscreen?.svgContent.match(/<path /g)).toHaveLength(3);
    expect(offscreen?.svgContent).toContain("中心主题");
    expect(offscreen?.svgContent).toContain("子主题");
    expect(data).toEqual(before);
  });
});

it("keeps the declaration through map normalization, Markdown roundtrip and SVG export", () => {
  const aiProvenance = createAiProvenance("map-generation");
  const data = { root: { id: "root", text: "中心主题", children: [{ id: "child", text: "内容", children: [] }] }, aiProvenance };
  expect(assignMindMapNodeIds(normalizeMindMapData(data)).aiProvenance).toEqual(aiProvenance);
  const markdown = mindMapDataToMarkdown(data);
  expect(markdown).toContain('AIGC:\n  Label: "1"');
  expect(markdownToMindMapData(markdown).aiProvenance).toEqual(aiProvenance);
  const labeled = buildMindMapExportSvg(data)!;
  const manual = buildMindMapExportSvg({ root: data.root })!;
  const xml = new DOMParser().parseFromString(labeled.svgContent, "image/svg+xml");
  expect(xml.querySelector("parsererror")).toBeNull();
  expect(labeled.height).toBeGreaterThan(manual.height);
  expect(labeled.width).toBe(manual.width);
  expect(xml.querySelector("metadata")?.textContent).toContain("map-generation");
  expect(labeled.svgContent).toContain("AI 生成内容");
  expect(labeled.svgContent).toContain("内容");
  expect(manual.svgContent).not.toContain("AIGC");
});

describe("mind map export content", () => {
  const node = (id: string, text: string, extra: Partial<MindMapData["root"]> = {}) => ({ id, text, children: [], ...extra });
  const parse = (data: MindMapData) => {
    const xml = new DOMParser().parseFromString(buildMindMapExportSvg(data)!.svgContent, "image/svg+xml");
    expect(xml.querySelector("parsererror")).toBeNull();
    return xml;
  };

  it("keeps node colors, markers, relations and boundaries", () => {
    const xml = parse({
      root: node("root", "中心主题", {
        children: [
          node("a", "物料区", { style: { bg: "#fef2f2", color: "#374151", border: "#fecaca" }, markers: ["priority:1"] }),
          node("b", "投料区"),
        ],
      }),
      relations: [{
        id: "r", fromId: "a", toId: "b", label: "转移溢流", color: "#8b5cf6", line: "solid",
        route: "orthogonal", fromSide: "right", toSide: "right",
      }],
      boundaries: [{ id: "x", nodeIds: ["a", "b"], color: "#22c55e", label: "产线" }],
    });
    expect(xml.querySelector('[data-mindmap-node-id="a"] rect')!.getAttribute("fill")).toBe("#fef2f2");
    expect(xml.querySelector('[data-mindmap-marker="priority:1"]')).not.toBeNull();
    expect(xml.querySelector('path[stroke="#8b5cf6"]')).not.toBeNull();
    expect(xml.querySelector('rect[stroke="#22c55e"]')).not.toBeNull();
    const texts = Array.from(xml.querySelectorAll("text")).map((text) => text.textContent);
    expect(texts).toEqual(expect.arrayContaining(["转移溢流", "产线", "物料区", "投料区"]));
    // 放大导出 PNG 时线条要跟着变粗。
    expect(xml.querySelector("[vector-effect]")).toBeNull();
  });

  it("uses the left-right layout shown in the editor", () => {
    const data: MindMapData = { root: node("root", "Root", { children: [node("a", "A"), node("b", "B")] }), layout: "left-right" };
    const xml = parse(data);
    const x = (id: string) => Number(xml.querySelector(`[data-mindmap-node-id="${id}"] rect`)!.getAttribute("x"));
    expect(x("a")).toBeGreaterThan(x("root"));
    expect(x("b")).toBeLessThan(x("root"));
  });

  it("does not drop nodes or shorten text", () => {
    const longText = "这是一段明显超过默认最大宽度的长文字，导出时必须完整显示出来，不能变成省略号";
    const children = Array.from({ length: 1100 }, (_, index) => node(`n${index}`, index === 0 ? longText : `节点 ${index}`));
    const svg = buildMindMapExportSvg({ root: node("root", "Root", { children }) })!.svgContent;
    expect(svg.match(/<rect /g)).toHaveLength(1101);
    expect(svg).toContain(`>${longText}</text>`);
    expect(svg).not.toContain("…");
  });

  it("keeps the root card but removes descendant cards in the minimal style", () => {
    const styled = { bg: "#fef2f2", color: "#ef4444", border: "#fecaca" };
    const xml = parse({
      root: node("root", "Root", { children: [node("a", "Child", { style: styled })] }),
      appearance: { nodeStyle: "minimal" },
    });
    expect(xml.querySelector('[data-mindmap-node-id="root"] rect')!.getAttribute("fill")).toBe("#6366f1");
    const child = xml.querySelector('[data-mindmap-node-id="a"]')!;
    expect(child.querySelector("rect")!.getAttribute("fill")).toBe("transparent");
    expect(child.querySelector("rect")!.getAttribute("stroke")).toBe("none");
    expect(child.querySelector("text")!.getAttribute("fill")).toBe("#374151");
  });
});
