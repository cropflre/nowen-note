import type { DiagramSide, FlowDiagram, FlowEdge, FlowEdgeEnd, FlowNode, FlowShape } from "@/types";
import { MAX_FLOW_EDGES, MAX_FLOW_NODES } from "./flowData";
import { fitFlowNodeHeight } from "./flowNode";
import type { DiagramPoint, DiagramRect } from "./routing";
import { FLOW_SHAPES, resolveFlowShape } from "./shapes";
import { computeLayoutBounds } from "@/lib/mindmapViewport";

/** 流程图的编辑操作。都返回新对象，没改到的节点和连线保持原引用。 */

export const FLOW_GRID = 10;

const NEXT_GAP = 60;
const FREE_GAP = 30;

export const OPPOSITE_SIDE: Record<DiagramSide, DiagramSide> = { top: "bottom", right: "left", bottom: "top", left: "right" };

const OUTWARD: Record<DiagramSide, DiagramPoint> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

export function createFlowId(prefix: "node" | "edge"): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getRectCenter(rect: DiagramRect): DiagramPoint {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function ceilToGrid(value: number): number {
  return Math.ceil(value / FLOW_GRID) * FLOW_GRID;
}

/** 对齐的是节点中心：各形状高度不同，按左上角对齐的话，同一行的连线会差几像素，出现小折角。 */
export function snapNodePosition(position: DiagramPoint, size: Pick<DiagramRect, "width" | "height">): DiagramPoint {
  const snap = (start: number, length: number) => Math.round((start + length / 2) / FLOW_GRID) * FLOW_GRID - length / 2;
  return { x: snap(position.x, size.width), y: snap(position.y, size.height) };
}

/** 从 rect 开始按 step 挪动，直到不压住任何节点。 */
function findFreeRect(nodes: FlowNode[], rect: DiagramRect, step: DiagramPoint): DiagramRect {
  const overlaps = (candidate: DiagramRect) => nodes.some((node) => (
    candidate.x < node.x + node.width + FLOW_GRID && node.x < candidate.x + candidate.width + FLOW_GRID
    && candidate.y < node.y + node.height + FLOW_GRID && node.y < candidate.y + candidate.height + FLOW_GRID
  ));
  let next = rect;
  while (overlaps(next)) next = { ...next, x: next.x + step.x, y: next.y + step.y };
  return next;
}

/** 在指定中心附近加一个节点；位置被占时往右下错开。节点已达上限时返回 null。 */
export function addFlowNode(
  diagram: FlowDiagram, shape: FlowShape, center: DiagramPoint, text: string,
): { diagram: FlowDiagram; nodeId: string } | null {
  if (diagram.nodes.length >= MAX_FLOW_NODES) return null;
  const size = FLOW_SHAPES[shape];
  const height = fitFlowNodeHeight({ shape, text, width: size.width, height: size.height });
  const position = snapNodePosition({ x: center.x - size.width / 2, y: center.y - height / 2 }, { width: size.width, height });
  const rect = findFreeRect(diagram.nodes, { ...position, width: size.width, height }, { x: FLOW_GRID * 2, y: FLOW_GRID * 2 });
  const node: FlowNode = { id: createFlowId("node"), shape, ...rect, text };
  return { diagram: { ...diagram, nodes: [...diagram.nodes, node] }, nodeId: node.id };
}

/** 在节点的某一边加下一步并连上线；这一边已经有节点时，新的排在它旁边。 */
export function addNextFlowNode(
  diagram: FlowDiagram, sourceId: string, side: DiagramSide, text: string,
): { diagram: FlowDiagram; nodeId: string } | null {
  const source = diagram.nodes.find((node) => node.id === sourceId);
  if (!source || diagram.nodes.length >= MAX_FLOW_NODES || diagram.edges.length >= MAX_FLOW_EDGES) return null;
  // 处理框、文档、数据连着加通常是同一类步骤；开始、判断和注释后面一般接处理框。
  const repeats = source.shape === "process" || source.shape === "document" || source.shape === "data";
  const shape: FlowShape = repeats ? source.shape : "process";
  const width = repeats ? source.width : FLOW_SHAPES.process.width;
  const height = fitFlowNodeHeight({ shape, text, width, height: FLOW_SHAPES[shape].height });

  const center = getRectCenter(source);
  const direction = OUTWARD[side];
  const horizontal = direction.x !== 0;
  const distance = ceilToGrid((horizontal ? source.width + width : source.height + height) / 2 + NEXT_GAP);
  const rect = findFreeRect(
    diagram.nodes,
    { x: center.x + direction.x * distance - width / 2, y: center.y + direction.y * distance - height / 2, width, height },
    horizontal ? { x: 0, y: ceilToGrid(height + FREE_GAP) } : { x: ceilToGrid(width + FREE_GAP), y: 0 },
  );
  const node: FlowNode = { id: createFlowId("node"), shape, ...rect, text, ...(repeats && source.style ? { style: source.style } : {}) };
  const edge: FlowEdge = {
    id: createFlowId("edge"),
    from: { nodeId: source.id, side },
    to: { nodeId: node.id, side: OPPOSITE_SIDE[side] },
  };
  return { diagram: { ...diagram, nodes: [...diagram.nodes, node], edges: [...diagram.edges, edge] }, nodeId: node.id };
}

/** 挪动节点。位置都没变时返回原图，不产生一次多余的保存。 */
export function moveFlowNodes(diagram: FlowDiagram, positions: ReadonlyMap<string, DiagramPoint>): FlowDiagram {
  let moved = false;
  const nodes = diagram.nodes.map((node) => {
    const position = positions.get(node.id);
    if (!position || (position.x === node.x && position.y === node.y)) return node;
    moved = true;
    return { ...node, x: position.x, y: position.y };
  });
  return moved ? { ...diagram, nodes } : diagram;
}

/**
 * 改节点内容。文字和标记决定高度：变多时撑高，变少时缩回；手动给定过高度的节点只撑高不缩小。
 * 尺寸变化时中心不动，已经拉直的连线不会错位。
 */
export function updateFlowNode(diagram: FlowDiagram, nodeId: string, patch: Partial<Omit<FlowNode, "id">>): FlowDiagram {
  return {
    ...diagram,
    nodes: diagram.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const next = { ...node, ...patch };
      const before = FLOW_SHAPES[resolveFlowShape(node.shape)];
      const after = FLOW_SHAPES[resolveFlowShape(next.shape)];
      const width = node.width === before.width ? after.width : node.width;
      const followsContent = node.height === fitFlowNodeHeight({ ...node, height: before.height });
      const height = fitFlowNodeHeight({ ...next, width, height: followsContent ? after.height : node.height });
      return { ...next, width, height, x: node.x + (node.width - width) / 2, y: node.y + (node.height - height) / 2 };
    }),
  };
}

