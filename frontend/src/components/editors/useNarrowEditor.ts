import { useLayoutEffect, useState, type RefObject } from "react";

/** 编辑器自己只有这么宽时按窄屏排版。 */
const NARROW_EDITOR_PX = 640;

/** 分屏时窗口很宽，留给编辑器的可能只有几百像素，所以除了窗口还要看它自己多宽。 */
export function useNarrowEditor(ref: RefObject<HTMLElement | null>, narrowWindowPx: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setNarrow(window.innerWidth <= narrowWindowPx || element.clientWidth <= NARROW_EDITOR_PX);
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [narrowWindowPx, ref]);
  return narrow;
}
