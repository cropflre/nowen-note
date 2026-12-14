import type { FlowShape } from "@/types";
import { formatCoordinate, type DiagramRect } from "./routing";

export interface FlowShapeDefinition {
  /** 新建节点的默认尺寸。 */
  width: number;
  height: number;
  /** 有封闭轮廓，默认填底色；注释和纯文本没有。 */
  filled: boolean;
  /** 文字靠左还是居中。 */
  align: "start" | "middle";
}

export const FLOW_SHAPES: Record<FlowShape, FlowShapeDefinition> = {
  process: { width: 140, height: 56, filled: true, align: "middle" },
  terminator: { width: 140, height: 48, filled: true, align: "middle" },
  decision: { width: 160, height: 88, filled: true, align: "middle" },
  document: { width: 140, height: 64, filled: true, align: "middle" },
  data: { width: 160, height: 56, filled: true, align: "middle" },
  annotation: { width: 150, height: 48, filled: false, align: "start" },
  text: { width: 120, height: 32, filled: false, align: "middle" },
};

/** 不认识的形状按处理框画。 */
export function resolveFlowShape(value: unknown): FlowShape {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(FLOW_SHAPES, value)
    ? value as FlowShape
    : "process";
}

/** 平行四边形左右两边的倾斜量。 */
export function getDataSkew(width: number): number {
  return Math.min(16, width * 0.2);
}

/** 文档形状底部波浪的振幅。 */
export function getDocumentWave(height: number): number {
  return Math.min(7, height * 0.12);
}

/** 形状轮廓。编辑器、嵌入快照和导出共用；纯文本没有轮廓，返回空串。 */
export function getFlowShapePath(shape: FlowShape, rect: DiagramRect): string {
  const left = formatCoordinate(rect.x);
  const top = formatCoordinate(rect.y);
  const right = formatCoordinate(rect.x + rect.width);
  const bottom = formatCoordinate(rect.y + rect.height);
  const centerX = formatCoordinate(rect.x + rect.width / 2);
  const centerY = formatCoordinate(rect.y + rect.height / 2);
  switch (shape) {
    case "text":
      return "";
    case "decision":
      return `M${centerX},${top} L${right},${centerY} L${centerX},${bottom} L${left},${centerY} Z`;
    case "terminator":
      return roundedRect(rect, rect.height / 2);
    case "data": {
      const skew = getDataSkew(rect.width);
      return `M${formatCoordinate(rect.x + skew)},${top} L${right},${top} L${formatCoordinate(rect.x + rect.width - skew)},${bottom} L${left},${bottom} Z`;
    }
    case "document": {
      const wave = getDocumentWave(rect.height);
      const base = formatCoordinate(rect.y + rect.height - wave);
      const quarter = rect.width / 4;
      return `M${left},${top} L${right},${top} L${right},${base}`
        + ` Q${formatCoordinate(rect.x + quarter * 3)},${formatCoordinate(rect.y + rect.height - wave * 3)} ${centerX},${base}`
        + ` Q${formatCoordinate(rect.x + quarter)},${formatCoordinate(rect.y + rect.height + wave)} ${left},${base} Z`;
    }
    case "annotation": {
      const lip = formatCoordinate(rect.x + Math.min(10, rect.width / 4));
      return `M${lip},${top} L${left},${top} L${left},${bottom} L${lip},${bottom}`;
    }
    default:
      return roundedRect(rect, 4);
  }
}

function roundedRect(rect: DiagramRect, maxRadius: number): string {
  const radius = Math.min(maxRadius, rect.width / 2, rect.height / 2);
  const r = formatCoordinate(radius);
  const left = rect.x;
  const top = rect.y;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const arc = (x: number, y: number) => `A${r},${r} 0 0 1 ${formatCoordinate(x)},${formatCoordinate(y)}`;
  return `M${formatCoordinate(left + radius)},${formatCoordinate(top)} L${formatCoordinate(right - radius)},${formatCoordinate(top)} ${arc(right, top + radius)}`
    + ` L${formatCoordinate(right)},${formatCoordinate(bottom - radius)} ${arc(right - radius, bottom)}`
    + ` L${formatCoordinate(left + radius)},${formatCoordinate(bottom)} ${arc(left, bottom - radius)}`
    + ` L${formatCoordinate(left)},${formatCoordinate(top + radius)} ${arc(left + radius, top)} Z`;
}
