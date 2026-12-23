/**
 * 表格结构命令。所有函数只依赖 EditorState / 文档，不读 DOM，便于单测。
 * 行列一律按 TableMap 的网格索引定位，合并单元格不会让索引错位。
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Transform } from "@tiptap/pm/transform";
import { CellSelection, TableMap, addColumn, addRow, cellAround, removeColumn, removeRow } from "@tiptap/pm/tables";

export const MIN_COLUMN_WIDTH = 60;
export const COLUMN_WIDTH_PRESETS = { auto: null, narrow: 96, medium: 160, wide: 240 } as const;
export type ColumnWidthPreset = keyof typeof COLUMN_WIDTH_PRESETS;
export type CellAlign = "left" | "center" | "right";

export interface TableContext {
  /** 表格节点在文档中的位置 */
  pos: number;
  /** 表格内容起点；TableMap 的偏移都以它为基准 */
  start: number;
  table: ProseMirrorNode;
  map: TableMap;
}

export interface GridRect { left: number; top: number; right: number; bottom: number }

export function tableContextAt(doc: ProseMirrorNode, pos: number): TableContext | null {
  const table = doc.nodeAt(pos);
  if (!table || table.type.spec.tableRole !== "table") return null;
  return { pos, start: pos + 1, table, map: TableMap.get(table) };
}

/** 从任意文档位置向上找最近的表格。 */
export function findTableAround(doc: ProseMirrorNode, pos: number): TableContext | null {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.spec.tableRole === "table") return tableContextAt(doc, $pos.before(depth));
  }
  return null;
}

export function findSelectedTable(state: EditorState): TableContext | null {
  const { selection } = state;
  return findTableAround(state.doc, selection instanceof CellSelection ? selection.$anchorCell.pos : selection.from);
}

/** 当前选区覆盖的网格范围；空选区或文本选区时是光标所在单元格。 */
export function selectedGridRect(state: EditorState, context = findSelectedTable(state)): GridRect | null {
  if (!context) return null;
  const { selection } = state;
  if (selection instanceof CellSelection) {
    return context.map.rectBetween(selection.$anchorCell.pos - context.start, selection.$headCell.pos - context.start);
  }
  const $cell = cellAround(selection.$from);
  return $cell ? context.map.findCell($cell.pos - context.start) : null;
}

/** 选区内每个单元格的文档位置（合并单元格只出现一次）。 */
export function selectedCellPositions(state: EditorState): number[] {
  const context = findSelectedTable(state);
  const rect = selectedGridRect(state, context);
  return context && rect ? context.map.cellsInRect(rect).map((offset) => context.start + offset) : [];
}

/** 复制用文本：同行单元格以制表符分隔，行以换行分隔。 */
export function selectedCellsText(state: EditorState): string {
  const context = findSelectedTable(state);
  const rect = selectedGridRect(state, context);
  if (!context || !rect) return "";
  const rows = new Map<number, string[]>();
  for (const offset of context.map.cellsInRect(rect)) {
    const { top } = context.map.findCell(offset);
    const cell = context.table.nodeAt(offset);
    const text = cell ? cell.textBetween(0, cell.content.size, "\n").trim() : "";
    rows.set(top, [...(rows.get(top) ?? []), text]);
  }
  return [...rows.values()].map((cells) => cells.join("\t")).join("\n");
}

export type TableAxis = "row" | "column";

export function selectAxis(state: EditorState, context: TableContext, axis: TableAxis, index: number): Transaction | null {
  const { map, start } = context;
  if (index < 0 || index >= (axis === "row" ? map.height : map.width)) return null;
  const first = axis === "row" ? map.map[index * map.width] : map.map[index];
  const last = axis === "row" ? map.map[index * map.width + map.width - 1] : map.map[(map.height - 1) * map.width + index];
  return state.tr.setSelection(CellSelection.create(state.doc, start + first, start + last));
}

export function selectWholeTable(state: EditorState, context: TableContext): Transaction {
  const { map, start } = context;
  return state.tr.setSelection(CellSelection.create(state.doc, start + map.map[0], start + map.map[map.map.length - 1]));
}

