import type { FlowDiagram, FlowEdge, FlowNode } from "@/types";
import { getAttachmentNames, renderAttachmentCaption } from "./attachments";
import { CONNECTOR_LABEL_FONT_SIZE, getConnectorExtent, getConnectorLabelPlacement, type ConnectorGeometry } from "./connector";
import { parseFlowDiagram } from "./flowData";
import {
  buildFlowEdgeGeometry,
  FLOW_FONT_SIZE,
  getFlowMarkerOffset,
  layoutFlowNode,
  resolveFlowEdgeColors,
  resolveFlowNodeColors,
} from "./flowNode";
import { getFlowShapePath, FLOW_SHAPES, resolveFlowShape } from "./shapes";
import { DIAGRAM_FONT_FAMILY, escapeXml } from "./svg";
import { getMarkerInnerSvg, resolveMindMapMarkers } from "@/lib/mindMapMarkers";
import { MARKER_ICON_SIZE } from "@/lib/mindMapNodeMetrics";
import { computeLayoutBounds } from "@/lib/mindmapViewport";

/** 导出文件是白底，跟随页面颜色的文字固定成深色。 */
export const FLOW_EXPORT_TEXT_COLOR = "#1f2937";

const EDGE_MARGIN = 12;

export interface FlowSnapshot {
  flow: FlowDiagram;
  viewBox: string;
  bounds: { minX: number; minY: number; width: number; height: number };
  truncated: boolean;
}

/** 只保留前 maxNodes 个节点，以及两端都还在的连线。 */
function limitNodes(diagram: FlowDiagram, maxNodes: number): FlowDiagram {
  if (diagram.nodes.length <= maxNodes) return diagram;
  const nodes = diagram.nodes.slice(0, Math.max(1, maxNodes));
  const visible = new Set(nodes.map((node) => node.id));
  return { ...diagram, nodes, edges: diagram.edges.filter((edge) => visible.has(edge.from.nodeId) && visible.has(edge.to.nodeId)) };
}

export function buildFlowSnapshot(raw: unknown, options: { maxNodes: number; padding?: number }): FlowSnapshot {
  const parsed = parseFlowDiagram(raw);
  const flow = limitNodes(parsed.diagram, options.maxNodes);
  const bounds = computeLayoutBounds(flow.nodes, Math.max(16, options.padding ?? 42));
  const byId = new Map(flow.nodes.map((node) => [node.id, node]));
  for (const edge of flow.edges) {
    const extent = getConnectorExtent(buildFlowEdgeGeometry(edge, byId.get(edge.from.nodeId)!, byId.get(edge.to.nodeId)!), edge.label);
    bounds.minX = Math.min(bounds.minX, extent.minX - EDGE_MARGIN);
    bounds.minY = Math.min(bounds.minY, extent.minY - EDGE_MARGIN);
    bounds.maxX = Math.max(bounds.maxX, extent.maxX + EDGE_MARGIN);
    bounds.maxY = Math.max(bounds.maxY, extent.maxY + EDGE_MARGIN);
  }
  const { minX, minY } = bounds;
  const width = bounds.maxX - minX;
  const height = bounds.maxY - minY;
  return {
    flow,
    viewBox: `${minX} ${minY} ${width} ${height}`,
    bounds: { minX, minY, width, height },
    truncated: parsed.truncated || flow !== parsed.diagram,
  };
}

/** 画布、快照和导出共用；strokeScaling 为空时线宽跟着图一起缩放。 */
export function renderFlowNode(node: FlowNode, strokeScaling = ""): string {
  const shape = resolveFlowShape(node.shape);
  const colors = resolveFlowNodeColors(node);
  const layout = layoutFlowNode(node);
  const outline = getFlowShapePath(shape, node);
  const background = !FLOW_SHAPES[shape].filled && colors.bg !== "none"
    ? `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="4" fill="${colors.bg}"/>`
    : "";
  const path = outline
    ? `<path d="${outline}" fill="${FLOW_SHAPES[shape].filled ? colors.bg : "none"}" stroke="${colors.border}" stroke-width="1.4" stroke-linejoin="round"${strokeScaling}/>`
    : "";
  const markers = resolveMindMapMarkers(node.markers).map((marker, index) => (
    `<g data-mindmap-marker="${escapeXml(marker.id)}" transform="translate(${node.x + layout.markerX + getFlowMarkerOffset(index)} ${node.y + layout.markerY}) scale(${MARKER_ICON_SIZE / 16})">${getMarkerInnerSvg(marker)}</g>`
  )).join("");
  const text = layout.lines.map((line) => (
    `<tspan x="${node.x + layout.textX}" y="${node.y + line.y}">${escapeXml(line.text)}</tspan>`
  )).join("");
  const { caption } = layout;
  const attachments = caption
    ? renderAttachmentCaption(caption, { x: node.x + caption.x, y: node.y + caption.y }, colors.text)
    : "";
  const title = [node.text, ...getAttachmentNames(node.attachments)].join("\n");
  return `<g data-flow-node-id="${escapeXml(node.id)}"><title>${escapeXml(title)}</title>${background}${path}${markers}<text text-anchor="${layout.textAnchor}" font-family="${DIAGRAM_FONT_FAMILY}" font-size="${FLOW_FONT_SIZE}" fill="${colors.text}">${text}</text>${attachments}</g>`;
}

export function renderFlowEdge(edge: FlowEdge, geometry: ConnectorGeometry, strokeScaling = ""): string {
  const colors = resolveFlowEdgeColors(edge);
  const dash = edge.line === "dashed" ? ' stroke-dasharray="6 3"' : "";
  const arrows = geometry.arrows.map((path) => `<path d="${path}" fill="${colors.line}"/>`).join("");
  let label = "";
  if (edge.label) {
    const placement = getConnectorLabelPlacement(geometry.label);
    label = `<text x="${placement.x}" y="${placement.y}" text-anchor="${placement.textAnchor}" font-family="${DIAGRAM_FONT_FAMILY}" font-size="${CONNECTOR_LABEL_FONT_SIZE}" fill="${colors.label}">${escapeXml(edge.label)}</text>`;
  }
  return `<g data-flow-edge-id="${escapeXml(edge.id)}"><path d="${geometry.path}" fill="none" stroke="${colors.line}" stroke-width="1.6"${dash}${strokeScaling}/>${arrows}${label}</g>`;
}

/** 图形主体，不含外层 svg 标签。 */
export function renderFlowSnapshotBody(diagram: FlowDiagram, options: { scaleStrokes?: boolean } = {}): string {
  const byId = new Map(diagram.nodes.map((node) => [node.id, node]));
  const strokeScaling = options.scaleStrokes ? "" : ' vector-effect="non-scaling-stroke"';
  const edges = diagram.edges.map((edge) => (
    renderFlowEdge(edge, buildFlowEdgeGeometry(edge, byId.get(edge.from.nodeId)!, byId.get(edge.to.nodeId)!), strokeScaling)
  )).join("");
  return edges + diagram.nodes.map((node) => renderFlowNode(node, strokeScaling)).join("");
}
