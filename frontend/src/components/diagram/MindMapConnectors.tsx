import React from "react";
import type { MindMapBoundary, MindMapRelation } from "@/types";
import { CONNECTOR_LABEL_FONT_SIZE, getConnectorLabelPlacement } from "@/lib/diagram/connector";
import { estimateTextWidth } from "@/lib/diagram/text";
import {
  getBoundaryRect,
  getLegacyRelationLayout,
  LEGACY_LABEL_FONT_SIZE,
  type MindMapConnectorSelection,
  type MindMapNodeRects,
} from "@/lib/mindMapConnectorLayout";
import { buildRelationGeometry, resolveRelationStyle, usesLegacyRelationStyle } from "@/lib/mindMapRelationGeometry";
import { isolatePointerEvents } from "./isolateEvents";

/** 关系线和外框的可见部分。没有新样式字段的关系线保持原来的画法。 */
export const MindMapConnectorShapes = React.memo(function MindMapConnectorShapes({ relations, boundaries, nodes }: {
  relations: MindMapRelation[] | undefined;
  boundaries: MindMapBoundary[] | undefined;
  nodes: MindMapNodeRects;
}) {
  return (
    <>
      {relations?.map((relation) => {
        const from = nodes.get(relation.fromId);
        const to = nodes.get(relation.toId);
        if (!from || !to) return null;
        if (usesLegacyRelationStyle(relation)) {
          const layout = getLegacyRelationLayout(from, to);
          return (
            <g key={relation.id}>
              <path d={layout.path} fill="none" stroke="#f59e0b" strokeWidth={2} strokeDasharray="6 3" markerEnd="url(#arrowhead)" />
              {relation.label && <text x={layout.labelX} y={layout.labelY} textAnchor="middle" fontSize={LEGACY_LABEL_FONT_SIZE} fill="#f59e0b">{relation.label}</text>}
            </g>
          );
        }
        const style = resolveRelationStyle(relation);
        const geometry = buildRelationGeometry(relation, from, to);
        const label = getConnectorLabelPlacement(geometry.label);
        return (
          <g key={relation.id}>
            <path d={geometry.path} fill="none" stroke={style.color} strokeWidth={2} strokeDasharray={style.line === "dashed" ? "6 3" : undefined} />
            {geometry.arrows.map((path, index) => <path key={index} d={path} fill={style.color} />)}
            {relation.label && <text x={label.x} y={label.y} textAnchor={label.textAnchor} fontSize={CONNECTOR_LABEL_FONT_SIZE} fill={style.color}>{relation.label}</text>}
          </g>
        );
      })}
      <defs>
        <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="10" refY="3.5" orient="auto">
          <polygon points="0 0, 10 3.5, 0 7" fill="#f59e0b" />
        </marker>
      </defs>
      {boundaries?.map((boundary) => {
        const rect = getBoundaryRect(boundary, nodes);
        if (!rect) return null;
        return (
          <g key={boundary.id}>
            <rect
              {...rect}
              rx={8} fill={boundary.color + "10"} stroke={boundary.color || "#6366f1"}
              strokeWidth={2} strokeDasharray="8 4"
            />
            {boundary.label && <text x={rect.x + 8} y={rect.y - 4} fontSize={11} fill={boundary.color || "#6366f1"}>{boundary.label}</text>}
          </g>
        );
      })}
    </>
  );
});

