import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Editor } from "@tiptap/react";
import type { TFunction } from "i18next";
import {
  BetweenHorizontalStart,
  BetweenVerticalStart,
  ChevronDown,
  Copy,
  Heading,
  MessageSquare,
  MoreHorizontal,
  PaintBucket,
  Phone,
  Table2,
  type LucideIcon,
} from "lucide-react";
import { tableCellBackgroundCss } from "@/lib/tableCellBackground";
import { cn } from "@/lib/utils";
import { TableResizeDialog } from "../TableGridPicker";
import type { Setter, TableBubble, TableSheet, TableSizeDialog } from "./bubbleTypes";
import { ToolbarButton } from "./ToolbarButton";
import { createTableActions, useEditorTransactionTick, type TableActions } from "./tableActions";
import {
  commonCellAttribute,
  findPhoneNumber,
  findSelectedTable,
  isHeaderEnabled,
  selectedCellPositions,
  selectedCellsText,
} from "./tableCommands";
import { findScrollContainer, resolveFloatingBarPosition } from "./tableGeometry";
import {
  BackgroundSection,
  CellAlignSection,
  ClearItem,
  DeleteItem,
  HeaderItem,
  InsertItems,
  LayoutSection,
  MenuDivider,
  MergeItem,
  TableMenuPopup,
  cellAlignOptions,
  currentMergeAction,
} from "./TableMenu";
import "./tableControls.css";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface TableControlsProps {
  editor: Editor;
  editable: boolean;
  tableBubble: TableBubble;
  isMobile: boolean;
  t: TFunction;
  setTableSheet: Setter<TableSheet>;
  tableSheet: TableSheet;
  setResizeDialog: Setter<TableSizeDialog>;
  setTableBubble: Setter<TableBubble>;
  resizeDialog: TableSizeDialog;
}

export function TableControls({
  editor,
  editable,
  tableBubble,
  isMobile,
  t,
  setTableSheet,
  tableSheet,
  setResizeDialog,
  setTableBubble,
  resizeDialog,
}: TableControlsProps) {
  const actions = useMemo(() => createTableActions(editor, t), [editor, t]);
  const visible = editable && tableBubble.open;

  const openResize = () => {
    const context = findSelectedTable(editor.state);
    if (!context) return;
    setResizeDialog({ open: true, rows: context.map.height, cols: context.map.width });
    setTableSheet(null);
    setTableBubble({ open: false });
  };

  return (
    <>
      {visible && (isMobile ? (
        <MobileTableBar editor={editor} actions={actions} t={t} sheet={tableSheet} setSheet={setTableSheet} onResize={openResize} />
      ) : (
        <TableFloatingBar editor={editor} actions={actions} t={t} onResize={openResize} onClose={() => setTableBubble({ open: false })} />
      ))}

      <TableResizeDialog
        open={resizeDialog.open}
        initialRows={resizeDialog.rows}
        initialCols={resizeDialog.cols}
        onCancel={() => setResizeDialog((dialog) => ({ ...dialog, open: false }))}
        onConfirm={(rows, cols) => {
          actions.resizeTo(rows, cols);
          setResizeDialog((dialog) => ({ ...dialog, open: false }));
        }}
      />
    </>
  );
}

interface BarProps {
  editor: Editor;
  actions: TableActions;
  t: TFunction;
  onResize: () => void;
}

function singleCellPhone(editor: Editor): string | null {
  return selectedCellPositions(editor.state).length === 1 ? findPhoneNumber(selectedCellsText(editor.state)) : null;
}

/** 悬浮栏跟随整张表定位：滚动、窗口与表格尺寸变化、文档更新后都会重算。 */
function useFloatingBarPosition(editor: Editor, barRef: RefObject<HTMLDivElement | null>) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const bar = barRef.current;
      const context = editor.isDestroyed ? null : findSelectedTable(editor.state);
      const dom = context && editor.view.nodeDOM(context.pos);
      const table = dom instanceof HTMLElement ? dom.querySelector("table") : null;
      if (!bar || !table) {
        setPosition(null);
        return;
      }
      const wrapper = (table.closest(".tableWrapper") ?? table).getBoundingClientRect();
      const rect = table.getBoundingClientRect();
      const scroller = findScrollContainer(editor.view.dom);
      const area = scroller?.getBoundingClientRect();
      // 窗口化编辑器的工具栏吸附在滚动容器内部，悬浮栏要停在它下面。
      const toolbars = Array.from(scroller?.querySelectorAll('[data-mobile-editor-toolbar="expanded"]') ?? [], (element) => element.getBoundingClientRect());
      const containerTop = Math.max(area?.top ?? 0, ...toolbars.filter((item) => item.height > 0).map((item) => item.bottom));
      const next = resolveFloatingBarPosition({
        table: { top: rect.top, bottom: rect.bottom, left: Math.max(rect.left, wrapper.left), right: Math.min(rect.right, wrapper.right) },
        container: {
          top: Math.max(0, containerTop),
          bottom: Math.min(window.innerHeight, area?.bottom ?? window.innerHeight),
          left: Math.max(0, area?.left ?? 0),
          right: Math.min(window.innerWidth, area?.right ?? window.innerWidth),
        },
        width: bar.offsetWidth,
        height: bar.offsetHeight,
      });
      setPosition((previous) => (previous?.top === next?.top && previous?.left === next?.left ? previous : next && { top: next.top, left: next.left }));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };

    update();
    // 捕获阶段同时覆盖编辑器滚动容器与 tableWrapper 的横向滚动。
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    editor.on("transaction", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(editor.view.dom);
    if (barRef.current) observer?.observe(barRef.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      editor.off("transaction", schedule);
      observer?.disconnect();
    };
  }, [barRef, editor]);

  return position;
}

