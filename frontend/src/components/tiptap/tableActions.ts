import type { Editor } from "@tiptap/react";
import type { Transaction } from "@tiptap/pm/state";
import type { TFunction } from "i18next";
import { useEffect, useReducer } from "react";
import type { TableLayoutAlign, TableWidthMode } from "../extensions/RichTextLayoutExtensions";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import {
  COLUMN_WIDTH_PRESETS,
  MIN_COLUMN_WIDTH,
  clearSelectedCells,
  deleteSelectedAxis,
  evenColumnWidths,
  findSelectedTable,
  insertAxisAt,
  resizeTableTo,
  selectAxis,
  selectWholeTable,
  selectedCellsText,
  selectedGridRect,
  setColumnWidths,
  setSelectedCellAlign,
  setSelectedCellAttribute,
  tableContextAt,
  type CellAlign,
  type ColumnWidthPreset,
  type TableAxis,
} from "./tableCommands";

/** 桌面悬浮栏、行列菜单、右键菜单和移动端底栏共用的动作；均作用于当前选区。 */
export function createTableActions(editor: Editor, t: TFunction) {
  const apply = (tr: Transaction | null) => {
    if (!editor.isEditable) return;
    // 直接聚焦视图而不是 commands.focus()：后者延后一帧，选区更新时会被误判为失焦。
    editor.view.focus();
    if (tr) editor.view.dispatch(tr);
  };

  const tableElement = (pos: number) => {
    const dom = editor.view.nodeDOM(pos);
    return dom instanceof HTMLElement ? dom.querySelector("table") ?? dom : null;
  };

  const applyColumnWidths = (resolve: (context: NonNullable<ReturnType<typeof findSelectedTable>>) => Map<number, number | null>) => {
    const context = findSelectedTable(editor.state);
    if (!context) return;
    try {
      apply(setColumnWidths(editor.state, context, resolve(context)));
    } catch (error) {
      console.warn("Failed to set table column width:", error);
      toast.error(t("tiptap.tableColumnWidthFailed"));
    }
  };

  return {
    /** 在选区的前 / 后插入一行或一列 */
    insert(axis: TableAxis, side: "before" | "after") {
      const context = findSelectedTable(editor.state);
      const rect = selectedGridRect(editor.state, context);
      if (!context || !rect) return;
      const index = axis === "row"
        ? (side === "before" ? rect.top : rect.bottom)
        : (side === "before" ? rect.left : rect.right);
      apply(insertAxisAt(editor.state.tr, context.pos, axis, index));
    },
    insertAt(tablePos: number, axis: TableAxis, index: number) {
      apply(insertAxisAt(editor.state.tr, tablePos, axis, index));
    },
    select(tablePos: number, axis: TableAxis, index: number) {
      const context = tableContextAt(editor.state.doc, tablePos);
      if (context) apply(selectAxis(editor.state, context, axis, index));
    },
    selectTable(tablePos: number) {
      const context = tableContextAt(editor.state.doc, tablePos);
      if (context) apply(selectWholeTable(editor.state, context));
    },
    setBackground: (value: string | null) => apply(setSelectedCellAttribute(editor.state, "backgroundColor", value)),
    setCellAlign: (align: CellAlign) => apply(setSelectedCellAlign(editor.state, align)),
    merge: () => editor.chain().focus().mergeCells().run(),
    split: () => editor.chain().focus().splitCell().run(),
    toggleHeader(axis: TableAxis) {
      const chain = editor.chain().focus();
      (axis === "row" ? chain.toggleHeaderRow() : chain.toggleHeaderColumn()).run();
    },
    setLayoutAlign: (align: TableLayoutAlign) => editor.chain().focus().setTableLayoutAlign(align).run(),
    setWidthMode: (mode: TableWidthMode) => editor.chain().focus().setTableWidthMode(mode).run(),
    setCurrentTableColumnWidth(preset: ColumnWidthPreset) {
      const rect = selectedGridRect(editor.state);
      if (!rect) return;
      applyColumnWidths(() => new Map(
        Array.from({ length: rect.right - rect.left }, (_, index) => [rect.left + index, COLUMN_WIDTH_PRESETS[preset]]),
      ));
    },
    distributeColumns() {
      applyColumnWidths(({ pos, map }) => {
        const total = tableElement(pos)?.offsetWidth || map.width * MIN_COLUMN_WIDTH * 2;
        return new Map(evenColumnWidths(total, map.width).map((width, index) => [index, width]));
      });
    },
    clearCells: () => apply(clearSelectedCells(editor.state)),
    deleteAxis: (axis: TableAxis) => apply(deleteSelectedAxis(editor.state, axis)),
    deleteTable: () => editor.chain().focus().deleteTable().run(),
    resizeTo(rows: number, columns: number) {
      const context = findSelectedTable(editor.state);
      if (context) apply(resizeTableTo(editor.state.tr, context.pos, rows, columns));
    },
    async copyText(text = selectedCellsText(editor.state)) {
      if (await copyText(text)) toast.success(t("tiptap.cellCopied"));
      else toast.error(t("tiptap.tableCopyFailed"));
    },
  };
}

export type TableActions = ReturnType<typeof createTableActions>;

/** 组件可见时随每个事务重渲染，让激活态与可用动作保持最新。 */
export function useEditorTransactionTick(editor: Editor, enabled: boolean) {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!enabled) return;
    editor.on("transaction", tick);
    return () => { editor.off("transaction", tick); };
  }, [editor, enabled]);
}
