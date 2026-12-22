import { TableView } from "@tiptap/extension-table";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { normalizeTableLayoutAlign, normalizeTableWidthMode } from "./RichTextLayoutExtensions";

/**
 * 编辑态表格视图。列宽拖拽插件创建 TableView 时不传 HTMLAttributes，update() 也只刷新列宽，
 * 所以整表对齐 / 宽度模式改了文档却不改画面。这里在创建和每次更新后把两者写到 <table> 上。
 */
export class TableLayoutView extends TableView {
  constructor(node: ProseMirrorNode, cellMinWidth: number, view?: EditorView, HTMLAttributes: Record<string, unknown> = {}) {
    super(node, cellMinWidth, view as EditorView, HTMLAttributes);
    this.applyLayout(node);
  }

  update(node: ProseMirrorNode): boolean {
    if (!super.update(node)) return false;
    this.applyLayout(node);
    return true;
  }

  private applyLayout(node: ProseMirrorNode) {
    const align = normalizeTableLayoutAlign(node.attrs.tableLayoutAlign);
    const width = normalizeTableWidthMode(node.attrs.tableWidthMode);
    this.table.setAttribute("data-nowen-table-align", align);
    this.table.setAttribute("data-nowen-table-width", width);
    this.table.style.marginLeft = align === "left" ? "" : "auto";
    this.table.style.marginRight = align === "center" ? "auto" : "";
    // 自动模式的宽度由 super 按列宽计算，这里只覆盖 100%。
    if (width === "full") this.table.style.width = "100%";
  }
}
