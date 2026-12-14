import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownAZ,
  ArrowUpAZ,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Rows3,
  Save,
  Search,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import SheetGrid from "@/components/SheetGrid";
import { consumeSearchLocate, subscribeSearchLocate } from "@/lib/searchLocate";
import { getSheet, saveSheet } from "@/lib/sheetApi";
import { createSheetXlsx, parseSheetXlsx, XLSX_MIME } from "@/lib/sheetXlsx";
import {
  addSheetColumn,
  addSheetRow,
  deleteSheetColumn,
  deleteSheetRow,
  filterSheetRows,
  findSheetMatchingCells,
  resizeSheetColumn,
  resizeSheetRow,
  setSheetColumnAlignment,
  setSheetColumnType,
  sheetFromCsv,
  sheetToCsv,
  sortSheetRows,
  type SheetCellType,
  type SheetDataModel,
  type SheetTextAlign,
} from "@/lib/sheetModel";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface SheetEditorProps {
  noteId: string;
  onRequestClose?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

type Selection = { rowId: string; columnId: string } | null;

export default function SheetEditor({ noteId, onRequestClose, isFullscreen = false, onToggleFullscreen }: SheetEditorProps) {
  const [title, setTitle] = useState("轻量表格");
  const [data, setData] = useState<SheetDataModel | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [updatedAt, setUpdatedAt] = useState("");
  const [selection, setSelection] = useState<Selection>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [searchScope, setSearchScope] = useState<"all" | "column">("all");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "conflict" | "error">("saved");
  const revisionRef = useRef(0);
  const updatedAtRef = useRef("");
  const dataRef = useRef<SheetDataModel | null>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const xlsxInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const saveStateRef = useRef(saveState);
  const debounceTimerRef = useRef<number | null>(null);
  useEffect(() => { dataRef.current = data; }, [data]);
  useEffect(() => { updatedAtRef.current = updatedAt; }, [updatedAt]);
  useEffect(() => { saveStateRef.current = saveState; }, [saveState]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sheet = await getSheet(noteId);
      setTitle(sheet.title);
      setData(sheet.data);
      dataRef.current = sheet.data;
      setCanEdit(sheet.canEdit);
      setUpdatedAt(sheet.updatedAt);
      updatedAtRef.current = sheet.updatedAt;
      setSaveState("saved");
      const pendingLocate = consumeSearchLocate(noteId);
      if (pendingLocate) {
        setSearchScope("all");
        setFilterQuery(pendingLocate.query);
        const rows = filterSheetRows(sheet.data, null, pendingLocate.query);
        const matches = findSheetMatchingCells(sheet.data, rows, null, pendingLocate.query);
        setActiveMatchIndex(0);
        setSelection(
          matches[0]
          || (sheet.data.rows[0] && sheet.data.columns[0]
            ? { rowId: sheet.data.rows[0].id, columnId: sheet.data.columns[0].id }
            : null),
        );
      } else {
        setFilterQuery("");
        setSelection(sheet.data.rows[0] && sheet.data.columns[0]
          ? { rowId: sheet.data.rows[0].id, columnId: sheet.data.columns[0].id }
          : null);
      }
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || "表格加载失败");
      setSaveState("error");
    } finally {
      setLoading(false);
    }
  }, [noteId]);

  useEffect(() => { void load(); }, [load]);

  const mutate = useCallback((recipe: (current: SheetDataModel) => SheetDataModel) => {
    if (!canEdit) return;
    setData((current) => {
      if (!current) return current;
      revisionRef.current += 1;
      setSaveState("dirty");
      return recipe(current);
    });
  }, [canEdit]);

  const flushSaveNow = useCallback(async (notifyOnSuccess = false) => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (!canEdit) {
      if (notifyOnSuccess) toast.info("当前表格为只读模式");
      return;
    }
    if (saveStateRef.current === "conflict") {
      if (notifyOnSuccess) toast.warning("表格已在其他窗口更新，请先重新加载");
      return;
    }
    if (saveStateRef.current === "saving") return;
    if (saveStateRef.current === "saved") {
      if (notifyOnSuccess) toast.success("已保存");
      return;
    }
    const snapshot = dataRef.current;
    if (!snapshot) return;
    const revision = revisionRef.current;
    setSaveState("saving");
    try {
      const result = await saveSheet(noteId, snapshot, updatedAtRef.current);
      setUpdatedAt(result.updatedAt);
      updatedAtRef.current = result.updatedAt;
      if (revisionRef.current === revision) {
        setSaveState("saved");
        if (notifyOnSuccess) toast.success("已保存");
      } else {
        setSaveState("dirty");
      }
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      if (error?.code === "SHEET_CONFLICT") {
        setSaveState("conflict");
        toast.error("表格已在其他窗口更新，请重新加载后继续编辑");
      } else {
        setSaveState("error");
        toast.error(error?.message || "表格保存失败");
      }
    }
  }, [canEdit, noteId]);

  useEffect(() => {
    if (!canEdit || !data || saveState !== "dirty") return;
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void flushSaveNow(false);
    }, 500);
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [canEdit, data, flushSaveNow, saveState]);

  const selectedRow = useMemo(
    () => selection && data?.rows.find((row) => row.id === selection.rowId),
    [data?.rows, selection],
  );
  const selectedColumn = useMemo(
    () => selection && data?.columns.find((column) => column.id === selection.columnId),
    [data?.columns, selection],
  );
  const activeFilterColumnId = searchScope === "column" ? (selectedColumn?.id || null) : null;
  const visibleRows = useMemo(
    () => data ? filterSheetRows(data, activeFilterColumnId, filterQuery) : [],
    [activeFilterColumnId, data, filterQuery],
  );
  const matchedCells = useMemo(
    () => data ? findSheetMatchingCells(data, visibleRows, activeFilterColumnId, filterQuery) : [],
    [activeFilterColumnId, data, filterQuery, visibleRows],
  );
  const matchedCellsRef = useRef(matchedCells);
  matchedCellsRef.current = matchedCells;

  useEffect(() => {
    setActiveMatchIndex(0);
    if (filterQuery.trim() && matchedCellsRef.current.length > 0) {
      setSelection(matchedCellsRef.current[0]);
    }
  }, [activeFilterColumnId, filterQuery]);

  useEffect(() => {
    return subscribeSearchLocate((request) => {
      if (request.targetId !== noteId) return;
      consumeSearchLocate(noteId);
      setSearchScope("all");
      setFilterQuery(request.query);
    });
  }, [noteId]);

  const jumpToMatch = useCallback((delta: number) => {
    if (matchedCells.length === 0) return;
    const nextIndex = (activeMatchIndex + delta + matchedCells.length) % matchedCells.length;
    setActiveMatchIndex(nextIndex);
    setSelection(matchedCells[nextIndex]);
  }, [activeMatchIndex, matchedCells]);

  useEffect(() => {
    // 单元格渲染在 <input> 与虚拟列表内，接管 Ctrl/Cmd+F 聚焦表内查找，接管 Ctrl/Cmd+S 立即保存。
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "f") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (key === "s" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        void flushSaveNow(true);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [flushSaveNow]);

  const addRow = () => mutate((current) => {
    const next = addSheetRow(current);
    const row = next.rows[next.rows.length - 1];
    if (row && next.columns[0]) setSelection({ rowId: row.id, columnId: next.columns[0].id });
    return next;
  });
  const addColumn = () => mutate((current) => {
    const next = addSheetColumn(current);
    const column = next.columns[next.columns.length - 1];
    if (column && next.rows[0]) setSelection({ rowId: next.rows[0].id, columnId: column.id });
    return next;
  });

  const exportCsv = useCallback(() => {
    if (!data) return;
    const blob = new Blob([`\uFEFF${sheetToCsv(data)}`], { type: "text/csv;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${(title || "轻量表格").replace(/[\\/:*?"<>|]+/g, "_")}.csv`;
    anchor.click();
    URL.revokeObjectURL(href);
  }, [data, title]);

  const exportXlsx = useCallback(async () => {
    if (!data) return;
    try {
      const buffer = await createSheetXlsx(data, title || "轻量表格");
      const href = URL.createObjectURL(new Blob([buffer], { type: XLSX_MIME }));
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${(title || "轻量表格").replace(/[\\/:*?"<>|]+/g, "_")}.xlsx`;
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || "XLSX 导出失败");
    }
  }, [data, title]);

  const importXlsx = useCallback(async (file: File | undefined) => {
    if (!file || !canEdit) return;
    try {
      const imported = await parseSheetXlsx(file);
      mutate(() => imported);
      setFilterQuery("");
      setSelection(imported.rows[0] && imported.columns[0]
        ? { rowId: imported.rows[0].id, columnId: imported.columns[0].id }
        : null);
      toast.success(`已导入 XLSX：${imported.rows.length} 行 × ${imported.columns.length} 列`);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || "XLSX 导入失败");
    } finally {
      if (xlsxInputRef.current) xlsxInputRef.current.value = "";
    }
  }, [canEdit, mutate]);

  const importCsv = useCallback(async (file: File | undefined) => {
    if (!file || !canEdit) return;
    try {
      const imported = sheetFromCsv(await file.text());
      mutate(() => imported);
      setFilterQuery("");
      setSelection(imported.rows[0] && imported.columns[0]
        ? { rowId: imported.rows[0].id, columnId: imported.columns[0].id }
        : null);
      toast.success(`已导入 ${imported.rows.length} 行 × ${imported.columns.length} 列`);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || "CSV 导入失败");
    } finally {
      if (csvInputRef.current) csvInputRef.current.value = "";
    }
  }, [canEdit, mutate]);

  const statusLabel = saveState === "saving"
    ? "保存中…"
    : saveState === "dirty"
      ? "待保存"
      : saveState === "conflict"
        ? "有冲突"
        : saveState === "error"
          ? "保存失败"
          : "已保存";

  if (loading) {
    return <div className="flex flex-1 items-center justify-center text-tx-tertiary"><Loader2 className="mr-2 animate-spin" size={18} />加载表格…</div>;
  }
  if (!data) {
    return <div className="flex flex-1 flex-col items-center justify-center gap-3 text-tx-secondary"><Table2 size={28} /><span>无法打开表格</span><button className="rounded-md border border-app-border px-3 py-1.5 text-sm" onClick={() => void load()}>重新加载</button></div>;
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-app-bg" data-sheet-editor>
      <header className="flex min-h-12 items-center gap-2 border-b border-app-border px-3">
        <Table2 size={18} className="shrink-0 text-sky-500" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{title}</div>
        <span className={cn("text-xs", saveState === "conflict" || saveState === "error" ? "text-red-500" : "text-tx-tertiary")}>
          {saveState === "saving" ? <Loader2 size={13} className="inline animate-spin" /> : <Save size={13} className="inline" />} {statusLabel}
        </span>
        {(saveState === "conflict" || saveState === "error") && (
          <button className="rounded-md border border-app-border px-2 py-1 text-xs text-tx-secondary hover:bg-app-hover" onClick={() => void load()}>重新加载</button>
        )}
        {onToggleFullscreen && (
          <button
            type="button"
            data-sheet-fullscreen-toggle={isFullscreen ? "exit" : "enter"}
            aria-pressed={isFullscreen}
            aria-label={isFullscreen ? "退出全屏" : "全屏展示"}
            title={isFullscreen ? "退出全屏" : "全屏展示"}
            onClick={onToggleFullscreen}
            className={cn(
              "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors",
              isFullscreen
                ? "bg-accent-primary/10 font-medium text-accent-primary hover:bg-accent-primary/15"
                : "text-tx-tertiary hover:bg-app-hover hover:text-tx-primary",
            )}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span className="hidden sm:inline">{isFullscreen ? "退出全屏" : "全屏"}</span>
          </button>
        )}
        {onRequestClose && <button className="rounded-md p-1.5 text-tx-tertiary hover:bg-app-hover" onClick={onRequestClose} aria-label="关闭表格"><X size={17} /></button>}
      </header>

      <div className="flex flex-wrap items-center gap-1 border-b border-app-border bg-app-surface px-2 py-1.5">
        <button disabled={!canEdit} className="sheet-tool" onClick={addRow}><Rows3 size={14} />新增行</button>
        <button disabled={!canEdit} className="sheet-tool" onClick={addColumn}><Columns3 size={14} />新增列</button>
        <span className="mx-1 h-5 w-px bg-app-border" />
        <button disabled={!canEdit || !selection || data.rows.length <= 1} className="sheet-tool" onClick={() => selection && mutate(d => deleteSheetRow(d, selection.rowId))}><Trash2 size={14} />删行</button>
        <button disabled={!canEdit || !selection || data.columns.length <= 1} className="sheet-tool" onClick={() => selection && mutate(d => deleteSheetColumn(d, selection.columnId))}><Trash2 size={14} />删列</button>
        <span className="mx-1 h-5 w-px bg-app-border" />
        <button disabled={!canEdit || !selectedColumn} className="sheet-tool" onClick={() => selectedColumn && mutate(d => resizeSheetColumn(d, selectedColumn.id, selectedColumn.width - 16))}><Minus size={14} />列宽</button>
        <button disabled={!canEdit || !selectedColumn} className="sheet-tool" onClick={() => selectedColumn && mutate(d => resizeSheetColumn(d, selectedColumn.id, selectedColumn.width + 16))}><Plus size={14} />列宽</button>
        <button disabled={!canEdit || !selectedRow} className="sheet-tool" onClick={() => selectedRow && mutate(d => resizeSheetRow(d, selectedRow.id, selectedRow.height - 4))}><Minus size={14} />行高</button>
        <button disabled={!canEdit || !selectedRow} className="sheet-tool" onClick={() => selectedRow && mutate(d => resizeSheetRow(d, selectedRow.id, selectedRow.height + 4))}><Plus size={14} />行高</button>
        <span className="mx-1 h-5 w-px bg-app-border" />
        <button disabled={!canEdit || !selectedColumn} className="sheet-tool" onClick={() => selectedColumn && mutate(d => sortSheetRows(d, selectedColumn.id, "asc"))}><ArrowUpAZ size={14} />升序</button>
        <button disabled={!canEdit || !selectedColumn} className="sheet-tool" onClick={() => selectedColumn && mutate(d => sortSheetRows(d, selectedColumn.id, "desc"))}><ArrowDownAZ size={14} />降序</button>

        <select
          className="sheet-select"
          disabled={!canEdit || !selectedColumn}
          value={selectedColumn?.type || "text"}
          aria-label="列数据类型"
          onChange={(event) => selectedColumn && mutate(d => setSheetColumnType(d, selectedColumn.id, event.target.value as SheetCellType))}
        >
          <option value="text">文本</option>
          <option value="number">数字</option>
          <option value="date">日期</option>
        </select>
        <select
          className="sheet-select"
          disabled={!canEdit || !selectedColumn}
          value={selectedColumn?.align || "left"}
          aria-label="列对齐方式"
          onChange={(event) => selectedColumn && mutate(d => setSheetColumnAlignment(d, selectedColumn.id, event.target.value as SheetTextAlign))}
        >
          <option value="left">左对齐</option>
          <option value="center">居中</option>
          <option value="right">右对齐</option>
        </select>

        <select
          className="sheet-select"
          value={searchScope}
          aria-label="查找范围"
          onChange={(event) => setSearchScope(event.target.value as "all" | "column")}
        >
          <option value="all">查找全表</option>
          <option value="column" disabled={!selectedColumn}>
            {selectedColumn ? `仅 ${selectedColumn.title} 列` : "仅当前列"}
          </option>
        </select>

        <label className="sheet-filter">
          <Search size={13} />
          <input
            ref={searchInputRef}
            value={filterQuery}
            onChange={(event) => setFilterQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && matchedCells.length > 0) {
                event.preventDefault();
                jumpToMatch(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape" && filterQuery) {
                event.preventDefault();
                setFilterQuery("");
              }
            }}
            placeholder={searchScope === "all" ? "查找全表内容 (⌘F / Ctrl+F)" : `查找 ${selectedColumn?.title || "当前列"}`}
            aria-label="查找表格内容"
          />
          {filterQuery && (
            <span className="shrink-0 text-[11px] tabular-nums text-tx-tertiary">
              {matchedCells.length > 0 ? `${Math.min(activeMatchIndex + 1, matchedCells.length)}/${matchedCells.length}` : "0"}
            </span>
          )}
          {filterQuery && matchedCells.length > 0 && (
            <>
              <button type="button" onClick={() => jumpToMatch(-1)} aria-label="上一个匹配" title="上一个匹配 (Shift+Enter)"><ChevronUp size={12} /></button>
              <button type="button" onClick={() => jumpToMatch(1)} aria-label="下一个匹配" title="下一个匹配 (Enter)"><ChevronDown size={12} /></button>
            </>
          )}
          {filterQuery && <button type="button" onClick={() => setFilterQuery("")} aria-label="清除查找"><X size={12} /></button>}
        </label>

        <span className="ml-auto flex items-center gap-1">
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(event) => void importCsv(event.target.files?.[0])}
          />
          <input
            ref={xlsxInputRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(event) => void importXlsx(event.target.files?.[0])}
          />
          <button disabled={!canEdit} className="sheet-tool" onClick={() => csvInputRef.current?.click()}><Upload size={14} />导入 CSV</button>
          <button disabled={!canEdit} className="sheet-tool" onClick={() => xlsxInputRef.current?.click()}><Upload size={14} />导入 XLSX</button>
          <button className="sheet-tool" onClick={exportCsv}><Download size={14} />导出 CSV</button>
          <button className="sheet-tool" onClick={() => void exportXlsx()}><Download size={14} />导出 XLSX</button>
        </span>
      </div>

      {filterQuery && (
        <div className="border-b border-app-border bg-app-surface/60 px-3 py-1 text-[11px] text-tx-tertiary">
          {matchedCells.length > 0
            ? `已匹配 ${matchedCells.length} 个单元格（${visibleRows.length} / ${data.rows.length} 行）`
            : `未找到包含「${filterQuery.trim()}」的单元格（0 / ${data.rows.length} 行）`}
        </div>
      )}

      <SheetGrid
        data={data}
        visibleRows={visibleRows}
        canEdit={canEdit}
        selection={selection}
        onSelect={setSelection}
        onChange={mutate}
        filterQuery={filterQuery}
        filterColumnId={activeFilterColumnId}
      />
      <style>{`
        .sheet-tool { display:inline-flex;align-items:center;gap:4px;border-radius:6px;padding:5px 8px;font-size:12px;color:var(--text-secondary); }
        .sheet-tool:hover:not(:disabled) { background:var(--app-hover);color:var(--text-primary); }
        .sheet-tool:disabled { opacity:.35;cursor:not-allowed; }
        .sheet-select { min-height:28px;border:1px solid var(--app-border);border-radius:6px;background:var(--app-bg);padding:3px 6px;font-size:12px;color:var(--text-secondary);outline:none; }
        .sheet-select:disabled { opacity:.4; }
        .sheet-filter { display:flex;min-height:28px;min-width:180px;align-items:center;gap:5px;border:1px solid var(--app-border);border-radius:6px;background:var(--app-bg);padding:0 7px;color:var(--text-tertiary); }
        .sheet-filter input { min-width:0;flex:1;background:transparent;font-size:12px;color:var(--text-primary);outline:none; }
        .sheet-filter button { display:flex;align-items:center;justify-content:center;border-radius:4px;padding:2px; }
        .sheet-filter button:hover { background:var(--app-hover);color:var(--text-primary); }
      `}</style>
    </section>
  );
}
