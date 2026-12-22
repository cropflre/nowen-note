import { useState, useEffect, useCallback, useRef } from "react";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { swallowTapClick } from "@/lib/swallowTapClick";

export interface ContextMenuState {
  isOpen: boolean;
  x: number;
  y: number;
  targetId: string | null;
  targetType: string | null;
}

const MENU_WIDTH = 192;
const MENU_HEIGHT = 240;

const CLOSED_MENU_STATE: ContextMenuState = {
  isOpen: false,
  x: 0,
  y: 0,
  targetId: null,
  targetType: null,
};

let latestContextMenuState: ContextMenuState = CLOSED_MENU_STATE;

export function getLatestContextMenuState() {
  return latestContextMenuState;
}

function isInsideMenu(root: HTMLElement | null, target: EventTarget | null) {
  if (!root || !(target instanceof Node)) return false;
  if (root.contains(target)) return true;
  // 桌面子菜单通过 portal 避免被滚动容器裁剪，仍属于同一菜单。
  const element = target instanceof Element ? target : target.parentElement;
  const menuId = root.getAttribute("data-context-menu-id");
  return !!menuId && element?.closest("[data-context-menu-id]")?.getAttribute("data-context-menu-id") === menuId;
}

export function useContextMenu() {
  const [menu, setMenu] = useState<ContextMenuState>(CLOSED_MENU_STATE);
  const menuRef = useRef<HTMLDivElement>(null);

  /**
   * 直接按坐标打开菜单（移动端长按场景使用）。
   * 桌面右键路径请用 openMenu，会自动处理 preventDefault/stopPropagation。
   */
  const openMenuAt = useCallback(
    (clientX: number, clientY: number, targetId: string, targetType?: string) => {
      let x = clientX;
      let y = clientY;

      // 边缘碰撞检测
      if (window.innerWidth - x < MENU_WIDTH) x -= MENU_WIDTH;
      if (window.innerHeight - y < MENU_HEIGHT) y -= MENU_HEIGHT;
      if (x < 0) x = 4;
      if (y < 0) y = 4;

      const next = { isOpen: true, x, y, targetId, targetType: targetType || null };
      latestContextMenuState = next;
      setMenu(next);
    },
    []
  );

  const openMenu = useCallback(
    (e: React.MouseEvent, targetId: string, targetType?: string) => {
      e.preventDefault();
      e.stopPropagation();
      openMenuAt(e.clientX, e.clientY, targetId, targetType);
    },
    [openMenuAt]
  );

  const closeMenu = useCallback(() => {
    latestContextMenuState = CLOSED_MENU_STATE;
    setMenu((prev) =>
      prev.isOpen ? { ...prev, isOpen: false, targetId: null, targetType: null } : prev
    );
  }, []);

  useMobileBackClose(menu.isOpen, closeMenu);

  useEffect(() => {
    if (!menu.isOpen) return;
    const handleTouchOutside = (e: PointerEvent) => {
      if (e.pointerType === "mouse" || isInsideMenu(menuRef.current, e.target)) return;
      swallowTapClick();
      closeMenu();
    };
    document.addEventListener("pointerdown", handleTouchOutside, true);
    return () => document.removeEventListener("pointerdown", handleTouchOutside, true);
  }, [closeMenu, menu.isOpen]);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (isInsideMenu(menuRef.current, e.target)) return;
      closeMenu();
    };
    const handleScroll = (e: Event) => {
      if (isInsideMenu(menuRef.current, e.target)) return;
      closeMenu();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };

    document.addEventListener("mousedown", handleClick);
    document.addEventListener("scroll", handleScroll, { capture: true });
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", closeMenu);

    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("scroll", handleScroll, { capture: true });
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", closeMenu);
    };
  }, [closeMenu]);

  return { menu, menuRef, openMenu, openMenuAt, closeMenu };
}
