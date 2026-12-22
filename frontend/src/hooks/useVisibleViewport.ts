import { useEffect, useState } from "react";

function readVisibleViewport(layoutHeight = window.innerHeight) {
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const html = document.documentElement;
  const keyboardHeight = html.dataset.keyboard === "open"
    ? Math.max(0, Number.parseFloat(html.style.getPropertyValue("--keyboard-height")) || 0)
    : 0;
  // 部分 Android WebView 已随键盘缩小 innerHeight。用聚焦前的高度计算键盘上沿，
  // 再与实际视口取交集，兼容键盘覆盖、窗口缩小和仅 visualViewport 缩小三种情况。
  const bottom = Math.min(
    top + (viewport?.height ?? window.innerHeight),
    keyboardHeight ? Math.min(window.innerHeight, layoutHeight - keyboardHeight) : window.innerHeight,
  );
  return {
    top,
    left: viewport?.offsetLeft ?? 0,
    width: viewport?.width ?? window.innerWidth,
    height: Math.max(0, bottom - top),
  };
}

/** 只在浮层打开期间跟踪可用区域，不改变页面或编辑器的整体高度。 */
export function useVisibleViewport(enabled: boolean) {
  const [bounds, setBounds] = useState(readVisibleViewport);
  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    let layoutWidth = window.innerWidth;
    let layoutHeight = window.innerHeight;
    const captureLayout = () => {
      if (document.documentElement.dataset.keyboard !== "open") layoutHeight = window.innerHeight;
    };
    const update = () => {
      // 旋转后不能复用旧方向的高度。仅高度缩小时保留基准，resize 可能早于键盘通知。
      if (layoutWidth !== window.innerWidth) {
        layoutWidth = window.innerWidth;
        layoutHeight = window.innerHeight;
      } else if (window.innerHeight > layoutHeight) {
        layoutHeight = window.innerHeight;
      }
      const next = readVisibleViewport(layoutHeight);
      setBounds((previous) => previous.top === next.top && previous.left === next.left
        && previous.width === next.width && previous.height === next.height ? previous : next);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const viewport = window.visualViewport;
    const observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-keyboard"] });
    document.addEventListener("focusin", captureLayout);
    window.addEventListener("resize", schedule);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("focusin", captureLayout);
      window.removeEventListener("resize", schedule);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
    };
  }, [enabled]);
  return bounds;
}