/** 该行 / 列是否被整行 / 整列选中。 */
export function isAxisSelected(state: EditorState, context: TableContext, axis: TableAxis, index: number): boolean {
  const { selection } = state;
  if (!(selection instanceof CellSelection) || findSelectedTable(state)?.pos !== context.pos) return false;
  const rect = selectedGridRect(state, context);
  if (!rect) return false;
  return axis === "row"
    ? rect.left === 0 && rect.right === context.map.width && index >= rect.top && index < rect.bottom
    : rect.top === 0 && rect.bottom === context.map.height && index >= rect.left && index < rect.right;
}

/**
 * 对当前文档里的表格做一次行列增删。
 * prosemirror-tables 的 addColumn 用整个 tr.mapping 换算坐标，同一事务里连续调用会重复映射，
 * 所以每一步都在独立的 Transform 上计算，再把步骤并入事务。
 */
function editAxis(tr: Transaction, tablePos: number, axis: TableAxis, action: "insert" | "remove", index: number): boolean {
  const context = tableContextAt(tr.doc, tablePos);
  if (!context) return false;
  const rect = { map: context.map, tableStart: context.start, table: context.table, left: 0, top: 0, right: 0, bottom: 0 };
  const step = new Transform(tr.doc) as Transaction;
  if (action === "insert") (axis === "row" ? addRow : addColumn)(step, rect, index);
  else (axis === "row" ? removeRow : removeColumn)(step, rect, index);
  step.steps.forEach((item) => tr.step(item));
  return true;
}

function axisSize(doc: ProseMirrorNode, tablePos: number, axis: TableAxis): number {
  const map = tableContextAt(doc, tablePos)?.map;
  return map ? (axis === "row" ? map.height : map.width) : 0;
}

/** 在网格边界 index 处插入一行 / 一列；index 等于行数 / 列数时追加到末尾。 */
export function insertAxisAt(tr: Transaction, tablePos: number, axis: TableAxis, index: number): Transaction {
  editAxis(tr, tablePos, axis, "insert", Math.max(0, Math.min(index, axisSize(tr.doc, tablePos, axis))));
  return tr;
}

/** 调整到目标行列数，只在表格末尾增删，不受光标位置影响。 */
export function resizeTableTo(tr: Transaction, tablePos: number, rows: number, columns: number): Transaction {
  const targets: [TableAxis, number][] = [["row", Math.max(1, rows)], ["column", Math.max(1, columns)]];
  for (const [axis, target] of targets) {
    for (let size = axisSize(tr.doc, tablePos, axis); size > 0 && size < target; size += 1) {
      editAxis(tr, tablePos, axis, "insert", size);
    }
    for (let size = axisSize(tr.doc, tablePos, axis); size > target; size -= 1) {
      editAxis(tr, tablePos, axis, "remove", size - 1);
    }
  }
  return tr;
}

/** 删除选区覆盖的行 / 列；覆盖全部时删除整张表（表格不能为空）。 */
export function deleteSelectedAxis(state: EditorState, axis: TableAxis): Transaction | null {
  const context = findSelectedTable(state);
  const rect = selectedGridRect(state, context);
  if (!context || !rect) return null;
  const [from, to] = axis === "row" ? [rect.top, rect.bottom] : [rect.left, rect.right];
  const { tr } = state;
  if (to - from >= axisSize(state.doc, context.pos, axis)) return tr.delete(context.pos, context.pos + context.table.nodeSize);
  for (let index = to - 1; index >= from; index -= 1) editAxis(tr, context.pos, axis, "remove", index);
  return tr;
}

/** 给选中单元格写属性。prosemirror 自带的 setCellAttr 在首格已是目标值时会整体跳过，这里逐格判断。 */
export function setSelectedCellAttribute(state: EditorState, name: string, value: unknown): Transaction | null {
  const { tr } = state;
  for (const pos of selectedCellPositions(state)) {
    const cell = tr.doc.nodeAt(pos);
    if (cell && cell.attrs[name] !== value) tr.setNodeMarkup(pos, null, { ...cell.attrs, [name]: value });
  }
  return tr.docChanged ? tr : null;
}

