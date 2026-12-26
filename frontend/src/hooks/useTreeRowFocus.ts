import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

const idOf = (row: HTMLElement) => row.dataset.knowledgeTreeNodeId ?? "";
/** 每一行和它的子节点一起包在一层里，同级的行包在同一个父层里。 */
const wrapperOf = (row: HTMLElement) => row.parentElement;

/**
 * 行尾“更多”按钮的显示方式：鼠标或键盘停在这一行时才出现。
 * 平时收成看不见的一点，而不是不渲染：不渲染的按钮 Tab 走不到，菜单关掉后焦点也回不来。
 */
export const ROW_MENU_BUTTON = "flex group-[:not(:hover):not(:focus-within)]:sr-only group-[:focus-within:not(:hover):not(:has(:focus-visible))]:sr-only";

/**
 * 目录里的行被删掉或移走时，停在上面的焦点跟着消失，键盘操作就要从页面开头重新走起。
 * 动手前用返回的函数记下这些行；它们从页面上消失后，焦点落到旁边留下来的一行。
 */
export function useTreeRowFocus(rootRef: RefObject<HTMLElement | null>, nodes: readonly unknown[]) {
  const leaving = useRef<{ row: HTMLElement; neighbours: string[] } | null>(null);
  const shownRows = useCallback(
    () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-knowledge-tree-node-id]") ?? []),
    [rootRef],
  );

  useLayoutEffect(() => {
    const left = leaving.current;
    if (!left || left.row.isConnected) return;
    leaving.current = null;
    // 用户已经去了别处，例如点进了正文，就不抢回来。
    if (document.activeElement && document.activeElement !== document.body) return;
    const shown = new Map(shownRows().map((row) => [idOf(row), row]));
    const row = shown.get(left.neighbours.find((id) => shown.has(id)) ?? "");
    row?.querySelector("[data-knowledge-tree-title]")?.closest("button")?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: "nearest" });
  }, [nodes, shownRows]);

  return useCallback((ids: readonly string[]) => {
    const rows = shownRows();
    const gone = rows.filter((row) => ids.includes(idOf(row)));
    if (gone.length === 0) return;
    const index = rows.indexOf(gone[0]);
    const after = rows.slice(index + 1);
    const siblings = after.filter((row) => wrapperOf(row)?.parentElement === wrapperOf(gone[0])?.parentElement);
    leaving.current = {
      row: gone[0],
      // 同级的下一行；没有就往上一行；再没有才是后面的任意一行。跟着一起走的子节点不算。
      neighbours: [...siblings, ...rows.slice(0, index).reverse(), ...after]
        .filter((row) => !gone.some((item) => wrapperOf(item)?.contains(row)))
        .map(idOf),
    };
  }, [shownRows]);
}
