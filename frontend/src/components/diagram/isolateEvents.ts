import type { SyntheticEvent } from "react";

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * 浮在画布上的面板（包括 portal 到 body 的）不应触发画布的框选、平移和选择。
 * 不拦 pointermove / pointerup：React 会连原生事件一起停掉，挂在 window 上的拖动监听就收不到松手。
 */
export const isolatePointerEvents = {
  onPointerDown: stop,
  onMouseDown: stop,
  onClick: stop,
  onDoubleClick: stop,
  onContextMenu: stop,
  onTouchStart: stop,
  onTouchMove: stop,
  onTouchEnd: stop,
};
