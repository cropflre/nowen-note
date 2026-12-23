import { Slice, type Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, handlePaste as fillCells } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

/** 只有一个单元格或一段文字：要插入的是里面的文字，不是外层的表格。 */
function holdsSingleText(content: Fragment): boolean {
  let node = content.childCount === 1 ? content.firstChild : null;
  while (node && !node.isTextblock && !String(node.type.spec.tableRole).endsWith("cell")) {
    node = node.childCount === 1 ? node.firstChild : null;
  }
  return node !== null;
}

/**
 * parseSlice 会把切片两端一直打开到单元格里，直接插入时光标后的文字会并进最后一格。
 * 这里让首尾的表格、折叠块整块插入，其余内容照旧与光标所在的文字相接。
 */
export function closeTables(slice: Slice): Slice {
  return holdsSingleText(slice.content) ? slice : Slice.maxOpen(slice.content, false);
}

/** 光标在表格里、粘贴的也是整张表格时，从当前格起按格填入；其他情况返回 false。 */
export function pasteIntoCells(view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  const { content, openStart } = slice;
  if (openStart !== 0 || content.childCount !== 1 || content.firstChild!.type.spec.tableRole !== "table") return false;

  const { doc, selection, tr } = view.state;
  if (selection instanceof CellSelection) {
    // 选中的格子比粘贴的少时，插件会截掉放不下的部分；改成把光标放到左上角再填。
    const topLeft = Math.min(...selection.ranges.map(({ $from }) => $from.pos));
    view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(topLeft))));
  }
  try {
    return fillCells(view, event, slice);
  } catch {
    return false; // 右下角是跨行合并的格子时插件会报错，此时文档还没改动
  }
}
