import type { DiagramSide } from "@/types";
import {
  formatCoordinate,
  orthogonalPathD,
  routeOrthogonal,
  type DiagramPoint,
  type DiagramRect,
  type OrthogonalRoute,
} from "./routing";
import { estimateTextWidth } from "./text";

export type DiagramArrow = "end" | "both" | "none";

export interface ConnectorInput {
  from: DiagramRect;
  to: DiagramRect;
  fromSide: DiagramSide;
  toSide: DiagramSide;
  route: "curve" | "orthogonal";
  arrow: DiagramArrow;
  bend?: number;
}

export interface ConnectorGeometry {
  /** 线条 path；有箭头的一端已经缩短，不会从箭头尖露出来。 */
  path: string;
  /** 实心箭头的 path，不用 SVG marker，避免同页多张图的 id 互相覆盖。 */
  arrows: string[];
  label: OrthogonalRoute["label"];
  handle: OrthogonalRoute["handle"];
  bend: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export const CONNECTOR_LABEL_FONT_SIZE = 12;

const ARROW_LENGTH = 11;
const ARROW_HALF_WIDTH = 4.5;

const NORMALS: Record<DiagramSide, DiagramPoint> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

export function getSideAnchor(rect: DiagramRect, side: DiagramSide): DiagramPoint {
  if (side === "top") return { x: rect.x + rect.width / 2, y: rect.y };
  if (side === "bottom") return { x: rect.x + rect.width / 2, y: rect.y + rect.height };
  if (side === "left") return { x: rect.x, y: rect.y + rect.height / 2 };
  return { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
}

function along(point: DiagramPoint, normal: DiagramPoint, distance: number): DiagramPoint {
  return { x: point.x + normal.x * distance, y: point.y + normal.y * distance };
}

/** 尖端落在节点边上，底边朝外。 */
function arrowPath(tip: DiagramPoint, normal: DiagramPoint): string {
  const base = along(tip, normal, ARROW_LENGTH);
  const a = { x: base.x - normal.y * ARROW_HALF_WIDTH, y: base.y + normal.x * ARROW_HALF_WIDTH };
  const b = { x: base.x + normal.y * ARROW_HALF_WIDTH, y: base.y - normal.x * ARROW_HALF_WIDTH };
  const format = (point: DiagramPoint) => `${formatCoordinate(point.x)},${formatCoordinate(point.y)}`;
  return `M${format(tip)} L${format(a)} L${format(b)} Z`;
}

function distanceBetween(a: DiagramPoint, b: DiagramPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function boundsOf(points: DiagramPoint[]): ConnectorGeometry["bounds"] {
  return {
    minX: Math.min(...points.map((point) => point.x)),
    minY: Math.min(...points.map((point) => point.y)),
    maxX: Math.max(...points.map((point) => point.x)),
    maxY: Math.max(...points.map((point) => point.y)),
  };
}

/** 两个矩形之间的一条连线。画布、快照和导出都用它，保证走线一致。 */
export function buildConnectorGeometry(input: ConnectorInput): ConnectorGeometry {
  const { from, to, fromSide, toSide, arrow } = input;
  const start = getSideAnchor(from, fromSide);
  const end = getSideAnchor(to, toSide);
  const startNormal = NORMALS[fromSide];
  const endNormal = NORMALS[toSide];
  const arrows: string[] = [];
  if (arrow !== "none") arrows.push(arrowPath(end, endNormal));
  if (arrow === "both") arrows.push(arrowPath(start, startNormal));

  if (input.route === "orthogonal") {
    const route = routeOrthogonal({ from, to, fromSide, toSide, bend: input.bend });
    const line = route.points.map((point) => ({ ...point }));
    const trim = (index: number, neighbor: number, normal: DiagramPoint) => {
      const room = distanceBetween(line[index], line[neighbor]) - 1;
      line[index] = along(line[index], normal, Math.max(0, Math.min(ARROW_LENGTH - 2, room)));
    };
    if (arrow !== "none") trim(line.length - 1, line.length - 2, endNormal);
    if (arrow === "both") trim(0, 1, startNormal);
    return {
      path: orthogonalPathD(line),
      arrows,
      label: route.label,
      handle: route.handle,
      bend: route.bend,
      bounds: boundsOf(route.points),
    };
  }

  const reach = Math.max(24, Math.min(120, distanceBetween(start, end) / 2));
  const lineStart = arrow === "both" ? along(start, startNormal, ARROW_LENGTH - 2) : start;
  const lineEnd = arrow !== "none" ? along(end, endNormal, ARROW_LENGTH - 2) : end;
  const c1 = along(lineStart, startNormal, reach);
  const c2 = along(lineEnd, endNormal, reach);
  const at = (t: number): DiagramPoint => {
    const u = 1 - t;
    return {
      x: u * u * u * lineStart.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * lineEnd.x,
      y: u * u * u * lineStart.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * lineEnd.y,
    };
  };
  const samples = Array.from({ length: 17 }, (_, index) => at(index / 16));
  const middle = at(0.5);
  const steep = Math.abs(at(0.55).y - at(0.45).y) > Math.abs(at(0.55).x - at(0.45).x);
  const format = (point: DiagramPoint) => `${formatCoordinate(point.x)},${formatCoordinate(point.y)}`;
  return {
    path: `M${format(lineStart)} C${format(c1)} ${format(c2)} ${format(lineEnd)}`,
    arrows,
    label: { ...middle, side: fromSide === toSide ? fromSide : steep ? "right" : "top" },
    handle: null,
    bend: 0,
    bounds: boundsOf([start, end, ...samples]),
  };
}

/** 文字贴在线外侧，不压在线上，因此不需要背景底色。 */
export function getConnectorLabelPlacement(label: ConnectorGeometry["label"]): {
  x: number;
  y: number;
  textAnchor: "start" | "middle" | "end";
} {
  if (label.side === "bottom") return { x: label.x, y: label.y + CONNECTOR_LABEL_FONT_SIZE + 4, textAnchor: "middle" };
  if (label.side === "left") return { x: label.x - 7, y: label.y + 4, textAnchor: "end" };
  if (label.side === "right") return { x: label.x + 7, y: label.y + 4, textAnchor: "start" };
  return { x: label.x, y: label.y - 6, textAnchor: "middle" };
}

/** 线条连同文字的占用范围，计算画布大小时用。 */
export function getConnectorExtent(geometry: ConnectorGeometry, label?: string): ConnectorGeometry["bounds"] {
  const extent = { ...geometry.bounds };
  if (!label) return extent;
  const placement = getConnectorLabelPlacement(geometry.label);
  const width = estimateTextWidth(label, CONNECTOR_LABEL_FONT_SIZE);
  const left = placement.x - (placement.textAnchor === "middle" ? width / 2 : placement.textAnchor === "end" ? width : 0);
  extent.minX = Math.min(extent.minX, left);
  extent.maxX = Math.max(extent.maxX, left + width);
  extent.minY = Math.min(extent.minY, placement.y - CONNECTOR_LABEL_FONT_SIZE);
  extent.maxY = Math.max(extent.maxY, placement.y + 4);
  return extent;
}
