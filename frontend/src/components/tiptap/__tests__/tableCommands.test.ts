import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { describe, expect, it } from "vitest";
import "@/lib/imageNodeTransformBootstrap";
import { tiptapExtensions } from "@/lib/importService";
import {
  clearSelectedCells,
  commonCellAttribute,
  deleteSelectedAxis,
  evenColumnWidths,
  findPhoneNumber,
  findSelectedTable,
  insertAxisAt,
  isAxisSelected,
  isHeaderEnabled,
  resizeTableTo,
  resolveMergeAction,
  selectAxis,
  selectWholeTable,
  selectedCellPositions,
  selectedCellsText,
  setColumnWidths,
  setSelectedCellAlign,
  setSelectedCellAttribute,
} from "../tableCommands";

const schema = getSchema(tiptapExtensions);
type Attrs = Record<string, unknown>;
const cell = (text: string, attrs: Attrs = {}, type = "tableCell") => ({
  type, attrs, content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
});
const rows = (...items: object[][]) => items.map((content) => ({ type: "tableRow", content }));

/** 光标默认放在第一个单元格，专门用来暴露“以光标为准”的错误。 */
function stateOf(content: object[]): EditorState {
  const doc = schema.nodeFromJSON({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "前文" }] },
    { type: "table", content },
    { type: "paragraph", content: [{ type: "text", text: "后文" }] },
  ] });
  const state = EditorState.create({ doc });
  return state.apply(state.tr.setSelection(TextSelection.near(doc.resolve(doc.child(0).nodeSize + 3))));
}
const simple = (height: number, width: number) => stateOf(rows(
  ...Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => cell(`${r + 1}${c + 1}`))),
));
const context = (state: EditorState) => findSelectedTable(state)!;
const run = (state: EditorState, tr: Transaction | null) => { expect(tr).not.toBeNull(); return state.apply(tr!); };
function texts(state: EditorState): string[][] {
  const result: string[][] = [];
  state.doc.child(1).forEach((row) => { const line: string[] = []; row.forEach((item) => { line.push(item.textContent); }); result.push(line); });
  state.doc.check();
  expect(TableMap.get(state.doc.child(1)).problems).toBeNull();
  return result;
}

describe("行列插入与整表尺寸", () => {
  it("在指定边界插入，末尾边界即追加，不受光标影响", () => {
    const state = simple(2, 2);
    const { pos } = context(state);
    expect(texts(run(state, insertAxisAt(state.tr, pos, "row", 1)))).toEqual([["11", "12"], ["", ""], ["21", "22"]]);
    expect(texts(run(state, insertAxisAt(state.tr, pos, "column", 1)))).toEqual([["11", "", "12"], ["21", "", "22"]]);
    expect(texts(run(state, insertAxisAt(state.tr, pos, "row", 2)))).toEqual([["11", "12"], ["21", "22"], ["", ""]]);
    expect(texts(run(state, insertAxisAt(state.tr, pos, "column", 2)))).toEqual([["11", "12", ""], ["21", "22", ""]]);
  });

  it("光标在首格时，缩小仍只删除末尾行列，放大只在末尾追加", () => {
    const state = simple(4, 4);
    const { pos } = context(state);
    expect(texts(run(state, resizeTableTo(state.tr, pos, 2, 2)))).toEqual([["11", "12"], ["21", "22"]]);
    const grown = texts(run(state, resizeTableTo(state.tr, pos, 6, 7)));
    expect(grown).toHaveLength(6);
    expect(grown[0]).toEqual(["11", "12", "13", "14", "", "", ""]);
    expect(grown[5]).toEqual(["", "", "", "", "", "", ""]);
  });

  it("首行有跨列单元格时按网格列数计算目标尺寸", () => {
    const state = stateOf(rows([cell("合并", { colspan: 3 })], [cell("a"), cell("b"), cell("c")]));
    const next = run(state, resizeTableTo(state.tr, context(state).pos, 2, 4));
    expect(TableMap.get(next.doc.child(1)).width).toBe(4);
    const smaller = run(state, resizeTableTo(state.tr, context(state).pos, 2, 2));
    expect(texts(smaller)).toEqual([["合并"], ["a", "b"]]);
  });

  it("尺寸不变时不产生文档改动", () => {
    const state = simple(2, 3);
    expect(resizeTableTo(state.tr, context(state).pos, 2, 3).docChanged).toBe(false);
  });
});

