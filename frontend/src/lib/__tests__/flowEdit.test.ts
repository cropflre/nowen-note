import { describe, expect, it } from "vitest";
import type { FlowDiagram, FlowEdge, FlowNode, FlowShape } from "@/types";
import { MAX_FLOW_NODES } from "@/lib/diagram/flowData";
import {
  addFlowNode, addNextFlowNode, connectFlowNodes, copyFlowNodes, getFlowPasteOffset, getRectCenter, moveFlowNodes,
  pasteFlowNodes, removeFlowElements, snapNodePosition, updateFlowNode,
} from "@/lib/diagram/flowEdit";
import { flowDiagramToMermaid } from "@/lib/diagram/flowMermaid";
import { searchFlowDiagram } from "@/lib/diagram/flowSearch";
import { arrangeSerpentine } from "@/lib/diagram/serpentine";
import { FLOW_SHAPES } from "@/lib/diagram/shapes";

const node = (id: string, x: number, y: number, shape: FlowShape = "process", extra: Partial<FlowNode> = {}): FlowNode => (
  { id, shape, x, y, width: FLOW_SHAPES[shape].width, height: FLOW_SHAPES[shape].height, text: id, ...extra }
);
const edge = (from: string, to: string, extra: Partial<FlowEdge> = {}): FlowEdge => (
  { id: `${from}-${to}`, from: { nodeId: from, side: "right" }, to: { nodeId: to, side: "left" }, ...extra }
);
const diagram = (nodes: FlowNode[], edges: FlowEdge[] = []): FlowDiagram => ({ version: 1, nodes, edges });
const find = (value: FlowDiagram, id: string) => value.nodes.find((item) => item.id === id)!;

