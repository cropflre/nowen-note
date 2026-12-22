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

/** 用键盘停在页面某处时返回该元素；鼠标、触摸打开或正在编辑文字时返回 null，菜单不抢焦点。 */
function keyboardOpener(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return null;
  if (active.isContentEditable || active.matches("input, textarea, select")) return null;
  return active.matches(":focus-visible") ? active : null;
}

function menuButtons(container: Element | null): HTMLButtonElement[] {
  return Array.from(container?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])
    .filter((button) => button.getClientRects().length > 0);
}

/** 焦点在菜单里时处理方向键；返回 true 表示已处理。 */
function moveMenuFocus(root: HTMLElement | null, key: string): boolean {
  const active = document.activeElement;
  if (!root || !(active instanceof HTMLElement) || !isInsideMenu(root, active)) return false;
  // 根菜单和逐级打开的子菜单；子菜单经 portal 依次追加，文档顺序就是层级顺序。
  const id = root.getAttribute("data-context-menu-id");
  const levels = () => Array.from(document.querySelectorAll<HTMLElement>("[data-context-menu-id]"))
    .filter((element) => element.getAttribute("data-context-menu-id") === id);
  const container = active.closest<HTMLElement>("[data-context-menu-id]") ?? root;
  if (key === "ArrowLeft" && container !== root) {
    const parentLevel = levels()[levels().indexOf(container) - 1];
    const parent = parentLevel?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
    parent?.focus({ preventScroll: true });
    parent?.click();
    return true;
  }
  if ((key === "ArrowRight" || key === "Enter" || key === " ") && active.getAttribute("aria-haspopup") === "menu") {
    // 子菜单由菜单项自己打开，这里等它渲染后把焦点送进去。
    requestAnimationFrame(() => {
      const opened = levels().at(-1);
      if (opened && opened !== container) menuButtons(opened)[0]?.focus({ preventScroll: true });
    });
    return true;
  }
  const buttons = menuButtons(container);
  const index = buttons.indexOf(active as HTMLButtonElement);
  const next = key === "ArrowDown" ? (index + 1) % buttons.length
    : key === "ArrowUp" ? (index <= 0 ? buttons.length : index) - 1
      : key === "Home" ? 0
        : key === "End" ? buttons.length - 1 : -1;
  if (next < 0) return false;
  buttons[next]?.focus({ preventScroll: true });
  buttons[next]?.scrollIntoView?.({ block: "nearest" });
  return true;
}

export function useContextMenu() {
  const [menu, setMenu] = useState<ContextMenuState>(CLOSED_MENU_STATE);
  const menuRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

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
      openerRef.current = keyboardOpener();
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

  // 键盘打开的菜单要能用键盘操作：焦点进入第一项，关闭后回到原处。
  useEffect(() => {
    const opener = openerRef.current;
    if (!menu.isOpen || !opener) return;
    menuButtons(menuRef.current)[0]?.focus({ preventScroll: true });
    return () => {
      if (openerRef.current === opener) openerRef.current = null;
      if (document.activeElement === document.body && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [menu.isOpen]);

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
      else if (moveMenuFocus(menuRef.current, e.key)) e.preventDefault();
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
