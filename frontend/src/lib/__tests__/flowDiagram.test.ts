// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { FlowDiagram, FlowEdge, FlowNode, FlowShape } from "@/types";
import { buildConnectorGeometry } from "@/lib/diagram/connector";
import { createFlowchartData, isFlowchartData, MAX_FLOW_EDGES, MAX_FLOW_NODES, parseFlowDiagram } from "@/lib/diagram/flowData";
import { fitFlowNodeHeight, FLOW_LINE_HEIGHT, getFlowConnectorRect, layoutFlowNode } from "@/lib/diagram/flowNode";
import { FLOW_SHAPES, getFlowShapePath, resolveFlowShape } from "@/lib/diagram/shapes";
import { estimateTextWidth, wrapText } from "@/lib/diagram/text";
import { parseMindMapDocument, preserveMindMapNodeStyleInSerializedData, withMindMapNodeStyle } from "@/lib/mindMapAppearance";
import { pruneMindMapReferences } from "@/lib/mindMapReferences";
import { buildMindMapSnapshot, mindMapSnapshotToSvg, parseMindMapSnapshotData } from "@/lib/mindMapSnapshot";

const node = (id: string, x: number, y: number, extra: Partial<FlowNode> = {}): FlowNode => ({
  id, shape: "process", x, y, width: 140, height: 56, text: id, ...extra,
});
const edge = (id: string, from: string, to: string, extra: Partial<FlowEdge> = {}): FlowEdge => ({
  id, from: { nodeId: from, side: "right" }, to: { nodeId: to, side: "left" }, ...extra,
});
const flow = (nodes: FlowNode[], edges: FlowEdge[] = []): FlowDiagram => ({ version: 1, nodes, edges });

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** 按 XML 解析，确认不是靠 HTML 的容错才显示出来。 */
function parseSvg(data: FlowDiagram, title = "流程"): Document {
  const svg = mindMapSnapshotToSvg(buildMindMapSnapshot(createFlowchartData(title, data)), { title });
  const document = new DOMParser().parseFromString(svg, "application/xml");
  expect(document.querySelector("parsererror")).toBeNull();
  return document;
}

