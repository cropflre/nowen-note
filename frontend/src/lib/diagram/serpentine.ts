import type { DiagramSide, FlowDiagram, FlowEdge, FlowNode } from "@/types";
import { CONNECTOR_LABEL_FONT_SIZE } from "./connector";
import { FLOW_GRID } from "./flowEdit";
import { estimateTextWidth } from "./text";

export const DEFAULT_SERPENTINE_PER_ROW = 6;
export const MAX_SERPENTINE_PER_ROW = 20;

const GAP_X = 60;
const GAP_Y = 50;
const MAX_LABEL_GAP = 240;

/** 从头到尾依次相连的一串节点；有分支、环或断开的几段时返回 null。 */
function collectChain(nodes: FlowNode[], edges: FlowEdge[]): { nodes: FlowNode[]; edges: FlowEdge[] } | null {
  const outgoing = new Map<string, FlowEdge>();
  const incoming = new Set<string>();
  for (const edge of edges) {
    if (outgoing.has(edge.from.nodeId) || incoming.has(edge.to.nodeId)) return null;
    outgoing.set(edge.from.nodeId, edge);
    incoming.add(edge.to.nodeId);
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let current = nodes.find((node) => !incoming.has(node.id));
  if (!current || edges.length !== nodes.length - 1) return null;

  const chain = { nodes: [current], edges: [] as FlowEdge[] };
  for (let edge = outgoing.get(current.id); edge; edge = outgoing.get(current.id)) {
    current = byId.get(edge.to.nodeId)!;
    chain.edges.push(edge);
    chain.nodes.push(current);
  }
  return chain.nodes.length === nodes.length ? chain : null;
}

/**
 * 把单链流程排成左右交替的多行，行尾用底到顶的竖直连线接到下一行。
 * 选中两个以上节点时只排选中的；否则排所有连着线的节点，没连线的标题、说明留在原处。
 * 不是单链时返回 null，调用方不应改动数据。
 */
export function arrangeSerpentine(
  diagram: FlowDiagram, perRow: number, selectedIds: ReadonlySet<string> = new Set(),
): FlowDiagram | null {
  const scope = selectedIds.size >= 2
    ? selectedIds
    : new Set(diagram.edges.reduce<string[]>((ids, edge) => ids.concat(edge.from.nodeId, edge.to.nodeId), []));
  const nodes = diagram.nodes.filter((node) => scope.has(node.id));
  if (nodes.length < 2) return null;
  const chain = collectChain(nodes, diagram.edges.filter((edge) => scope.has(edge.from.nodeId) && scope.has(edge.to.nodeId)));
  if (!chain) return null;

  const columns = Math.max(1, Math.min(Math.floor(perRow) || DEFAULT_SERPENTINE_PER_ROW, MAX_SERPENTINE_PER_ROW));
  const toGrid = (value: number) => Math.round(value / FLOW_GRID) * FLOW_GRID;
  const width = Math.max(...chain.nodes.map((node) => node.width));
  const height = Math.max(...chain.nodes.map((node) => node.height));
  const labelWidth = Math.max(0, ...chain.edges.map((edge) => edge.label ? estimateTextWidth(edge.label, CONNECTOR_LABEL_FONT_SIZE) + 24 : 0));
  const stepX = toGrid(width + Math.max(GAP_X, Math.min(labelWidth, MAX_LABEL_GAP)) + FLOW_GRID / 2);
  const stepY = toGrid(height + GAP_Y + FLOW_GRID / 2);
  // 左上角保持在原来的位置，上方的标题不会被盖住。
  const originX = toGrid(Math.min(...chain.nodes.map((node) => node.x)) + width / 2);
  const originY = toGrid(Math.min(...chain.nodes.map((node) => node.y)) + height / 2);

  const placed = new Map(chain.nodes.map((node, index) => {
    const row = Math.floor(index / columns);
    const column = row % 2 === 0 ? index % columns : columns - 1 - (index % columns);
    return [node.id, { ...node, x: originX + column * stepX - node.width / 2, y: originY + row * stepY - node.height / 2 }];
  }));
  const rerouted = new Map(chain.edges.map((edge, index) => {
    const row = Math.floor(index / columns);
    const sides: { from: DiagramSide; to: DiagramSide } = (index + 1) % columns === 0
      ? { from: "bottom", to: "top" }
      : row % 2 === 0 ? { from: "right", to: "left" } : { from: "left", to: "right" };
    return [edge.id, { ...edge, from: { ...edge.from, side: sides.from }, to: { ...edge.to, side: sides.to }, bend: undefined }];
  }));
  return {
    ...diagram,
    nodes: diagram.nodes.map((node) => placed.get(node.id) ?? node),
    edges: diagram.edges.map((edge) => rerouted.get(edge.id) ?? edge),
  };
}
