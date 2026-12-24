import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";
import type { TFunction } from "i18next";
import {
  AlignCenter,
  AlignHorizontalDistributeCenter,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Ban,
  Check,
  Columns3,
  Eraser,
  PanelLeft,
  PanelTop,
  Rows3,
  Scaling,
  TableCellsMerge,
  TableCellsSplit,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { TABLE_CELL_BACKGROUND_TOKENS, tableCellBackgroundCss } from "@/lib/tableCellBackground";
import { cn } from "@/lib/utils";
import type { TableActions } from "./tableActions";
import {
  COLUMN_WIDTH_PRESETS,
  commonCellAttribute,
  findSelectedTable,
  isHeaderEnabled,
  resolveMergeAction,
  type CellAlign,
  type ColumnWidthPreset,
  type TableAxis,
} from "./tableCommands";
import { fitMenuInViewport } from "./tableGeometry";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface TableMenuPopupProps {
  anchor: { top: number; left: number };
  label: string;
  onClose: () => void;
  /** 打开菜单的按钮；点它时由按钮自己负责开关，不算“点击外部” */
  trigger?: Element | null;
  className?: string;
  children: ReactNode;
}

/** 表格菜单外壳：Portal 渲染、避让视口、Esc / 点击外部 / 外部滚动关闭。 */
export function TableMenuPopup({ anchor, label, onClose, trigger, className, children }: TableMenuPopupProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(anchor);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setPosition(fitMenuInViewport(
      { top: anchor.top, left: anchor.left },
      { width: element.offsetWidth, height: element.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    ));
  }, [anchor.top, anchor.left]);

  useEffect(() => {
    const close = () => closeRef.current();
    const isInside = (target: EventTarget | null) => target instanceof Node && !!ref.current?.contains(target);
    const onDown = (event: MouseEvent) => {
      if (isInside(event.target) || (event.target instanceof Node && trigger?.contains(event.target))) return;
      close();
    };
    const onScroll = (event: Event) => { if (!isInside(event.target)) close(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
      if (!items.length) return;
      event.preventDefault();
      event.stopPropagation();
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length].focus();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [trigger]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-popover=""
      className={cn(
        "nowen-floating-pop fixed z-[90] w-56 overflow-y-auto rounded-lg border border-app-border bg-app-elevated p-1 shadow-xl",
        className,
      )}
      style={{ top: position.top, left: position.left, maxHeight: "calc(100vh - 16px)" }}
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <MobileBackClose onBack={() => closeRef.current()} />
      {children}
    </div>,
    document.body,
  );
}

export function MenuDivider() {
  return <div role="separator" className="my-1 h-px bg-app-border" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-tx-tertiary">{children}</div>;
}

interface MenuItemProps {
  icon: LucideIcon;
  label: string;
  onSelect: () => void;
  active?: boolean;
  danger?: boolean;
}

export function MenuItem({ icon: Icon, label, onSelect, active, danger }: MenuItemProps) {
  const checkable = active !== undefined;
  return (
    <button
      type="button"
      role={checkable ? "menuitemcheckbox" : "menuitem"}
      aria-checked={checkable ? active : undefined}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors max-md:py-3 max-md:text-sm",
        danger ? "text-red-500 hover:bg-red-500/10 focus:bg-red-500/10" : "text-tx-primary hover:bg-app-hover focus:bg-app-hover",
      )}
    >
      <Icon size={15} className={danger ? undefined : active ? "text-accent-primary" : "text-tx-secondary"} />
      <span className="flex-1">{label}</span>
      {active && <Check size={14} className="text-accent-primary" />}
    </button>
  );
}

interface SegmentOption<T extends string> { value: T; label: string; icon?: LucideIcon }

/** 一行互斥选项；带图标时文字只进 title / aria-label。 */
export function MenuSegments<T extends string>({ options, value, onSelect }: {
  options: readonly SegmentOption<T>[];
  value?: T;
  onSelect: (value: T) => void;
}) {
  return (
    <div className="flex gap-1 px-1.5 pb-1">
      {options.map(({ value: option, label, icon: Icon }) => (
        <button
          key={option}
          type="button"
          role="menuitemradio"
          aria-checked={value === option}
          aria-label={label}
          title={label}
          onClick={() => onSelect(option)}
          className={cn(
            "flex h-7 flex-1 items-center justify-center rounded-md px-1 text-xs transition-colors max-md:h-10",
            value === option
              ? "bg-accent-primary/15 text-accent-primary"
              : "bg-app-hover text-tx-secondary hover:text-tx-primary",
          )}
        >
          {Icon ? <Icon size={15} /> : label}
        </button>
      ))}
    </div>
  );
}