describe("手柄选区", () => {
  it("选中行、列、整表，并能识别激活状态", () => {
    let state = simple(3, 3);
    state = run(state, selectAxis(state, context(state), "column", 1));
    expect(state.selection).toBeInstanceOf(CellSelection);
    expect(selectedCellsText(state)).toBe("12\n22\n32");
    expect(isAxisSelected(state, context(state), "column", 1)).toBe(true);
    expect(isAxisSelected(state, context(state), "column", 0)).toBe(false);
    expect(isAxisSelected(state, context(state), "row", 1)).toBe(false);
    state = run(state, selectAxis(state, context(state), "row", 2));
    expect(selectedCellsText(state)).toBe("31\t32\t33");
    state = run(state, selectWholeTable(state, context(state)));
    expect(selectedCellPositions(state)).toHaveLength(9);
    expect(selectAxis(state, context(state), "row", 9)).toBeNull();
  });

  it("删除选中的多行；选中全部行时删除整张表", () => {
    let state = simple(3, 2);
    const { map, start } = context(state);
    state = run(state, state.tr.setSelection(CellSelection.create(state.doc, start + map.map[0], start + map.map[3])));
    expect(texts(run(state, deleteSelectedAxis(state, "row")))).toEqual([["31", "32"]]);
    state = run(state, selectWholeTable(state, context(state)));
    expect(run(state, deleteSelectedAxis(state, "row")).doc.childCount).toBe(2);
  });
});

describe("单元格属性", () => {
  it("首格已是目标背景色时，其余单元格仍会写入", () => {
    let state = stateOf(rows([cell("a", { backgroundColor: "red" }), cell("b")]));
    state = run(state, selectWholeTable(state, context(state)));
    expect(commonCellAttribute(state, "backgroundColor")).toBeUndefined();
    state = run(state, setSelectedCellAttribute(state, "backgroundColor", "red"));
    expect(commonCellAttribute(state, "backgroundColor")).toBe("red");
    expect(setSelectedCellAttribute(state, "backgroundColor", "red")).toBeNull();
  });

  it("单元格对齐会清掉段落自己的对齐", () => {
    let state = stateOf(rows([{ type: "tableCell", content: [{ type: "paragraph", attrs: { textAlign: "right" }, content: [{ type: "text", text: "a" }] }] }]));
    state = run(state, setSelectedCellAlign(state, "center"));
    const target = state.doc.child(1).child(0).child(0);
    expect(target.attrs.align).toBe("center");
    expect(target.child(0).attrs.textAlign ?? null).toBeNull();
  });

  it("清空内容后保持选区与单元格样式", () => {
    let state = stateOf(rows([cell("a", { backgroundColor: "blue" }), cell("b")], [cell("c"), cell("d")]));
    state = run(state, selectAxis(state, context(state), "row", 0));
    state = run(state, clearSelectedCells(state));
    expect(texts(state)).toEqual([["", ""], ["c", "d"]]);
    expect(isAxisSelected(state, context(state), "row", 0)).toBe(true);
    expect(state.doc.child(1).child(0).child(0).attrs.backgroundColor).toBe("blue");
    expect(clearSelectedCells(state)).toBeNull();
  });
});

describe("列宽", () => {
  it("均分宽度总和不变，且不低于最小列宽", () => {
    expect(evenColumnWidths(400, 3)).toEqual([134, 133, 133]);
    expect(evenColumnWidths(100, 3)).toEqual([60, 60, 60]);
    expect(evenColumnWidths(100, 0)).toEqual([]);
  });

  it("跨列单元格只改命中的列；null 恢复自动", () => {
    let state = stateOf(rows([cell("m", { colspan: 2, colwidth: [100, 100] })], [cell("a", { colwidth: [100] }), cell("b", { colwidth: [100] })]));
    state = run(state, setColumnWidths(state, context(state), new Map([[1, 160]])));
    const widths = () => { const result: unknown[] = []; state.doc.child(1).descendants((node) => { if (node.attrs.colwidth !== undefined) result.push(node.attrs.colwidth); }); return result; };
    expect(widths()).toEqual([[100, 160], [100], [160]]);
    state = run(state, setColumnWidths(state, context(state), new Map([[0, null], [1, null]])));
    expect(widths()).toEqual([null, null, null]);
  });
});

describe("可用性判断", () => {
  it("合并 / 拆分只给出当前可用的一个", () => {
    expect(resolveMergeAction({ merge: true, split: false })).toBe("merge");
    expect(resolveMergeAction({ merge: false, split: true })).toBe("split");
    expect(resolveMergeAction({ merge: false, split: false })).toBeNull();
  });

  it("表头行 / 表头列状态", () => {
    const state = stateOf(rows([cell("a", {}, "tableHeader"), cell("b", {}, "tableHeader")], [cell("c"), cell("d")]));
    expect(isHeaderEnabled(context(state), "row")).toBe(true);
    expect(isHeaderEnabled(context(state), "column")).toBe(false);
  });

  it("识别手机号", () => {
    expect(findPhoneNumber("联系 +86 13800138000")).toBe("13800138000");
    expect(findPhoneNumber("12345")).toBeNull();
  });
});
