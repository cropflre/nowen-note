import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { MindMapData, MindMapRelation } from "@/types";
import {
  buildMindMapSnapshot,
  mindMapSnapshotToSvg,
} from "@/lib/mindMapSnapshot";

const fixture = (name: string) => readFileSync(resolve(process.cwd(), "src/lib/__tests__/fixtures", name), "utf8");

/** 增强标记和关系线之前就能保存出来的导图，覆盖节点颜色、宽度、折叠、关系线和外框。 */
function legacyMap(): MindMapData {
  return {
    root: {
      id: "root",
      text: "中心主题",
      style: { bg: "#10b981", color: "#fff", border: "#059669" },
      children: [
        { id: "a", text: "分支 A <1>", width: 160, children: [{ id: "a1", text: "这是一个比较长的子主题文字，用来触发省略号截断显示效果", children: [] }] },
        { id: "b", text: "分支 B", collapsed: true, children: [{ id: "b1", text: "隐藏", children: [] }] },
        { id: "c", text: "Branch C", style: { bg: "#fef2f2", color: "#374151", border: "#fecaca" }, children: [] },
      ],
    },
    relations: [{ id: "r1", fromId: "a1", toId: "c", label: "转移 & 溢流" }, { id: "r2", fromId: "a", toId: "c" }, { id: "r3", fromId: "a", toId: "b1" }],
    boundaries: [{ id: "bd", nodeIds: ["a", "a1"], color: "#22c55e", label: "范围" }, { id: "bd2", nodeIds: ["b", "b1"], color: "#ef4444" }],
  };
}

function parseSvg(svg: string): Document {
  const xml = new DOMParser().parseFromString(svg, "image/svg+xml");
  expect(xml.querySelector("parsererror")).toBeNull();
  return xml;
}

function map(children: MindMapData["root"]["children"], layout?: MindMapData["layout"]): MindMapData {
  return {
    root: { id: "root", text: "Root", children },
    layout,
  };
}

describe("mind map static snapshot", () => {
  it("lays out a normal tree and preserves edges", () => {
    const snapshot = buildMindMapSnapshot(map([
      {
        id: "a",
        text: "A",
        children: [{ id: "a1", text: "A1", children: [] }],
      },
      { id: "b", text: "B", children: [] },
    ]));

    expect(snapshot.nodes.map((node) => node.id)).toEqual(["root", "a", "a1", "b"]);
    expect(snapshot.edges).toEqual([
      { fromId: "root", toId: "a" },
      { fromId: "a", toId: "a1" },
      { fromId: "root", toId: "b" },
    ]);
    expect(snapshot.bounds.width).toBeGreaterThan(100);
    expect(snapshot.bounds.height).toBeGreaterThan(50);
  });

  it("places branches on both sides in left-right layout", () => {
    const snapshot = buildMindMapSnapshot(map([
      { id: "right", text: "Right", children: [] },
      { id: "left", text: "Left", children: [] },
      { id: "right-2", text: "Right 2", children: [] },
    ], "left-right"));

    const root = snapshot.nodes.find((node) => node.id === "root")!;
    const left = snapshot.nodes.find((node) => node.id === "left")!;
    const right = snapshot.nodes.find((node) => node.id === "right")!;

    expect(left.x + left.width).toBeLessThan(root.x);
    expect(right.x).toBeGreaterThan(root.x + root.width);
  });

  it("exports theme colors for both sides and keeps custom node fills", () => {
    const data = map([
      { id: "a", text: "A", children: [{ id: "aa", text: "AA", children: [] }] },
      { id: "b", text: "B", style: { bg: "#123456" }, children: [] },
    ], "left-right");
    const svg = mindMapSnapshotToSvg(buildMindMapSnapshot({ ...data, theme: "Ocean" }));
    expect(svg.match(/stroke="#168bbd"/g)).toHaveLength(2);
    expect(svg).toContain('stroke="#0aa99a"');
    expect(svg).toContain('fill="#123456"');
    expect(data.root.style).toBeUndefined();
  });

  it("escapes text and rejects unsafe style colors in generated SVG", () => {
    const snapshot = buildMindMapSnapshot({
      root: {
        id: "root",
        text: '<script>alert("x")</script>',
        style: {
          bg: "url(javascript:alert(1))",
          color: "javascript:alert(2)",
          border: "#123456",
        },
        children: [],
      },
    });

    const svg = mindMapSnapshotToSvg(snapshot, { title: '<img src=x onerror=alert(1)>' });
    expect(svg).not.toContain("<script>");
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain("javascript:");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain('stroke="#123456"');
  });

  it("caps very large embedded maps for document/share rendering", () => {
    const children = Array.from({ length: 300 }, (_, index) => ({
      id: `node-${index}`,
      text: `Node ${index}`,
      children: [],
    }));
    const snapshot = buildMindMapSnapshot(map(children), { maxNodes: 40 });

    expect(snapshot.nodes).toHaveLength(40);
    expect(snapshot.truncated).toBe(true);
  });
});