type BarMenu = "background" | "header" | "layout" | "more";

function TableFloatingBar({ editor, actions, t, onResize, onClose }: BarProps & { onClose: () => void }) {
  const barRef = useRef<HTMLDivElement>(null);
  const position = useFloatingBarPosition(editor, barRef);
  const [menu, setMenu] = useState<{ kind: BarMenu; trigger: Element; top: number; left: number } | null>(null);
  useEditorTransactionTick(editor, true);

  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    // 菜单打开时由菜单先处理 Esc（捕获阶段并阻止冒泡）。
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") closeRef.current(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const section = { editor, actions, t, onDone: () => setMenu(null) };
  const context = findSelectedTable(editor.state);
  const align = commonCellAttribute(editor.state, "align");
  const background = commonCellAttribute(editor.state, "backgroundColor");
  const mergeAction = currentMergeAction(editor, actions, t);
  const phone = singleCellPhone(editor);
  const divider = <div className="mx-0.5 h-4 w-px shrink-0 bg-app-border" />;

  const menuButton = (kind: BarMenu, Icon: LucideIcon, label: string, options: { active?: boolean; color?: string | null; text?: boolean } = {}) => (
    <button
      type="button"
      aria-haspopup="menu"
      aria-expanded={menu?.kind === kind}
      aria-label={label}
      title={label}
      onClick={(event) => {
        const trigger = event.currentTarget;
        const rect = trigger.getBoundingClientRect();
        setMenu(menu?.kind === kind ? null : { kind, trigger, top: rect.bottom + 6, left: rect.left });
      }}
      className={cn(
        "flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs transition-colors",
        menu?.kind === kind || options.active
          ? "bg-accent-primary/15 text-accent-primary"
          : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
      )}
    >
      <span className="flex flex-col items-center">
        <Icon size={15} />
        {options.color !== undefined && (
          <span className="h-[3px] w-4 rounded-full border border-app-border" style={{ backgroundColor: options.color ?? "transparent" }} />
        )}
      </span>
      {options.text && <span>{label}</span>}
      <ChevronDown size={11} className="opacity-60" />
    </button>
  );

  return (
    <>
      <div
        ref={barRef}
        role="toolbar"
        aria-label={t("tiptap.tableToolbar")}
        data-table-floating-bar=""
        className="fixed z-50 flex items-center gap-px rounded-lg border border-app-border bg-app-elevated p-1 shadow-lg"
        style={{ top: position?.top ?? 0, left: position?.left ?? 0, visibility: position ? "visible" : "hidden" }}
        onMouseDown={(event) => event.preventDefault()}
      >
        {phone && (
          <>
            <ToolbarButton compact title={t("tiptap.cellCopyPhone")} onClick={() => void actions.copyText(phone)}><Copy size={15} /></ToolbarButton>
            <ToolbarButton compact title={t("tiptap.cellCallPhone")} onClick={() => window.open(`tel:${phone}`, "_self")}><Phone size={15} /></ToolbarButton>
            <ToolbarButton compact title={t("tiptap.cellSmsPhone")} onClick={() => window.open(`sms:${phone}`, "_self")}><MessageSquare size={15} /></ToolbarButton>
            {divider}
          </>
        )}
        {menuButton("background", PaintBucket, t("tiptap.tableCellBackground"), { color: tableCellBackgroundCss(background) })}
        {divider}
        {cellAlignOptions(t).map(({ value, label, icon: Icon }) => (
          <ToolbarButton key={value} compact title={label} isActive={align === value} onClick={() => actions.setCellAlign(value)}>
            <Icon size={15} />
          </ToolbarButton>
        ))}
        {divider}
        {mergeAction && (
          <>
            <ToolbarButton compact title={mergeAction.label} onClick={mergeAction.run} className="flex h-7 items-center gap-1 text-xs">
              <mergeAction.icon size={15} />
              <span>{mergeAction.label}</span>
            </ToolbarButton>
            {divider}
          </>
        )}
        {menuButton("header", Heading, t("tiptap.tableHeader"), { active: isHeaderEnabled(context, "row") || isHeaderEnabled(context, "column"), text: true })}
        {menuButton("layout", Table2, t("tiptap.tableLayout"), { text: true })}
        {divider}
        {menuButton("more", MoreHorizontal, t("tiptap.sheetMore"))}
      </div>
      {menu && (
        <TableMenuPopup key={menu.kind} anchor={menu} trigger={menu.trigger} label={t("tiptap.tableToolbar")} onClose={() => setMenu(null)}>
          {menu.kind === "background" && <BackgroundSection {...section} />}
          {menu.kind === "header" && (
            <>
              <HeaderItem {...section} axis="row" />
              <HeaderItem {...section} axis="column" />
            </>
          )}
          {menu.kind === "layout" && <LayoutSection {...section} onResize={onResize} />}
          {menu.kind === "more" && (
            <>
              <ClearItem {...section} />
              <MenuDivider />
              <DeleteItem {...section} target="row" />
              <DeleteItem {...section} target="column" />
              <DeleteItem {...section} target="table" />
            </>
          )}
        </TableMenuPopup>
      )}
    </>
  );
}