/** 透明的加宽点击区；画在节点下面，不挡节点。 */
export function MindMapConnectorHitAreas({ relations, boundaries, nodes, zoom, selection, onSelect }: {
  relations: MindMapRelation[] | undefined;
  boundaries: MindMapBoundary[] | undefined;
  nodes: MindMapNodeRects;
  zoom: number;
  selection: MindMapConnectorSelection | null;
  onSelect: (selection: MindMapConnectorSelection) => void;
}) {
  const hitProps = (kind: MindMapConnectorSelection["kind"], id: string) => ({
    fill: "none",
    stroke: "transparent",
    strokeWidth: 16 / zoom,
    pointerEvents: "stroke" as const,
    className: "cursor-pointer",
    onPointerDown: (event: React.PointerEvent) => { if (event.button === 0) event.stopPropagation(); },
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); onSelect({ kind, id }); },
  });
  const highlight = { fill: "none", stroke: "rgba(59,130,246,0.3)", strokeWidth: 8 / zoom, pointerEvents: "none" as const };
  const isSelected = (kind: MindMapConnectorSelection["kind"], id: string) => selection?.kind === kind && selection.id === id;
  return (
    <>
      {boundaries?.map((boundary) => {
        const rect = getBoundaryRect(boundary, nodes);
        return rect && (
          <React.Fragment key={boundary.id}>
            {isSelected("boundary", boundary.id) && <rect {...rect} rx={8} {...highlight} />}
            <rect data-mindmap-boundary-id={boundary.id} {...rect} rx={8} {...hitProps("boundary", boundary.id)} />
          </React.Fragment>
        );
      })}
      {relations?.map((relation) => {
        const from = nodes.get(relation.fromId);
        const to = nodes.get(relation.toId);
        if (!from || !to) return null;
        const legacy = usesLegacyRelationStyle(relation);
        const layout = legacy ? getLegacyRelationLayout(from, to) : null;
        const geometry = layout ? null : buildRelationGeometry(relation, from, to);
        const label = layout
          ? { x: layout.labelX, y: layout.labelY, textAnchor: "middle" as const }
          : getConnectorLabelPlacement(geometry!.label);
        const fontSize = layout ? LEGACY_LABEL_FONT_SIZE : CONNECTOR_LABEL_FONT_SIZE;
        const labelWidth = relation.label ? estimateTextWidth(relation.label, fontSize) + 8 : 0;
        const labelX = label.textAnchor === "middle" ? label.x - labelWidth / 2 : label.textAnchor === "end" ? label.x - labelWidth + 4 : label.x - 4;
        const props = hitProps("relation", relation.id);
        const path = layout ? layout.path : geometry!.path;
        return (
          <React.Fragment key={relation.id}>
            {isSelected("relation", relation.id) && <path d={path} {...highlight} />}
            <path data-mindmap-relation-id={relation.id} d={path} {...props} />
            {relation.label && (
              <rect x={labelX} y={label.y - fontSize - 2} width={labelWidth} height={fontSize + 8} {...props} stroke="none" fill="transparent" pointerEvents="all" />
            )}
          </React.Fragment>
        );
      })}
    </>
  );
}

/** 选中折线的中段手柄；画在节点上面，避免被挡住而拖不动。 */
export function MindMapRelationBendHandle({ relation, nodes, zoom, label, onBendStart }: {
  relation: MindMapRelation;
  nodes: MindMapNodeRects;
  zoom: number;
  label: string;
  onBendStart: (start: { axis: "x" | "y"; bend: number }, event: React.PointerEvent) => void;
}) {
  const from = nodes.get(relation.fromId);
  const to = nodes.get(relation.toId);
  if (!from || !to || usesLegacyRelationStyle(relation)) return null;
  const { handle, bend } = buildRelationGeometry(relation, from, to);
  if (!handle) return null;
  return (
    <g
      {...isolatePointerEvents}
      data-mindmap-relation-bend="true"
      style={{ cursor: handle.axis === "x" ? "ew-resize" : "ns-resize", touchAction: "none" }}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        event.preventDefault();
        onBendStart({ axis: handle.axis, bend }, event);
      }}
    >
      <title>{label}</title>
      <circle cx={handle.x} cy={handle.y} r={16 / zoom} fill="transparent" />
      <circle cx={handle.x} cy={handle.y} r={5.5 / zoom} fill="#ffffff" stroke="#3b82f6" strokeWidth={2 / zoom} />
    </g>
  );
}