describe("flowchart data", () => {
  it("keeps valid nodes and drops what cannot be drawn", () => {
    const raw = {
      version: 1,
      nodes: [
        node("a", 0, 0),
        node("a", 500, 500, { text: "重复 id" }),
        { ...node("nan", 0, 0), x: Number.NaN },
        { ...node("text", 0, 0), y: "12" },
        { ...node("noid", 0, 0), id: "" },
        null,
        node("b", 300, 0),
      ],
      edges: [
        edge("ok", "a", "b"),
        edge("lost", "a", "nan"),
        edge("gone", "missing", "b"),
        "broken",
      ],
    };
    const { diagram, truncated } = parseFlowDiagram(raw);
    expect(diagram.nodes.map((item) => [item.id, item.x])).toEqual([["a", 0], ["b", 300]]);
    expect(diagram.edges.map((item) => item.id)).toEqual(["ok"]);
    expect(truncated).toBe(false);
  });

  it("returns an empty diagram for anything that is not a diagram", () => {
    for (const value of [undefined, null, "x", 3, [], {}, { nodes: {}, edges: 1 }]) {
      expect(parseFlowDiagram(value)).toEqual({ diagram: { version: 1, nodes: [], edges: [] }, truncated: false });
    }
  });

  it("caps oversized diagrams and says so", () => {
    const nodes = Array.from({ length: MAX_FLOW_NODES + 1 }, (_, index) => node(`n${index}`, index, 0));
    const edges = Array.from({ length: MAX_FLOW_EDGES + 1 }, (_, index) => edge(`e${index}`, "n0", "n1"));
    const many = parseFlowDiagram(flow(nodes));
    expect(many.diagram.nodes).toHaveLength(MAX_FLOW_NODES);
    expect(many.truncated).toBe(true);
    const dense = parseFlowDiagram(flow(nodes.slice(0, 2), edges));
    expect(dense.diagram.edges).toHaveLength(MAX_FLOW_EDGES);
    expect(dense.truncated).toBe(true);
    expect(parseFlowDiagram(flow(nodes.slice(0, MAX_FLOW_NODES), edges.slice(0, MAX_FLOW_EDGES))).truncated).toBe(false);
  });

  it("never edits the input and keeps fields it does not know", () => {
    const raw = deepFreeze({
      version: 1,
      future: "x",
      nodes: [{ id: "a", x: 1, y: 2, attachments: [{ id: "f" }] }, { ...node("b", 300, 0), shape: "cloud" }],
      edges: [{ from: { nodeId: "a" }, to: { nodeId: "b", side: "diagonal" }, weight: 2 }],
    });
    const { diagram } = parseFlowDiagram(raw);
    expect(diagram).toMatchObject({ future: "x", version: 1 });
    expect(diagram.nodes[0]).toMatchObject({
      id: "a", shape: "process", text: "", width: FLOW_SHAPES.process.width, height: FLOW_SHAPES.process.height,
      attachments: [{ id: "f" }],
    });
    // 新版本才有的形状按处理框画，但不能改写成处理框。
    expect(diagram.nodes[1].shape).toBe("cloud");
    expect(resolveFlowShape("cloud")).toBe("process");
    expect(diagram.edges[0]).toMatchObject({ from: { nodeId: "a", side: "right" }, to: { nodeId: "b", side: "left" }, weight: 2 });
    expect(diagram.edges[0].id).toBeTruthy();
  });

  it("gives every edge its own id", () => {
    const { diagram } = parseFlowDiagram(flow([node("a", 0, 0), node("b", 300, 0)], [
      edge("same", "a", "b"), edge("same", "b", "a"), { ...edge("", "a", "b") },
    ]));
    expect(diagram.edges[0].id).toBe("same");
    expect(new Set(diagram.edges.map((item) => item.id)).size).toBe(3);
  });

  it("creates data that older clients show as an upgrade hint", () => {
    const diagram = flow([node("a", 0, 0)]);
    const data = createFlowchartData("工艺流程", diagram);
    expect(data).toEqual({
      kind: "flowchart",
      root: {
        id: "root",
        text: "工艺流程",
        children: [{ id: "flow-upgrade-hint", text: "这是一张流程图，请升级到最新版本查看", children: [] }],
      },
      flow: diagram,
    });
    expect(isFlowchartData(data)).toBe(true);
    expect(isFlowchartData({ root: data.root })).toBe(false);
    expect(isFlowchartData(null)).toBe(false);
    expect(parseMindMapSnapshotData(JSON.stringify(data))).toEqual(data);
  });
});

describe("older clients", () => {
  // 旧版本不认识 kind 和 flow，它们的每种写法都是展开原对象再改 root、视口或外观。
  it("DCC-004: edits made by clients that only know mind maps keep the flowchart body", () => {
    const data = createFlowchartData("工艺流程", flow([node("a", 0, 0), node("b", 300, 0)], [edge("e", "a", "b", { label: "是" })]));
    const edits: Record<string, (current: typeof data) => unknown> = {
      editNode: (current) => ({
        ...current,
        root: { ...current.root, children: current.root.children.map((child) => ({ ...child, text: "旧客户端改了提示" })) },
      }),
      addNode: (current) => ({ ...current, root: { ...current.root, children: [...current.root.children, { id: "new", text: "新节点", children: [] }] } }),
      removeNodes: (current) => pruneMindMapReferences({ ...current, root: { ...current.root, children: [] } }),
      viewport: (current) => ({ ...current, viewport: { x: 1, y: 2, zoom: 1.5, userSet: true } }),
      layout: (current) => ({ ...current, layout: "left-right" }),
      nodeStyle: (current) => withMindMapNodeStyle(parseMindMapDocument(JSON.stringify(current))!, "minimal"),
      appearanceBridge: (current) => JSON.parse(preserveMindMapNodeStyleInSerializedData(JSON.stringify(current), "card")),
    };
    for (const [name, edit] of Object.entries(edits)) {
      const saved = JSON.parse(JSON.stringify(edit(JSON.parse(JSON.stringify(data)))));
      expect(saved.kind, name).toBe("flowchart");
      expect(saved.flow, name).toEqual(data.flow);
    }
  });
});