describe("flow editing", () => {
  it("snaps node centres, so different heights on one row stay on one line", () => {
    const heights = (["process", "terminator", "decision"] as const).map((shape) => {
      const size = FLOW_SHAPES[shape];
      const position = snapNodePosition({ x: 3, y: 100 - size.height / 2 + 2 }, size);
      return position.y + size.height / 2;
    });
    expect(heights).toEqual([100, 100, 100]);
  });

  it.each([
    ["right", "left"], ["left", "right"], ["bottom", "top"], ["top", "bottom"],
  ] as const)("adds the next step on the %s side in line with its source", (side, opposite) => {
    const source = node("start", 0, 0, "terminator");
    const result = addNextFlowNode(diagram([source]), "start", side, "Next")!;
    const next = find(result.diagram, result.nodeId);
    const from = getRectCenter(source);
    const to = getRectCenter(next);
    expect(next.shape).toBe("process");
    expect(side === "left" || side === "right" ? to.y - from.y : to.x - from.x).toBe(0);
    expect(result.diagram.edges).toMatchObject([
      { from: { nodeId: "start", side }, to: { nodeId: result.nodeId, side: opposite } },
    ]);
  });

  it("does not stack a second next step on top of the first", () => {
    const first = addNextFlowNode(diagram([node("a", 0, 0, "decision")]), "a", "right", "1")!;
    const second = addNextFlowNode(first.diagram, "a", "right", "2")!;
    const one = find(second.diagram, first.nodeId);
    const two = find(second.diagram, second.nodeId);
    expect(two.x).toBe(one.x);
    expect(two.y).toBeGreaterThanOrEqual(one.y + one.height);
  });

  it("grows and shrinks a node with its text around a fixed centre, but keeps a manual height", () => {
    const before = diagram([node("a", 100, 100), node("tall", 400, 100, "process", { height: 200 })]);
    const grown = updateFlowNode(before, "a", { text: "line\n".repeat(8) });
    expect(find(grown, "a").height).toBeGreaterThan(56);
    expect(getRectCenter(find(grown, "a"))).toEqual(getRectCenter(find(before, "a")));
    expect(find(updateFlowNode(grown, "a", { text: "a" }), "a")).toEqual(find(before, "a"));
    expect(find(updateFlowNode(before, "tall", { text: "x" }), "tall").height).toBe(200);
  });

  it("makes room for the first file and gives it back when the last one is removed", () => {
    const before = updateFlowNode(diagram([node("a", 0, 0)]), "a", { text: "检查外观、水分和纯度，记录到批生产记录" });
    const attachments = [{ id: "f", name: "合同.pdf", mimeType: "application/pdf", size: 1 }];
    const attached = updateFlowNode(before, "a", { attachments });
    expect(find(attached, "a").height).toBeGreaterThan(find(before, "a").height);
    expect(getRectCenter(find(attached, "a"))).toEqual(getRectCenter(find(before, "a")));
    expect(find(updateFlowNode(attached, "a", { attachments: undefined }), "a")).toEqual(find(before, "a"));
  });

  it("returns the same diagram when a drag ends where it began", () => {
    const before = diagram([node("a", 0, 0), node("b", 300, 0)]);
    expect(moveFlowNodes(before, new Map([["a", { x: 0, y: 0 }]]))).toBe(before);
    const after = moveFlowNodes(before, new Map([["a", { x: 10, y: 20 }]]));
    expect(find(after, "a")).toMatchObject({ x: 10, y: 20 });
    expect(find(after, "b")).toBe(before.nodes[1]);
  });

  it("rejects duplicate and same-side lines, and deletes lines together with their node", () => {
    const before = diagram([node("a", 0, 0), node("b", 300, 0), node("c", 600, 0)], [edge("a", "b"), edge("b", "c")]);
    expect(connectFlowNodes(before, before.edges[0].from, before.edges[0].to)).toBeNull();
    expect(connectFlowNodes(before, { nodeId: "a", side: "top" }, { nodeId: "a", side: "top" })).toBeNull();
    expect(connectFlowNodes(before, { nodeId: "c", side: "top" }, { nodeId: "a", side: "top" })!.diagram.edges).toHaveLength(3);
    expect(removeFlowElements(before, new Set(["b"]), new Set())).toMatchObject({ nodes: [{ id: "a" }, { id: "c" }], edges: [] });
  });

  it("pastes new nodes with only the lines between them, and stops at the node limit", () => {
    const before = diagram([node("a", 0, 0), node("b", 300, 0), node("c", 600, 0)], [edge("a", "b", { label: "yes" }), edge("b", "c")]);
    const clipboard = copyFlowNodes(before, new Set(["a", "b"]));
    const pasted = pasteFlowNodes(before, clipboard, { x: 20, y: 20 })!;
    expect(pasted.diagram.nodes).toHaveLength(5);
    expect(new Set(pasted.diagram.nodes.map((item) => item.id)).size).toBe(5);
    expect(pasted.diagram.edges).toHaveLength(3);
    expect(pasted.diagram.edges[2]).toMatchObject({ label: "yes", from: { nodeId: pasted.nodeIds[0] }, to: { nodeId: pasted.nodeIds[1] } });

    const full = diagram(Array.from({ length: MAX_FLOW_NODES }, (_, index) => node(`n${index}`, index * 200, 0)));
    expect(pasteFlowNodes(full, clipboard, { x: 0, y: 0 })).toBeNull();
    expect(addFlowNode(full, "process", { x: 0, y: 0 }, "")).toBeNull();
    expect(addNextFlowNode(full, "n0", "right", "")).toBeNull();
  });

  it("staggers repeated pastes, and brings off-screen copies into view", () => {
    const copied = [node("a", 100, 100), node("b", 300, 100)];
    const view = { x: 0, y: 0, width: 800, height: 600 };
    expect(getFlowPasteOffset(copied, view, 1)).toEqual({ x: 20, y: 20 });
    expect(getFlowPasteOffset(copied, view, 2)).toEqual({ x: 40, y: 40 });
    // 剪切后第一次粘贴回到原处。
    expect(getFlowPasteOffset(copied, view, 0)).toEqual({ x: 0, y: 0 });

    const elsewhere = { x: 5000, y: 3000, width: 800, height: 600 };
    const offset = getFlowPasteOffset(copied, elsewhere, 1);
    const placed = copied.map((item) => ({ x: item.x + offset.x, y: item.y + offset.y }));
    for (const { x, y } of placed) {
      expect(x).toBeGreaterThan(elsewhere.x);
      expect(x + 140).toBeLessThan(elsewhere.x + elsewhere.width);
      expect(y).toBeGreaterThan(elsewhere.y);
      expect(y + 56).toBeLessThan(elsewhere.y + elsewhere.height);
    }
  });
});