describe("mind map snapshot appearance", () => {
  it("renders maps without the new fields exactly as before", () => {
    const right = buildMindMapSnapshot(legacyMap(), { maxNodes: 240, padding: 38 });
    expect(mindMapSnapshotToSvg(right, { title: "旧导图" })).toBe(fixture("legacy-mindmap-right.svg"));
    const both = buildMindMapSnapshot({ ...legacyMap(), layout: "left-right" });
    expect(mindMapSnapshotToSvg(both, { title: "旧导图", background: "#ffffff", className: "x" }))
      .toBe(fixture("legacy-mindmap-left-right.svg"));
  });

  it("draws markers before the text and makes room for them", () => {
    const plain = buildMindMapSnapshot(map([{ id: "a", text: "一二三四五六七", children: [] }]));
    const marked = buildMindMapSnapshot(map([
      { id: "a", text: "一二三四五六七", markers: ["priority:1", "emoji:😀", "future:unknown"], children: [] },
    ]));
    const width = (snapshot: ReturnType<typeof buildMindMapSnapshot>) => snapshot.nodes.find((node) => node.id === "a")!.width;
    expect(width(marked)).toBe(width(plain) + 34);

    const xml = parseSvg(mindMapSnapshotToSvg(marked));
    const node = xml.querySelector('[data-mindmap-node-id="a"]')!;
    expect(Array.from(node.querySelectorAll("[data-mindmap-marker]")).map((item) => item.getAttribute("data-mindmap-marker")))
      .toEqual(["priority:1", "emoji:😀"]);
    const nodeX = marked.nodes.find((item) => item.id === "a")!.x;
    const label = Array.from(node.children).find((item) => item.tagName === "text")!;
    expect(Number(label.getAttribute("x"))).toBe(nodeX + 13 + 34);
    expect(label.textContent).toBe("一二三四五六七");
  });

  it("adds a row with the file names, without ids or links", () => {
    const attachments = [
      { id: "secret-id", name: "<合同>最终签字版.pdf", mimeType: "application/pdf", size: 9 },
      { id: "second-id", name: "图纸.dwg", mimeType: "", size: 9 },
    ];
    const snapshot = buildMindMapSnapshot(map([
      { id: "a", text: "短", markers: ["priority:1"], link: "/notes/private-note", attachments, children: [{ id: "a1", text: "下级", children: [] }] },
      { id: "b", text: "没有附件", children: [] },
    ]));
    const [a, b] = ["a", "b"].map((id) => snapshot.nodes.find((node) => node.id === id)!);
    expect(a.height).toBe(b.height + 16);
    expect(a.width).toBeGreaterThan(88);
    expect(a.y + a.height).toBeLessThan(b.y);

    const svg = mindMapSnapshotToSvg(snapshot);
    const xml = parseSvg(svg);
    const node = xml.querySelector('[data-mindmap-node-id="a"]')!;
    const row = node.querySelector("[data-diagram-attachments]")!;
    expect(row.textContent).toBe("<合同>最终签字版.pdf +1");
    expect(node.querySelector("title")?.textContent).toContain("图纸.dwg");
    expect(xml.querySelector('[data-mindmap-node-id="b"] [data-diagram-attachments]')).toBeNull();
    expect(svg).not.toMatch(/secret-id|second-id|private-note/);
    // 文字和标记留在上面一行，文件名在它们下面、卡片里面。
    const label = Array.from(node.children).find((item) => item.tagName === "text")!;
    expect(Number(label.getAttribute("y"))).toBe(a.y + 19 + 4.5);
    const captionY = Number(row.querySelector("text")!.getAttribute("y"));
    expect(captionY).toBeGreaterThan(Number(label.getAttribute("y")) + 11);
    expect(captionY).toBeLessThan(a.y + a.height - 3);
  });

  it("keeps a width the user set and shortens the file name instead", () => {
    const attachments = [{ name: "一个名字特别长的设备采购合同最终签字版.pdf" }] as unknown as MindMapData["root"]["attachments"];
    const snapshot = buildMindMapSnapshot(map([{ id: "a", text: "甲", width: 120, attachments, children: [] }]));
    expect(snapshot.nodes.find((node) => node.id === "a")!.width).toBe(120);
    expect(parseSvg(mindMapSnapshotToSvg(snapshot)).querySelector("[data-diagram-attachments]")?.textContent).toMatch(/^一个.*…pdf$/);
  });

  const relationCases: Array<[name: string, relation: Partial<MindMapRelation>, dashed: boolean, arrows: number]> = [
    ["solid curve", { line: "solid" }, false, 1],
    ["dashed elbow", { route: "orthogonal" }, true, 1],
    ["solid elbow with both arrows", { route: "orthogonal", line: "solid", arrow: "both" }, false, 2],
    ["line without arrows", { arrow: "none" }, true, 0],
  ];
  it.each(relationCases)("draws a %s", (_name, relation, dashed, arrows) => {
    const data = legacyMap();
    data.relations = [{ id: "r", fromId: "a", toId: "c", label: "说明", color: "#ef4444", ...relation }];
    data.boundaries = [];
    const snapshot = buildMindMapSnapshot(data);
    const xml = parseSvg(mindMapSnapshotToSvg(snapshot));
    const red = Array.from(xml.querySelectorAll("path")).filter((path) =>
      path.getAttribute("stroke") === "#ef4444" || path.getAttribute("fill") === "#ef4444");
    const line = red.filter((path) => path.getAttribute("fill") === "none");
    expect(line).toHaveLength(1);
    expect(line[0].hasAttribute("stroke-dasharray")).toBe(dashed);
    expect(red.length - line.length).toBe(arrows);
    const label = Array.from(xml.querySelectorAll("text")).find((text) => text.textContent === "说明")!;
    expect(label.getAttribute("fill")).toBe("#ef4444");
  });

  it("keeps a top-to-top elbow and its text inside the picture", () => {
    const data = legacyMap();
    data.boundaries = [];
    const before = buildMindMapSnapshot({ ...data, relations: [] });
    data.relations = [{
      id: "r", fromId: "a", toId: "a1", route: "orthogonal", fromSide: "top", toSide: "top", bend: -60, label: "转移溢流，溢流设置为不许发生",
    }];
    const snapshot = buildMindMapSnapshot(data);
    const top = Math.min(...snapshot.nodes.filter((node) => node.id === "a" || node.id === "a1").map((node) => node.y));
    expect(snapshot.bounds.minY).toBeLessThan(top - 80);
    expect(snapshot.bounds.minY).toBeLessThan(before.bounds.minY);
    expect(snapshot.bounds.height).toBeGreaterThan(before.bounds.height);
    expect(mindMapSnapshotToSvg(snapshot)).toContain("转移溢流，溢流设置为不许发生");
  });

  it("never lets relation fields inject markup or unsafe colors", () => {
    const data = legacyMap();
    data.relations = [{
      id: '"><script>', fromId: "a", toId: "c", label: "<img src=x onerror=alert(1)>",
      color: 'red" onload="alert(1)', route: "orthogonal", bend: Number.NaN,
    }, {
      id: "r2", fromId: "a", toId: "c", route: "zigzag", line: "x", arrow: "y", fromSide: "z", toSide: "w", bend: "9",
    } as unknown as MindMapRelation];
    const svg = mindMapSnapshotToSvg(buildMindMapSnapshot(data));
    parseSvg(svg);
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain("onload");
    expect(svg).not.toContain("NaN");
  });

  it("removes the node limit and text truncation only when asked", () => {
    const longText = "这是一段明显超过默认最大宽度的长文字，导出时必须完整显示出来，不能变成省略号";
    const children = Array.from({ length: 1200 }, (_, index) => ({ id: `n${index}`, text: index === 0 ? longText : `节点 ${index}`, children: [] }));
    const embedded = buildMindMapSnapshot(map(children), { maxNodes: 5000 });
    expect(embedded.nodes).toHaveLength(1000);
    expect(mindMapSnapshotToSvg(embedded)).not.toContain(`>${longText}</text>`);
    const full = buildMindMapSnapshot(map(children), { maxNodes: Infinity, fullText: true });
    expect(full.nodes).toHaveLength(1201);
    expect(full.truncated).toBe(false);
    expect(mindMapSnapshotToSvg(full)).toContain(`>${longText}</text>`);
  });
});