/** 单元格对齐。段落自己的对齐优先级更高，一并清掉，否则按钮点了没有效果。 */
export function setSelectedCellAlign(state: EditorState, align: CellAlign): Transaction | null {
  const tr = setSelectedCellAttribute(state, "align", align) ?? state.tr;
  for (const pos of selectedCellPositions(state)) {
    tr.doc.nodeAt(pos)?.forEach((block, offset) => {
      if (block.attrs.textAlign != null) tr.setNodeMarkup(pos + 1 + offset, null, { ...block.attrs, textAlign: null });
    });
  }
  return tr.docChanged ? tr : null;
}

/** 选中单元格某属性的共同值；不一致时返回 undefined。 */
export function commonCellAttribute(state: EditorState, name: string): unknown {
  const values = new Set(selectedCellPositions(state).map((pos) => state.doc.nodeAt(pos)?.attrs[name] ?? null));
  return values.size === 1 ? [...values][0] : undefined;
}

export function clearSelectedCells(state: EditorState): Transaction | null {
  const { tr } = state;
  const empty = state.schema.nodes.paragraph.create();
  for (const pos of selectedCellPositions(state).reverse()) {
    const cell = tr.doc.nodeAt(pos);
    if (!cell || (cell.childCount === 1 && cell.firstChild?.type === empty.type && cell.firstChild.content.size === 0)) continue;
    tr.replaceWith(pos + 1, pos + 1 + cell.content.size, empty);
  }
  if (!tr.docChanged) return null;
  // 替换内容后单元格位置改变，按网格范围重建选区，保持“清空后仍选中”。
  const context = findSelectedTable(state);
  const rect = selectedGridRect(state, context);
  const next = context && tableContextAt(tr.doc, context.pos);
  if (state.selection instanceof CellSelection && rect && next) {
    const { map, start } = next;
    tr.setSelection(CellSelection.create(
      tr.doc,
      start + map.map[rect.top * map.width + rect.left],
      start + map.map[(rect.bottom - 1) * map.width + rect.right - 1],
    ));
  }
  return tr;
}

/** 按列设置宽度。widths 的键是列索引，null 表示恢复自动。跨列单元格只改被命中的那几列。 */
export function setColumnWidths(state: EditorState, context: TableContext, widths: ReadonlyMap<number, number | null>): Transaction | null {
  const { tr } = state;
  const { map, table, start } = context;
  for (const offset of new Set(map.map)) {
    const cell = table.nodeAt(offset);
    if (!cell) continue;
    const { left, right } = map.findCell(offset);
    const current: number[] = Array.from({ length: right - left }, (_, index) => cell.attrs.colwidth?.[index] || 0);
    const next = current.map((width, index) => (widths.has(left + index) ? widths.get(left + index) ?? 0 : width));
    if (next.every((width, index) => width === current[index])) continue;
    tr.setNodeMarkup(start + offset, null, { ...cell.attrs, colwidth: next.some(Boolean) ? next : null });
  }
  return tr.docChanged ? tr : null;
}

export function evenColumnWidths(totalWidth: number, columns: number): number[] {
  if (columns <= 0) return [];
  const total = Math.max(Math.round(totalWidth), columns * MIN_COLUMN_WIDTH);
  const base = Math.floor(total / columns);
  const extra = total - base * columns;
  return Array.from({ length: columns }, (_, index) => base + (index < extra ? 1 : 0));
}

/** 是否开启表头行 / 表头列；判定口径与 prosemirror-tables 的 toggleHeader 一致。 */
export function isHeaderEnabled(context: TableContext | null, axis: TableAxis): boolean {
  if (!context) return false;
  const { map, table } = context;
  const rect = axis === "row"
    ? { left: 0, top: 0, right: map.width, bottom: 1 }
    : { left: 0, top: 0, right: 1, bottom: map.height };
  return map.cellsInRect(rect).every((offset) => table.nodeAt(offset)?.type.spec.tableRole === "header_cell");
}

export type MergeAction = "merge" | "split" | null;

/** 合并与拆分不会同时可用；都不可用时不占位。 */
export function resolveMergeAction(can: { merge: boolean; split: boolean }): MergeAction {
  if (can.merge) return "merge";
  return can.split ? "split" : null;
}

export function findPhoneNumber(text: string): string | null {
  const match = text.match(/(?:\+86[\s-]?)?1[3-9]\d{9}/);
  return match ? match[0].replace(/[\s-]/g, "").replace(/^\+86/, "") : null;
}
