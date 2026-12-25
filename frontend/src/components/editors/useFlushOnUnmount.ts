import { useLayoutEffect, useRef } from "react";

/**
 * 编辑器拆下来之前交出还没保存的最后几个字。
 *
 * 离开一篇笔记的入口很多（笔记链接、切换页面、关标签、关分屏……），放在编辑器自己这里才不会漏。
 * 要用布局阶段的清理：再晚一步，标题框和外层的编辑区都已经拆掉了。
 */
export function useFlushOnUnmount(flush: () => void): void {
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useLayoutEffect(() => () => flushRef.current(), []);
}
