import { useCallback, useState, type RefObject } from "react";
import { COMPACT_HIDDEN_TOOLBAR_GROUPS, type ToolbarGroupId } from "@/lib/editorExperiencePreferences";

/** 工具栏比这窄时，全部按钮要占三行以上。 */
const FULL_TOOLBAR_PX = 900;
/** 窗口比这窄时用手机那一排精简按钮，它有自己的展开。 */
const PHONE_WINDOW_PX = 768;
const OPEN_KEY = "nowen.editor.toolbarMore.v1";

// 每次切换笔记都会新建编辑器：沿用上次的结果，免得打开时先铺满再收起。
let lastNarrow = false;

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === "true";
  } catch {
    return false;
  }
}

/** 编辑区较窄（1024px 的窗口、左右分屏）时把低频按钮收进“更多”，是否展开记在本机。 */
export function useToolbarOverflow(toolbar: RefObject<HTMLDivElement | null>, hiddenGroups: readonly ToolbarGroupId[]) {
  const [narrow, setNarrow] = useState(lastNarrow);
  const [open, setOpen] = useState(readOpen);

  const toolbarRef = useCallback((element: HTMLDivElement | null) => {
    toolbar.current = element;
    if (!element) return;
    const measure = () => {
      const { width } = element.getBoundingClientRect();
      if (width === 0) return;
      lastNarrow = width < FULL_TOOLBAR_PX && window.innerWidth >= PHONE_WINDOW_PX;
      setNarrow(lastNarrow);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      toolbar.current = null;
      observer?.disconnect();
    };
  }, [toolbar]);

  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(OPEN_KEY, String(!open));
    } catch {
      // 浏览器不让保存时，这次打开期间仍然有效。
    }
  };

  return {
    toolbarRef,
    open,
    toggle,
    /** 有没有收起来的按钮；用户自己关掉的分组不算。 */
    canExpand: narrow && COMPACT_HIDDEN_TOOLBAR_GROUPS.some((group) => !hiddenGroups.includes(group)),
    isTucked: (group: ToolbarGroupId) => narrow && !open && COMPACT_HIDDEN_TOOLBAR_GROUPS.includes(group),
  };
}
