import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isolatePointerEvents } from "./isolateEvents";
import { useDismissLayer, useLayerFocus } from "./useDiagramLayer";

const MARGIN = 8;

/** 画布工具的弹层：桌面贴着按钮弹出，手机用底部抽屉。层级高于文档内的脑图编辑弹窗。 */
export default function DiagramPopover({ anchor, title, isMobile, width = 320, onClose, children }: {
  anchor: HTMLElement | null;
  title: string;
  isMobile: boolean;
  width?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState({ left: MARGIN, top: MARGIN });
  useDismissLayer(onClose);
  useLayerFocus(panelRef);

  useLayoutEffect(() => {
    if (isMobile || !anchor) return;
    const place = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const rect = anchor.getBoundingClientRect();
      const height = panel.offsetHeight;
      const left = Math.max(MARGIN, Math.min(rect.left, window.innerWidth - panel.offsetWidth - MARGIN));
      let top = rect.bottom + 6;
      if (top + height + MARGIN > window.innerHeight) {
        top = rect.top - height - 6 >= MARGIN ? rect.top - height - 6 : window.innerHeight - height - MARGIN;
      }
      setPosition({ left, top: Math.max(MARGIN, top) });
    };
    place();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (panelRef.current) observer?.observe(panelRef.current);
    window.addEventListener("resize", place);
    return () => { observer?.disconnect(); window.removeEventListener("resize", place); };
  }, [anchor, isMobile]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchor?.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [anchor]);

  const header = (
    <div className="flex shrink-0 items-center justify-between border-b border-app-border px-3 py-2">
      <span className="text-xs font-semibold text-tx-primary">{title}</span>
      <button
        type="button"
        aria-label={t("diagram.close")}
        title={t("diagram.close")}
        onClick={onClose}
        className={`flex items-center justify-center rounded-md text-tx-secondary hover:bg-app-hover ${isMobile ? "h-10 w-10" : "h-6 w-6"}`}
      >
        <X size={isMobile ? 18 : 14} />
      </button>
    </div>
  );

  return createPortal(
    <div {...isolatePointerEvents} onKeyDown={(event) => event.stopPropagation()}>
      {isMobile && <div className="fixed inset-0 z-[10040] bg-black/30" />}
      <div
        ref={panelRef}
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        data-diagram-popover="true"
        className={isMobile
          ? "fixed inset-x-0 bottom-0 z-[10040] flex max-h-[70dvh] flex-col rounded-t-2xl border border-app-border bg-app-elevated shadow-2xl outline-none"
          : "fixed z-[10040] flex max-h-[min(440px,calc(100dvh-16px))] max-w-[calc(100vw-16px)] flex-col rounded-xl border border-app-border bg-app-elevated shadow-xl outline-none"}
        style={isMobile ? undefined : { width, left: position.left, top: position.top }}
      >
        {header}
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          style={isMobile ? { paddingBottom: "calc(var(--safe-area-bottom, 0px) + 12px)" } : undefined}
        >
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
