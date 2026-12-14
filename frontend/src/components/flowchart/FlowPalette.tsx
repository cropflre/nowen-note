import { useState } from "react";
import { Scan } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FlowShape } from "@/types";
import DiagramPopover from "@/components/diagram/DiagramPopover";
import { FLOW_SHAPES, getFlowShapePath } from "@/lib/diagram/shapes";
import { DEFAULT_SERPENTINE_PER_ROW, MAX_SERPENTINE_PER_ROW } from "@/lib/diagram/serpentine";
import { cn } from "@/lib/utils";

/** 从面板拖到画布时携带的形状。 */
export const FLOW_SHAPE_MIME = "application/x-nowen-flow-shape";

const SHAPES = Object.keys(FLOW_SHAPES) as FlowShape[];

export function FlowShapeIcon({ shape, size = 26 }: { shape: FlowShape; size?: number }) {
  return (
    <svg width={size} height={(size * 18) / 26} viewBox="0 0 26 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <path d={getFlowShapePath(shape, { x: 2, y: 2, width: 22, height: 14 }) || "M8 4h10M13 4v10"} />
    </svg>
  );
}

function SerpentineIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 4h16v6H2v6h15M14 13l3 3-3 3" />
    </svg>
  );
}

/** 形状面板：桌面在画布左侧竖排，可点可拖；手机在底部横向滚动。 */
export default function FlowPalette({ isMobile, onAdd, onArrange, onFit }: {
  isMobile: boolean;
  onAdd: (shape: FlowShape) => void;
  onArrange: (perRow: number) => void;
  onFit: () => void;
}) {
  const { t } = useTranslation();
  const [arrangeAnchor, setArrangeAnchor] = useState<HTMLElement | null>(null);
  const [perRow, setPerRow] = useState(String(DEFAULT_SERPENTINE_PER_ROW));
  const button = cn(
    "flex shrink-0 items-center justify-center rounded-lg text-tx-secondary transition-colors duration-150 ease-out hover:bg-app-hover",
    isMobile ? "h-11 w-12" : "h-9 w-10",
  );
  const divider = <span className={cn("shrink-0 bg-app-border", isMobile ? "mx-1 h-6 w-px" : "my-1 h-px w-6")} />;

  return (
    <div
      role="toolbar"
      aria-label={t("diagram.flow.shapes")}
      aria-orientation={isMobile ? "horizontal" : "vertical"}
      data-flow-palette="true"
      className={cn(
        "flex shrink-0 items-center border-app-border/40 bg-app-surface/30",
        isMobile ? "overflow-x-auto border-t px-1 py-0.5" : "w-12 flex-col overflow-y-auto border-r py-1.5",
      )}
      style={isMobile ? { paddingBottom: "calc(var(--safe-area-bottom, 0px) + 2px)" } : undefined}
    >
      {SHAPES.map((shape) => {
        const label = t("diagram.flow.addShape", { shape: t(`diagram.flow.shape.${shape}`) });
        return (
          <button
            key={shape}
            type="button"
            draggable={!isMobile}
            data-flow-shape={shape}
            aria-label={label}
            title={label}
            className={button}
            onClick={() => onAdd(shape)}
            onDragStart={(event) => {
              event.dataTransfer.setData(FLOW_SHAPE_MIME, shape);
              event.dataTransfer.effectAllowed = "copy";
            }}
          >
            <FlowShapeIcon shape={shape} />
          </button>
        );
      })}
      {divider}
      <button
        type="button"
        data-flow-arrange="true"
        aria-label={t("diagram.flow.serpentine")}
        aria-expanded={arrangeAnchor !== null}
        title={t("diagram.flow.serpentine")}
        className={button}
        onClick={(event) => setArrangeAnchor(arrangeAnchor ? null : event.currentTarget)}
      >
        <SerpentineIcon />
      </button>
      {isMobile && (
        <button type="button" aria-label={t("mindMap.fitView")} title={t("mindMap.fitView")} className={button} onClick={onFit}>
          <Scan size={18} />
        </button>
      )}
      {arrangeAnchor && (
        <DiagramPopover anchor={arrangeAnchor} title={t("diagram.flow.serpentine")} isMobile={isMobile} width={240} onClose={() => setArrangeAnchor(null)}>
          <form
            className="space-y-2 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              onArrange(Number(perRow));
              setArrangeAnchor(null);
            }}
          >
            <p className="text-xs text-tx-tertiary">{t("diagram.flow.serpentineHint")}</p>
            <label className="flex items-center justify-between text-xs text-tx-secondary">
              {t("diagram.flow.perRow")}
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_SERPENTINE_PER_ROW}
                required
                value={perRow}
                onChange={(event) => setPerRow(event.target.value)}
                className={cn(
                  "w-20 rounded-md border border-app-border bg-app-bg px-2 text-tx-primary outline-none focus:border-accent-primary",
                  isMobile ? "h-10 text-base" : "h-7 text-xs",
                )}
              />
            </label>
            <button type="submit" className={cn("w-full rounded-md bg-accent-primary font-medium text-tx-inverse hover:opacity-90", isMobile ? "h-10 text-sm" : "h-7 text-xs")}>
              {t("diagram.flow.arrange")}
            </button>
          </form>
        </DiagramPopover>
      )}
    </div>
  );
}
