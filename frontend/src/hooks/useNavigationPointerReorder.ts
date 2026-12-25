import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMotionValue } from "framer-motion";
import type { NavigationModuleId } from "@/lib/navigationVisibility";

interface Options {
  ids: readonly NavigationModuleId[];
  rowAttribute: "data-nav-rail-reorder-id" | "data-navigation-module-order-item";
  onMove: (id: NavigationModuleId, target: NavigationModuleId) => void;
  touchNeedsEdit?: boolean;
  onLongPress?: () => void;
  onStart?: () => void;
  getRect?: (row: HTMLElement) => DOMRect;
  getScrollContainer?: (list: HTMLElement) => HTMLElement | null;
}

/** Shared pointer-driven preview, midpoint reordering, edge scrolling and one-shot persistence. */
export function useNavigationPointerReorder(options: Options) {
  const list = useRef<HTMLDivElement>(null);
  const latest = useRef(options);
  latest.current = options;
  const [preview, setPreview] = useState<NavigationModuleId[] | null>(null);
  const [ghost, setGhost] = useState<{ id: NavigationModuleId; width: number; height: number } | null>(null);
  const ghostX = useMotionValue(0);
  const ghostY = useMotionValue(0);
  const suppress = useRef(false);
  const cleanupGesture = useRef<(() => void) | null>(null);
  const cancelGesture = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupGesture.current?.(), []);

  const getRow = (id: NavigationModuleId) =>
    list.current?.querySelector<HTMLElement>(`[${latest.current.rowAttribute}="${id}"]`);
  // Only actual rendered built-ins participate; plugin center can render null.
  const visible = () => latest.current.ids.filter(id => Boolean(getRow(id)?.querySelector("button")));
  const move = (id: NavigationModuleId, to: NavigationModuleId) => {
    if (id !== to && visible().includes(id) && visible().includes(to)) latest.current.onMove(id, to);
  };

  const startGesture = (event: ReactPointerEvent<HTMLElement>, id: NavigationModuleId) => {
    if (event.button !== 0 || event.isPrimary === false || cleanupGesture.current) return;
    suppress.current = false;
    const touch = event.pointerType === "touch" || event.pointerType === "pen";
    const waitForEdit = touch && !!latest.current.touchNeedsEdit;
    const row = getRow(id);
    if (!row) return;
    const rect = latest.current.getRect?.(row) ?? row.getBoundingClientRect();
    const initial = visible();
    if (!initial.includes(id)) return;
    const pointer = event.pointerId, startX = event.clientX, startY = event.clientY;
    let order = [...initial];
    let dragging = false;
    let timer: number | undefined;
    let frame = 0;
    let lastX = startX, lastY = startY;
    const finish = (commit: boolean) => {
      cleanup();
      if (dragging) {
        const from = initial.indexOf(id), to = order.indexOf(id);
        if (commit && from !== to) move(id, initial[to]);
        suppress.current = true;
        setPreview(null);
        setGhost(null);
      }
    };
    const cleanup = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("blur", onBlur);
      if (row.hasPointerCapture?.(pointer)) row.releasePointerCapture(pointer);
      cleanupGesture.current = null;
      cancelGesture.current = null;
    };
    const update = (x: number, y: number) => {
      if (!dragging || !list.current) return;
      ghostX.set(rect.left + Math.max(-12, Math.min(12, (x - startX) * 0.22)));
      ghostY.set(rect.top + y - startY);
      const center = rect.top + rect.height / 2 + y - startY;
      // The layout slot's offset ignores Framer Motion's animated transforms:
      // crossing a neighbor's midpoint cannot oscillate while the neighbor slides.
      const listRect = list.current.getBoundingClientRect();
      const midpoint = (item: NavigationModuleId) => {
        const el = getRow(item);
        return el ? listRect.top + el.offsetTop + el.offsetHeight / 2 - list.current!.scrollTop : NaN;
      };
      const index = order.indexOf(id);
      let next = index;
      while (next < order.length - 1 && center > midpoint(order[next + 1]) + 2) next++;
      while (next > 0 && center < midpoint(order[next - 1]) - 2) next--;
      if (next !== index) {
        const reordered = [...order];
        reordered.splice(index, 1);
        reordered.splice(next, 0, id);
        order = reordered;
        setPreview(reordered);
      }
    };
    const autoscroll = () => {
      if (!dragging || !list.current) return;
      const scroll = latest.current.getScrollContainer?.(list.current) ?? list.current;
      if (scroll) {
        const r = scroll.getBoundingClientRect(), margin = 30;
        const delta = lastY < r.top + margin ? -Math.min(12, (r.top + margin - lastY) / 3)
          : lastY > r.bottom - margin ? Math.min(12, (lastY - r.bottom + margin) / 3) : 0;
        if (delta) { const before = scroll.scrollTop; scroll.scrollTop += delta; if (scroll.scrollTop !== before) update(lastX, lastY); }
      }
      frame = requestAnimationFrame(autoscroll);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      lastX = e.clientX; lastY = e.clientY;
      if (!dragging && Math.hypot(lastX - startX, lastY - startY) < (touch ? 8 : 5)) return;
      if (waitForEdit) { cleanup(); return; }
      if (!dragging) {
        dragging = true;
        suppress.current = true;
        latest.current.onStart?.();
        ghostX.set(rect.left); ghostY.set(rect.top);
        setGhost({ id, width: rect.width, height: rect.height });
        setPreview(order);
        try { row.setPointerCapture?.(pointer); } catch { /* window listeners still work */ }
        // Start only once, and only for an active drag.
        frame = requestAnimationFrame(autoscroll);
      }
      if (e.cancelable) e.preventDefault();
      update(lastX, lastY);
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (dragging) {
        update(e.clientX, e.clientY);
        if (e.cancelable) e.preventDefault();
        const r = list.current?.getBoundingClientRect();
        finish(!!r && e.clientX >= r.left - 100 && e.clientX <= r.right + 100);
      } else cleanup();
    };
    const onCancel = (e: PointerEvent) => { if (e.pointerId === pointer) finish(false); };
    const onBlur = () => finish(false);
    cleanupGesture.current = cleanup;
    cancelGesture.current = () => finish(false);
    if (waitForEdit) timer = window.setTimeout(() => {
      suppress.current = true;
      latest.current.onLongPress?.();
    }, 420);
    window.addEventListener("pointermove", onMove, { capture: true, passive: false });
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("blur", onBlur);
  };
  // Keep unavailable modules in the underlying preferences, but do not create drag targets for them.
  const displayIds = preview ? [...preview.filter(id => options.ids.includes(id)), ...options.ids.filter(id => !preview.includes(id))] : options.ids;

  return { list, ghost, ghostX, ghostY, suppress, cancelGesture, visible, move, startGesture, displayIds };
}
