import type { DiagramSide, MindMapRelation } from "@/types";
import { buildConnectorGeometry, type ConnectorGeometry, type DiagramArrow } from "@/lib/diagram/connector";
import { resolveAutoSides, type DiagramRect } from "@/lib/diagram/routing";
import { safeColor } from "@/lib/diagram/svg";

export const DEFAULT_RELATION_COLOR = "#f59e0b";

export interface ResolvedRelationStyle {
  line: "solid" | "dashed";
  arrow: DiagramArrow;
  color: string;
  route: "curve" | "orthogonal";
}

const STYLE_FIELDS = ["line", "arrow", "color", "route", "bend", "fromSide", "toSide"] as const;

/** 没设置过任何新样式的关系线：各渲染器沿用原来的画法，旧图外观不变。 */
export function usesLegacyRelationStyle(relation: MindMapRelation): boolean {
  return STYLE_FIELDS.every((field) => relation[field] === undefined || relation[field] === null);
}

export function resolveRelationStyle(relation: MindMapRelation): ResolvedRelationStyle {
  return {
    line: relation.line === "solid" ? "solid" : "dashed",
    arrow: relation.arrow === "both" || relation.arrow === "none" ? relation.arrow : "end",
    color: safeColor(relation.color, DEFAULT_RELATION_COLOR),
    route: relation.route === "orthogonal" ? "orthogonal" : "curve",
  };
}

function isSide(value: unknown): value is DiagramSide {
  return value === "top" || value === "right" || value === "bottom" || value === "left";
}

export function buildRelationGeometry(
  relation: MindMapRelation,
  from: DiagramRect,
  to: DiagramRect,
): ConnectorGeometry {
  const style = resolveRelationStyle(relation);
  const auto = resolveAutoSides(from, to);
  return buildConnectorGeometry({
    from,
    to,
    fromSide: isSide(relation.fromSide) ? relation.fromSide : auto.fromSide,
    toSide: isSide(relation.toSide) ? relation.toSide : auto.toSide,
    route: style.route,
    arrow: style.arrow,
    bend: relation.bend,
  });
}
