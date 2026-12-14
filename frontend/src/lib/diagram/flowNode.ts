import type { DiagramSide, FlowEdge, FlowNode } from "@/types";
import { getMarkerRowWidth, MARKER_ICON_GAP, MARKER_ICON_SIZE } from "@/lib/mindMapNodeMetrics";
import { resolveMindMapMarkers } from "@/lib/mindMapMarkers";
import { ATTACHMENT_ROW_HEIGHT, getAttachmentNames, layoutAttachmentCaption, type AttachmentCaption } from "./attachments";
import { buildConnectorGeometry, type ConnectorGeometry } from "./connector";
import type { DiagramRect } from "./routing";
import { FLOW_SHAPES, getDataSkew, getDocumentWave, resolveFlowShape } from "./shapes";
import { safeColor } from "./svg";
import { wrapText } from "./text";

export const FLOW_FONT_SIZE = 13;
export const FLOW_LINE_HEIGHT = 18;
export const FLOW_NEUTRAL_COLOR = "#64748b";

const MARKER_ROW_HEIGHT = MARKER_ICON_SIZE + 4;
const PADDING_Y = 6;
/** 菱形越靠上下两角越窄，文字区域至少留这么宽。 */
const MIN_DECISION_TEXT_WIDTH = 39;

export interface FlowNodeLayout {
  /** 坐标相对节点左上角，y 是文字基线。 */
  lines: Array<{ text: string; y: number }>;
  textX: number;
  textAnchor: "start" | "middle";
  /** 标记行左上角。 */
  markerX: number;
  markerY: number;
  /** 附件那一行，没有附件时为空；x、y 是左上角。 */
  caption: AttachmentCaption & { x: number; y: number } | null;
  contentHeight: number;
}

type MeasuredNode = Pick<FlowNode, "width" | "height" | "text" | "markers" | "attachments"> & { shape: string };

function getTextBox(node: MeasuredNode): { left: number; right: number; bottom: number } {
  switch (resolveFlowShape(node.shape)) {
    case "terminator": return { left: 16, right: 16, bottom: 0 };
    case "data": return { left: getDataSkew(node.width) + 4, right: getDataSkew(node.width) + 4, bottom: 0 };
    case "document": return { left: 10, right: 10, bottom: getDocumentWave(node.height) * 2 };
    case "annotation": return { left: 12, right: 6, bottom: 0 };
    case "text": return { left: 2, right: 2, bottom: 0 };
    case "decision": return { left: 0, right: 0, bottom: 0 };
    default: return { left: 10, right: 10, bottom: 0 };
  }
}

function getMarkerHeight(node: MeasuredNode): number {
  return resolveMindMapMarkers(node.markers).length > 0 ? MARKER_ROW_HEIGHT : 0;
}

function getCaptionHeight(node: MeasuredNode): number {
  return getAttachmentNames(node.attachments).length > 0 ? ATTACHMENT_ROW_HEIGHT : 0;
}

/** 菱形能放下给定高度的内容时，内容可用的宽度。 */
function getDecisionWidth(node: MeasuredNode, contentHeight: number): number {
  return node.width * (1 - contentHeight / node.height) - 4;
}

function wrapNodeText(node: MeasuredNode): { lines: string[]; fits: boolean } {
  const extra = getMarkerHeight(node) + getCaptionHeight(node);
  if (resolveFlowShape(node.shape) !== "decision") {
    const box = getTextBox(node);
    const lines = wrapText(node.text, Math.max(FLOW_FONT_SIZE, node.width - box.left - box.right), FLOW_FONT_SIZE);
    const needed = lines.length * FLOW_LINE_HEIGHT + extra + PADDING_Y * 2 + box.bottom;
    return { lines, fits: needed <= node.height + 0.01 };
  }
  // 行数越多，菱形里能用的宽度越窄，逐个行数试到放得下为止。
  for (let count = 1; ; count += 1) {
    const width = getDecisionWidth(node, count * FLOW_LINE_HEIGHT + extra);
    if (width < MIN_DECISION_TEXT_WIDTH) {
      return { lines: wrapText(node.text, Math.max(MIN_DECISION_TEXT_WIDTH, node.width / 2), FLOW_FONT_SIZE), fits: false };
    }
    const lines = wrapText(node.text, width, FLOW_FONT_SIZE);
    if (lines.length <= count) return { lines, fits: true };
  }
}

