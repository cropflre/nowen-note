import { createContext } from "react";
import type { Edge, Node, Position } from "@xyflow/react";
import type { DiagramSide, FlowDiagram, FlowEdge, FlowNode } from "@/types";
import { getSideAnchor } from "@/lib/diagram/connector";
import { parseFlowDiagram } from "@/lib/diagram/flowData";
import { getFlowConnectorRect } from "@/lib/diagram/flowNode";
import type { DiagramPoint } from "@/lib/diagram/routing";

export const DIAGRAM_SIDES: DiagramSide[] = ["top", "right", "bottom", "left"];

export type FlowCanvasNode = Node<{ node: FlowNode }, "flow">;
/** editable：单独选中这一条时才显示折线手柄和两端的重新接线点。 */
export type FlowCanvasEdge = Edge<{ edge: FlowEdge; editable: boolean }, "flow">;

/** 节点和连线组件要用到的画布操作；值在画布存续期间不变，避免整图重新渲染。 */
export const FlowCanvasContext = createContext<{
  openNote: (nodeId: string, anchor: HTMLElement) => void;
  openAttachments: (nodeId: string, anchor: HTMLElement) => void;
  openLinkedNote: (noteId: string) => void;
  bendEdge: (edgeId: string, bend: number) => void;
}>({ openNote: () => {}, openAttachments: () => {}, openLinkedNote: () => {}, bendEdge: () => {} });

export function getFlowSideAnchor(node: FlowNode, side: DiagramSide): DiagramPoint {
  return getSideAnchor(getFlowConnectorRect(node, side), side);
}

/** 画布自己改出来的图不用重新校验；沿用原对象，没改到的节点才不会重新渲染。 */
const parsedDiagrams = new WeakMap<object, ReturnType<typeof parseFlowDiagram>>();

export function readFlowDiagram(flow: unknown): ReturnType<typeof parseFlowDiagram> {
  if (!flow || typeof flow !== "object") return parseFlowDiagram(flow);
  const parsed = parsedDiagrams.get(flow) ?? parseFlowDiagram(flow);
  parsedDiagrams.set(flow, parsed);
  return parsed;
}

export function markFlowDiagramParsed(diagram: FlowDiagram): void {
  parsedDiagrams.set(diagram, { diagram, truncated: false });
}

export interface ElementView {
  selected: boolean;
  className?: string;
}

/** 尺寸和四个连接点直接给出，不等 DOM 测量，连线第一帧就在正确的位置。 */
export function createCanvasNode(node: FlowNode, position: DiagramPoint, view: ElementView & { draggable?: boolean }): FlowCanvasNode {
  const size = { width: node.width, height: node.height };
  const local = { ...node, x: 0, y: 0 };
  return {
    id: node.id,
    type: "flow",
    position: { x: position.x, y: position.y },
    ...size,
    measured: size,
    handles: DIAGRAM_SIDES.map((side) => ({
      id: side, type: "source" as const, position: side as Position, ...getFlowSideAnchor(local, side), width: 0, height: 0,
    })),
    data: { node },
    ...view,
  };
}

export function createCanvasEdge(edge: FlowEdge, { editable, ...view }: ElementView & { editable: boolean; ariaLabel: string }): FlowCanvasEdge {
  return {
    id: edge.id,
    type: "flow",
    source: edge.from.nodeId,
    sourceHandle: edge.from.side,
    target: edge.to.nodeId,
    targetHandle: edge.to.side,
    reconnectable: editable,
    data: { edge, editable },
    ...view,
  };
}

/** 内容没变的节点和连线沿用上次的对象，React Flow 才不会把它们重新处理一遍。 */
export class ElementCache<Source extends object, Item> {
  private readonly entries = new WeakMap<Source, { key: string; item: Item }>();

  get(source: Source, key: string, create: () => Item): Item {
    const cached = this.entries.get(source);
    if (cached && cached.key === key) return cached.item;
    const item = create();
    this.entries.set(source, { key, item });
    return item;
  }
}