describe("flowchart text", () => {
  it("breaks Chinese anywhere and Latin text between words", () => {
    const width = estimateTextWidth("一二三四", 13);
    expect(wrapText("一二三四五六七", width, 13)).toEqual(["一二三四", "五六七"]);
    expect(wrapText("hello world again", estimateTextWidth("hello world", 13) + 1, 13)).toEqual(["hello world", "again"]);
  });

  it("keeps explicit line breaks, splits long words and never starts a line with closing punctuation", () => {
    expect(wrapText("上\n\n下", 200, 13)).toEqual(["上", "", "下"]);
    const pieces = wrapText("abcdefghijklmnopqrstuvwxyz", 60, 13);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe("abcdefghijklmnopqrstuvwxyz");
    expect(wrapText("一二三四，五六", estimateTextWidth("一二三四", 13), 13)).toEqual(["一二三四，", "五六"]);
  });

  it("does not add an empty line for a trailing space", () => {
    expect(wrapText("一二三四 ", estimateTextWidth("一二三四", 13), 13)).toEqual(["一二三四"]);
  });

  it("grows a node until all of its text fits", () => {
    const long = "检查每一批原料的外观、水分和纯度，记录到批生产记录，不合格的退回仓库重新处理。";
    for (const shape of Object.keys(FLOW_SHAPES) as FlowShape[]) {
      const { width, height } = FLOW_SHAPES[shape];
      const small = node("n", 0, 0, { shape, width, height, text: long, markers: ["priority:1"] });
      const fitted = fitFlowNodeHeight(small);
      expect(fitted).toBeGreaterThan(height);
      const layout = layoutFlowNode({ ...small, height: fitted });
      expect(layout.lines.map((line) => line.text).join("")).toBe(long);
      expect(layout.contentHeight).toBeLessThanOrEqual(fitted);
      expect(layout.lines[0].y).toBeGreaterThan(0);
      expect(layout.lines[layout.lines.length - 1].y).toBeLessThan(fitted);
      // 解析时补足高度，画布、快照和导出都不会截断文字。
      expect(parseFlowDiagram(flow([small])).diagram.nodes[0].height).toBe(fitted);
    }
  });

  it("keeps diamond text inside the diamond", () => {
    const decision = node("d", 0, 0, { shape: "decision", ...FLOW_SHAPES.decision, text: "含量是否合格需要复检吗" });
    const fitted = { ...decision, height: fitFlowNodeHeight(decision) };
    const { lines } = layoutFlowNode(fitted);
    const centerY = fitted.height / 2;
    for (const line of lines) {
      const top = line.y - FLOW_LINE_HEIGHT / 2 - 4;
      const reach = Math.max(Math.abs(top - centerY), Math.abs(top + FLOW_LINE_HEIGHT - centerY));
      expect(estimateTextWidth(line.text, 13)).toBeLessThanOrEqual(fitted.width * (1 - reach / (fitted.height / 2)) + 13);
    }
  });
});

