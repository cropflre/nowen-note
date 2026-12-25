import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowDown, ArrowUp, ArrowUpToLine, Check, EyeOff, Keyboard, RotateCcw, Settings, PanelLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useContextMenu } from "@/hooks/useContextMenu";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { useNavigationPointerReorder } from "@/hooks/useNavigationPointerReorder";
import { BUILTIN_MODULES } from "@/lib/builtinModules";
import { moveNavigationModule, NAVIGATION_MODULE_IDS, type NavigationModuleId } from "@/lib/navigationVisibility";
import { cn } from "@/lib/utils";

type Props = {
  ids: NavigationModuleId[];
  order: NavigationModuleId[];
  mobile: boolean;
  iconOnly: boolean;
  onOrder: (order: NavigationModuleId[]) => void;
  onHide: (id: NavigationModuleId) => void;
  onManage: () => void;
  onShortcuts: () => void;
  onToggleLabels: () => void;
  renderItem: (id: NavigationModuleId) => React.ReactNode;
  children?: React.ReactNode;
};
const BLANK = "rail-blank";

/** Built-in rail only: pinned plugin pages and bottom account actions keep their existing behavior. */
export default function NavRailCustomization(p: Props) {
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const { menu, menuRef, openMenu, openMenuAt, closeMenu } = useContextMenu();
  const [editing, setEditing] = useState(false);
  const { list, ghost, ghostX, ghostY, suppress, cancelGesture, visible, move, startGesture, displayIds } = useNavigationPointerReorder({
    ids: p.ids,
    rowAttribute: "data-nav-rail-reorder-id",
    onMove: (id, to) => p.onOrder(moveNavigationModule(p.order, id, to)),
    touchNeedsEdit: !editing,
    onLongPress: () => setEditing(true),
    onStart: closeMenu,
    getRect: row => row.querySelector("button")?.getBoundingClientRect() ?? row.getBoundingClientRect(),
    getScrollContainer: list => p.mobile ? list.closest<HTMLElement>(".nav-rail-scroll") : list,
  });
  const leaveEdit = () => { cancelGesture.current?.(); setEditing(false); closeMenu(); };
  useMobileBackClose(editing && !menu.isOpen, leaveEdit);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || menu.isOpen) return;
      cancelGesture.current?.();
      if (editing) setEditing(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [editing, menu.isOpen, cancelGesture]);
  const current = menu.targetId as NavigationModuleId | null;
  const ids = menu.isOpen ? visible() : [];
  const index = current ? ids.indexOf(current) : -1;
  const selected = index >= 0 ? current! : null;
  const action = (callback: () => void) => { closeMenu(); callback(); };
  const label = selected ? t(BUILTIN_MODULES[selected].labelKey) : t("preferences.sections.navigationModules");
  const menuItem = (Icon: React.ElementType, text: string, callback: () => void, disabled = false) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={() => action(callback)}
      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover focus-visible:bg-app-hover focus-visible:outline-none disabled:opacity-35 disabled:pointer-events-none">
      <Icon size={15} className="shrink-0 text-tx-secondary" aria-hidden /><span>{text}</span>
    </button>
  );
  const openAt = (id: NavigationModuleId, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    openMenuAt(rect.right + 4, rect.top, id, "nav-rail");
  };

  return <>
    {editing && <button type="button" data-nav-rail-edit-done="" onClick={leaveEdit} className="mx-1 mb-1 flex w-[calc(100%-8px)] shrink-0 flex-col items-center rounded-lg border border-accent-primary/30 bg-accent-primary/10 py-1.5 text-[10px] font-medium text-accent-primary">
      <Check size={16} />{t("preferences.navigation.railDone")}
    </button>}
    <div ref={list} data-nav-rail-navigation="" data-nav-rail-editing={editing || undefined}
      className="relative flex-1 min-h-0 w-full overflow-y-auto no-scrollbar flex flex-col items-center gap-1 px-1"
      onContextMenu={event => {
        if ((event.target as Element).closest("button,[data-nav-rail-reorder-id]")) return;
        openMenu(event, BLANK, "nav-rail");
      }}>
      {displayIds.map(id => {
        const child = p.renderItem(id);
        if (!child) return null;
        return <motion.div key={id} layout={reducedMotion ? false : "position"}
          transition={{ layout: reducedMotion ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 38, mass: 0.65 } }}
          data-nav-rail-reorder-id={id} data-nav-rail-dragging={ghost?.id === id || undefined}
          className={cn("nav-rail-reorder-item relative flex w-full shrink-0 justify-center rounded-lg",
            ghost?.id === id && "bg-accent-primary/10 ring-1 ring-inset ring-dashed ring-accent-primary/60",
            editing && !ghost && "ring-1 ring-dashed ring-accent-primary/30")}
          style={editing ? { touchAction: "none" } : undefined}
          onContextMenu={event => { if (p.mobile) { event.preventDefault(); event.stopPropagation(); setEditing(true); suppress.current = true; return; } openMenu(event, id, "nav-rail"); }}
          onKeyDown={event => { if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) { event.preventDefault(); openAt(id, event.currentTarget); } }}
          onPointerDown={event => startGesture(event, id)}
          onDragStartCapture={event => event.preventDefault()}
          onClickCapture={event => {
            if (suppress.current || editing) {
              event.preventDefault(); event.stopPropagation();
              if (!suppress.current && editing) openAt(id, event.currentTarget);
              suppress.current = false;
            }
          }}>
          {child}
        </motion.div>;
      })}
      {p.children}
    </div>
    {ghost && createPortal(
      <motion.div aria-hidden="true" data-nav-rail-drag-ghost="" initial={reducedMotion ? false : { scale: 1 }} animate={{ scale: reducedMotion ? 1 : 1.07 }}
        transition={{ type: "spring", stiffness: 500, damping: 30 }}
        className="pointer-events-none fixed left-0 top-0 z-[260] flex flex-col items-center justify-center gap-1 rounded-xl border border-accent-primary/45 bg-app-surface/95 text-accent-primary shadow-xl backdrop-blur"
        style={{ width: ghost.width, height: ghost.height, x: ghostX, y: ghostY }}>
        {React.createElement(BUILTIN_MODULES[ghost.id].icon, { size: 18 })}
        {!p.iconOnly && <span className="max-w-full truncate px-1 text-[10px] font-semibold">{t(BUILTIN_MODULES[ghost.id].labelKey)}</span>}
      </motion.div>, document.body)}
    {menu.isOpen && createPortal(
      <div ref={menuRef} role="menu" aria-label={label} data-nav-rail-context-menu=""
        className="fixed z-[250] w-48 max-w-[calc(100vw-8px)] max-h-[calc(100dvh-8px)] overflow-y-auto rounded-xl border border-app-border bg-app-surface p-1.5 shadow-xl"
        style={{ left: menu.x, top: menu.y }}>
        <div className="truncate px-2.5 py-1 text-[11px] font-semibold text-tx-tertiary">{label}</div>
        {selected && <>
          {menuItem(ArrowUpToLine, t("preferences.navigation.railMoveTop"), () => move(selected, ids[0]), index === 0)}
          {menuItem(ArrowUp, t("preferences.navigation.moveUp", { name: label }), () => move(selected, ids[index - 1]), index === 0)}
          {menuItem(ArrowDown, t("preferences.navigation.moveDown", { name: label }), () => move(selected, ids[index + 1]), index === ids.length - 1)}
          {menuItem(EyeOff, t("preferences.navigation.railHide"), () => p.onHide(selected), selected === "all" || ids.length <= 1)}
          <div className="my-1 border-t border-app-border" />
          {menuItem(Keyboard, t("preferences.navigation.railShortcuts"), p.onShortcuts)}
        </>}
        {menuItem(Settings, t("preferences.navigation.railManage"), p.onManage)}
        {!selected && <>
          {menuItem(RotateCcw, t("preferences.navigation.railReset"), () => p.onOrder([...NAVIGATION_MODULE_IDS]))}
          {!p.mobile && menuItem(PanelLeft, t(p.iconOnly ? "preferences.navigation.railShowLabels" : "preferences.navigation.railIconsOnly"), p.onToggleLabels)}
        </>}
      </div>, document.body)}
  </>;
}
