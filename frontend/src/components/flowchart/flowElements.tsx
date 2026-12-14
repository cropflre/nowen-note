import { memo, useContext, useMemo, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  Handle,
  useInternalNode,
  useStoreApi,
  type ConnectionLineComponentProps,
  type EdgeProps,
  type InternalNode,
  type NodeProps,
  type Position,
} from "@xyflow/react";
import { FileText, Link as LinkIcon, StickyNote } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DiagramSide, FlowNode } from "@/types";
import {
  buildConnectorGeometry,
  CONNECTOR_LABEL_FONT_SIZE,
  getConnectorLabelPlacement,
} from "@/lib/diagram/connector";
import { ATTACHMENT_ROW_HEIGHT, getAttachmentNames } from "@/lib/diagram/attachments";
import { buildFlowEdgeGeometry, getFlowConnectorRect, layoutFlowNode } from "@/lib/diagram/flowNode";
import { renderFlowEdge, renderFlowNode } from "@/lib/diagram/flowSnapshot";
import { getLinkedNoteId, normalizeNodeLink } from "@/lib/diagram/nodeLink";
import { resolveAutoSides } from "@/lib/diagram/routing";
import { estimateTextWidth } from "@/lib/diagram/text";
import { DIAGRAM_SIDES, FlowCanvasContext, getFlowSideAnchor, type FlowCanvasEdge, type FlowCanvasNode } from "./flowCanvasModel";

const keepCanvasIdle = {
  onPointerDown: (event: ReactPointerEvent) => event.stopPropagation(),
  onDoubleClick: (event: MouseEvent) => event.stopPropagation(),
};

export const FlowNodeView = memo(function FlowNodeView({ data, isConnectable }: NodeProps<FlowCanvasNode>) {
  const { t } = useTranslation();
  const { openNote, openAttachments, openLinkedNote } = useContext(FlowCanvasContext);
  const { node } = data;
  const local = useMemo(() => ({ ...node, x: 0, y: 0 }), [node]);
  const html = useMemo(() => renderFlowNode(local), [local]);
  const caption = useMemo(() => layoutFlowNode(local).caption, [local]);
  const attachmentNames = getAttachmentNames(node.attachments).join("、");
  const linkedNoteId = getLinkedNoteId(node.link);
  return (
    <>
      <svg width={node.width} height={node.height} className="block overflow-visible" dangerouslySetInnerHTML={{ __html: html }} />
      {(node.note || node.link) && (
        <span className="nodrag nopan flow-node-badges">
          {node.note && (
            <button
              type="button"
              aria-label={t("diagram.flow.viewNote")}
              title={node.note}
              {...keepCanvasIdle}
              onClick={(event) => { event.stopPropagation(); openNote(node.id, event.currentTarget); }}
            >
              <StickyNote size={11} />
            </button>
          )}
          {linkedNoteId && (
            <button
              type="button"
              aria-label={t("diagram.link.openNote")}
              title={t("diagram.link.openNote")}
              {...keepCanvasIdle}
              onClick={(event) => { event.stopPropagation(); openLinkedNote(linkedNoteId); }}
            >
              <FileText size={11} />
            </button>
          )}
          {node.link && !linkedNoteId && (
            <a
              href={normalizeNodeLink(node.link)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("diagram.flow.openLink")}
              title={node.link}
              {...keepCanvasIdle}
              onClick={(event) => event.stopPropagation()}
            >
              <LinkIcon size={11} />
            </a>
          )}
        </span>
      )}
      {caption && (
        <button
          type="button"
          className="flow-node-attachments"
          style={{ left: caption.x, top: caption.y, width: caption.width, height: ATTACHMENT_ROW_HEIGHT }}
          aria-label={t("diagram.attachments.view", { names: attachmentNames })}
          title={attachmentNames}
          {...keepCanvasIdle}
          onClick={(event) => { event.stopPropagation(); openAttachments(node.id, event.currentTarget); }}
        />
      )}
      {DIAGRAM_SIDES.map((side) => {
        const anchor = getFlowSideAnchor(local, side);
        return (
          <Handle
            key={side}
            id={side}
            type="source"
            position={side as Position}
            isConnectable={isConnectable}
            className="flow-handle"
            style={{ left: anchor.x, top: anchor.y }}
          />
        );
      })}
    </>
  );
});

