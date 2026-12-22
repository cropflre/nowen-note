const RELEASE_EVENTS = ["pointerdown", "pointercancel", "contextmenu"] as const;

/**
 * 触摸浮层外面只收起浮层：在 pointerdown 时调用，拦下这次点按随后的 click，
 * 免得顺带打开压在下面的笔记。滑动和长按没有 click，随即撤掉拦截，不影响下一次点按。
 */
export function swallowTapClick(): void {
  const release = () => {
    window.removeEventListener("click", swallow, true);
    for (const type of RELEASE_EVENTS) window.removeEventListener(type, release, true);
  };
  const swallow = (event: MouseEvent) => {
    // detail 为 0 是键盘或脚本触发的点击（例如导出完成后的下载），不属于这次点按。
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
    release();
  };
  window.addEventListener("click", swallow, true);
  for (const type of RELEASE_EVENTS) window.addEventListener(type, release, true);
}
