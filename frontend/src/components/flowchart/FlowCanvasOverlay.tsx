import { useLayoutEffect, type RefObject } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { Plus, Scan, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DiagramSide, FlowDiagram, FlowEdge, FlowNode } from "@/types";
import DiagramFloatingBar from "@/components/diagram/DiagramFloatingBar";
import DiagramLineToolbar, { type DiagramLinePatch } from "@/components/diagram/DiagramLineToolbar";
import { isolatePointerEvents } from "@/components/diagram/isolateEvents";
import { buildFlowEdgeGeometry, FLOW_NEUTRAL_COLOR } from "@/lib/diagram/flowNode";
import { cn } from "@/lib/utils";
import FlowTextEditor from "./FlowTextEditor";
import { FlowNodeToolbar, type FlowNodePanelKind } from "./FlowNodeToolbar";

const OUTWARD: Array<[DiagramSide, number, number]> = [["top", 0, -1], ["right", 1, 0], ["bottom", 0, 1], ["left", -1, 0]];

/**
 * 跟着选中内容走、但不随画布缩放的控件：四个方向的加号、工具条、文字编辑框和缩放按钮。
 * 单独成一个组件，平移缩放时只重画这一层。
 */
export default function FlowCanvasOverlay({
  canvasRef, diagram, nodes, edge, editingId, isMobile, readOnly, openPanel,
  onOpenPanel, onOpenAttachments, onAddNext, onEdit, onSubmitText, onCancelText, onDuplicate, onRemove, onPatchEdge, onFit,
}: {
  canvasRef: RefObject<HTMLDivElement | null>;
  diagram: FlowDiagram;
  /** 选中的节点；拖动过程中为空，控件先藏起来。 */
  nodes: FlowNode[];
  edge: FlowEdge | null;
  editingId: string | null;
  isMobile: boolean;
  readOnly: boolean;
  openPanel: FlowNodePanelKind | null;
  onOpenPanel: (kind: FlowNodePanelKind, anchor: HTMLElement) => void;
  onOpenAttachments: (anchor: HTMLElement) => void;
  onAddNext: (side: DiagramSide) => void;
  onEdit: () => void;
  onSubmitText: (value: string) => void;
  onCancelText: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onPatchEdge: (edge: FlowEdge, patch: DiagramLinePatch) => void;
  onFit: () => void;
}) {
  const { t } = useTranslation();
  const { zoomIn, zoomOut } = useReactFlow();
  const { x, y, zoom } = useViewport();
  useLayoutEffect(() => {
    canvasRef.current?.style.setProperty("--flow-scale", String(1 / zoom));
  }, [canvasRef, zoom]);

  const toScreen = (rect: { x: number; y: number; width: number; height: number }) => ({
    left: rect.x * zoom + x, top: rect.y * zoom + y, width: rect.width * zoom, height: rect.height * zoom,
  });
  const editing = editingId ? diagram.nodes.find((node) => node.id === editingId) : undefined;
  const controls = !readOnly && !editing;

  const plusSize = isMobile ? 40 : 22;
  const plusGap = isMobile ? 42 : 26;
  const single = nodes.length === 1 ? toScreen(nodes[0]) : null;

  let anchor: { x: number; y: number; bottom?: number } | null = null;
  if (nodes.length > 0) {
    const left = Math.min(...nodes.map((node) => node.x));
    const top = Math.min(...nodes.map((node) => node.y));
    const frame = toScreen({
      x: left,
      y: top,
      width: Math.max(...nodes.map((node) => node.x + node.width)) - left,
      height: Math.max(...nodes.map((node) => node.y + node.height)) - top,
    });
    const clearance = single ? plusGap : 0;
    anchor = { x: frame.left + frame.width / 2, y: frame.top - clearance, bottom: frame.top + frame.height + clearance };
  }
  const from = edge && diagram.nodes.find((node) => node.id === edge.from.nodeId);
  const to = edge && diagram.nodes.find((node) => node.id === edge.to.nodeId);
  if (edge && from && to) {
    const { label } = buildFlowEdgeGeometry(edge, from, to);
    anchor = { x: label.x * zoom + x, y: label.y * zoom + y };
  }

  const zoomButton = "flex h-7 w-7 items-center justify-center rounded-md text-tx-secondary hover:bg-app-hover";
  return (
    <>
      {controls && single && OUTWARD.map(([side, dx, dy]) => {
        const label = t(`diagram.flow.addNext.${side}`);
        return (
          <button
            key={side}
            type="button"
            {...isolatePointerEvents}
            data-flow-add={side}
            aria-label={label}
            title={label}
            onClick={(event) => { event.stopPropagation(); onAddNext(side); }}
            className={cn(
              "absolute z-30 flex items-center justify-center rounded-full border border-accent-primary/40 bg-app-elevated text-accent-primary shadow-sm transition-colors duration-150 ease-out hover:bg-accent-primary hover:text-tx-inverse",
            )}
            style={{
              width: plusSize,
              height: plusSize,
              left: single.left + single.width / 2 + dx * (single.width / 2 + plusGap) - plusSize / 2,
              top: single.top + single.height / 2 + dy * (single.height / 2 + plusGap) - plusSize / 2,
            }}
          >
            <Plus size={isMobile ? 20 : 14} />
          </button>
        );
      })}
      {controls && anchor && nodes.length > 0 && (
        <DiagramFloatingBar anchor={anchor} isMobile={isMobile} label={t("diagram.flow.nodeToolbar")}>
          <FlowNodeToolbar
            nodes={nodes}
            isMobile={isMobile}
            openPanel={openPanel}
            onOpenPanel={onOpenPanel}
            onOpenAttachments={onOpenAttachments}
            onEdit={onEdit}
            onDuplicate={onDuplicate}
            onRemove={onRemove}
          />
        </DiagramFloatingBar>
      )}
      {controls && anchor && edge && (
        <DiagramFloatingBar anchor={anchor} isMobile={isMobile} label={t("diagram.line.toolbar")}>
          <DiagramLineToolbar
            key={edge.id}
            value={{
              label: edge.label ?? "",
              line: edge.line ?? "solid",
              arrow: edge.arrow ?? "end",
              color: edge.color ?? FLOW_NEUTRAL_COLOR,
              fromSide: edge.from.side,
              toSide: edge.to.side,
            }}
            isMobile={isMobile}
            onChange={(patch) => onPatchEdge(edge, patch)}
            onDelete={onRemove}
          />
        </DiagramFloatingBar>
      )}
      {editing && (
        <FlowTextEditor
          key={editing.id}
          value={editing.text}
          frame={{ x: (editing.x + editing.width / 2) * zoom + x, y: (editing.y + editing.height / 2) * zoom + y, width: editing.width * zoom }}
          zoom={zoom}
          isMobile={isMobile}
          onSubmit={onSubmitText}
          onCancel={onCancelText}
        />
      )}
      {!isMobile && (
        <div {...isolatePointerEvents} className="absolute bottom-2 right-2 z-20 flex items-center rounded-lg border border-app-border bg-app-elevated p-0.5 shadow-sm">
          <button type="button" className={zoomButton} aria-label={t("mindMap.zoomOut")} title={t("mindMap.zoomOut")} onClick={() => void zoomOut()}><ZoomOut size={15} /></button>
          <span className="w-10 text-center text-[11px] tabular-nums text-tx-tertiary">{Math.round(zoom * 100)}%</span>
          <button type="button" className={zoomButton} aria-label={t("mindMap.zoomIn")} title={t("mindMap.zoomIn")} onClick={() => void zoomIn()}><ZoomIn size={15} /></button>
          <button type="button" className={zoomButton} aria-label={t("mindMap.fitView")} title={t("mindMap.fitView")} onClick={onFit}><Scan size={15} /></button>
        </div>
      )}
    </>
  );
}