/** 节点的实时位置：拖动时图数据还没改，以画布里的为准。 */
function liveNode(internal: InternalNode<FlowCanvasNode>): FlowNode {
  const { x, y } = internal.internals.positionAbsolute;
  return { ...internal.data.node, x, y };
}

export const FlowEdgeView = memo(function FlowEdgeView({ data, source, target }: EdgeProps<FlowCanvasEdge>) {
  const { t } = useTranslation();
  const { bendEdge } = useContext(FlowCanvasContext);
  const store = useStoreApi();
  const sourceNode = useInternalNode<FlowCanvasNode>(source);
  const targetNode = useInternalNode<FlowCanvasNode>(target);
  const [draftBend, setDraftBend] = useState<number | null>(null);
  if (!data || !sourceNode || !targetNode) return null;

  const edge = draftBend === null ? data.edge : { ...data.edge, bend: draftBend };
  const from = liveNode(sourceNode);
  const to = liveNode(targetNode);
  const geometry = buildFlowEdgeGeometry(edge, from, to);
  const { handle } = geometry;
  const label = edge.label ? getConnectorLabelPlacement(geometry.label) : null;
  const labelWidth = estimateTextWidth(edge.label ?? "", CONNECTOR_LABEL_FONT_SIZE) + 8;

  const startBend = (event: ReactPointerEvent) => {
    event.stopPropagation();
    if (event.button !== 0 || !handle) return;
    event.preventDefault();
    const { pointerId } = event;
    const zoom = store.getState().transform[2];
    const readPointer = (pointer: { clientX: number; clientY: number }) => handle.axis === "x" ? pointer.clientX : pointer.clientY;
    const origin = readPointer(event);
    const initial = geometry.bend;
    let bend = initial;
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      // 走线会把偏移收回到可用范围，存收回后的值，下次拖动不会有空行程。
      const wanted = initial + (readPointer(move) - origin) / zoom;
      bend = Math.round(buildFlowEdgeGeometry({ ...edge, bend: wanted }, from, to).bend);
      setDraftBend(bend);
    };
    const onEnd = (end: PointerEvent) => {
      if (end.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      setDraftBend(null);
      if (bend !== initial) bendEdge(edge.id, bend);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  return (
    <>
      <path d={geometry.path} className="flow-edge-highlight" />
      <g dangerouslySetInnerHTML={{ __html: renderFlowEdge(edge, geometry) }} />
      <path d={geometry.path} className="flow-edge-hit" />
      {label && (
        <rect
          className="flow-edge-label-hit"
          x={label.textAnchor === "middle" ? label.x - labelWidth / 2 : label.textAnchor === "end" ? label.x - labelWidth + 4 : label.x - 4}
          y={label.y - CONNECTOR_LABEL_FONT_SIZE - 2}
          width={labelWidth}
          height={CONNECTOR_LABEL_FONT_SIZE + 8}
        />
      )}
      {data.editable && handle && (
        <g
          data-flow-edge-bend="true"
          className="flow-edge-bend"
          style={{ cursor: handle.axis === "x" ? "ew-resize" : "ns-resize" }}
          onPointerDown={startBend}
        >
          <title>{t("diagram.line.dragBend")}</title>
          <circle cx={handle.x} cy={handle.y} r={14} fill="transparent" />
          <circle cx={handle.x} cy={handle.y} r={5} fill="#ffffff" stroke="#3b82f6" strokeWidth={2} />
        </g>
      )}
    </>
  );
});

/** 正在拉的连线，和松手后的走线一致。 */
export function FlowConnectionLine({ fromNode, fromHandle, toNode, toHandle, toX, toY }: ConnectionLineComponentProps<FlowCanvasNode>) {
  const from = liveNode(fromNode);
  const fromSide = fromHandle.id as DiagramSide;
  const snapped = toNode && toHandle ? liveNode(toNode) : null;
  const to = snapped ?? { x: toX, y: toY, width: 0, height: 0 };
  const toSide = snapped ? toHandle!.id as DiagramSide : resolveAutoSides(from, to).toSide;
  const { path } = buildConnectorGeometry({
    from: getFlowConnectorRect(from, fromSide),
    to: snapped ? getFlowConnectorRect(snapped, toSide) : to,
    fromSide,
    toSide,
    route: "orthogonal",
    arrow: "none",
  });
  return <path d={path} fill="none" stroke="#3b82f6" strokeWidth={1.6} strokeDasharray="4 3" />;
}
