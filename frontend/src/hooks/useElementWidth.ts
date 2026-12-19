import { useLayoutEffect, useState } from "react";

/**
 * Tracks the rendered width of one element, so a layout can follow the space it
 * really gets: sidebars, the task detail panel and desktop windows change it
 * without changing the viewport. Pass the returned callback as the element's ref.
 *
 * The width is `null` until a real measurement exists (jsdom, a not yet mounted
 * element), so each caller chooses its own default.
 */
export function useElementWidth<T extends HTMLElement>(): [(node: T | null) => void, number | null] {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!element) return;
    const read = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setWidth((current) => (current === next ? current : next));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [setElement, width];
}
