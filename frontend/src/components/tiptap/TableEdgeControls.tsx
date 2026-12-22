import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import type { TFunction } from "i18next";
import { MoreHorizontal, MoreVertical, Plus, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { createTableActions, useEditorTransactionTick } from "./tableActions";
import { findSelectedTable, findTableAround, isAxisSelected, tableContextAt, type TableAxis } from "./tableCommands";
import { RAIL_SIZE, resolveTrackEdges, visibleBoundaries, visibleSegments, type Span } from "./tableGeometry";
import {
  BackgroundSection,
  CellAlignSection,
  ClearItem,
  ColumnWidthSection,
  DeleteItem,
  DistributeItem,
  HeaderItem,
  InsertItems,
  MenuDivider,
  TableMenuPopup,
} from "./TableMenu";
import "./tableControls.css";

interface TableEdgeControlsProps {
  editor: Editor;
  editable: boolean;
  isMobile: boolean;
  t: TFunction;
  /** 打开整表悬浮栏 */
  onOpenSettings: () => void;
}

/** 以图层原点为基准的坐标，单位 px。 */
interface TableLayout {
  pos: number;
  columns: number[];
  rows: number[];
  /** 横向滚动后仍可见的表格范围 */
  view: Span;
  /** 含横向滚动条的外框底边 */
  outerBottom: number;
}

/** 指针离开表格这么远之内仍保留轨道，方便从单元格移到表外手柄。 */
const HOVER_PADDING = 30;
const EDGE_PROXIMITY = 16;

function measureTable(editor: Editor, table: HTMLTableElement, layer: HTMLElement): TableLayout | null {
  const firstCell = table.rows[0]?.cells[0];
  if (!table.isConnected || !firstCell) return null;
  const context = findTableAround(editor.state.doc, editor.view.posAtDOM(firstCell, 0));
  if (!context || context.map.height !== table.rows.length) return null;

  const origin = layer.getBoundingClientRect();
  const { map, start, pos } = context;
  const cells: { from: number; to: number; start: number; end: number }[] = [];
  const known = new Set<number>();
  // 通常首行就能确定全部列边界；有合并单元格时才继续往下找。
  for (let row = 0; row < map.height && known.size < map.width + 1; row += 1) {
    for (let column = 0; column < map.width; column += 1) {
      const offset = map.map[row * map.width + column];
      const dom = editor.view.nodeDOM(start + offset);
      if (!(dom instanceof HTMLElement)) continue;
      const rect = dom.getBoundingClientRect();
      const { left, right } = map.findCell(offset);
      cells.push({ from: left, to: right, start: rect.left - origin.left, end: rect.right - origin.left });
      known.add(left);
      known.add(right);
      column = right - 1;
    }
  }
  const rowRects = Array.from(table.rows, (row) => row.getBoundingClientRect());
  const tableRect = table.getBoundingClientRect();
  const wrapperRect = (table.closest(".tableWrapper") ?? table).getBoundingClientRect();
  return {
    pos,
    columns: resolveTrackEdges(cells, map.width),
    rows: [...rowRects.map((rect) => rect.top - origin.top), rowRects[rowRects.length - 1].bottom - origin.top],
    view: {
      start: Math.max(tableRect.left, wrapperRect.left) - origin.left,
      end: Math.min(tableRect.right, wrapperRect.right) - origin.left,
    },
    outerBottom: Math.max(tableRect.bottom, wrapperRect.bottom) - origin.top,
  };
}

/**
 * 桌面端表外操控轨道。
 * 图层是滚动内容里的零尺寸锚点：纵向滚动由浏览器带着走，只有横向滚动和尺寸变化需要重算。
 */
export function TableEdgeControls({ editor, editable, isMobile, t, onOpenSettings }: TableEdgeControlsProps) {
  const enabled = editable && !isMobile;
  const layerRef = useRef<HTMLDivElement>(null);
  const activeTable = useRef<HTMLTableElement | null>(null);
  const menuOpen = useRef(false);
  const [layout, setLayout] = useState<TableLayout | null>(null);
  const [near, setNear] = useState<{ bottom: boolean; right: boolean }>({ bottom: false, right: false });
  const [guide, setGuide] = useState<{ axis: TableAxis; at: number } | null>(null);
  const [menu, setMenu] = useState<{ axis: TableAxis; top: number; left: number; trigger: Element } | null>(null);
  const actions = useMemo(() => createTableActions(editor, t), [editor, t]);
  useEditorTransactionTick(editor, enabled && layout !== null);

  const closeMenu = useCallback(() => {
    menuOpen.current = false;
    setMenu(null);
  }, []);

  useEffect(() => {
    if (!enabled) {
      activeTable.current = null;
      closeMenu();
      setLayout(null);
      return;
    }
    let frame = 0;
    let hovered: HTMLTableElement | null = null;
    let pointer: { x: number; y: number; target: EventTarget | null } | null = null;
    let observed: HTMLTableElement | null = null;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => schedule());

    const caretTable = () => {
      if (!editor.view.hasFocus()) return null;
      const context = findSelectedTable(editor.state);
      const dom = context && editor.view.nodeDOM(context.pos);
      return dom instanceof HTMLElement ? dom.querySelector<HTMLTableElement>("table") : null;
    };

    const isNearTable = (table: HTMLTableElement, x: number, y: number) => {
      const rect = (table.closest(".tableWrapper") ?? table).getBoundingClientRect();
      const tableRect = table.getBoundingClientRect();
      return x >= Math.max(rect.left, tableRect.left) - HOVER_PADDING
        && x <= Math.min(rect.right, tableRect.right) + HOVER_PADDING
        && y >= tableRect.top - HOVER_PADDING && y <= rect.bottom + HOVER_PADDING;
    };

    const resolveHovered = (x: number, y: number, target: EventTarget | null) => {
      if (!(target instanceof Element)) return null;
      if (layerRef.current?.contains(target)) return activeTable.current;
      const direct = target.closest("table");
      if (direct && editor.view.dom.contains(direct)) return direct;
      if (activeTable.current?.isConnected && isNearTable(activeTable.current, x, y)) return activeTable.current;
      // 从左侧空白直接移向表格边缘时，指针还没有进入任何单元格。
      return target === editor.view.dom
        ? Array.from(editor.view.dom.querySelectorAll("table")).find((table) => isNearTable(table, x, y)) ?? null
        : null;
    };

    const flush = () => {
      frame = 0;
      const layer = layerRef.current;
      if (!layer || editor.isDestroyed) return;
      // 菜单打开时保持当前表格，避免指针经过别的表格时菜单失去目标。
      if (pointer && !menuOpen.current) hovered = resolveHovered(pointer.x, pointer.y, pointer.target);
      if (hovered && !hovered.isConnected) hovered = null;
      const table = menuOpen.current ? activeTable.current : hovered ?? caretTable();
      activeTable.current = table;
      if (observed !== table) {
        observer?.disconnect();
        observer?.observe(editor.view.dom);
        if (table) observer?.observe(table);
        observed = table;
      }
      const next = table && measureTable(editor, table, layer);
      setLayout((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      if (next && pointer) {
        const origin = layer.getBoundingClientRect();
        const bottom = pointer.y - origin.top >= next.rows[next.rows.length - 1] - EDGE_PROXIMITY;
        const right = pointer.x - origin.left >= next.view.end - EDGE_PROXIMITY;
        setNear((previous) => (previous.bottom === bottom && previous.right === right ? previous : { bottom, right }));
      }
    };
    function schedule() {
      if (!frame) frame = requestAnimationFrame(flush);
    }

    const onPointerMove = (event: MouseEvent) => {
      // 按住拖动时（框选、列宽、行高）不切换目标表格，只跟随尺寸变化。
      if (event.buttons === 0) pointer = { x: event.clientX, y: event.clientY, target: event.target };
      if (event.buttons === 0 || activeTable.current) schedule();
    };
    document.addEventListener("mousemove", onPointerMove, { passive: true });
    window.addEventListener("resize", schedule);
    // 捕获阶段能收到 tableWrapper 的横向滚动。
    window.addEventListener("scroll", schedule, true);
    editor.on("transaction", schedule);
    editor.on("focus", schedule);
    editor.on("blur", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener("mousemove", onPointerMove);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      editor.off("transaction", schedule);
      editor.off("focus", schedule);
      editor.off("blur", schedule);
    };
  }, [closeMenu, editor, enabled]);

  if (!enabled) return null;

  // 事务已更新文档、坐标还没重算的那一帧里，旧位置可能不再是表格。
  const context = layout && tableContextAt(editor.state.doc, layout.pos);
  const ready = layout && context
    && context.map.width === layout.columns.length - 1
    && context.map.height === layout.rows.length - 1;

  const openMenu = (axis: TableAxis, index: number, trigger: Element) => {
    if (!context) return;
    if (!isAxisSelected(editor.state, context, axis, index)) actions.select(context.pos, axis, index);
    const rect = trigger.getBoundingClientRect();
    menuOpen.current = true;
    setMenu({
      axis,
      trigger,
      top: axis === "column" ? rect.bottom + 4 : rect.top,
      left: axis === "column" ? rect.left : rect.right + 4,
    });
  };

  const renderTrack = (axis: TableAxis) => {
    if (!layout || !context) return null;
    const isColumn = axis === "column";
    const top = layout.rows[0];
    const bottom = layout.rows[layout.rows.length - 1];
    const edges = isColumn ? layout.columns : layout.rows;
    const view = isColumn ? layout.view : { start: top, end: bottom };
    const railLeft = layout.view.start - RAIL_SIZE;
    const railTop = top - RAIL_SIZE;
    const Dots = isColumn ? MoreHorizontal : MoreVertical;
    const place = (start: number, size: number) => (isColumn
      ? { left: start, top: railTop, width: size, height: RAIL_SIZE }
      : { left: railLeft, top: start, width: RAIL_SIZE, height: size });
    return (
      <>
        {visibleSegments(edges, view).map(({ index, start, end }) => {
          const selected = isAxisSelected(editor.state, context, axis, index);
          const params = { index: index + 1 };
          return (
            <div
              key={`${axis}-${index}`}
              data-axis={axis}
              className={cn("nowen-table-handle", selected && "is-selected")}
              style={place(start, end - start)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openMenu(axis, index, event.currentTarget);
              }}
            >
              <button
                type="button"
                tabIndex={-1}
                className="nowen-table-handle__bar"
                aria-pressed={selected}
                aria-label={t(isColumn ? "tiptap.tableSelectColumn" : "tiptap.tableSelectRow", params)}
                title={t(isColumn ? "tiptap.tableSelectColumn" : "tiptap.tableSelectRow", params)}
                onClick={(event) => {
                  if (menu) closeMenu();
                  else if (selected) openMenu(axis, index, event.currentTarget);
                  else actions.select(layout.pos, axis, index);
                }}
              />
              <button
                type="button"
                tabIndex={-1}
                className="nowen-table-handle__menu"
                aria-haspopup="menu"
                aria-label={t(isColumn ? "tiptap.tableColumnMenu" : "tiptap.tableRowMenu", params)}
                title={t(isColumn ? "tiptap.tableColumnMenu" : "tiptap.tableRowMenu", params)}
                onClick={(event) => {
                  if (menu?.trigger === event.currentTarget) closeMenu();
                  else openMenu(axis, index, event.currentTarget);
                }}
              >
                <Dots size={12} />
              </button>
            </div>
          );
        })}
        {visibleBoundaries(edges, view).map(({ index, at }) => (
          <button
            key={`${axis}-insert-${index}`}
            type="button"
            tabIndex={-1}
            data-axis={axis}
            className="nowen-table-insert"
            style={place(at - 4, 8)}
            aria-label={t(isColumn ? "tiptap.tableInsertColumnHere" : "tiptap.tableInsertRowHere", { index })}
            title={t(isColumn ? "tiptap.tableInsertColumnHere" : "tiptap.tableInsertRowHere", { index })}
            onMouseEnter={() => setGuide({ axis, at })}
            onMouseLeave={() => setGuide(null)}
            onClick={() => { setGuide(null); actions.insertAt(layout.pos, axis, index); }}
          >
            <span className="nowen-table-insert__dot"><Plus size={12} strokeWidth={2.5} /></span>
          </button>
        ))}
      </>
    );
  };

  const section = { editor, actions, t, onDone: closeMenu };
  const top = layout?.rows[0] ?? 0;
  const bottom = layout?.rows[layout.rows.length - 1] ?? 0;
  const rightEdgeVisible = !!layout && layout.columns[layout.columns.length - 1] <= layout.view.end + 1;

  return (
    <>
      <div
        ref={layerRef}
        data-table-edge-layer=""
        className="nowen-table-edge-layer"
        // 保持编辑器焦点与选区
        onMouseDown={(event) => event.preventDefault()}
      >
        {ready && (
          <>
            <button
              type="button"
              tabIndex={-1}
              className="nowen-table-corner"
              style={{ left: layout.view.start - RAIL_SIZE, top: top - RAIL_SIZE, width: RAIL_SIZE, height: RAIL_SIZE }}
              aria-label={t("tiptap.tableSelectAll")}
              title={t("tiptap.tableSelectAll")}
              onClick={() => actions.selectTable(layout.pos)}
            />
            {renderTrack("column")}
            {renderTrack("row")}
            <button
              type="button"
              className="nowen-table-settings"
              style={{ left: layout.view.end + 4, top: top - RAIL_SIZE - 3 }}
              aria-label={t("tiptap.tableSettings")}
              title={t("tiptap.tableSettings")}
              onClick={() => {
                editor.view.focus();
                if (findSelectedTable(editor.state)?.pos !== layout.pos) {
                  const { tr } = editor.state;
                  editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(layout.pos + 3))));
                }
                onOpenSettings();
              }}
            >
              <Settings2 size={14} />
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-axis="row"
              className={cn("nowen-table-append", near.bottom && "is-near")}
              style={{ left: layout.view.start, top: layout.outerBottom + 6, width: layout.view.end - layout.view.start }}
              aria-label={t("tiptap.tableAppendRow")}
              title={t("tiptap.tableAppendRow")}
              onClick={() => actions.insertAt(layout.pos, "row", layout.rows.length - 1)}
            >
              <Plus size={12} />
            </button>
            {rightEdgeVisible && (
              <button
                type="button"
                tabIndex={-1}
                data-axis="column"
                className={cn("nowen-table-append", near.right && "is-near")}
                style={{ left: layout.view.end + 6, top, height: bottom - top }}
                aria-label={t("tiptap.tableAppendColumn")}
                title={t("tiptap.tableAppendColumn")}
                onClick={() => actions.insertAt(layout.pos, "column", layout.columns.length - 1)}
              >
                <Plus size={12} />
              </button>
            )}
            {guide && (
              <div
                className="nowen-table-guide"
                style={guide.axis === "column"
                  ? { left: guide.at - 1, top, width: 2, height: bottom - top }
                  : { left: layout.view.start, top: guide.at - 1, width: layout.view.end - layout.view.start, height: 2 }}
              />
            )}
          </>
        )}
      </div>
      {menu && (
        <TableMenuPopup
          anchor={menu}
          trigger={menu.trigger}
          label={t(menu.axis === "column" ? "tiptap.sheetCol" : "tiptap.sheetRow")}
          onClose={closeMenu}
        >
          <InsertItems {...section} axis={menu.axis} />
          <MenuDivider />
          <HeaderItem {...section} axis={menu.axis} />
          {menu.axis === "column" ? (
            <>
              <CellAlignSection {...section} label={t("tiptap.tableColumnAlign")} />
              <ColumnWidthSection {...section} />
              <DistributeItem {...section} />
            </>
          ) : (
            <BackgroundSection {...section} />
          )}
          <MenuDivider />
          <ClearItem {...section} />
          <DeleteItem {...section} target={menu.axis} />
        </TableMenuPopup>
      )}
    </>
  );
}