describe("flowchart snapshot", () => {
  it("draws nodes and lines without the placeholder text", () => {
    const document = parseSvg(flow([node("a", 0, 0, { text: "投料" }), node("b", 300, 0, { text: "反应" })], [edge("e", "a", "b")]));
    const text = document.documentElement.textContent || "";
    expect(text).toContain("投料");
    expect(text).toContain("反应");
    expect(text).not.toContain("请升级");
    expect(document.querySelectorAll("[data-flow-node-id]")).toHaveLength(2);
    expect(document.querySelectorAll("[data-mindmap-node-id]")).toHaveLength(0);
  });

  it("escapes every piece of user text and rejects unsafe colours", () => {
    const hostile = `<script>alert("1")</script> & 'x' "y"`;
    const document = parseSvg(flow(
      [
        node(`a"><script>`, 0, 0, { text: hostile, style: { bg: `red" onload="alert(1)`, color: "url(#x)", border: "javascript:1" } }),
        node("b", 400, 0, { text: hostile, shape: "text", markers: [`"><script>`, "priority:1"] }),
      ],
      [edge("e", `a"><script>`, "b", { label: hostile, color: `#fff"/><script>` })],
    ), hostile);
    expect(document.querySelectorAll("script")).toHaveLength(0);
    expect(Array.from(document.querySelectorAll("*")).some((element) => (
      Array.from(element.attributes).some((attribute) => /^on|javascript:|url\(/i.test(attribute.name) || /javascript:|url\(/i.test(attribute.value))
    ))).toBe(false);
    expect(Array.from(document.querySelectorAll("title")).map((element) => element.textContent)).toContain(hostile);
  });

  it("uses solid neutral lines with one arrow unless the edge says otherwise", () => {
    const nodes = [node("a", 0, 0), node("b", 300, 120)];
    const lines = (extra: Partial<FlowEdge>) => {
      const document = parseSvg(flow(nodes, [edge("e", "a", "b", extra)]));
      const group = document.querySelector("[data-flow-edge-id]")!;
      const line = group.querySelector("path")!;
      return { dash: line.getAttribute("stroke-dasharray"), color: line.getAttribute("stroke"), arrows: group.querySelectorAll("path").length - 1, label: group.querySelector("text")?.textContent };
    };
    expect(lines({})).toEqual({ dash: null, color: "#64748b", arrows: 1, label: undefined });
    expect(lines({ line: "dashed", arrow: "both", color: "#ef4444", label: "否" })).toEqual({ dash: "6 3", color: "#ef4444", arrows: 2, label: "否" });
    expect(lines({ arrow: "none" }).arrows).toBe(0);
  });

  it("uses the shared routing so the canvas and the snapshot agree", () => {
    const from = node("a", 0, 0);
    const to = node("b", 300, 120);
    const document = parseSvg(flow([from, to], [edge("e", "a", "b", { bend: 24 })]));
    const expected = buildConnectorGeometry({ from, to, fromSide: "right", toSide: "left", route: "orthogonal", arrow: "end", bend: 24 });
    expect(document.querySelector("[data-flow-edge-id] path")?.getAttribute("d")).toBe(expected.path);
  });

  it("covers detours and labels in the drawing area", () => {
    const data = createFlowchartData("t", flow([node("a", 0, 0), node("b", 300, 0)], [
      edge("over", "a", "b", { from: { nodeId: "a", side: "top" }, to: { nodeId: "b", side: "top" }, label: "转移，溢流" }),
    ]));
    const { bounds } = buildMindMapSnapshot(data, { padding: 16 });
    // 顶到顶的连线从 y = -20 绕过，文字还在线的上方。
    expect(bounds.minY).toBeLessThan(-32);
    expect(bounds.minX).toBeLessThanOrEqual(-16);
    expect(bounds.minX + bounds.width).toBeGreaterThanOrEqual(440 + 16);
  });

  it("limits embedded snapshots but not exports", () => {
    const nodes = Array.from({ length: 300 }, (_, index) => node(`n${index}`, index * 200, 0));
    const edges = nodes.slice(1).map((item, index) => edge(`e${index}`, `n${index}`, item.id));
    const data = createFlowchartData("长流程", flow(nodes, edges));
    const embedded = buildMindMapSnapshot(data);
    expect(embedded.truncated).toBe(true);
    expect(embedded.flow?.nodes).toHaveLength(240);
    expect(embedded.flow?.edges).toHaveLength(239);
    const exported = buildMindMapSnapshot(data, { maxNodes: Infinity });
    expect(exported.truncated).toBe(false);
    expect(exported.flow?.nodes).toHaveLength(300);
  });

  it("draws an empty flowchart without failing", () => {
    const { bounds } = buildMindMapSnapshot(createFlowchartData("空白", flow([])));
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
    expect(parseSvg(flow([])).querySelectorAll("[data-flow-node-id]")).toHaveLength(0);
  });

  it("gives each shape its own outline and touches it with the connector", () => {
    const rect = { x: 10, y: 20, width: 140, height: 60 };
    const outlines = (Object.keys(FLOW_SHAPES) as FlowShape[]).filter((shape) => shape !== "text").map((shape) => getFlowShapePath(shape, rect));
    expect(new Set(outlines).size).toBe(outlines.length);
    expect(outlines.every((path) => path.startsWith("M") && !/NaN|undefined/.test(path))).toBe(true);
    expect(getFlowShapePath("text", rect)).toBe("");
    // 平行四边形左右两边是斜的，连线要接到边上而不是外框上。
    const data = getFlowConnectorRect({ ...rect, shape: "data" }, "left");
    expect(data.x).toBeGreaterThan(rect.x);
    expect(data.x + data.width).toBeLessThan(rect.x + rect.width);
    expect(getFlowConnectorRect({ ...rect, shape: "data" }, "top")).toEqual(rect);
    expect(getFlowConnectorRect({ ...rect, shape: "document" }, "bottom").height).toBeLessThan(rect.height);
    expect(getFlowConnectorRect({ ...rect, shape: "process" }, "left")).toEqual(rect);
  });

  it("keeps lines straight between different shapes on the same centre line", () => {
    const shapes: FlowShape[] = ["process", "terminator", "decision", "document", "data", "annotation", "text"];
    const nodes = shapes.map((shape, index) => {
      const { width, height } = FLOW_SHAPES[shape];
      return node(shape, index * 240, 100 - height / 2, { shape, width, height });
    });
    const document = parseSvg(flow(nodes, shapes.slice(1).map((shape, index) => edge(shape, shapes[index], shape, { arrow: "none" }))));
    const lines = Array.from(document.querySelectorAll("[data-flow-edge-id] path")).map((path) => path.getAttribute("d") || "");
    expect(lines).toHaveLength(shapes.length - 1);
    for (const line of lines) expect(line).toMatch(/^M[-\d.]+,100 L[-\d.]+,100$/);
  });

  it("draws markers above the text", () => {
    const document = parseSvg(flow([node("a", 0, 0, { text: "称量", markers: ["priority:1", "star:yellow", "unknown"] })]));
    const markers = Array.from(document.querySelectorAll("[data-mindmap-marker]"));
    expect(markers.map((marker) => marker.getAttribute("data-mindmap-marker"))).toEqual(["priority:1", "star:yellow"]);
    const markerTop = Number(/translate\([-\d.]+ ([-\d.]+)\)/.exec(markers[0].getAttribute("transform") || "")?.[1]);
    expect(markerTop).toBeGreaterThan(0);
    expect(markerTop + 14).toBeLessThan(Number(document.querySelector("tspan")?.getAttribute("y")) - 8);
  });

  it("writes file names under the text of every shape, without ids or links", () => {
    const attachments = [
      { id: "secret-id", name: "<设备采购合同最终签字版>.pdf", mimeType: "application/pdf", size: 9 },
      { id: "second-id", name: "图纸.dwg", mimeType: "", size: 9 },
    ];
    for (const shape of Object.keys(FLOW_SHAPES) as FlowShape[]) {
      const { width, height } = FLOW_SHAPES[shape];
      const plain = node("a", 10, 20, { shape, width, height, text: "检查外观、水分和纯度", link: "/notes/private-note" });
      const layout = layoutFlowNode({ ...plain, attachments, height: fitFlowNodeHeight({ ...plain, attachments }) });
      const caption = layout.caption!;
      expect(layoutFlowNode(plain).caption).toBeNull();
      // 文件名另起一行，放在文字下面，左右和底部都不出节点。
      expect(caption.y).toBeGreaterThan(layout.lines[layout.lines.length - 1].y);
      expect(caption.x).toBeGreaterThanOrEqual(0);
      expect(caption.x + caption.width).toBeLessThanOrEqual(width);
      expect(caption.y + 16).toBeLessThanOrEqual(fitFlowNodeHeight({ ...plain, attachments }));
      if (shape === "decision") {
        const fitted = fitFlowNodeHeight({ ...plain, attachments });
        const reach = (caption.y + 14 - fitted / 2) / (fitted / 2);
        expect(caption.width).toBeLessThanOrEqual(width * (1 - reach) + 4);
      }

      const document = parseSvg(flow([{ ...plain, attachments }]));
      const row = document.querySelector("[data-diagram-attachments]")!;
      expect(row.querySelector("path")).not.toBeNull();
      expect(row.textContent).toMatch(/^<.*…pdf \+1$/);
      expect(document.querySelector("[data-flow-node-id] title")?.textContent).toContain("<设备采购合同最终签字版>.pdf");
      expect(document.querySelector("[data-flow-node-id] title")?.textContent).toContain("图纸.dwg");
      const markup = new XMLSerializer().serializeToString(document);
      expect(markup).not.toMatch(/secret-id|second-id|private-note/);
    }
  });

  it("shows the names a public page receives without ids", () => {
    const attachments = [{ name: "合同.pdf" }] as unknown as FlowNode["attachments"];
    expect(parseSvg(flow([node("a", 0, 0, { attachments })])).querySelector("[data-diagram-attachments]")?.textContent).toBe("合同.pdf");
  });
});
