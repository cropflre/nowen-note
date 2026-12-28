import { useEffect, useRef, type RefObject } from "react";

const FIND_IN_EDITOR = "nowen:find-in-editor";

export function isFindShortcut(event: KeyboardEvent) {
  return !event.defaultPrevented && !event.isComposing && !event.altKey && !event.shiftKey
    && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f";
}

/** 原生菜单可能直接消费快捷键。只询问焦点所在的编辑器，未接管时交给全局搜索。 */
export function requestFocusedEditorFind(): boolean {
  return document.activeElement?.dispatchEvent(new Event(FIND_IN_EDITOR, {
    bubbles: true, cancelable: true,
  })) === false;
}

export function useEditorFind(root: RefObject<HTMLElement | null>, open: () => void) {
  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; }, [open]);

  useEffect(() => {
    const onFind = (event: Event) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (!root.current?.contains(event.target) || event.target.closest('[aria-modal="true"]')) return;
      event.preventDefault();
      // 已打开的查找替换面板不会重新挂载，直接选中当前关键词。
      const input = root.current.querySelector<HTMLInputElement>("[data-editor-find-input]");
      if (input) {
        input.focus();
        input.select();
      } else {
        openRef.current();
      }
    };
    // 先让 CodeMirror 等编辑器处理自己的按键，再由桌面窗口处理剩余的全局查找。
    const onKeyDown = (event: KeyboardEvent) => {
      if (isFindShortcut(event)) onFind(event);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener(FIND_IN_EDITOR, onFind);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener(FIND_IN_EDITOR, onFind);
    };
  }, [root]);
}
