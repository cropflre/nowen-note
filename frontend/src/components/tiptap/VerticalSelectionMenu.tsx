import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { resolveVerticalSelectionMenuPosition } from "@/lib/editorBubbleSelection";
import type { BubblePosition } from "./bubbleTypes";

const DEFAULT_MENU_WIDTH = 208;
const DEFAULT_MENU_MAX_HEIGHT = 380;

interface VerticalSelectionMenuProps {
  bubble: BubblePosition;
  ariaLabel: string;
  children: ReactNode;
}

function computeMenuStyle(bubble: BubblePosition, menuWidth: number, menuHeight: number) {
  const visualViewport = typeof window !== "undefined" ? window.visualViewport : null;
  const viewportTop = visualViewport?.offsetTop ?? 0;
  const viewportLeft = visualViewport?.offsetLeft ?? 0;
  const viewportWidth = visualViewport?.width ?? (typeof window !== "undefined" ? window.innerWidth : 1280);
  const viewportHeight = visualViewport?.height ?? (typeof window !== "undefined" ? window.innerHeight : 800);
  const anchor = bubble.anchor ?? {
    top: bubble.top + 44,
    bottom: bubble.top + 68,
    left: bubble.left,
    right: bubble.left,
  };
  return resolveVerticalSelectionMenuPosition({
    alignLeft: bubble.anchor?.alignLeft,
    anchorTop: anchor.top,
    anchorBottom: anchor.bottom,
    anchorLeft: anchor.left,
    anchorRight: anchor.right,
    menuWidth,
    menuHeight,
    viewportTop,
    viewportLeft,
    viewportWidth,
    viewportHeight,
  });
}

export function VerticalSelectionMenu({ bubble, ariaLabel, children }: VerticalSelectionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
  const [, setResizeTick] = useState(0);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const width = el.offsetWidth || DEFAULT_MENU_WIDTH;
    const contentHeight = Math.min(el.scrollHeight || DEFAULT_MENU_MAX_HEIGHT, DEFAULT_MENU_MAX_HEIGHT);
    setMeasured((prev) => (prev && prev.width === width && prev.height === contentHeight ? prev : { width, height: contentHeight }));
  }, [bubble.anchor?.top, bubble.anchor?.bottom, bubble.anchor?.left, bubble.anchor?.right, bubble.top, bubble.left]);

  useLayoutEffect(() => {
    const onResize = () => setResizeTick((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const pos = computeMenuStyle(
    bubble,
    measured?.width ?? DEFAULT_MENU_WIDTH,
    measured?.height ?? DEFAULT_MENU_MAX_HEIGHT,
  );

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      className="fixed z-50 w-52 overflow-y-auto rounded-xl border border-app-border bg-app-elevated/98 p-1.5 shadow-2xl backdrop-blur-md space-y-0.5"
      style={{
        top: pos.top,
        left: pos.left,
        maxHeight: pos.maxHeight,
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}
