import type { MindMapBoundary, MindMapRelation } from "@/types";
import type { DiagramPoint, DiagramRect } from "@/lib/diagram/routing";
import { buildRelationGeometry, usesLegacyRelationStyle } from "@/lib/mindMapRelationGeometry";

/** 画布上选中的连线或外框。 */
export interface MindMapConnectorSelection {
  kind: "relation" | "boundary";
  id: string;
}

export type MindMapNodeRects = Map<string, DiagramRect>;

const BOUNDARY_PADDING = 16;
export const LEGACY_LABEL_FONT_SIZE = 11;

/** 没有设置过样式的关系线，画布上一直是中心到中心的弧线。 */
export function getLegacyRelationLayout(from: DiagramRect, to: DiagramRect) {
  const fx = from.x + from.width / 2;
  const fy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height / 2;
  const mx = (fx + tx) / 2;
  const my = (fy + ty) / 2 - 40;
  return { path: `M${fx},${fy} Q${mx},${my} ${tx},${ty}`, labelX: mx, labelY: my - 6, middle: { x: mx, y: (fy + ty) / 2 - 20 } };
}

export function getBoundaryRect(boundary: MindMapBoundary, nodes: MindMapNodeRects): DiagramRect | null {
  const rects = boundary.nodeIds.map((id) => nodes.get(id)).filter((rect): rect is DiagramRect => !!rect);
  if (rects.length < 2) return null;
  const x = Math.min(...rects.map((rect) => rect.x)) - BOUNDARY_PADDING;
  const y = Math.min(...rects.map((rect) => rect.y)) - BOUNDARY_PADDING;
  return {
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) + BOUNDARY_PADDING - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) + BOUNDARY_PADDING - y,
  };
}

/** 工具条的锚点（画布坐标）；连线或外框当前不可见时返回 null。 */
export function getConnectorAnchor(
  selection: MindMapConnectorSelection,
  relations: MindMapRelation[] | undefined,
  boundaries: MindMapBoundary[] | undefined,
  nodes: MindMapNodeRects,
): DiagramPoint | null {
  if (selection.kind === "boundary") {
    const boundary = boundaries?.find((item) => item.id === selection.id);
    const rect = boundary && getBoundaryRect(boundary, nodes);
    return rect ? { x: rect.x + rect.width / 2, y: rect.y } : null;
  }
  const relation = relations?.find((item) => item.id === selection.id);
  const from = relation && nodes.get(relation.fromId);
  const to = relation && nodes.get(relation.toId);
  if (!relation || !from || !to) return null;
  if (usesLegacyRelationStyle(relation)) return getLegacyRelationLayout(from, to).middle;
  const { label } = buildRelationGeometry(relation, from, to);
  return { x: label.x, y: label.y };
}