/** 软键盘遮住布局视口时的高度。原生端由 --editor-keyboard-inset 提供，浏览器端由 visualViewport 推算。 */
function useVisualViewportInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      // 双指缩放同样会缩小 visualViewport，不能当成键盘。
      const hidden = viewport.scale > 1.01 ? 0 : window.innerHeight - viewport.height - viewport.offsetTop;
      setInset(Math.max(0, Math.round(hidden)));
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);
  return inset;
}

function MobileTableBar({ editor, actions, t, sheet, setSheet, onResize }: BarProps & { sheet: TableSheet; setSheet: Setter<TableSheet> }) {
  const inset = useVisualViewportInset();
  useEditorTransactionTick(editor, true);
  useEffect(() => () => setSheet(null), [setSheet]);

  const phone = singleCellPhone(editor);
  const section = { editor, actions, t, onDone: () => setSheet(null) };
  const button = (Icon: LucideIcon, label: string, onClick: () => void, active?: boolean) => (
    <button
      type="button"
      key={label}
      aria-expanded={active}
      onClick={onClick}
      className={cn(
        "flex h-10 flex-1 items-center justify-center gap-1 rounded-lg px-1 text-xs font-medium transition-colors",
        active ? "bg-accent-primary text-white" : "bg-app-hover text-tx-secondary active:bg-accent-primary/15",
      )}
    >
      <Icon size={15} />
      <span className="truncate">{label}</span>
    </button>
  );

  return (
    <div
      data-table-mobile-bar=""
      className="fixed left-0 right-0 z-50"
      style={{ bottom: inset > 0 ? inset : "var(--editor-keyboard-inset, 0px)" }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {sheet && (
        <div
          role="menu"
          aria-label={t(sheet === "style" ? "tiptap.tableStyle" : "tiptap.sheetMore")}
          className="mx-auto mb-1.5 max-w-md overflow-y-auto overscroll-contain rounded-xl border border-app-border bg-app-elevated p-1.5 shadow-xl"
          style={{ width: "calc(100% - 16px)", maxHeight: "45vh" }}
        >
          <MobileBackClose onBack={() => setSheet(null)} />
          {sheet === "style" ? (
            <>
              <BackgroundSection {...section} />
              <CellAlignSection {...section} />
              <MenuDivider />
              <HeaderItem {...section} axis="row" />
              <HeaderItem {...section} axis="column" />
            </>
          ) : (
            <>
              <MergeItem {...section} />
              <InsertItems {...section} axis="row" />
              <InsertItems {...section} axis="column" />
              <MenuDivider />
              <LayoutSection {...section} onResize={onResize} />
              <MenuDivider />
              <ClearItem {...section} />
              <DeleteItem {...section} target="row" />
              <DeleteItem {...section} target="column" />
              <DeleteItem {...section} target="table" />
            </>
          )}
        </div>
      )}
      <div className="border-t border-app-border bg-app-elevated px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="mb-2 flex items-center gap-1.5">
          {phone ? (
            <>
              {button(Copy, t("tiptap.cellCopyPhone"), () => void actions.copyText(phone))}
              {button(Phone, t("tiptap.cellCallPhone"), () => { window.open(`tel:${phone}`, "_self"); })}
              {button(MessageSquare, t("tiptap.cellSmsPhone"), () => { window.open(`sms:${phone}`, "_self"); })}
            </>
          ) : button(Copy, t("tiptap.cellCopyText"), () => void actions.copyText())}
        </div>
        <div className="flex items-center gap-1.5">
          {button(BetweenHorizontalStart, t("tiptap.tableAddRowShort"), () => actions.insert("row", "after"))}
          {button(BetweenVerticalStart, t("tiptap.tableAddColumnShort"), () => actions.insert("column", "after"))}
          {button(PaintBucket, t("tiptap.tableStyle"), () => setSheet(sheet === "style" ? null : "style"), sheet === "style")}
          {button(MoreHorizontal, t("tiptap.sheetMore"), () => setSheet(sheet === "more" ? null : "more"), sheet === "more")}
        </div>
      </div>
    </div>
  );
}