interface TableSectionProps {
  editor: Editor;
  actions: TableActions;
  t: TFunction;
  /** 执行动作后收起菜单 */
  onDone: () => void;
}

export function BackgroundSection({ editor, actions, t, onDone }: TableSectionProps) {
  const current = commonCellAttribute(editor.state, "backgroundColor");
  const swatch = "h-7 w-full rounded-md border border-app-border flex items-center justify-center text-tx-secondary transition-shadow hover:ring-2 hover:ring-accent-primary/40 max-md:h-10";
  return (
    <>
      <MenuLabel>{t("tiptap.tableCellBackground")}</MenuLabel>
      <div className="grid gap-1.5 px-1.5 pb-1.5" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={current === null}
          aria-label={t("tiptap.tableBgNone")}
          title={t("tiptap.tableBgNone")}
          onClick={() => { actions.setBackground(null); onDone(); }}
          className={cn(swatch, current === null && "ring-2 ring-accent-primary")}
        >
          <Ban size={14} />
        </button>
        {TABLE_CELL_BACKGROUND_TOKENS.map((token) => (
          <button
            key={token}
            type="button"
            role="menuitemradio"
            aria-checked={current === token}
            aria-label={t(`tiptap.tableBg.${token}`)}
            title={t(`tiptap.tableBg.${token}`)}
            onClick={() => { actions.setBackground(token); onDone(); }}
            className={cn(swatch, current === token && "ring-2 ring-accent-primary")}
            style={{ backgroundColor: tableCellBackgroundCss(token) ?? undefined }}
          >
            {current === token && <Check size={14} className="text-tx-primary" />}
          </button>
        ))}
      </div>
    </>
  );
}

export const CELL_ALIGN_ICONS: Record<CellAlign, LucideIcon> = { left: AlignLeft, center: AlignCenter, right: AlignRight };

export function cellAlignOptions(t: TFunction) {
  return [
    { value: "left", label: t("tiptap.alignLeft"), icon: CELL_ALIGN_ICONS.left },
    { value: "center", label: t("tiptap.alignCenter"), icon: CELL_ALIGN_ICONS.center },
    { value: "right", label: t("tiptap.alignRight"), icon: CELL_ALIGN_ICONS.right },
  ] as const;
}

export function CellAlignSection({ editor, actions, t, onDone, label }: TableSectionProps & { label?: string }) {
  return (
    <>
      <MenuLabel>{label ?? t("tiptap.tableCellAlign")}</MenuLabel>
      <MenuSegments
        options={cellAlignOptions(t)}
        value={commonCellAttribute(editor.state, "align") as CellAlign | undefined}
        onSelect={(align) => { actions.setCellAlign(align); onDone(); }}
      />
    </>
  );
}

const INSERT_ITEMS = {
  row: [
    { side: "before", icon: ArrowUpToLine, label: "tiptap.tableInsertRowAbove" },
    { side: "after", icon: ArrowDownToLine, label: "tiptap.tableInsertRowBelow" },
  ],
  column: [
    { side: "before", icon: ArrowLeftToLine, label: "tiptap.tableInsertColumnLeft" },
    { side: "after", icon: ArrowRightToLine, label: "tiptap.tableInsertColumnRight" },
  ],
} as const;

export function InsertItems({ actions, t, onDone, axis }: TableSectionProps & { axis: TableAxis }) {
  return (
    <>
      {INSERT_ITEMS[axis].map(({ side, icon, label }) => (
        <MenuItem key={side} icon={icon} label={t(label)} onSelect={() => { actions.insert(axis, side); onDone(); }} />
      ))}
    </>
  );
}

export function HeaderItem({ editor, actions, t, onDone, axis }: TableSectionProps & { axis: TableAxis }) {
  return (
    <MenuItem
      icon={axis === "row" ? PanelTop : PanelLeft}
      label={t(axis === "row" ? "tiptap.toggleHeaderRow" : "tiptap.toggleHeaderColumn")}
      active={isHeaderEnabled(findSelectedTable(editor.state), axis)}
      onSelect={() => { actions.toggleHeader(axis); onDone(); }}
    />
  );
}

