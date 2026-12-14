import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import {
  Background,
  ConnectionMode,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { useTranslation } from "react-i18next";
import type { DiagramSide, FlowDiagram, FlowEdge, FlowEdgeEnd, FlowNode, FlowShape, MindMapData } from "@/types";
import type { DiagramLinePatch } from "@/components/diagram/DiagramLineToolbar";
import { MAX_FLOW_EDGES, MAX_FLOW_NODES } from "@/lib/diagram/flowData";
import {
  addFlowNode, addNextFlowNode, canConnectFlow, connectFlowNodes, copyFlowNodes, getFlowPasteOffset, getRectCenter,
  moveFlowNodes, pasteFlowNodes, removeFlowElements, snapNodePosition, updateFlowEdge, updateFlowNode, type FlowClipboard,
} from "@/lib/diagram/flowEdit";
import { buildFlowEdgeGeometry } from "@/lib/diagram/flowNode";
import { resolveAutoSides, type DiagramPoint, type DiagramRect } from "@/lib/diagram/routing";
import { arrangeSerpentine } from "@/lib/diagram/serpentine";
import { resolveFlowShape } from "@/lib/diagram/shapes";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  createCanvasEdge, createCanvasNode, ElementCache, FlowCanvasContext, markFlowDiagramParsed, readFlowDiagram,
  type FlowCanvasEdge, type FlowCanvasNode,
} from "./flowCanvasModel";
import FlowCanvasOverlay from "./FlowCanvasOverlay";
import { FlowConnectionLine, FlowEdgeView, FlowNodeView } from "./flowElements";
import { FlowNodePanel, type FlowNodePanelKind, type FlowNodePatch } from "./FlowNodeToolbar";
import FlowPalette, { FLOW_SHAPE_MIME } from "./FlowPalette";
import "./flowchartCanvas.css";

export interface FlowchartCanvasProps {
  data: MindMapData;
  /** 图所在的空间：关联笔记只在这里面找，附件也只在这里面有效。 */
  workspaceId?: string | null;
  readOnly: boolean;
  isMobile: boolean;
  /** 搜索命中的节点和连线，写成 `node:<id>` / `edge:<id>`；activeMatch 会移到画布中间。 */
  matches: string[];
  activeMatch: string | null;
  /** mergeKey 相同的连续修改在撤销历史里只算一步。 */
  onChange: (next: MindMapData, mergeKey?: string) => void;
  onOpenAttachments: (nodeId: string, anchor: HTMLElement) => void;
  onOpenNote: (noteId: string) => void;
}

interface FlowSelection {
  nodes: ReadonlySet<string>;
  edges: ReadonlySet<string>;
}

const NODE_TYPES = { flow: FlowNodeView };
const EDGE_TYPES = { flow: FlowEdgeView };
const EMPTY_SELECTION: FlowSelection = { nodes: new Set(), edges: new Set() };
const SELECTION_KEYS = ["Meta", "Control", "Shift"];
/** 左键框选，中键、右键或按住空格拖动画布；触屏单指始终是平移。 */
const PAN_BUTTONS = [1, 2];
const PRO_OPTIONS = { hideAttribution: true };
const ARROWS: Record<string, DiagramPoint> = {
  ArrowUp: { x: 0, y: -1 }, ArrowRight: { x: 1, y: 0 }, ArrowDown: { x: 0, y: 1 }, ArrowLeft: { x: -1, y: 0 },
};

/** 流程图之间共用，可以从一张图复制到另一张。 */
let clipboard: (FlowClipboard & { workspaceId: string | null }) | null = null;
let pasteCount = 0;

function matchesMedia(query: string): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

function travelDuration(): number {
  return matchesMedia("(prefers-reduced-motion: reduce)") ? 0 : 200;
}

function toEnd(nodeId: string, side: string | null | undefined): FlowEdgeEnd {
  return { nodeId, side: side as DiagramSide };
}

