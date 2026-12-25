/**
 * 编辑器在 window 上听快捷键，分屏时两栏都会收到。
 * 光标在别处的输入框或另一篇同类文档里，或者按键已经有人接了，就不归 `root`。
 */
export function isShortcutForOthers(event: KeyboardEvent, root: HTMLElement | null, editorSelector: string): boolean {
  if (event.defaultPrevented) return true;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || root?.contains(active)) return false;
  return active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable
    || !!active.closest(editorSelector);
}
