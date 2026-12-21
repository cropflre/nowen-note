import { Editor } from "@tiptap/react";
import { TableResizeDialog } from "../TableGridPicker";
import { TableMap } from "@tiptap/pm/tables";
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  Trash2,
  Rows3,
  Columns3,
  Merge,
  Split,
  Heading,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import type { TFunction } from "i18next";
import { ToolbarButton } from "./ToolbarButton";
import type { Setter, TableBubble, TableSheet, TableSizeDialog } from "./bubbleTypes";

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
  const setCurrentTableColumnWidth = (width: number | null) => {
    const { state } = editor;
    const { $from } = state.selection;
    let tableDepth = -1;
    let cellDepth = -1;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
      const type = $from.node(depth).type.name;
      if (cellDepth < 0 && (type === "tableCell" || type === "tableHeader")) cellDepth = depth;
      if (type === "table") {
        tableDepth = depth;
        break;
      }
    }
    if (tableDepth < 0 || cellDepth < 0) return;

    try {
      const tableNode = $from.node(tableDepth);
      const tableStart = $from.start(tableDepth);
      const currentCellPos = $from.before(cellDepth) - tableStart;
      const map = TableMap.get(tableNode);
      const rect = map.findCell(currentCellPos);
      const anchorCell = tableStart + map.positionAt(0, rect.left, tableNode);
      const headCell = tableStart + map.positionAt(map.height - 1, rect.left, tableNode);
      const originalFrom = state.selection.from;

      editor
        .chain()
        .focus()
        .setCellSelection({ anchorCell, headCell })
        .setCellAttribute("colwidth", width == null ? null : [width])
        .setTextSelection(originalFrom)
        .run();
    } catch (error) {
      console.warn("Failed to set table column width:", error);
      toast.error(t("tiptap.tableColumnWidthFailed", { defaultValue: "列宽调整失败" }));
    }
  };

  return (
    <>
      {/* 选区气泡菜单：表格操作（行/列/合并/拆分/表头/删除）
          光标停在表格内（空选区）时浮出，按钮直接调 Tiptap 内置命令。
          合并/拆分依赖 CellSelection——用户必须先按住鼠标拖选多个单元格再点合并。 */}
      {editor && editable && tableBubble.open && (() => {
        const phoneMatch = tableBubble.cellText.match(/(?:\+86[\s-]?)?1[3-9]\d{9}/);
        const phone = phoneMatch ? phoneMatch[0].replace(/[\s-]/g, "").replace(/^\+86/, "") : null;

        // ── 移动端：底部 Sheet 工具栏 ──
        if (isMobile) {
          return (
            <>
              {/* 一级操作条：固定底部 */}
              <div
                className="fixed bottom-0 left-0 right-0 z-50 bg-app-elevated border-t border-app-border px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
                onMouseDown={(e) => e.preventDefault()}
              >
                {/* 内容操作行 */}
                <div className="flex items-center gap-1.5 mb-2">
                  {phone ? (
                    <>
                      <button onClick={() => { navigator.clipboard.writeText(phone); toast.success(t("tiptap.cellCopied", { defaultValue: "已复制" })); }}
                        className="flex-1 h-10 rounded-lg bg-accent-primary/10 text-accent-primary text-xs font-medium active:bg-accent-primary/20 transition-colors">
                        📋 {t("tiptap.cellCopyPhone", { defaultValue: "复制号码" })}
                      </button>
                      <button onClick={() => window.open(`tel:${phone}`, "_self")}
                        className="flex-1 h-10 rounded-lg bg-green-500/10 text-green-600 dark:text-green-400 text-xs font-medium active:bg-green-500/20 transition-colors">
                        📞 {t("tiptap.cellCallPhone", { defaultValue: "拨打" })}
                      </button>
                      <button onClick={() => window.open(`sms:${phone}`, "_self")}
                        className="flex-1 h-10 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 text-xs font-medium active:bg-blue-500/20 transition-colors">
                        💬 {t("tiptap.cellSmsPhone", { defaultValue: "短信" })}
                      </button>
                    </>
                  ) : (
                    <button onClick={() => {
                      const text = tableBubble.cellText || "";
                      navigator.clipboard.writeText(text);
                      toast.success(t("tiptap.cellCopied", { defaultValue: "已复制" }));
                    }}
                      className="flex-1 h-10 rounded-lg bg-accent-primary/10 text-accent-primary text-xs font-medium active:bg-accent-primary/20 transition-colors">
                      📋 {t("tiptap.cellCopyText", { defaultValue: "复制文本" })}
                    </button>
                  )}
                </div>
                {/* 结构操作行：行 / 列 / 更多 */}
                <div className="flex items-center gap-1.5">
                  <button onClick={() => setTableSheet(tableSheet === "row" ? null : "row")}
                    className={cn("flex-1 h-10 rounded-lg text-xs font-medium transition-colors",
                      tableSheet === "row" ? "bg-accent-primary text-white" : "bg-app-hover text-tx-secondary active:bg-app-hover/80")}>
                    <Rows3 size={14} className="inline mr-1 -mt-0.5" />
                    {t("tiptap.sheetRow", { defaultValue: "行" })}
                  </button>
                  <button onClick={() => setTableSheet(tableSheet === "col" ? null : "col")}
                    className={cn("flex-1 h-10 rounded-lg text-xs font-medium transition-colors",
                      tableSheet === "col" ? "bg-accent-primary text-white" : "bg-app-hover text-tx-secondary active:bg-app-hover/80")}>
                    <Columns3 size={14} className="inline mr-1 -mt-0.5" />
                    {t("tiptap.sheetCol", { defaultValue: "列" })}
                  </button>
                  <button onClick={() => setTableSheet(tableSheet === "more" ? null : "more")}
                    className={cn("flex-1 h-10 rounded-lg text-xs font-medium transition-colors",
                      tableSheet === "more" ? "bg-accent-primary text-white" : "bg-app-hover text-tx-secondary active:bg-app-hover/80")}>
                    ⋯ {t("tiptap.sheetMore", { defaultValue: "更多" })}
                  </button>
                </div>
              </div>

              {/* 二级 Sheet */}
              {tableSheet && (
                <div className="fixed bottom-[max(5.5rem,calc(5.5rem+env(safe-area-inset-bottom)))] left-0 right-0 z-50 px-2"
                  onMouseDown={(e) => e.preventDefault()}>
                  <div className="bg-app-elevated border border-app-border rounded-xl shadow-xl p-1.5 max-w-md mx-auto">
                    {tableSheet === "row" && (<>
                      <button onClick={() => { editor.chain().focus().addRowBefore().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        ↑ {t("tiptap.addRowBefore", { defaultValue: "上方插入行" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().addRowAfter().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        ↓ {t("tiptap.addRowAfter", { defaultValue: "下方插入行" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().deleteRow().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-red-500 hover:bg-red-500/10 active:bg-red-500/20 transition-colors">
                        🗑 {t("tiptap.deleteRow", { defaultValue: "删除当前行" })}
                      </button>
                    </>)}
                    {tableSheet === "col" && (<>
                      <button onClick={() => { editor.chain().focus().addColumnBefore().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        ← {t("tiptap.addColumnBefore", { defaultValue: "左侧插入列" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().addColumnAfter().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        → {t("tiptap.addColumnAfter", { defaultValue: "右侧插入列" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().deleteColumn().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-red-500 hover:bg-red-500/10 active:bg-red-500/20 transition-colors">
                        🗑 {t("tiptap.deleteColumn", { defaultValue: "删除当前列" })}
                      </button>
                      <div className="h-px bg-app-border my-1" />
                      <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-tx-tertiary">
                        {t("tiptap.tableColumnWidth", { defaultValue: "当前列宽" })}
                      </div>
                      <div className="grid grid-cols-4 gap-1 px-1 pb-1">
                        {([
                          ["auto", t("tiptap.tableWidthAuto", { defaultValue: "自动" }), null],
                          ["narrow", t("tiptap.tableWidthNarrow", { defaultValue: "窄" }), 96],
                          ["medium", t("tiptap.tableWidthMedium", { defaultValue: "中" }), 160],
                          ["wide", t("tiptap.tableWidthWide", { defaultValue: "宽" }), 240],
                        ] as const).map(([key, label, width]) => (
                          <button
                            key={key}
                            onClick={() => { setCurrentTableColumnWidth(width); setTableSheet(null); }}
                            className="h-10 rounded-lg bg-app-hover px-2 text-xs text-tx-secondary active:bg-accent-primary/15 active:text-accent-primary"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </>)}
                    {tableSheet === "more" && (<>
                      <button onClick={() => { editor.chain().focus().mergeCells().run(); setTableSheet(null); }}
                        disabled={!editor.can().mergeCells()}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover disabled:opacity-40 transition-colors">
                        <Merge size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.mergeCells", { defaultValue: "合并单元格" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().splitCell().run(); setTableSheet(null); }}
                        disabled={!editor.can().splitCell()}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover disabled:opacity-40 transition-colors">
                        <Split size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.splitCell", { defaultValue: "拆分单元格" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().toggleHeaderRow().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover transition-colors">
                        <Heading size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.toggleHeaderRow", { defaultValue: "切换表头行" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().toggleHeaderColumn().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover transition-colors">
                        <Heading size={14} className="inline mr-2 -mt-0.5 rotate-90" />
                        {t("tiptap.toggleHeaderColumn", { defaultValue: "切换表头列" })}
                      </button>
                      <div className="h-px bg-app-border my-1" />
                      <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-tx-tertiary">
                        {t("tiptap.tableAlign", { defaultValue: "表格对齐" })}
                      </div>
                      <div className="grid grid-cols-3 gap-1 px-1 pb-1">
                        {([
                          ["left", t("tiptap.alignLeft", { defaultValue: "左对齐" })],
                          ["center", t("tiptap.alignCenter", { defaultValue: "居中" })],
                          ["right", t("tiptap.alignRight", { defaultValue: "右对齐" })],
                        ] as const).map(([align, label]) => (
                          <button
                            key={align}
                            onClick={() => { editor.chain().focus().setTableLayoutAlign(align).run(); setTableSheet(null); }}
                            className={cn(
                              "h-10 rounded-lg px-2 text-xs transition-colors",
                              editor.getAttributes("table").tableLayoutAlign === align
                                ? "bg-accent-primary/15 text-accent-primary"
                                : "bg-app-hover text-tx-secondary",
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-tx-tertiary">
                        {t("tiptap.tableWidth", { defaultValue: "表格宽度" })}
                      </div>
                      <div className="grid grid-cols-2 gap-1 px-1 pb-1">
                        <button
                          onClick={() => { editor.chain().focus().setTableWidthMode("auto").run(); setTableSheet(null); }}
                          className={cn(
                            "h-10 rounded-lg px-2 text-xs transition-colors",
                            editor.getAttributes("table").tableWidthMode !== "full"
                              ? "bg-accent-primary/15 text-accent-primary"
                              : "bg-app-hover text-tx-secondary",
                          )}
                        >
                          {t("tiptap.tableWidthAuto", { defaultValue: "自动" })}
                        </button>
                        <button
                          onClick={() => { editor.chain().focus().setTableWidthMode("full").run(); setTableSheet(null); }}
                          className={cn(
                            "h-10 rounded-lg px-2 text-xs transition-colors",
                            editor.getAttributes("table").tableWidthMode === "full"
                              ? "bg-accent-primary/15 text-accent-primary"
                              : "bg-app-hover text-tx-secondary",
                          )}
                        >
                          100%
                        </button>
                      </div>
                      <button onClick={() => {
                        const view = editor.view;
                        const { from } = view.state.selection;
                        let tableEl: HTMLTableElement | null = null;
                        try { tableEl = (view.domAtPos(from).node as Element)?.closest?.("table") as HTMLTableElement | null; } catch {}
                        const rows = tableEl?.querySelectorAll("tr").length ?? 3;
                        const cols = tableEl?.querySelector("tr")?.children.length ?? 3;
                        setResizeDialog({ open: true, rows, cols });
                        setTableSheet(null);
                        setTableBubble(b => ({ ...b, open: false }));
                      }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover transition-colors">
                        ⊞ {t("tiptap.resizeTable", { defaultValue: "调整尺寸" })}
                      </button>
                      <div className="h-px bg-app-border my-1" />
                      <button onClick={() => { editor.chain().focus().deleteTable().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-red-500 hover:bg-red-500/10 active:bg-red-500/20 transition-colors">
                        <Trash2 size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.deleteTable", { defaultValue: "删除表格" })}
                      </button>
                    </>)}
                  </div>
                </div>
              )}
            </>
          );
        }

        // ── 桌面端：浮动工具条（保持原样）──
        return (
        <div
          className="fixed z-50 flex items-center gap-px bg-app-elevated border border-app-border rounded-lg shadow-lg p-0.5"
          style={{ top: tableBubble.top, left: tableBubble.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {phone && (<>
            <ToolbarButton compact title={t("tiptap.cellCopyPhone", { defaultValue: "复制号码" })} onClick={() => { navigator.clipboard.writeText(phone); }}>
              <span className="text-[11px] px-0.5">📋</span>
            </ToolbarButton>
            <ToolbarButton compact title={t("tiptap.cellCallPhone", { defaultValue: "拨打电话" })} onClick={() => window.open(`tel:${phone}`, "_self")}>
              <span className="text-[11px] px-0.5">📞</span>
            </ToolbarButton>
            <ToolbarButton compact title={t("tiptap.cellSmsPhone", { defaultValue: "发短信" })} onClick={() => window.open(`sms:${phone}`, "_self")}>
              <span className="text-[11px] px-0.5">💬</span>
            </ToolbarButton>
            <div className="w-px h-3 bg-app-border mx-0.5" />
          </>)}
          <ToolbarButton compact title={t("tiptap.addRowBefore")} onClick={() => editor.chain().focus().addRowBefore().run()}>
            <Rows3 size={14} className="rotate-180" />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.addRowAfter")} onClick={() => editor.chain().focus().addRowAfter().run()}>
            <Rows3 size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.deleteRow")} onClick={() => editor.chain().focus().deleteRow().run()}>
            <span className="flex items-center"><Rows3 size={14} /><Trash2 size={10} className="-ml-0.5" /></span>
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton compact title={t("tiptap.addColumnBefore")} onClick={() => editor.chain().focus().addColumnBefore().run()}>
            <Columns3 size={14} className="-scale-x-100" />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.addColumnAfter")} onClick={() => editor.chain().focus().addColumnAfter().run()}>
            <Columns3 size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.deleteColumn")} onClick={() => editor.chain().focus().deleteColumn().run()}>
            <span className="flex items-center"><Columns3 size={14} /><Trash2 size={10} className="-ml-0.5" /></span>
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton compact title={t("tiptap.mergeCells")} disabled={!editor.can().mergeCells()} onClick={() => editor.chain().focus().mergeCells().run()}>
            <Merge size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.splitCell")} disabled={!editor.can().splitCell()} onClick={() => editor.chain().focus().splitCell().run()}>
            <Split size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.toggleHeaderRow")} onClick={() => editor.chain().focus().toggleHeaderRow().run()}>
            <Heading size={14} />
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton
            compact
            title={t("tiptap.tableAlignLeft", { defaultValue: "表格左对齐" })}
            isActive={editor.getAttributes("table").tableLayoutAlign !== "center" && editor.getAttributes("table").tableLayoutAlign !== "right"}
            onClick={() => editor.chain().focus().setTableLayoutAlign("left").run()}
          >
            <AlignLeft size={14} />
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableAlignCenter", { defaultValue: "表格居中" })}
            isActive={editor.getAttributes("table").tableLayoutAlign === "center"}
            onClick={() => editor.chain().focus().setTableLayoutAlign("center").run()}
          >
            <AlignCenter size={14} />
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableAlignRight", { defaultValue: "表格右对齐" })}
            isActive={editor.getAttributes("table").tableLayoutAlign === "right"}
            onClick={() => editor.chain().focus().setTableLayoutAlign("right").run()}
          >
            <AlignRight size={14} />
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableWidthAuto", { defaultValue: "表格自动宽度" })}
            isActive={editor.getAttributes("table").tableWidthMode !== "full"}
            onClick={() => editor.chain().focus().setTableWidthMode("auto").run()}
          >
            <span className="text-[9px] font-semibold">AUTO</span>
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableWidthFull", { defaultValue: "表格宽度 100%" })}
            isActive={editor.getAttributes("table").tableWidthMode === "full"}
            onClick={() => editor.chain().focus().setTableWidthMode("full").run()}
          >
            <span className="text-[9px] font-semibold">100%</span>
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.resizeTable")} onClick={() => {
            const view = editor.view;
            const { from } = view.state.selection;
            let tableEl: HTMLTableElement | null = null;
            try { tableEl = (view.domAtPos(from).node as Element)?.closest?.("table") as HTMLTableElement | null; } catch {}
            const rows = tableEl?.querySelectorAll("tr").length ?? 3;
            const cols = tableEl?.querySelector("tr")?.children.length ?? 3;
            setResizeDialog({ open: true, rows, cols });
            setTableBubble(b => ({ ...b, open: false }));
          }}>
            <span className="text-[10px] px-0.5 tabular-nums">⊞</span>
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton compact title={t("tiptap.deleteTable")} onClick={() => editor.chain().focus().deleteTable().run()}>
            <Trash2 size={14} className="text-red-500" />
          </ToolbarButton>
        </div>
        );
      })()}

      {/* 调整表格尺寸对话框 */}
      <TableResizeDialog
        open={resizeDialog.open}
        initialRows={resizeDialog.rows}
        initialCols={resizeDialog.cols}
        onCancel={() => setResizeDialog(d => ({ ...d, open: false }))}
        onConfirm={(targetRows, targetCols) => {
          // 按当前表格的行列数差值，批量加/删行列
          // 注意：必须保证光标在表格内（关闭气泡时焦点已落在 cell 上，没问题）
          const chain = editor.chain().focus();
          const dRow = targetRows - resizeDialog.rows;
          const dCol = targetCols - resizeDialog.cols;
          for (let i = 0; i < Math.abs(dRow); i++) {
            if (dRow > 0) chain.addRowAfter();
            else chain.deleteRow();
          }
          for (let i = 0; i < Math.abs(dCol); i++) {
            if (dCol > 0) chain.addColumnAfter();
            else chain.deleteColumn();
          }
          chain.run();
          setResizeDialog(d => ({ ...d, open: false }));
        }}
      />

    </>
  );
}