function withSelection(current: ReadonlySet<string>, changes: Array<{ id: string; selected: boolean }>): ReadonlySet<string> {
  const next = new Set(current);
  for (const { id, selected } of changes) {
    if (selected) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** 以第一个被拖的节点对齐网格，其余节点跟着挪同样的距离，相对位置不变。 */
function snapMoves(diagram: FlowDiagram, moves: Array<{ id: string; position: DiagramPoint }>): Map<string, DiagramPoint> {
  const byId = new Map(diagram.nodes.map((node) => [node.id, node]));
  const positions = new Map<string, DiagramPoint>();
  const lead = byId.get(moves[0].id);
  if (!lead) return positions;
  const snapped = snapNodePosition(moves[0].position, lead);
  for (const { id } of moves) {
    const node = byId.get(id);
    if (node) positions.set(id, { x: node.x + snapped.x - lead.x, y: node.y + snapped.y - lead.y });
  }
  return positions;
}

function FlowchartEditor({
  data, workspaceId = null, readOnly: locked, isMobile, matches, activeMatch, onChange, onOpenAttachments, onOpenNote,
}: FlowchartCanvasProps) {
  const { t } = useTranslation();
  const flow = useReactFlow<FlowCanvasNode, FlowCanvasEdge>();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const { diagram, truncated } = useMemo(() => readFlowDiagram(data.flow), [data.flow]);
  // 只读到一部分的图不能保存，否则剩下的节点就丢了。
  const readOnly = locked || truncated;

  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const [dragged, setDragged] = useState<ReadonlyMap<string, DiagramPoint> | null>(null);
  const [gesturing, setGesturing] = useState(false);
  const boxSelectingRef = useRef(false);
  const [editing, setEditing] = useState<{ id: string; isNew: boolean } | null>(null);
  const [panel, setPanel] = useState<{ kind: FlowNodePanelKind; nodeId: string | null; anchor: HTMLElement } | null>(null);
  const [ready, setReady] = useState(false);
  // 触屏上先点选再拖动：手指落在没选中的节点上仍然是平移和双指缩放，也不会误挪节点。
  const [dragSelectedOnly] = useState(() => matchesMedia("(pointer: coarse)"));

  const diagramRef = useRef(diagram);
  diagramRef.current = diagram;
  const latestRef = useRef({ data, onChange, onOpenAttachments, onOpenNote });
  latestRef.current = { data, onChange, onOpenAttachments, onOpenNote };
  const commit = useCallback((next: FlowDiagram, mergeKey?: string) => {
    if (next === diagramRef.current) return;
    markFlowDiagramParsed(next);
    diagramRef.current = next;
    latestRef.current.onChange({ ...latestRef.current.data, flow: next }, mergeKey);
  }, []);

  const selectedNodes = useMemo(() => diagram.nodes.filter((node) => selection.nodes.has(node.id)), [diagram, selection]);
  const selectedEdge = useMemo(() => {
    const edges = selectedNodes.length === 0 ? diagram.edges.filter((edge) => selection.edges.has(edge.id)) : [];
    return edges.length === 1 ? edges[0] : null;
  }, [diagram, selection, selectedNodes]);
  const selectNodes = (ids: string[]) => setSelection({ nodes: new Set(ids), edges: new Set() });

  /* ---------- 交给 React Flow 的节点和连线 ---------- */
  const nodeCacheRef = useRef<ElementCache<FlowNode, FlowCanvasNode> | null>(null);
  const edgeCacheRef = useRef<ElementCache<FlowEdge, FlowCanvasEdge> | null>(null);
  const nodeCache = nodeCacheRef.current ?? (nodeCacheRef.current = new ElementCache());
  const edgeCache = edgeCacheRef.current ?? (edgeCacheRef.current = new ElementCache());
  const matchSet = useMemo(() => new Set(matches), [matches]);
  const getMatchClass = useCallback((key: string) => (
    matchSet.has(key) ? `flow-match${key === activeMatch ? " flow-match-active" : ""}` : ""
  ), [activeMatch, matchSet]);
  const editingId = editing?.id ?? null;
  const nodes = useMemo(() => diagram.nodes.map((node) => {
    const position = dragged?.get(node.id) ?? node;
    const selected = selection.nodes.has(node.id);
    const className = cn(getMatchClass(`node:${node.id}`), node.id === editingId && "flow-editing");
    const draggable = dragSelectedOnly && !selected ? false : undefined;
    return nodeCache.get(node, `${position.x},${position.y},${selected},${className}`, () => createCanvasNode(node, position, { selected, className, draggable }));
  }), [diagram, dragSelectedOnly, dragged, editingId, getMatchClass, nodeCache, selection.nodes]);
  const edgeLabel = t("diagram.flow.edge");
  const edges = useMemo(() => diagram.edges.map((edge) => {
    const selected = selection.edges.has(edge.id);
    const editable = edge === selectedEdge && !readOnly;
    const className = getMatchClass(`edge:${edge.id}`);
    const ariaLabel = edge.label || edgeLabel;
    return edgeCache.get(edge, `${selected},${editable},${className},${ariaLabel}`, () => createCanvasEdge(edge, { selected, editable, className, ariaLabel }));
  }), [diagram, edgeCache, edgeLabel, getMatchClass, readOnly, selectedEdge, selection.edges]);

  const handleNodesChange = useCallback((changes: NodeChange<FlowCanvasNode>[]) => {
    const selected: Array<{ id: string; selected: boolean }> = [];
    const moves: Array<{ id: string; position: DiagramPoint; dragging?: boolean }> = [];
    for (const change of changes) {
      if (change.type === "select") selected.push(change);
      else if (change.type === "position" && change.position) moves.push({ id: change.id, position: change.position, dragging: change.dragging });
    }
    if (selected.length > 0) setSelection((current) => ({ ...current, nodes: withSelection(current.nodes, selected) }));
    if (moves.length === 0) return;
    const positions = snapMoves(diagramRef.current, moves);
    if (moves[0].dragging) {
      setDragged(positions);
    } else {
      setDragged(null);
      commit(moveFlowNodes(diagramRef.current, positions));
    }
  }, [commit]);
  const handleEdgesChange = useCallback((changes: EdgeChange<FlowCanvasEdge>[]) => {
    // 框选会把节点带着的连线也选上；之后再取消某个节点，留下的连线会被误删，所以框选只认节点。
    const selected = changes.filter((change) => change.type === "select").filter((change) => !change.selected || !boxSelectingRef.current);
    if (selected.length > 0) setSelection((current) => ({ ...current, edges: withSelection(current.edges, selected) }));
  }, []);

  const isValidConnection = useCallback((connection: Connection | FlowCanvasEdge) => canConnectFlow(
    diagramRef.current,
    toEnd(connection.source, connection.sourceHandle),
    toEnd(connection.target, connection.targetHandle),
  ), []);
  const handleConnect = useCallback((connection: Connection) => {
    const result = connectFlowNodes(
      diagramRef.current,
      toEnd(connection.source, connection.sourceHandle),
      toEnd(connection.target, connection.targetHandle),
    );
    if (!result) {
      toast.error(t("diagram.flow.edgeLimit", { max: MAX_FLOW_EDGES }));
      return;
    }
    commit(result.diagram);
    setSelection({ nodes: new Set(), edges: new Set([result.edgeId]) });
  }, [commit, t]);
  const handleReconnect = useCallback((edge: FlowCanvasEdge, connection: Connection) => {
    commit(updateFlowEdge(diagramRef.current, edge.id, {
      from: toEnd(connection.source, connection.sourceHandle),
      to: toEnd(connection.target, connection.targetHandle),
      bend: undefined,
    }));
  }, [commit]);

  const context = useMemo(() => ({
    openNote: (nodeId: string, anchor: HTMLElement) => setPanel({ kind: "note", nodeId, anchor }),
    openAttachments: (nodeId: string, anchor: HTMLElement) => latestRef.current.onOpenAttachments(nodeId, anchor),
    openLinkedNote: (noteId: string) => latestRef.current.onOpenNote(noteId),
    bendEdge: (edgeId: string, bend: number) => commit(updateFlowEdge(diagramRef.current, edgeId, { bend })),
  }), [commit]);

  /* ---------- 视图 ---------- */
  const fit = useCallback((duration = travelDuration()) => {
    void flow.fitView({ padding: 0.12, maxZoom: 1, duration });
  }, [flow]);
  const reveal = (rect: DiagramRect) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { x, y, zoom } = flow.getViewport();
    const margin = 56;
    const left = rect.x * zoom + x;
    const top = rect.y * zoom + y;
    const visible = left >= margin && top >= margin
      && left + rect.width * zoom <= canvas.clientWidth - margin && top + rect.height * zoom <= canvas.clientHeight - margin;
    const center = getRectCenter(rect);
    if (!visible) void flow.setCenter(center.x, center.y, { zoom, duration: travelDuration() });
  };
  const shownRef = useRef(false);
  useEffect(() => {
    if (!ready) return;
    // 第一次显示：从搜索打开时直接到命中处，否则显示整张图。
    const duration = shownRef.current ? travelDuration() : 0;
    if (!activeMatch && !shownRef.current) fit(0);
    shownRef.current = true;
    if (!activeMatch) return;
    const { nodes: flowNodes, edges: flowEdges } = diagramRef.current;
    const id = activeMatch.slice(activeMatch.indexOf(":") + 1);
    const node = activeMatch.startsWith("node:") ? flowNodes.find((item) => item.id === id) : undefined;
    const edge = activeMatch.startsWith("edge:") ? flowEdges.find((item) => item.id === id) : undefined;
    let center = node && getRectCenter(node);
    if (edge) {
      const from = flowNodes.find((item) => item.id === edge.from.nodeId);
      const to = flowNodes.find((item) => item.id === edge.to.nodeId);
      if (from && to) center = buildFlowEdgeGeometry(edge, from, to).label;
    }
    if (center) void flow.setCenter(center.x, center.y, { zoom: Math.max(flow.getZoom(), 0.8), duration });
  }, [activeMatch, fit, flow, ready]);

  /* ---------- 编辑 ---------- */
  const placeNode = (result: { diagram: FlowDiagram; nodeId: string } | null) => {
    if (!result) {
      toast.error(t("diagram.flow.nodeLimit", { max: MAX_FLOW_NODES }));
      return;
    }
    commit(result.diagram, `new:${result.nodeId}`);
    selectNodes([result.nodeId]);
    setEditing({ id: result.nodeId, isNew: true });
    reveal(result.diagram.nodes[result.diagram.nodes.length - 1]);
  };
  const addShape = (shape: FlowShape, at?: DiagramPoint) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const center = flow.screenToFlowPosition(at ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    placeNode(addFlowNode(diagramRef.current, shape, center, ""));
  };
  const submitText = (value: string) => {
    if (!editing) return;
    setEditing(null);
    const node = diagramRef.current.nodes.find((item) => item.id === editing.id);
    if (!node) return;
    if (!value.trim() && resolveFlowShape(node.shape) === "text") {
      // 没有文字的文本框看不见也点不到，不留在图上。
      commit(removeFlowElements(diagramRef.current, new Set([node.id]), new Set()));
    } else if (value !== node.text) {
      commit(updateFlowNode(diagramRef.current, node.id, { text: value }), editing.isNew ? `new:${node.id}` : undefined);
    }
  };
  const patchNodes = (targets: FlowNode[], patch: FlowNodePatch) => commit(
    targets.reduce((next, node) => updateFlowNode(next, node.id, patch(node)), diagramRef.current),
  );
  const patchEdge = (edge: FlowEdge, patch: DiagramLinePatch) => {
    const from = diagramRef.current.nodes.find((node) => node.id === edge.from.nodeId);
    const to = diagramRef.current.nodes.find((node) => node.id === edge.to.nodeId);
    if (!from || !to) return;
    if (!("fromSide" in patch) && !("toSide" in patch)) {
      commit(updateFlowEdge(diagramRef.current, edge.id, patch));
      return;
    }
    // 出入边变了，原来的折线偏移不再有意义。
    const auto = resolveAutoSides(from, to);
    commit(updateFlowEdge(diagramRef.current, edge.id, {
      from: { ...edge.from, side: "fromSide" in patch ? patch.fromSide ?? auto.fromSide : edge.from.side },
      to: { ...edge.to, side: "toSide" in patch ? patch.toSide ?? auto.toSide : edge.to.side },
      bend: undefined,
    }));
  };
  const removeSelected = () => {
    commit(removeFlowElements(diagramRef.current, selection.nodes, selection.edges));
    setSelection(EMPTY_SELECTION);
  };
  const paste = (source: FlowClipboard, offset: DiagramPoint) => {
    const result = pasteFlowNodes(diagramRef.current, source, offset);
    if (!result) {
      toast.error(t("diagram.flow.nodeLimit", { max: MAX_FLOW_NODES }));
      return;
    }
    commit(result.diagram);
    selectNodes(result.nodeIds);
  };
  const arrange = (perRow: number) => {
    const next = arrangeSerpentine(diagramRef.current, perRow, selection.nodes);
    if (!next) {
      toast.error(t("diagram.flow.singleChainOnly"));
      return;
    }
    commit(next);
    fit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    const hasSelection = selectedNodes.length > 0 || selectedEdge !== null;
    if (event.key === "Escape") {
      // 先取消选择，再按一次才轮到外层弹窗关闭。
      if (hasSelection) event.stopPropagation();
      setSelection(EMPTY_SELECTION);
      return;
    }
    if (readOnly) return;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const arrow = ARROWS[event.key];
    if (command && key === "v" && clipboard) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { x, y, zoom } = flow.getViewport();
      pasteCount += 1;
      let source: FlowClipboard = clipboard;
      if (clipboard.workspaceId !== workspaceId && clipboard.nodes.some((node) => node.attachments)) {
        // 附件属于原来的空间，这边的成员打不开，带过来只会是一个坏掉的引用。
        source = { ...clipboard, nodes: clipboard.nodes.map((node) => ({ ...node, attachments: undefined })) };
        toast.info(t("diagram.attachments.notPasted"));
      }
      paste(source, getFlowPasteOffset(
        clipboard.nodes,
        { x: -x / zoom, y: -y / zoom, width: canvas.clientWidth / zoom, height: canvas.clientHeight / zoom },
        pasteCount,
      ));
    } else if (command && (key === "c" || key === "x") && selectedNodes.length > 0) {
      clipboard = { ...copyFlowNodes(diagramRef.current, selection.nodes), workspaceId };
      pasteCount = key === "x" ? -1 : 0;
      if (key === "x") removeSelected();
    } else if ((event.key === "Delete" || event.key === "Backspace") && (selectedNodes.length > 0 || selection.edges.size > 0)) {
      removeSelected();
    } else if (event.key === "F2" && selectedNodes.length === 1) {
      setEditing({ id: selectedNodes[0].id, isNew: false });
    } else if (event.key === "F2" && selectedEdge) {
      canvasRef.current?.querySelector<HTMLInputElement>("[data-diagram-line-toolbar] input")?.focus();
    } else if (arrow && !command && selectedNodes.length > 0) {
      const step = event.shiftKey ? 10 : 1;
      const positions = new Map(selectedNodes.map((node) => [node.id, { x: node.x + arrow.x * step, y: node.y + arrow.y * step }]));
      commit(moveFlowNodes(diagramRef.current, positions), `nudge:${selectedNodes.map((node) => node.id).join()}`);
    } else {
      return;
    }
    event.preventDefault();
  };

  const handleDrop = (event: DragEvent) => {
    const shape = event.dataTransfer.getData(FLOW_SHAPE_MIME);
    if (!shape || readOnly) return;
    event.preventDefault();
    addShape(resolveFlowShape(shape), { x: event.clientX, y: event.clientY });
  };

  // 文字框、面板关掉后焦点会落到 body，快捷键就失灵了，还给画布。
  const overlayOpen = editing !== null || panel !== null;
  useEffect(() => {
    if (!overlayOpen) return;
    const root = rootRef.current;
    return () => {
      if (!document.activeElement || document.activeElement === document.body) root?.focus({ preventScroll: true });
    };
  }, [overlayOpen]);

  const panelNodes = panel?.nodeId ? diagram.nodes.filter((node) => node.id === panel.nodeId) : selectedNodes;
  const busy = gesturing || dragged !== null;
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      data-flowchart-canvas="true"
      className={cn("flex min-h-0 min-w-0 flex-1 outline-none", isMobile && "flex-col-reverse")}
      onKeyDown={handleKeyDown}
      onPointerDownCapture={(event) => {
        // 手势被系统打断时收不到结束事件，下次按下时恢复。
        boxSelectingRef.current = false;
        setGesturing(false);
        if (!(event.target as HTMLElement).closest("input, textarea, button, a")) rootRef.current?.focus({ preventScroll: true });
      }}
    >
      {!readOnly && <FlowPalette isMobile={isMobile} onAdd={addShape} onArrange={arrange} onFit={() => fit()} />}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {truncated && (
          <p role="status" className="border-b border-amber-400/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300">
            {t("diagram.flow.truncated")}
          </p>
        )}
        <div
          ref={canvasRef}
          className="flow-canvas relative min-h-0 flex-1 overflow-hidden text-tx-primary"
          onDragOver={(event) => {
            if (readOnly || !event.dataTransfer.types.includes(FLOW_SHAPE_MIME)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }}
          onDrop={handleDrop}
        >
          <FlowCanvasContext.Provider value={context}>
            <ReactFlow<FlowCanvasNode, FlowCanvasEdge>
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              connectionLineComponent={FlowConnectionLine}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onNodeDoubleClick={(_event, node) => { if (!readOnly) setEditing({ id: node.id, isNew: false }); }}
              onConnect={handleConnect}
              onReconnect={handleReconnect}
              onConnectStart={() => setGesturing(true)}
              onConnectEnd={() => setGesturing(false)}
              onSelectionStart={() => { boxSelectingRef.current = true; setGesturing(true); }}
              onSelectionEnd={() => { boxSelectingRef.current = false; setGesturing(false); }}
              onInit={() => setReady(true)}
              isValidConnection={isValidConnection}
              connectionMode={ConnectionMode.Loose}
              connectionRadius={48}
              connectOnClick={false}
              reconnectRadius={8}
              nodesDraggable={!readOnly}
              nodesConnectable={!readOnly}
              nodesFocusable={false}
              edgesFocusable={false}
              elementsSelectable={!readOnly}
              elevateEdgesOnSelect
              nodeDragThreshold={4}
              selectionOnDrag={!readOnly}
              selectionMode={SelectionMode.Partial}
              panOnDrag={readOnly ? true : PAN_BUTTONS}
              selectionKeyCode={null}
              multiSelectionKeyCode={SELECTION_KEYS}
              deleteKeyCode={null}
              disableKeyboardA11y
              zoomOnDoubleClick={false}
              minZoom={0.1}
              maxZoom={2.5}
              proOptions={PRO_OPTIONS}
            >
              <Background gap={20} size={1} color="var(--mm-canvas-dot, rgba(0,0,0,0.06))" />
            </ReactFlow>
          </FlowCanvasContext.Provider>
          {diagram.nodes.length === 0 && !readOnly && (
            <p className="pointer-events-none absolute inset-x-4 top-1/2 -translate-y-1/2 text-center text-sm text-tx-tertiary">
              {t(isMobile ? "diagram.flow.emptyHintMobile" : "diagram.flow.emptyHint")}
            </p>
          )}
          <FlowCanvasOverlay
            canvasRef={canvasRef}
            diagram={diagram}
            nodes={busy ? [] : selectedNodes}
            edge={busy ? null : selectedEdge}
            editingId={editingId}
            isMobile={isMobile}
            readOnly={readOnly}
            openPanel={panel && !panel.nodeId ? panel.kind : null}
            onOpenPanel={(kind, anchor) => setPanel((current) => current?.kind === kind && !current.nodeId ? null : { kind, nodeId: null, anchor })}
            onOpenAttachments={(anchor) => onOpenAttachments(selectedNodes[0].id, anchor)}
            onAddNext={(side) => placeNode(addNextFlowNode(diagramRef.current, selectedNodes[0].id, side, ""))}
            onEdit={() => setEditing({ id: selectedNodes[0].id, isNew: false })}
            onSubmitText={submitText}
            onCancelText={() => submitText(diagram.nodes.find((node) => node.id === editingId)?.text ?? "")}
            onDuplicate={() => paste(copyFlowNodes(diagramRef.current, selection.nodes), { x: 20, y: 20 })}
            onRemove={removeSelected}
            onPatchEdge={patchEdge}
            onFit={() => fit()}
          />
        </div>
        {!isMobile && !readOnly && (
          <p className="truncate border-t border-app-border/40 bg-app-surface/20 px-4 py-1.5 text-[11px] text-tx-tertiary">
            {t("diagram.flow.shortcuts")}
          </p>
        )}
      </div>
      {panel && panelNodes.length > 0 && (
        <FlowNodePanel
          key={panel.kind}
          kind={panel.kind}
          nodes={panelNodes}
          workspaceId={workspaceId}
          anchor={panel.anchor}
          isMobile={isMobile}
          readOnly={readOnly}
          onPatch={(patch) => patchNodes(panelNodes, patch)}
          onOpenNote={onOpenNote}
          onClose={() => setPanel(null)}
        />
      )}
    </div>
  );
}

/** 流程图的可编辑画布。加载、保存、撤销和冲突处理都在脑图编辑器里，这里只管画和改。 */
export default function FlowchartCanvas(props: FlowchartCanvasProps) {
  return (
    <ReactFlowProvider>
      <FlowchartEditor {...props} />
    </ReactFlowProvider>
  );
}
