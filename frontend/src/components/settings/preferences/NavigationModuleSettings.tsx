import React, { useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import { useNavigationPointerReorder } from "@/hooks/useNavigationPointerReorder";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useUserPreferences } from "@/hooks/useUserPreferences";
import {
  moveNavigationModule,
  normalizeNavigationModuleOrder,
  TASK_CENTER_OPTIONAL_MODULE_IDS,
  type NavigationModuleId,
  type TaskCenterOptionalModuleId,
} from "@/lib/navigationVisibility";
import { cn } from "@/lib/utils";
import { useApp, useAppActions } from "@/store/AppContext";
import { DisclosureRow, PreferenceGroup, SwitchRow, type PreferenceScope } from "./PreferenceControls";
import {
  navigationModuleAnchor,
  taskCenterModuleAnchor,
  useNavigationModuleLabels,
  useTaskCenterModuleLabels,
  visibleTaskCenterModuleCount,
} from "./navigationModules";

const iconButton = cn(
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-tx-tertiary transition-all active:scale-90",
  "hover:bg-app-hover hover:text-tx-primary disabled:pointer-events-none disabled:opacity-25",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50",
);

function NavigationModuleRow({
  id,
  label,
  visible,
  isFirst,
  isLast,
  dragging,
  onVisibleChange,
  onMove,
  onPointerDown,
  onClickCapture,
}: {
  id: NavigationModuleId;
  label: string;
  visible: boolean;
  isFirst: boolean;
  isLast: boolean;
  dragging: boolean;
  onVisibleChange: (visible: boolean) => void;
  onMove: (offset: -1 | 1) => void;
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onClickCapture: (event: React.MouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation();
  const switchId = useId();
  const reducedMotion = useReducedMotion();
  return (
    <motion.div
      layout={reducedMotion ? false : "position"}
      transition={{ layout: reducedMotion ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 38, mass: 0.65 } }}
      data-navigation-module-order-item={id}
      data-preference-id={navigationModuleAnchor(id)}
      data-navigation-module-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onClickCapture={onClickCapture}
      onDragStartCapture={event => event.preventDefault()}
      className={cn(
        "group/mod relative flex min-h-[3rem] items-center gap-1.5 border-b border-app-border/60 py-1.5 pl-2.5 pr-4 transition-colors hover:bg-app-hover/55 last:border-b-0",
        dragging && "rounded-xl bg-accent-primary/10 ring-1 ring-inset ring-accent-primary/50 [&>*]:opacity-0 [&>*]:pointer-events-none",
      )}
    >
      <span
        data-navigation-drag-handle=""
        title={t("preferences.navigation.dragHandle", { name: label })}
        className="flex h-7 w-6 shrink-0 touch-none select-none cursor-grab items-center justify-center rounded-md text-tx-tertiary transition-colors group-hover/mod:text-tx-secondary hover:bg-accent-primary/10 active:cursor-grabbing"
        aria-hidden="true"
      >
        <GripVertical size={14} />
      </span>
      <label
        htmlFor={switchId}
        className={cn(
          "min-w-0 flex-1 cursor-pointer truncate px-1 text-xs font-semibold transition-colors sm:text-[13px] [@media(pointer:coarse)]:pl-2",
          visible ? "text-tx-primary" : "text-tx-tertiary line-through decoration-tx-tertiary/50",
        )}
      >
        {label}
      </label>
      <button
        type="button"
        disabled={isFirst}
        onClick={() => onMove(-1)}
        className={iconButton}
        title={t("preferences.navigation.moveUp", { name: label })}
        aria-label={t("preferences.navigation.moveUp", { name: label })}
      >
        <ArrowUp size={13} />
      </button>
      <button
        type="button"
        disabled={isLast}
        onClick={() => onMove(1)}
        className={iconButton}
        title={t("preferences.navigation.moveDown", { name: label })}
        aria-label={t("preferences.navigation.moveDown", { name: label })}
      >
        <ArrowDown size={13} />
      </button>
      <label className="relative ml-1.5 inline-flex shrink-0 cursor-pointer items-center">
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          checked={visible}
          onChange={(event) => onVisibleChange(event.target.checked)}
          className="peer sr-only"
        />
        <span className="h-5 w-9 rounded-full bg-app-border/90 transition-all duration-200 peer-checked:bg-gradient-to-r peer-checked:from-sky-500 peer-checked:to-indigo-500 peer-focus-visible:ring-2 peer-focus-visible:ring-accent-primary peer-focus-visible:ring-offset-1" />
        <span className="pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] peer-checked:translate-x-4 motion-reduce:transition-none" />
      </label>
    </motion.div>
  );
}

/** Sidebar entries: show/hide and order. Hiding is presentation only; deep links still open hidden modules. */
export function NavigationModulesGroup({ modules, scope }: { modules: readonly NavigationModuleId[]; scope?: PreferenceScope }) {
  const { t } = useTranslation();
  const { state } = useApp();
  const actions = useAppActions();
  const { prefs, setPref } = useUserPreferences();
  const labels = useNavigationModuleLabels();
  const order = normalizeNavigationModuleOrder(prefs.navigationModuleOrder).filter((id) => modules.includes(id));
  const reducedMotion = useReducedMotion();
  const { list, ghost, ghostX, ghostY, displayIds, suppress, cancelGesture, startGesture } = useNavigationPointerReorder({
    ids: order,
    rowAttribute: "data-navigation-module-order-item",
    onMove: (id, target) => setPref("navigationModuleOrder", moveNavigationModule(prefs.navigationModuleOrder, id, target)),
    getScrollContainer: node => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
      }
      return node;
    },
  });
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && cancelGesture.current) {
        event.preventDefault(); event.stopImmediatePropagation(); cancelGesture.current();
      }
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [cancelGesture]);

  const setVisible = (id: NavigationModuleId, visible: boolean) => {
    const hidden = prefs.hiddenNavigationModules;
    setPref(
      "hiddenNavigationModules",
      visible ? hidden.filter((item) => item !== id) : Array.from(new Set([...hidden, id])),
    );
    // Hiding is a presentation preference, not an access-control rule. Only leave the
    // module that is open right now; later deep links can still open hidden modules.
    if (!visible && id !== "all" && state.viewMode === id) actions.setViewMode("all");
  };

  return (
    <PreferenceGroup title={t("preferences.sections.navigationModules")} scope={scope} footer={t("preferences.sections.navigationHint")}>
      <div ref={list} data-navigation-module-order-list="" data-preference-id="navigation-modules" className="relative">
        {displayIds.map((id, index) => (
          <NavigationModuleRow
            key={id}
            id={id}
            label={labels[id]}
            visible={!prefs.hiddenNavigationModules.includes(id)}
            isFirst={index === 0}
            isLast={index === displayIds.length - 1}
            dragging={ghost?.id === id}
            onVisibleChange={(visible) => setVisible(id, visible)}
            onMove={(offset) => {
              const target = displayIds[index + offset];
              if (!ghost && target) setPref("navigationModuleOrder", moveNavigationModule(prefs.navigationModuleOrder, id, target));
            }}
            onPointerDown={event => {
              suppress.current = false;
              const target = event.target as Element;
              if (target.closest("button,input,[role=switch]")) return;
              // Touch keeps list scrolling; only the dedicated handle initiates a drag.
              if (event.pointerType !== "mouse" && !target.closest("[data-navigation-drag-handle]")) return;
              startGesture(event, id);
            }}
            onClickCapture={event => {
              if (suppress.current) { event.preventDefault(); event.stopPropagation(); suppress.current = false; }
            }}
          />
        ))}
      </div>
      {ghost && createPortal(
        <motion.div
          aria-hidden="true" data-navigation-module-drag-ghost=""
          initial={reducedMotion ? false : { scale: 1 }} animate={{ scale: reducedMotion ? 1 : 1.018 }}
          transition={{ type: "spring", stiffness: 500, damping: 30 }}
          className="pointer-events-none fixed left-0 top-0 z-[260] flex items-center gap-1.5 rounded-xl border border-accent-primary/45 bg-app-surface/95 py-1.5 pl-2.5 pr-4 shadow-xl backdrop-blur"
          style={{ width: ghost.width, height: ghost.height, x: ghostX, y: ghostY }}
        >
          <span className="flex h-7 w-6 shrink-0 items-center justify-center text-accent-primary"><GripVertical size={14} /></span>
          <span className={cn("min-w-0 flex-1 truncate px-1 text-xs font-semibold sm:text-[13px]", prefs.hiddenNavigationModules.includes(ghost.id) ? "text-tx-tertiary line-through" : "text-tx-primary")}>{labels[ghost.id]}</span>
          <span className={iconButton}><ArrowUp size={13} /></span>
          <span className={iconButton}><ArrowDown size={13} /></span>
          <span className={cn("relative ml-1.5 h-5 w-9 shrink-0 rounded-full", prefs.hiddenNavigationModules.includes(ghost.id) ? "bg-app-border/90" : "bg-gradient-to-r from-sky-500 to-indigo-500")}>
            <span className={cn("absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-xs", !prefs.hiddenNavigationModules.includes(ghost.id) && "translate-x-4")} />
          </span>
        </motion.div>, document.body)}
    </PreferenceGroup>
  );
}