export function updateFlowEdge(diagram: FlowDiagram, edgeId: string, patch: Partial<Omit<FlowEdge, "id">>): FlowDiagram {
  return { ...diagram, edges: diagram.edges.map((edge) => edge.id === edgeId ? { ...edge, ...patch } : edge) };
}

/** 同一节点的同一边不能自己连自己，也不重复连一条一模一样的线。 */
export function canConnectFlow(diagram: FlowDiagram, from: FlowEdgeEnd, to: FlowEdgeEnd): boolean {
  if (from.nodeId === to.nodeId && from.side === to.side) return false;
  return !diagram.edges.some((edge) => (
    edge.from.nodeId === from.nodeId && edge.from.side === from.side && edge.to.nodeId === to.nodeId && edge.to.side === to.side
  ));
}

export function connectFlowNodes(
  diagram: FlowDiagram, from: FlowEdgeEnd, to: FlowEdgeEnd,
): { diagram: FlowDiagram; edgeId: string } | null {
  if (diagram.edges.length >= MAX_FLOW_EDGES || !canConnectFlow(diagram, from, to)) return null;
  const edge: FlowEdge = { id: createFlowId("edge"), from, to };
  return { diagram: { ...diagram, edges: [...diagram.edges, edge] }, edgeId: edge.id };
}

/** 删除节点时一并删掉连在上面的线。 */
export function removeFlowElements(
  diagram: FlowDiagram, nodeIds: ReadonlySet<string>, edgeIds: ReadonlySet<string>,
): FlowDiagram {
  return {
    ...diagram,
    nodes: diagram.nodes.filter((node) => !nodeIds.has(node.id)),
    edges: diagram.edges.filter((edge) => !edgeIds.has(edge.id) && !nodeIds.has(edge.from.nodeId) && !nodeIds.has(edge.to.nodeId)),
  };
}

export interface FlowClipboard {
  nodes: FlowNode[];
  /** 只带两端都被复制的连线。 */
  edges: FlowEdge[];
}

export function copyFlowNodes(diagram: FlowDiagram, nodeIds: ReadonlySet<string>): FlowClipboard {
  return {
    nodes: diagram.nodes.filter((node) => nodeIds.has(node.id)),
    edges: diagram.edges.filter((edge) => nodeIds.has(edge.from.nodeId) && nodeIds.has(edge.to.nodeId)),
  };
}

/** 粘贴成全新的节点和连线，整体平移 offset。超出数量上限时返回 null。 */
export function pasteFlowNodes(
  diagram: FlowDiagram, clipboard: FlowClipboard, offset: DiagramPoint,
): { diagram: FlowDiagram; nodeIds: string[] } | null {
  if (
    diagram.nodes.length + clipboard.nodes.length > MAX_FLOW_NODES
    || diagram.edges.length + clipboard.edges.length > MAX_FLOW_EDGES
  ) return null;
  const ids = new Map(clipboard.nodes.map((node) => [node.id, createFlowId("node")]));
  const nodes = clipboard.nodes.map((node) => ({ ...node, id: ids.get(node.id)!, x: node.x + offset.x, y: node.y + offset.y }));
  const edges = clipboard.edges.map((edge) => ({
    ...edge,
    id: createFlowId("edge"),
    from: { ...edge.from, nodeId: ids.get(edge.from.nodeId)! },
    to: { ...edge.to, nodeId: ids.get(edge.to.nodeId)! },
  }));
  return {
    diagram: { ...diagram, nodes: [...diagram.nodes, ...nodes], edges: [...diagram.edges, ...edges] },
    nodeIds: nodes.map((node) => node.id),
  };
}

/** 粘贴时每次多错开一点；原位置已经不在画面里（换了图或移开了）就放到画面中间。 */
export function getFlowPasteOffset(nodes: FlowNode[], view: DiagramRect, pasteCount: number): DiagramPoint {
  const { minX, minY, maxX, maxY } = computeLayoutBounds(nodes, 0);
  const shift = FLOW_GRID * 2 * pasteCount;
  const visible = maxX + shift > view.x && minX + shift < view.x + view.width
    && maxY + shift > view.y && minY + shift < view.y + view.height;
  if (visible) return { x: shift, y: shift };
  const center = getRectCenter(view);
  const toGrid = (value: number) => Math.round(value / FLOW_GRID) * FLOW_GRID;
  return { x: toGrid(center.x - (minX + maxX) / 2), y: toGrid(center.y - (minY + maxY) / 2) };
}