/** 放得下全部文字、标记和附件行的最小高度，不小于当前高度。 */
export function fitFlowNodeHeight(node: MeasuredNode): number {
  let height = node.height;
  while (!wrapNodeText({ ...node, height }).fits) height += 8;
  return height;
}

/** 文字、标记和附件行在节点里的位置；画布、快照和导出共用，换行结果一致。 */
export function layoutFlowNode(node: MeasuredNode): FlowNodeLayout {
  const { lines } = wrapNodeText(node);
  const box = getTextBox(node);
  const markers = getMarkerHeight(node);
  const contentHeight = lines.length * FLOW_LINE_HEIGHT + markers + getCaptionHeight(node);
  const top = (node.height - box.bottom - contentHeight) / 2;
  const shape = resolveFlowShape(node.shape);
  const { align } = FLOW_SHAPES[shape];
  const centerX = (box.left + node.width - box.right) / 2;
  const firstLine = top + markers + FLOW_LINE_HEIGHT / 2 + 4.5;
  const names = getAttachmentNames(node.attachments);
  const caption = layoutAttachmentCaption(names, shape === "decision"
    ? getDecisionWidth(node, contentHeight)
    : node.width - box.left - box.right);
  return {
    lines: lines.map((text, index) => ({ text, y: firstLine + index * FLOW_LINE_HEIGHT })),
    textX: align === "start" ? box.left : centerX,
    textAnchor: align,
    markerX: align === "start" ? box.left : centerX - (getMarkerRowWidth(node.markers) - 4) / 2,
    markerY: top,
    caption: names.length > 0
      ? { ...caption, x: align === "start" ? box.left : centerX - caption.width / 2, y: top + markers + lines.length * FLOW_LINE_HEIGHT }
      : null,
    contentHeight,
  };
}

export function getFlowMarkerOffset(index: number): number {
  return index * (MARKER_ICON_SIZE + MARKER_ICON_GAP);
}

/** 连线从某一边进出时用的外框：斜边和波浪边要往里收，其余方向保持原样，同一中线上的连线才是直的。 */
export function getFlowConnectorRect(node: DiagramRect & { shape: string }, side: DiagramSide): DiagramRect {
  const { x, y, width, height } = node;
  const shape = resolveFlowShape(node.shape);
  if (shape === "data" && (side === "left" || side === "right")) {
    const inset = getDataSkew(width) / 2;
    return { x: x + inset, y, width: width - inset * 2, height };
  }
  if (shape === "document" && side === "bottom") return { x, y, width, height: height - getDocumentWave(height) };
  return { x, y, width, height };
}

export function buildFlowEdgeGeometry(edge: FlowEdge, from: FlowNode, to: FlowNode): ConnectorGeometry {
  return buildConnectorGeometry({
    from: getFlowConnectorRect(from, edge.from.side),
    to: getFlowConnectorRect(to, edge.to.side),
    fromSide: edge.from.side,
    toSide: edge.to.side,
    route: "orthogonal",
    arrow: edge.arrow ?? "end",
    bend: edge.bend,
  });
}

/** 没有底色的形状直接画在背景上，文字跟随页面文字颜色，深浅主题都看得清。 */
export function resolveFlowNodeColors(node: Pick<FlowNode, "style"> & { shape: string }) {
  const { filled } = FLOW_SHAPES[resolveFlowShape(node.shape)];
  return {
    bg: safeColor(node.style?.bg, filled ? "#ffffff" : "none"),
    text: safeColor(node.style?.color, filled || safeColor(node.style?.bg, "") ? "#1f2937" : "currentColor"),
    border: safeColor(node.style?.border, FLOW_NEUTRAL_COLOR),
  };
}

export function resolveFlowEdgeColors(edge: Pick<FlowEdge, "color">) {
  return { line: safeColor(edge.color, FLOW_NEUTRAL_COLOR), label: safeColor(edge.color, "currentColor") };
}
