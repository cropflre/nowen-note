import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, FileImage, Loader2, Maximize2, Plus, RotateCcw, Save, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { buildMindMapSnapshot, parseMindMapSnapshotData, renderMindMapSnapshotBody } from "@/lib/mindMapSnapshot";
import { getMindMapNodeStyle } from "@/lib/mindMapAppearance";
import { rebaseMarks } from "@/lib/diagram/nodeContent";
import { FLOW_EXPORT_TEXT_COLOR } from "@/lib/diagram/flowSnapshot";
import { saveExportFile, svgToPngBlob } from "@/lib/diagram/exportImage";
import { parseAiProvenance } from "@/lib/aiContentProvenance";
import { toast } from "@/lib/toast";
import type { MindMapData, MindMapNode } from "@/types";

interface SharedMindMapPreviewProps {
  data: string;
  title: string;
  editable?: boolean;
  saving?: boolean;
  /** 存上后 data 和 title 会变成这次交出的内容；载入别人改过的导图时换 key 重新打开。 */
  onSave?: (payload: { title: string; mindmapData: string }) => void;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 3;

function cloneMindMapNode(node: MindMapNode): MindMapNode {
  return {
    ...node,
    children: (node.children || []).map(cloneMindMapNode),
  };
}

function updateNodeText(node: MindMapNode, targetId: string, text: string): MindMapNode {
  if (node.id === targetId) return { ...node, text, textMarks: rebaseMarks(node, text) };
  return {
    ...node,
    children: (node.children || []).map((child) => updateNodeText(child, targetId, text)),
  };
}

function appendChildNode(node: MindMapNode, parentId: string, childNode: MindMapNode): MindMapNode {
  if (node.id === parentId) {
    return { ...node, collapsed: false, children: [...(node.children || []), childNode] };
  }
  return {
    ...node,
    children: (node.children || []).map((child) => appendChildNode(child, parentId, childNode)),
  };
}

function removeNodeById(node: MindMapNode, targetId: string): MindMapNode {
  return {
    ...node,
    children: (node.children || [])
      .filter((child) => child.id !== targetId)
      .map((child) => removeNodeById(child, targetId)),
  };
}

function flattenMindMapNodes(node: MindMapNode, depth = 0): Array<{ node: MindMapNode; depth: number }> {
  const result: Array<{ node: MindMapNode; depth: number }> = [{ node, depth }];
  for (const child of node.children || []) {
    result.push(...flattenMindMapNodes(child, depth + 1));
  }
  return result;
}

function makeNodeId(): string {
  return `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export default function SharedMindMapPreview({
  data,
  title,
  editable = false,
  saving = false,
  onSave,
}: SharedMindMapPreviewProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const [draftTitle, setDraftTitle] = useState(title);
  const [draftData, setDraftData] = useState<MindMapData | null>(() => parseMindMapSnapshotData(data));
  const [touched, setTouched] = useState(false);
  const nextTitle = draftTitle.trim() || title || t("mindMap.untitled");
  const draftJson = useMemo(() => (touched ? JSON.stringify(draftData) : data), [data, draftData, touched]);
  const dirty = draftJson !== data || (touched && nextTitle !== title);

  // 改动要点“保存修改”才会发出去，没保存就离开时先提醒。
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const parsed = useMemo(() => {
    const mapData = draftData ?? parseMindMapSnapshotData(data);
    if (!mapData) return null;
    const snapshot = buildMindMapSnapshot(mapData, { maxNodes: Infinity, padding: 48, fullText: true });
    const body = renderMindMapSnapshotBody(snapshot, {
      nodeStyle: getMindMapNodeStyle(mapData),
      scaleStrokes: true,
    });
    return { mapData, snapshot, body };
  }, [data, draftData]);

  const fitToView = useCallback(() => {
    if (!parsed || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const { width, height } = parsed.snapshot.bounds;
    const ratio = Math.min((rect.width - 32) / Math.max(1, width), (rect.height - 32) / Math.max(1, height), 1.15);
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number(ratio.toFixed(2))));
    setScale(nextScale);
    setPan({
      x: (rect.width - width * nextScale) / 2,
      y: (rect.height - height * nextScale) / 2,
    });
  }, [parsed]);

  useEffect(() => {
    fitToView();
  }, [fitToView]);

  const buildSvgMarkup = useCallback(() => {
    if (!parsed) return null;
    const { minX, minY, width, height } = parsed.snapshot.bounds;
    const color = parsed.snapshot.flow ? ` color="${FLOW_EXPORT_TEXT_COLOR}"` : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"${color} width="${width}" height="${height}" viewBox="${minX} ${minY} ${width} ${height}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" style="background:#fff">\n${parsed.body}</svg>`;
    return { svgContent: svg, width, height };
  }, [parsed]);

  const handleExportSvg = async () => {
    const exported = buildSvgMarkup();
    if (!exported) return;
    try {
      await saveExportFile(
        new Blob([exported.svgContent], { type: "image/svg+xml;charset=utf-8" }),
        `${draftTitle || title || "mindmap"}.svg`,
      );
    } catch (error) {
      toast.error((error as { message?: string } | null)?.message || t("sharedReader.mapExportSvgFailed"));
    }
  };

  const handleExportPng = async () => {
    const exported = buildSvgMarkup();
    if (!exported || !parsed) return;
    try {
      const blob = await svgToPngBlob(exported, "mindmap-png", parseAiProvenance(parsed.mapData.aiProvenance));
      await saveExportFile(blob, `${draftTitle || title || "mindmap"}.png`);
    } catch (error) {
      toast.error((error as { message?: string } | null)?.message || t("sharedReader.mapExportPngFailed"));
    }
  };

  if (!parsed) {
    return (
      <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
        {t("sharedReader.mapInvalid")}
      </div>
    );
  }

  const { bounds, flow } = parsed.snapshot;
  const flatNodes = !flow && parsed.mapData.root ? flattenMindMapNodes(parsed.mapData.root) : [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
        <div className="flex items-center gap-2 text-zinc-600 dark:text-zinc-300">
          <span className="rounded-md bg-indigo-500/10 px-2 py-0.5 font-medium text-indigo-600 dark:text-indigo-300">
            {flow ? t("sharedReader.flowchart") : t("sharedReader.mindmap")}
          </span>
          <span className="opacity-75">
            {editable ? t("sharedReader.mapEditing") : t("sharedReader.mapReadOnly")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {editable && onSave && (
            <>
              <button
                type="button"
                disabled={saving || !dirty}
                onClick={() => onSave({ title: nextTitle, mindmapData: draftJson })}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-indigo-600 px-2.5 py-1 text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                <span>{saving ? t("sharedReader.mapSaving") : dirty ? t("sharedReader.mapSaveChanges") : t("sharedReader.saved")}</span>
              </button>
              <div className="mx-1 h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
            </>
          )}
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(MIN_SCALE, Number((s - 0.15).toFixed(2))))}
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title={t("sharedReader.zoomOut")}
            aria-label={t("sharedReader.zoomOut")}
          >
            <ZoomOut size={15} />
          </button>
          <span className="min-w-[44px] text-center font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(MAX_SCALE, Number((s + 0.15).toFixed(2))))}
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title={t("sharedReader.zoomIn")}
            aria-label={t("sharedReader.zoomIn")}
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            onClick={fitToView}
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title={t("sharedReader.fitCanvas")}
            aria-label={t("sharedReader.fitCanvas")}
          >
            <Maximize2 size={15} />
          </button>
          <button
            type="button"
            onClick={() => { setScale(1); setPan({ x: 16, y: 16 }); }}
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title={t("sharedReader.actualSize")}
            aria-label={t("sharedReader.resetZoom")}
          >
            <RotateCcw size={15} />
          </button>
          <div className="mx-1 h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
          <button
            type="button"
            onClick={() => void handleExportPng()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
            title={t("sharedReader.exportPng")}
          >
            <FileImage size={14} />
            <span className="hidden sm:inline">PNG</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportSvg()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
            title={t("sharedReader.exportSvg")}
          >
            <Download size={14} />
            <span className="hidden sm:inline">SVG</span>
          </button>
        </div>
      </div>

      <div className={editable ? "grid gap-3 lg:grid-cols-[1fr_320px]" : ""}>
        <div
          ref={containerRef}
          data-shared-mindmap-viewer="true"
          className="relative h-[66vh] min-h-[420px] w-full overflow-hidden rounded-2xl border border-zinc-200/80 bg-white select-none dark:border-zinc-800 dark:bg-zinc-950/80"
          style={{ cursor: dragging ? "grabbing" : "grab", touchAction: "none" }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
            dragRef.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
            setDragging(true);
          }}
          onPointerMove={(event) => {
            if (!dragRef.current) return;
            setPan({
              x: dragRef.current.panX + (event.clientX - dragRef.current.x),
              y: dragRef.current.panY + (event.clientY - dragRef.current.y),
            });
          }}
          onPointerUp={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onWheel={(event) => {
            event.preventDefault();
            const delta = event.deltaY < 0 ? 0.1 : -0.1;
            setScale((s) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number((s + delta).toFixed(2)))));
          }}
        >
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
              transformOrigin: "0 0",
              width: bounds.width,
              height: bounds.height,
            }}
          >
            <svg
              width={bounds.width}
              height={bounds.height}
              viewBox={`${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}`}
              color={flow ? FLOW_EXPORT_TEXT_COLOR : undefined}
              fontFamily="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif"
              dangerouslySetInnerHTML={{ __html: parsed.body }}
            />
          </div>
        </div>

        {editable && (
          <aside className="flex h-[66vh] min-h-[420px] flex-col rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="mb-3 space-y-1">
              <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">{t("sharedReader.mapTitle")}</label>
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => {
                  setDraftTitle(e.target.value);
                  setTouched(true);
                }}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-sm text-zinc-900 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              <span>{flow ? t("sharedReader.flowNodes") : t("sharedReader.mapOutline")}</span>
              <span>{t("sharedReader.nodeCount", { count: flow ? (parsed.mapData.flow?.nodes.length || 0) : flatNodes.length })}</span>
            </div>

            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
              {flow && parsed.mapData.flow ? (
                parsed.mapData.flow.nodes.map((node) => (
                  <div key={node.id} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={node.text}
                      onChange={(e) => {
                        const text = e.target.value;
                        setDraftData((prev) => {
                          if (!prev?.flow) return prev;
                          return {
                            ...prev,
                            flow: {
                              ...prev.flow,
                              nodes: prev.flow.nodes.map((n) => (n.id === node.id ? { ...n, text } : n)),
                            },
                          };
                        });
                        setTouched(true);
                      }}
                      className="h-8 min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-900 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                ))
              ) : (
                flatNodes.map(({ node, depth }) => (
                  <div
                    key={node.id}
                    className="flex items-center gap-1"
                    style={{ paddingLeft: `${Math.min(depth, 5) * 12}px` }}
                  >
                    <input
                      type="text"
                      value={node.text}
                      onChange={(e) => {
                        const text = e.target.value;
                        setDraftData((prev) => {
                          if (!prev?.root) return prev;
                          return { ...prev, root: updateNodeText(cloneMindMapNode(prev.root), node.id, text) };
                        });
                        setTouched(true);
                      }}
                      className="h-8 min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-900 outline-none focus:border-indigo-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                    <button
                      type="button"
                      title={t("sharedReader.addChild")}
                      aria-label={t("sharedReader.addChild")}
                      onClick={() => {
                        setDraftData((prev) => {
                          if (!prev?.root) return prev;
                          return {
                            ...prev,
                            root: appendChildNode(cloneMindMapNode(prev.root), node.id, {
                              id: makeNodeId(),
                              text: t("mindMap.newNode"),
                              children: [],
                            }),
                          };
                        });
                        setTouched(true);
                      }}
                      className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200/70 hover:text-indigo-600 dark:text-zinc-400 dark:hover:bg-zinc-800"
                    >
                      <Plus size={13} />
                    </button>
                    {depth > 0 && (
                      <button
                        type="button"
                        title={t("sharedReader.deleteNode")}
                        aria-label={t("sharedReader.deleteNode")}
                        onClick={() => {
                          setDraftData((prev) => {
                            if (!prev?.root) return prev;
                            return { ...prev, root: removeNodeById(cloneMindMapNode(prev.root), node.id) };
                          });
                          setTouched(true);
                        }}
                        className="rounded-md p-1.5 text-zinc-400 hover:bg-rose-500/10 hover:text-rose-500"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
