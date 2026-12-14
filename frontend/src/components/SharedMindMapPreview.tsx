import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileImage, Maximize2, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { buildMindMapSnapshot, parseMindMapSnapshotData, renderMindMapSnapshotBody } from "@/lib/mindMapSnapshot";
import { getMindMapNodeStyle } from "@/lib/mindMapAppearance";
import { FLOW_EXPORT_TEXT_COLOR } from "@/lib/diagram/flowSnapshot";
import { saveExportFile, svgToPngBlob } from "@/lib/diagram/exportImage";
import { parseAiProvenance } from "@/lib/aiContentProvenance";
import { toast } from "@/lib/toast";

interface SharedMindMapPreviewProps {
  data: string;
  title: string;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 3;

export default function SharedMindMapPreview({ data, title }: SharedMindMapPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const parsed = useMemo(() => {
    const mapData = parseMindMapSnapshotData(data);
    if (!mapData) return null;
    const snapshot = buildMindMapSnapshot(mapData, { maxNodes: Infinity, padding: 48, fullText: true });
    const body = renderMindMapSnapshotBody(snapshot, {
      nodeStyle: getMindMapNodeStyle(mapData),
      scaleStrokes: true,
    });
    return { mapData, snapshot, body };
  }, [data]);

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
        `${title || "mindmap"}.svg`,
      );
    } catch (error: any) {
      toast.error(error?.message || "导出 SVG 失败");
    }
  };

  const handleExportPng = async () => {
    const exported = buildSvgMarkup();
    if (!exported || !parsed) return;
    try {
      const blob = await svgToPngBlob(exported, "mindmap-png", parseAiProvenance(parsed.mapData.aiProvenance));
      await saveExportFile(blob, `${title || "mindmap"}.png`);
    } catch (error: any) {
      toast.error(error?.message || "导出 PNG 失败");
    }
  };

  if (!parsed) {
    return (
      <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
        思维导图数据无法解析或已损坏。
      </div>
    );
  }

  const { bounds, flow } = parsed.snapshot;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
        <div className="flex items-center gap-2 text-zinc-600 dark:text-zinc-300">
          <span className="rounded-md bg-indigo-500/10 px-2 py-0.5 font-medium text-indigo-600 dark:text-indigo-300">
            {flow ? "流程图" : "思维导图"}
          </span>
          <span className="opacity-75">拖拽平移 · 滚轮缩放 · 只读共享视图</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(MIN_SCALE, Number((s - 0.15).toFixed(2))))}
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="缩小"
            aria-label="缩小"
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
            title="放大"
            aria-label="放大"
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            onClick={fitToView}
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="适应画布"
            aria-label="适应画布"
          >
            <Maximize2 size={15} />
          </button>
          <button
            type="button"
            onClick={() => { setScale(1); setPan({ x: 16, y: 16 }); }}
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
            title="100% 视图"
            aria-label="重置缩放"
          >
            <RotateCcw size={15} />
          </button>
          <div className="mx-1 h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
          <button
            type="button"
            onClick={() => void handleExportPng()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
            title="导出 PNG"
          >
            <FileImage size={14} />
            <span className="hidden sm:inline">PNG</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportSvg()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-zinc-700 hover:bg-zinc-200/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
            title="导出 SVG"
          >
            <Download size={14} />
            <span className="hidden sm:inline">SVG</span>
          </button>
        </div>
      </div>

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
    </div>
  );
}
