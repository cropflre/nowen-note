import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isolatePointerEvents } from "./isolateEvents";

const MARGIN = 8;
/** 上方要让开连线文字，下方只需让开拖动手柄。 */
const GAP_ABOVE = 28;
const GAP_BELOW = 18;

/** 画布内的浮动工具条：桌面优先放在锚点上方并留在画布范围内，手机固定在画布顶部。 */
export default function DiagramFloatingBar({ anchor, isMobile, label, children }: {
  /** 相对画布容器的像素坐标；bottom 是上方放不下时要让开的下沿，缺省与 y 相同。 */
  anchor: { x: number; y: number; bottom?: number };
  isMobile: boolean;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const below = (anchor.bottom ?? anchor.y) + GAP_BELOW;
  const [offset, setOffset] = useState({ left: anchor.x, top: below });

  useLayoutEffect(() => {
    const bar = ref.current;
    const parent = bar?.offsetParent;
    if (isMobile || !bar || !(parent instanceof HTMLElement)) return;
    const place = () => {
      const left = Math.max(MARGIN, Math.min(anchor.x - bar.offsetWidth / 2, parent.clientWidth - bar.offsetWidth - MARGIN));
      const above = anchor.y - bar.offsetHeight - GAP_ABOVE;
      const top = above >= MARGIN ? above : below;
      const clampedTop = Math.max(MARGIN, Math.min(top, parent.clientHeight - bar.offsetHeight - MARGIN));
      setOffset((current) => current.left === left && current.top === clampedTop ? current : { left, top: clampedTop });
    };
    place();
    // 展开颜色、出入边等面板会改变高度，靠近底部时要重新放置。
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [anchor.x, anchor.y, below, isMobile]);

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={label}
      {...isolatePointerEvents}
      className={`absolute z-40 rounded-xl border border-app-border bg-app-elevated p-1.5 shadow-lg ${isMobile ? "left-2 right-2 top-2" : ""}`}
      style={isMobile ? undefined : offset}
    >
      {children}
    </div>
  );
}
