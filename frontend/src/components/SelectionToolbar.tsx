import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { GripVertical, MousePointer2, PanelBottom, PanelTop } from "lucide-react";
import { useTranslation } from "react-i18next";
import { writeEditorExperiencePrefs, type SelectionToolbarPosition } from "@/lib/editorExperiencePreferences";
import { cn } from "@/lib/utils";

type Point = { left: number; top: number };

function constrain(point: Point, bar: HTMLElement, container: HTMLElement): Point {
  return {
    left: Math.max(4, Math.min(point.left, container.clientWidth - bar.offsetWidth - 4)),
    top: Math.max(4, Math.min(point.top, container.clientHeight - bar.offsetHeight - 4)),
  };
}

interface Props {
  selection: Point & { open: boolean };
  position: SelectionToolbarPosition;
  canPin: boolean;
  children: ReactNode;
}

export default function SelectionToolbar({ selection, position, canPin, children }: Props) {
  const { t } = useTranslation();
  const barRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; offset: Point } | null>(null);
  const [preview, setPreview] = useState<Point | null>(null);
  const placement = canPin ? preview ?? position : "follow";
  const mode = typeof placement === "object" ? "custom" : placement;
  const docked = mode === "top" || mode === "bottom";
  const save = (next: SelectionToolbarPosition) => writeEditorExperiencePrefs({ selectionToolbarPosition: next });

  // Store coordinates relative to this editor, so sidebar and split-pane changes
  // cannot leave the handle outside the editor. Keep the saved point on resize.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const container = bar?.parentElement;
    if (!bar || !container || typeof placement !== "object") return;
    const fit = () => {
      const { left, top } = constrain(placement, bar, container);
      bar.style.left = left + "px";
      bar.style.top = top + "px";
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [placement]);

  if (!selection.open && mode === "follow") return null;

  const startDrag = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const rect = barRef.current!.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      offset: { left: event.clientX - rect.left, top: event.clientY - rect.top },
    };
  };

  const dragPoint = (event: PointerEvent<HTMLSpanElement>) => {
    const start = drag.current;
    const bar = barRef.current;
    const container = bar?.parentElement;
    if (!start || start.id !== event.pointerId || !bar || !container) return null;
    if (!preview && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return null;
    const rect = container.getBoundingClientRect();
    return constrain({
      left: event.clientX - rect.left - start.offset.left,
      top: event.clientY - rect.top - start.offset.top,
    }, bar, container);
  };

  const stopDrag = () => {
    drag.current = null;
    setPreview(null);
  };
  const controls = [
    { id: "top", Icon: PanelTop, label: t("editorExperience.pinTop") },
    { id: "bottom", Icon: PanelBottom, label: t("editorExperience.pinBottom") },
    { id: "follow", Icon: MousePointer2, label: t("editorExperience.followSelection") },
  ] as const;

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t("editorExperience.selectionToolbar")}
      data-selection-toolbar={mode}
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        "flex min-w-0 shrink-0 items-center bg-app-elevated border-app-border p-1",
        docked ? "w-full" : "z-50 w-max rounded-lg border shadow-lg",
        mode === "top" && "order-first border-b",
        mode === "bottom" && "order-last border-t",
        mode === "custom" && "absolute max-w-[calc(100%-8px)]",
        mode === "follow" && "fixed",
      )}
      style={mode === "follow" ? {
        top: selection.top, left: selection.left,
        maxWidth: `calc(100vw - ${selection.left + 8}px)`,
      } : undefined}
    >
      {canPin && (
        <div className="mr-1 flex shrink-0 items-center gap-0.5 border-r border-app-border pr-1 text-tx-secondary">
          <span
            data-selection-toolbar-grip=""
            title={t("editorExperience.dragToolbar")}
            className="flex h-7 w-5 cursor-grab touch-none select-none items-center justify-center rounded text-tx-tertiary hover:bg-app-hover active:cursor-grabbing"
            onPointerDown={startDrag}
            onPointerMove={(event) => {
              const point = dragPoint(event);
              if (point) setPreview(point);
            }}
            onPointerUp={(event) => {
              const point = dragPoint(event);
              stopDrag();
              if (point) save(point);
            }}
            onLostPointerCapture={stopDrag}
          >
            <GripVertical size={15} />
          </span>
          {controls.map(({ id, Icon, label }) => (
            (id !== "follow" || mode !== "follow") && (
              <button
                key={id}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={mode === id}
                className={cn("flex h-7 w-7 items-center justify-center rounded hover:bg-app-hover",
                  mode === id && "bg-app-active text-accent-primary")}
                onClick={() => save(id)}
              >
                <Icon size={14} />
              </button>
            )
          ))}
        </div>
      )}
      <div
        inert={!selection.open}
        data-selection-toolbar-actions={selection.open ? "active" : "inactive"}
        className={cn("flex min-w-0 items-center gap-0.5 overflow-x-auto [&>*]:shrink-0", !selection.open && "opacity-50")}
      >
        {children}
      </div>
    </div>
  );
}