/** 当前可用的合并 / 拆分动作；都不可用时返回 null，不渲染灰按钮。 */
export function currentMergeAction(editor: Editor, actions: TableActions, t: TFunction) {
  const action = resolveMergeAction({ merge: editor.can().mergeCells(), split: editor.can().splitCell() });
  if (!action) return null;
  return action === "merge"
    ? { icon: TableCellsMerge, label: t("tiptap.tableMergeCells"), run: actions.merge }
    : { icon: TableCellsSplit, label: t("tiptap.tableSplitCell"), run: actions.split };
}

export function MergeItem({ editor, actions, t, onDone }: TableSectionProps) {
  const action = currentMergeAction(editor, actions, t);
  return action && <MenuItem icon={action.icon} label={action.label} onSelect={() => { action.run(); onDone(); }} />;
}

export function ColumnWidthSection({ actions, t, onDone }: TableSectionProps) {
  const labels: Record<ColumnWidthPreset, string> = {
    auto: t("tiptap.tableAuto"),
    narrow: t("tiptap.tableWidthNarrow"),
    medium: t("tiptap.tableWidthMedium"),
    wide: t("tiptap.tableWidthWide"),
  };
  return (
    <>
      <MenuLabel>{t("tiptap.tableColumnWidth")}</MenuLabel>
      <MenuSegments
        options={(Object.keys(COLUMN_WIDTH_PRESETS) as ColumnWidthPreset[]).map((value) => ({ value, label: labels[value] }))}
        onSelect={(preset) => { actions.setCurrentTableColumnWidth(preset); onDone(); }}
      />
    </>
  );
}

export function DistributeItem({ actions, t, onDone }: TableSectionProps) {
  return (
    <MenuItem
      icon={AlignHorizontalDistributeCenter}
      label={t("tiptap.tableDistributeColumns")}
      onSelect={() => { actions.distributeColumns(); onDone(); }}
    />
  );
}

export function LayoutSection(props: TableSectionProps & { onResize: () => void }) {
  const { editor, actions, t, onDone, onResize } = props;
  const { tableLayoutAlign, tableWidthMode } = editor.getAttributes("table");
  const layoutAlign = tableLayoutAlign === "center" || tableLayoutAlign === "right" ? tableLayoutAlign : "left";
  return (
    <>
      <MenuLabel>{t("tiptap.tableAlign")}</MenuLabel>
      <MenuSegments
        options={[
          { value: "left", label: t("tiptap.tableAlignLeft"), icon: AlignLeft },
          { value: "center", label: t("tiptap.tableAlignCenter"), icon: AlignCenter },
          { value: "right", label: t("tiptap.tableAlignRight"), icon: AlignRight },
        ] as const}
        value={layoutAlign}
        onSelect={(align) => { actions.setLayoutAlign(align); onDone(); }}
      />
      <MenuLabel>{t("tiptap.tableWidth")}</MenuLabel>
      <MenuSegments
        options={[{ value: "auto", label: t("tiptap.tableAuto") }, { value: "full", label: "100%" }] as const}
        value={tableWidthMode === "full" ? "full" : "auto"}
        onSelect={(mode) => { actions.setWidthMode(mode); onDone(); }}
      />
      <ColumnWidthSection {...props} />
      <MenuDivider />
      <DistributeItem {...props} />
      <MenuItem icon={Scaling} label={t("tiptap.resizeTable")} onSelect={() => { onDone(); onResize(); }} />
    </>
  );
}

export function ClearItem({ actions, t, onDone }: TableSectionProps) {
  return <MenuItem icon={Eraser} label={t("tiptap.tableClearCells")} onSelect={() => { actions.clearCells(); onDone(); }} />;
}

export function DeleteItem({ actions, t, onDone, target }: TableSectionProps & { target: TableAxis | "table" }) {
  const { icon, label } = {
    row: { icon: Rows3, label: t("tiptap.tableDeleteRows") },
    column: { icon: Columns3, label: t("tiptap.tableDeleteColumns") },
    table: { icon: Trash2, label: t("tiptap.deleteTable") },
  }[target];
  return (
    <MenuItem
      danger
      icon={icon}
      label={label}
      onSelect={() => {
        if (target === "table") actions.deleteTable();
        else actions.deleteAxis(target);
        onDone();
      }}
    />
  );
}
