import type { DiagramSide, FlowDiagram, FlowEdge, FlowEdgeEnd, FlowNode, MindMapData } from "@/types";
import { fitFlowNodeHeight } from "./flowNode";
import { resolveAutoSides } from "./routing";
import { FLOW_SHAPES, resolveFlowShape } from "./shapes";

export const MAX_FLOW_NODES = 500;
export const MAX_FLOW_EDGES = 1000;

const MIN_NODE_SIZE = 24;
const MAX_NODE_SIZE = 2000;

type FlowchartData = MindMapData & { kind: "flowchart" };

export function isFlowchartData(data: unknown): data is FlowchartData {
  return Boolean(data) && typeof data === "object" && (data as MindMapData).kind === "flowchart";
}

/** root 只给不认识流程图的旧版本显示；真正的内容在 flow 里。 */
export function createFlowchartData(title: string, flow: FlowDiagram): FlowchartData {
  return {
    kind: "flowchart",
    root: {
      id: "root",
      text: title,
      children: [{ id: "flow-upgrade-hint", text: "这是一张流程图，请升级到最新版本查看", children: [] }],
    },
    flow,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toSize(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.max(MIN_NODE_SIZE, Math.min(value, MAX_NODE_SIZE))
    : fallback;
}

function toText(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

function isSide(value: unknown): value is DiagramSide {
  return value === "top" || value === "right" || value === "bottom" || value === "left";
}

function parseNode(raw: unknown): FlowNode | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return null;
  if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return null;
  const size = FLOW_SHAPES[resolveFlowShape(raw.shape)];
  const node = {
    ...raw,
    shape: typeof raw.shape === "string" ? raw.shape : "process",
    text: toText(raw.text) ?? "",
    note: toText(raw.note),
    link: toText(raw.link),
    width: toSize(raw.width, size.width),
    height: toSize(raw.height, size.height),
  } as unknown as FlowNode;
  return { ...node, height: fitFlowNodeHeight(node) };
}

/**
 * 读取不可信的流程图数据：丢掉画不出来的节点和悬空连线，补齐缺省尺寸和出入边。
 * 不认识的字段原样保留，旧版本打开新版本的图再保存也不会丢东西。
 * truncated 为 true 时结果不完整，不能拿去保存。
 */
export function parseFlowDiagram(raw: unknown): { diagram: FlowDiagram; truncated: boolean } {
  const source = isRecord(raw) ? raw : {};
  const rawNodes: unknown[] = Array.isArray(source.nodes) ? source.nodes : [];
  const rawEdges: unknown[] = Array.isArray(source.edges) ? source.edges : [];

  const nodes = new Map<string, FlowNode>();
  let truncated = false;
  for (const rawNode of rawNodes) {
    const node = parseNode(rawNode);
    if (!node || nodes.has(node.id)) continue;
    if (nodes.size >= MAX_FLOW_NODES) {
      truncated = true;
      break;
    }
    nodes.set(node.id, node);
  }

  const edges = new Map<string, FlowEdge>();
  for (const rawEdge of rawEdges) {
    if (!isRecord(rawEdge) || !isRecord(rawEdge.from) || !isRecord(rawEdge.to)) continue;
    const from = nodes.get(String(rawEdge.from.nodeId));
    const to = nodes.get(String(rawEdge.to.nodeId));
    if (!from || !to) continue;
    if (edges.size >= MAX_FLOW_EDGES) {
      truncated = true;
      break;
    }
    const auto = resolveAutoSides(from, to);
    let id = typeof rawEdge.id === "string" && rawEdge.id ? rawEdge.id : `edge-${edges.size + 1}`;
    while (edges.has(id)) id = `${id}-${edges.size + 1}`;
    edges.set(id, {
      ...rawEdge,
      id,
      from: { ...rawEdge.from, nodeId: from.id, side: isSide(rawEdge.from.side) ? rawEdge.from.side : auto.fromSide } as FlowEdgeEnd,
      to: { ...rawEdge.to, nodeId: to.id, side: isSide(rawEdge.to.side) ? rawEdge.to.side : auto.toSide } as FlowEdgeEnd,
      label: toText(rawEdge.label),
    });
  }

  return {
    diagram: { ...source, version: 1, nodes: Array.from(nodes.values()), edges: Array.from(edges.values()) },
    truncated,
  };
}