/** Task Center keeps the task list; the optional modules are folded away until managed. */
export function TaskCenterModulesGroup({
  scope,
  open,
  onOpenChange,
}: {
  scope?: PreferenceScope;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { prefs, setPref } = useUserPreferences();
  const labels = useTaskCenterModuleLabels();
  const hidden = prefs.hiddenTaskCenterModules;

  const setVisible = (id: TaskCenterOptionalModuleId, visible: boolean) => {
    setPref(
      "hiddenTaskCenterModules",
      visible ? hidden.filter((item) => item !== id) : Array.from(new Set([...hidden, id])),
    );
  };

  return (
    <PreferenceGroup scope={scope} footer={t("preferences.sections.taskCenterDescription")}>
      <DisclosureRow
        anchorId="task-center-modules"
        title={t("preferences.sections.taskCenter")}
        summary={t("preferences.sections.taskCenterSummary", {
          visible: visibleTaskCenterModuleCount(hidden),
          total: TASK_CENTER_OPTIONAL_MODULE_IDS.length,
        })}
        open={open}
        onOpenChange={onOpenChange}
      >
        {TASK_CENTER_OPTIONAL_MODULE_IDS.map((id) => (
          <SwitchRow
            key={id}
            anchorId={taskCenterModuleAnchor(id)}
            title={labels[id]}
            checked={!hidden.includes(id)}
            onChange={(visible) => setVisible(id, visible)}
          />
        ))}
      </DisclosureRow>
    </PreferenceGroup>
  );
}