describe("serpentine layout", () => {
  const shapes: FlowShape[] = ["terminator", "process", "decision", "process", "document", "process"];
  const chain = (count: number) => diagram(
    Array.from({ length: count }, (_, index) => node(`s${index}`, index * 37, (index * 53) % 400, shapes[index % shapes.length])),
    Array.from({ length: count - 1 }, (_, index) => edge(`s${index}`, `s${index + 1}`, { bend: 12 })),
  );

  it("lays 30 steps out in alternating rows with straight turns", () => {
    const result = arrangeSerpentine(chain(30), 6)!;
    const centers = result.nodes.map(getRectCenter);
    for (let index = 1; index < 30; index++) {
      const { from, to, bend } = result.edges[index - 1];
      expect(bend).toBeUndefined();
      if (index % 6 === 0) {
        expect([from.side, to.side]).toEqual(["bottom", "top"]);
        expect(centers[index].x).toBe(centers[index - 1].x);
        expect(centers[index].y).toBeGreaterThan(centers[index - 1].y);
      } else {
        const rightwards = Math.floor(index / 6) % 2 === 0;
        expect([from.side, to.side]).toEqual(rightwards ? ["right", "left"] : ["left", "right"]);
        expect(centers[index].y).toBe(centers[index - 1].y);
        expect(centers[index].x > centers[index - 1].x).toBe(rightwards);
      }
    }
  });

  it("refuses branches, loops and separate chains", () => {
    const nodes = ["a", "b", "c", "d"].map((id, index) => node(id, index * 200, 0));
    expect(arrangeSerpentine(diagram(nodes, [edge("a", "b"), edge("a", "c"), edge("c", "d")]), 6)).toBeNull();
    expect(arrangeSerpentine(diagram(nodes, [edge("a", "b"), edge("b", "c"), edge("c", "a")]), 6)).toBeNull();
    expect(arrangeSerpentine(diagram(nodes, [edge("a", "b"), edge("c", "d")]), 6)).toBeNull();
    expect(arrangeSerpentine(diagram(nodes, [edge("a", "b"), edge("c", "d"), edge("d", "c")]), 6)).toBeNull();
    expect(arrangeSerpentine(diagram([nodes[0]]), 6)).toBeNull();
  });

  it("arranges only the selected steps and leaves unconnected notes alone", () => {
    const before = chain(8);
    before.nodes.push(node("title", -500, -500, "text"));
    expect(find(arrangeSerpentine(before, 3)!, "title")).toBe(before.nodes[8]);
    const partial = arrangeSerpentine(before, 2, new Set(["s0", "s1", "s2"]))!;
    expect(find(partial, "s5")).toBe(before.nodes[5]);
    expect(partial.edges[4]).toBe(before.edges[4]);
    expect(partial.edges[1].from.side).toBe("bottom");
  });
});

describe("flow export and search", () => {
  const sample = diagram(
    [
      node("a", 0, 0, "terminator", { text: "Start \"now\"" }),
      node("b", 0, 100, "decision", { text: "a < b & c > d #1?\nsecond", note: "Check the Invoice" }),
      node("c", 0, 200, "data", { text: "" }),
      node("d", 0, 300, "document", { text: "`end`; done]" }),
    ],
    [
      edge("a", "b", { from: { nodeId: "a", side: "bottom" }, to: { nodeId: "b", side: "top" } }),
      edge("b", "c", { from: { nodeId: "b", side: "bottom" }, to: { nodeId: "c", side: "top" }, line: "dashed", label: "No | \"x\"" }),
      edge("c", "d", { from: { nodeId: "c", side: "bottom" }, to: { nodeId: "d", side: "top" }, arrow: "both" }),
      edge("d", "a", { arrow: "none" }),
    ],
  );

  it("writes Mermaid text that Mermaid itself accepts", async () => {
    const text = flowDiagramToMermaid(sample);
    expect(text).toContain("flowchart TD");
    expect(text).toContain("n1([\"Start #quot;now#quot;\"])");
    expect(text).toContain("n2 -.->|\"No | #quot;x#quot;\"| n3");
    expect(text).toContain("n3 <--> n4");
    expect(text).toContain("n4 --- n1");
    const { default: mermaid } = await import("mermaid");
    await expect(mermaid.parse(text)).resolves.toMatchObject({ diagramType: expect.stringContaining("flowchart") });
  });

  it("finds node text, notes and line labels without case", () => {
    expect(searchFlowDiagram(sample, "INVOICE")).toEqual([{ kind: "node", id: "b" }]);
    expect(searchFlowDiagram(sample, "no |")).toEqual([{ kind: "edge", id: "b-c" }]);
    expect(searchFlowDiagram(sample, "  ")).toEqual([]);
  });
});
