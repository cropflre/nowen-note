/**
 * Excel 表格编辑器（Univer）。功能来源：cropflre/nowen-note PR #802。
 *
 * 本组件由 App 在打开表格时才加载；Univer 与 XLSX/CSV 转换模块也只在打开表格 / 导入导出时加载。
 * 保存可靠性由 ExcelSaveController 负责：只有服务端返回新 revision 才显示“已保存”。
 */
import { useEditorFind } from "@/hooks/useEditorFind";
import { useTranslation } from "react-i18next";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Download, FileSpreadsheet, Loader2, Maximize2, Minimize2, RefreshCw, Save, Search, Sparkles, Upload, X } from "lucide-react";

import EditorAgentPanel from "@/components/agent/EditorAgentPanel";
import type { NoteEditorHandle } from "@/components/editors/types";
import { confirm } from "@/components/ui/confirm";
import {
  applyMarkdownTableToExcelSnapshot,
  parseMarkdownTableRows,
  summarizeExcelSnapshotForAi,
} from "@/lib/documentCopilotAdapters";
import { getExcelDocument, saveExcelDocument } from "@/lib/excelApi";
import { consumeSearchLocate, subscribeSearchLocate } from "@/lib/searchLocate";
import type { Note } from "@/types";
import {
  ExcelSaveController,
  hasPendingExcelSaves,
  keepPendingExcelSave,
  takePendingExcelSave,
  type ExcelSaveState,
  type ExcelSnapshot,
} from "@/lib/excelSaveController";
import { localizeSheetMessage } from "@/lib/sheetEditorLocalization";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

export interface ExcelEditorProps {
  noteId: string;
  onRequestClose?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

type UniverModules = Awaited<ReturnType<typeof loadUniverModules>>;
type UniverAPI = ReturnType<UniverModules["createUniver"]>["univerAPI"];

let univerModules: Promise<{
  createUniver: typeof import("@univerjs/presets")["createUniver"];
  LocaleType: typeof import("@univerjs/presets")["LocaleType"];
  mergeLocales: typeof import("@univerjs/presets")["mergeLocales"];
  defaultTheme: typeof import("@univerjs/presets")["defaultTheme"];
  UniverSheetsCorePreset: typeof import("@univerjs/preset-sheets-core")["UniverSheetsCorePreset"];
}> | null = null;

function loadUniverModules() {
  if (!univerModules) {
    univerModules = Promise.all([
      import("@univerjs/presets"),
      import("@univerjs/preset-sheets-core"),
      import("@univerjs/preset-sheets-core/lib/index.css"),
    ]).then(([presets, sheets]) => ({
      createUniver: presets.createUniver,
      LocaleType: presets.LocaleType,
      mergeLocales: presets.mergeLocales,
      defaultTheme: presets.defaultTheme,
      UniverSheetsCorePreset: sheets.UniverSheetsCorePreset,
    })).catch((error) => {
      univerModules = null;
      throw error;
    });
  }
  return univerModules;
}

// Keep locale resources lazy, just like the workbook editor itself.
const univerLocaleLoaders = {
  "zh-CN": () => import("@univerjs/preset-sheets-core/locales/zh-CN"),
  "zh-TW": () => import("@univerjs/preset-sheets-core/locales/zh-TW"),
  en: () => import("@univerjs/preset-sheets-core/locales/en-US"),
  ja: () => import("@univerjs/preset-sheets-core/locales/ja-JP"),
  ko: () => import("@univerjs/preset-sheets-core/locales/ko-KR"),
};
const univerLocaleCodes = { "zh-CN": "zhCN", "zh-TW": "zhTW", en: "enUS", ja: "jaJP", ko: "koKR" } as const;
function resolveUniverLocale(language: string): keyof typeof univerLocaleLoaders {
  if (language === "zh-TW" || language === "zh-HK") return "zh-TW";
  if (language.startsWith("zh")) return "zh-CN";
  if (language.startsWith("ja")) return "ja";
  if (language.startsWith("ko")) return "ko";
  return "en";
}

const loadFileModule = () => import("@/lib/excelWorkbookFile");

const MUTATION = 2;

function safeFileName(title: string): string {
  return (title || "Excel 表格").replace(/[\\/:*?"<>|]+/g, "_");
}

function download(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 1_000);
}

function warningList(items: string[], t: Parameters<typeof localizeSheetMessage>[1]): string {
  return items.map((item) => `· ${localizeSheetMessage(item, t)}`).join("\n");
}

export default function ExcelEditor({ noteId, onRequestClose, isFullscreen = false, onToggleFullscreen }: ExcelEditorProps) {
  const { t: translate, i18n } = useTranslation();
  const translationRef = useRef(translate);
  translationRef.current = translate;
  // Stable callback so switching language never reloads a spreadsheet or interrupts saving.
  const t = useCallback((key: string, options?: Record<string, string | number>) => translationRef.current(key, options), []);
  const [title, setTitle] = useState("Excel 表格");
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ kind: "accessDenied" | "excelLoadFailed"; message?: string } | null>(null);
  const [restoredLocal, setRestoredLocal] = useState(false);
  const [saveState, setSaveState] = useState<ExcelSaveState>({ status: "saved", revision: 0, attempt: 0 });
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [showAiAssistant, setShowAiAssistant] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatches, setFindMatches] = useState<Array<{ sheetId: string; sheetName: string; row: number; col: number }>>([]);
  const [findIndex, setFindIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<UniverAPI | null>(null);
  const controllerRef = useRef<ExcelSaveController | null>(null);
  const excelUndoStackRef = useRef<ExcelSnapshot[]>([]);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const xlsxInputRef = useRef<HTMLInputElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);

  const snapshot = useCallback((): ExcelSnapshot | null => {
    const workbook = apiRef.current?.getActiveWorkbook();
    return workbook ? (workbook.save() as unknown as ExcelSnapshot) : null;
  }, []);

  const focusExcelMatch = useCallback((match: { sheetId: string; row: number; col: number }) => {
    const workbook = apiRef.current?.getActiveWorkbook() as {
      setActiveSheet?: (sheetId: string) => unknown;
      getSheetBySheetId?: (sheetId: string) => {
        scrollToCell?: (row: number, col: number, duration?: number) => unknown;
        getRange?: (r: number, c: number, rn?: number, cn?: number) => { activate?: () => void };
      } | null;
      getActiveSheet?: () => {
        scrollToCell?: (row: number, col: number, duration?: number) => unknown;
        getRange?: (r: number, c: number, rn?: number, cn?: number) => { activate?: () => void };
      } | null;
    } | null | undefined;
    if (!workbook) return;
    try {
      workbook.setActiveSheet?.(match.sheetId);
      const sheet = workbook.getSheetBySheetId?.(match.sheetId) || workbook.getActiveSheet?.();
      sheet?.scrollToCell?.(match.row, match.col);
      sheet?.getRange?.(match.row, match.col, 1, 1)?.activate?.();
    } catch { /* ignore Univer focus race while switching sheets */ }
  }, []);

  const runExcelFind = useCallback((rawQuery: string, jumpToFirst = true) => {
    const normalized = rawQuery.trim().toLocaleLowerCase();
    if (!normalized) {
      setFindMatches([]);
      setFindIndex(0);
      return;
    }
    const data = snapshot() as {
      sheetOrder?: string[];
      sheets?: Record<string, {
        id?: string;
        name?: string;
        cellData?: Record<string, Record<string, { v?: unknown; f?: unknown; p?: { body?: { dataStream?: string } } }>>;
      }>;
    } | null;
    if (!data?.sheets) {
      setFindMatches([]);
      setFindIndex(0);
      return;
    }
    const order = Array.isArray(data.sheetOrder) && data.sheetOrder.length > 0
      ? data.sheetOrder.filter((id) => Boolean(data.sheets?.[id]))
      : Object.keys(data.sheets);
    const matches: Array<{ sheetId: string; sheetName: string; row: number; col: number }> = [];
    for (const sheetId of order) {
      const sheet = data.sheets[sheetId];
      if (!sheet?.cellData) continue;
      const sheetName = sheet.name || sheetId;
      const rowKeys = Object.keys(sheet.cellData).map(Number).filter(Number.isInteger).sort((a, b) => a - b);
      for (const row of rowKeys) {
        const rowCells = sheet.cellData[String(row)];
        if (!rowCells) continue;
        const colKeys = Object.keys(rowCells).map(Number).filter(Number.isInteger).sort((a, b) => a - b);
        for (const col of colKeys) {
          const cell = rowCells[String(col)];
          if (!cell) continue;
          const text = typeof cell.p?.body?.dataStream === "string"
            ? cell.p.body.dataStream.replace(/\r|\n/g, "")
            : cell.v !== undefined && cell.v !== null
              ? String(cell.v)
              : typeof cell.f === "string"
                ? cell.f
                : "";
          if (text && text.toLocaleLowerCase().includes(normalized)) {
            matches.push({ sheetId, sheetName, row, col });
            if (matches.length >= 2000) break;
          }
        }
        if (matches.length >= 2000) break;
      }
      if (matches.length >= 2000) break;
    }
    setFindMatches(matches);
    setFindIndex(0);
    if (jumpToFirst && matches.length > 0) {
      focusExcelMatch(matches[0]);
    }
  }, [focusExcelMatch, snapshot]);

  const stepExcelFind = useCallback((delta: number) => {
    if (findMatches.length === 0) return;
    const nextIndex = (findIndex + delta + findMatches.length) % findMatches.length;
    setFindIndex(nextIndex);
    focusExcelMatch(findMatches[nextIndex]);
  }, [findIndex, findMatches, focusExcelMatch]);

  const saveNow = useCallback(async () => {
    if (loading || loadError) return;
    if (!canEdit) {
      toast.info(t("sheetEditorUi.readOnlyMode"));
      return;
    }
    const controller = controllerRef.current;
    if (!controller) return;
    try {
      // 若用户正在单元格内输入文字，先提交当前单元格编辑再落盘。
      const wb = apiRef.current?.getActiveWorkbook() as { endEditingAsync?: (save?: boolean) => Promise<boolean> } | null;
      if (typeof wb?.endEditingAsync === "function") {
        await wb.endEditingAsync(true);
      }
    } catch {
      // 忽略 Univer 无活动编辑态时的异常
    }
    const currentStatus = controller.state.status;
    if (currentStatus === "conflict") {
      toast.warning(t("sheetEditorUi.conflictChoose"));
      return;
    }
    if (currentStatus === "failed" || currentStatus === "retrying") {
      await controller.retryNow();
      if (controller.state.status === "saved") toast.success(t("sheetEditorUi.saved"));
      return;
    }
    if (!controller.hasUnsavedChanges) {
      toast.success(t("sheetEditorUi.saved"));
      return;
    }
    const ok = await controller.flush();
    if (ok) toast.success(t("sheetEditorUi.saved"));
  }, [canEdit, loadError, loading]);

  const findRootRef = useRef<HTMLElement>(null);
  useEditorFind(findRootRef, () => {
    findInputRef.current?.focus();
    findInputRef.current?.select();
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() === "s" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        void saveNow();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [saveNow]);

  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | null = null;

    async function boot() {
      setLoading(true);
      setLoadError(null);
      setRestoredLocal(false);
      try {
        const pending = takePendingExcelSave(noteId);
        const [document, modules] = await Promise.all([getExcelDocument(noteId), loadUniverModules()]);
        if (cancelled || !containerRef.current) {
          if (pending) keepPendingExcelSave(pending);
          return;
        }
        setTitle(document.title);
        setCanEdit(document.canEdit);
        const { createUniver, mergeLocales, defaultTheme, UniverSheetsCorePreset } = modules;
        const language = resolveUniverLocale(i18n.resolvedLanguage || i18n.language);
        const { default: messages } = await univerLocaleLoaders[language]().catch((error) => {
          if (pending) keepPendingExcelSave(pending);
          throw error;
        });
        if (cancelled || !containerRef.current) {
          if (pending) keepPendingExcelSave(pending);
          return;
        }
        const locale = univerLocaleCodes[language];
        const { univer, univerAPI } = createUniver({
          locale: locale as never,
          locales: mergeLocales({ [locale]: messages }) as never,
          theme: defaultTheme,
          darkMode: window.document.documentElement.classList.contains("dark"),
          presets: [UniverSheetsCorePreset({ container: containerRef.current })],
        });
        // 有尚未确认的本机版本时优先展示它，绝不用服务器旧版本覆盖。
        const initial = pending?.frozenSnapshot && pending.hasUnsavedChanges ? pending.frozenSnapshot : document.data;
        const workbook = univerAPI.createWorkbook(initial as never);
        apiRef.current = univerAPI;
        if (!document.canEdit) await workbook.getWorkbookPermission().setReadOnly();

        const pendingLocate = consumeSearchLocate(noteId);
        if (pendingLocate && !cancelled) {
          setFindQuery(pendingLocate.query);
          requestAnimationFrame(() => {
            if (!cancelled) runExcelFind(pendingLocate.query, true);
          });
        }

        let controller: ExcelSaveController;
        if (pending && pending.hasUnsavedChanges) {
          controller = pending;
          controller.setCallbacks(snapshot, setSaveState);
          setRestoredLocal(true);
          void controller.retryNow();
        } else {
          pending?.dispose();
          controller = new ExcelSaveController({
            noteId,
            revision: document.revision,
            save: (data, expected) => saveExcelDocument(noteId, data, expected),
            readSnapshot: snapshot,
            onChange: setSaveState,
          });
          setSaveState(controller.state);
        }
        controllerRef.current = controller;

        const subscription = univerAPI.addEvent(univerAPI.Event.CommandExecuted, (event) => {
          const params = event.params as { unitId?: string } | undefined;
          if (event.type !== MUTATION || (event.options as { onlyLocal?: boolean } | undefined)?.onlyLocal) return;
          if (params?.unitId && params.unitId !== univerAPI.getActiveWorkbook()?.getId()) return;
          if (document.canEdit) controller.markDirty();
        });

        dispose = () => {
          subscription.dispose();
          // 先冻结快照，保存在编辑器销毁后继续，直到服务端确认或用户重新打开接回。
          controller.freeze(snapshot());
          keepPendingExcelSave(controller);
          controllerRef.current = null;
          apiRef.current = null;
          // Univer 内部会卸载自己的 React Root；延后到当前 React 卸载提交之后再释放，避免同步 unmount 竞态警告。
          window.setTimeout(() => {
            try {
              univer.dispose();
            } catch {
              // ignore disposal errors after unmount
            }
          }, 0);
        };
        if (cancelled) dispose();
      } catch (caught) {
        if (cancelled) return;
        const error = caught as Error & { status?: number };
        setLoadError(error.status === 403 ? { kind: "accessDenied" } : { kind: "excelLoadFailed", message: error.message });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void boot();
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [noteId, reloadKey, runExcelFind, snapshot]);

  // Switch UI language in place: no disposal, snapshot transfer, save, or region change.
  useEffect(() => {
    const api = apiRef.current;
    if (!api || loading || loadError) return;
    let cancelled = false;
    const language = resolveUniverLocale(i18n.resolvedLanguage || i18n.language);
    const locale = univerLocaleCodes[language];
    void univerLocaleLoaders[language]().then(({ default: messages }) => {
      if (cancelled || apiRef.current !== api) return;
      api.loadLocales(locale, messages);
      api.setLocale(locale);
    }).catch(() => { /* retain the current workbook language when a chunk cannot load */ });
    return () => { cancelled = true; };
  }, [i18n.resolvedLanguage, i18n.language, loading, loadError]);

  useEffect(() => {
    return subscribeSearchLocate((request) => {
      if (request.targetId !== noteId || !apiRef.current) return;
      consumeSearchLocate(noteId);
      setFindQuery(request.query);
      runExcelFind(request.query, true);
    });
  }, [noteId, runExcelFind]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (controllerRef.current?.hasUnsavedChanges || hasPendingExcelSaves()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);

  const replaceWorkbook = useCallback(async (next: ExcelSnapshot) => {
    const univerAPI = apiRef.current;
    const controller = controllerRef.current;
    if (!univerAPI || !controller) return;
    const current = univerAPI.getActiveWorkbook();
    if (current) univerAPI.disposeUnit(current.getId());
    univerAPI.createWorkbook(next as never);
    // 显式标记并立即保存：是否已保存只看服务端返回，不与本地快照做比较。
    controller.markDirty();
    await controller.flush();
  }, []);

  const importFile = useCallback(async (file: File | undefined, kind: "xlsx" | "csv") => {
    if (!file || !canEdit) return;
    setBusy(true);
    try {
      const files = await loadFileModule();
      const result = kind === "xlsx"
        ? await files.readXlsxWorkbook(file, title)
        : files.readCsvWorkbook(await file.text(), title);
      const ok = await confirm({
        title: t("sheetEditorUi.fileImportTitle", { name: file.name }),
        description: (result.warnings.length
          ? t("sheetEditorUi.importLoss") + "\n" + warningList(result.warnings, t) + "\n\n"
          : "")
          + t("sheetEditorUi.importReplace"),
        confirmText: t("sheetEditorUi.replaceImport"),
        danger: result.warnings.length > 0,
      });
      if (!ok) return;
      await replaceWorkbook(result.workbook as unknown as ExcelSnapshot);
      toast.success(t("sheetEditorUi.fileImported", { name: file.name }));
    } catch (caught) {
      toast.error(localizeSheetMessage((caught as Error)?.message, t) || t("sheetEditorUi.importFailed"));
    } finally {
      setBusy(false);
      if (xlsxInputRef.current) xlsxInputRef.current.value = "";
      if (csvInputRef.current) csvInputRef.current.value = "";
    }
  }, [canEdit, replaceWorkbook, title]);

  const exportXlsx = useCallback(async (suffix = "") => {
    const data = snapshot();
    if (!data) return;
    try {
      const files = await loadFileModule();
      const workbook = data as unknown as Parameters<typeof files.writeXlsxWorkbook>[0];
      const warnings = files.xlsxExportWarnings(workbook);
      if (warnings.length && !await confirm({ title: t("sheetEditorUi.exportXlsx"), description: t("sheetEditorUi.exportLoss") + "\n" + warningList(warnings, t), confirmText: t("sheetEditorUi.continueExport") })) return;
      const buffer = await files.writeXlsxWorkbook(workbook);
      download(new Blob([buffer], { type: files.XLSX_MIME }), `${safeFileName(title)}${suffix}.xlsx`);
    } catch (caught) {
      toast.error(localizeSheetMessage((caught as Error)?.message, t) || t("sheetEditorUi.xlsxExportFailed"));
    }
  }, [snapshot, title]);

  const exportCsv = useCallback(async () => {
    const data = snapshot();
    if (!data) return;
    try {
      const files = await loadFileModule();
      const activeSheet = apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getSheetId();
      const { csv, warnings } = files.writeCsvSheet(data as never, activeSheet);
      if (warnings.length && !await confirm({ title: t("sheetEditorUi.exportCsv"), description: warningList(warnings, t), confirmText: t("sheetEditorUi.continueExport") })) return;
      download(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }), `${safeFileName(title)}.csv`);
    } catch (caught) {
      toast.error(localizeSheetMessage((caught as Error)?.message, t) || t("sheetEditorUi.csvExportFailed"));
    }
  }, [snapshot, title]);

  const loadServerVersion = useCallback(async () => {
    const ok = await confirm({
      title: t("sheetEditorUi.serverVersion"),
      description: t("sheetEditorUi.discardLocalWarning"),
      confirmText: t("sheetEditorUi.discardAndLoad"),
      danger: true,
    });
    if (!ok) return;
    const controller = controllerRef.current;
    controllerRef.current = null;
    controller?.dispose();
    setReloadKey((value) => value + 1);
  }, []);

  const overwriteServer = useCallback(async () => {
    const ok = await confirm({
      title: t("sheetEditorUi.overwriteLocal"),
      description: t("sheetEditorUi.overwriteWarning"),
      confirmText: t("sheetEditorUi.overwriteServer"),
      danger: true,
    });
    if (ok) await controllerRef.current?.overwriteServer();
  }, []);

  const excelEditorHandle = useMemo<NoteEditorHandle>(() => {
    const applyTable = (markdown: string, mode: "append" | "replace" | "new_sheet"): boolean => {
      if (!canEdit) return false;
      const current = snapshot();
      if (!current) return false;
      const rows = parseMarkdownTableRows(markdown);
      if (rows.length === 0) return false;
      excelUndoStackRef.current.push(structuredClone(current));
      const activeSheetId = apiRef.current?.getActiveWorkbook()?.getActiveSheet()?.getSheetId();
      const next = applyMarkdownTableToExcelSnapshot(current, rows, mode, activeSheetId);
      void replaceWorkbook(next);
      return true;
    };
    return {
      flushSave: () => { void controllerRef.current?.flush(); },
      getSnapshot: () => {
        const current = snapshot();
        const summary = summarizeExcelSnapshotForAi(current);
        return { title, content: summary, contentText: summary };
      },
      appendMarkdown: (md: string) => applyTable(md, "append"),
      insertMarkdownAtCursor: (md: string) => applyTable(md, "new_sheet"),
      replaceSelectionWithMarkdown: (md: string) => applyTable(md, "replace"),
      undoLastEdit: () => {
        if (!canEdit || excelUndoStackRef.current.length === 0) return false;
        const prev = excelUndoStackRef.current.pop()!;
        void replaceWorkbook(prev);
        return true;
      },
    };
  }, [canEdit, replaceWorkbook, snapshot, title]);

  const excelVirtualNote = useMemo<Note>(() => ({
    id: noteId,
    title,
    noteType: "excel",
    contentFormat: "tiptap-json",
    content: "",
    contentText: "",
  } as Note), [noteId, title]);

  const { status } = saveState;
  const problem = status === "conflict" || status === "failed" || status === "retrying";

  useEffect(() => {
    // 切换全屏/还原时通知 Univer 重新计算画布宽高，避免右侧留白或裁切。
    const frame = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new Event("resize"));
    }, 220);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [isFullscreen]);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-app-bg">
    <section ref={findRootRef} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col bg-app-bg" data-excel-editor>
      <header className="flex min-h-12 items-center gap-2 border-b border-app-border px-3">
        <FileSpreadsheet size={18} className="shrink-0 text-emerald-600" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{loading || loadError ? t("sheetEditorUi.excelTitle") : title}</div>
        {!loading && !loadError && (
          <span
            className={cn("flex items-center gap-1 text-xs", problem ? "text-red-500" : "text-tx-tertiary")}
            title={status === "saved" ? t("sheetEditorUi.serverRevision", { revision: saveState.revision }) : localizeSheetMessage(saveState.message, t)}
            data-excel-save-status={status}
          >
            {status === "saving" ? <Loader2 size={13} className="animate-spin" /> : problem ? <AlertTriangle size={13} /> : <Save size={13} />}
            {canEdit ? t("sheetEditorUi." + status) : t("sheetEditorUi.readOnly")}
          </span>
        )}
        {(status === "failed" || status === "retrying") && (
          <button className="excel-tool" onClick={() => void controllerRef.current?.retryNow()}><RefreshCw size={13} />{t("sheetEditorUi.retry")}</button>
        )}
        {onToggleFullscreen && (
          <button
            type="button"
            data-excel-fullscreen-toggle={isFullscreen ? "exit" : "enter"}
            aria-pressed={isFullscreen}
            aria-label={isFullscreen ? t("sheetEditorUi.exitFullscreen") : t("sheetEditorUi.enterFullscreen")}
            title={isFullscreen ? t("sheetEditorUi.exitFullscreen") : t("sheetEditorUi.enterFullscreen")}
            onClick={onToggleFullscreen}
            className={cn(
              "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors",
              isFullscreen
                ? "bg-accent-primary/10 font-medium text-accent-primary hover:bg-accent-primary/15"
                : "text-tx-tertiary hover:bg-app-hover hover:text-tx-primary",
            )}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span className="hidden sm:inline">{isFullscreen ? t("sheetEditorUi.exitFullscreen") : t("sheetEditorUi.fullscreen")}</span>
          </button>
        )}
        {onRequestClose && (
          <button className="rounded-md p-1.5 text-tx-tertiary hover:bg-app-hover" onClick={onRequestClose} aria-label={t("sheetEditorUi.closeSheet")}>
            <X size={17} />
          </button>
        )}
      </header>

      {status === "conflict" && (
        <div className="flex flex-wrap items-center gap-2 border-b border-amber-300/50 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200" role="alert">
          <AlertTriangle size={14} />
          <span className="mr-auto">{t("sheetEditorUi.conflictBanner")}</span>
          <button className="excel-tool" onClick={() => void exportXlsx(t("sheetEditorUi.localCopy"))}><Download size={13} />{t("sheetEditorUi.exportLocalCopy")}</button>
          <button className="excel-tool" onClick={() => void loadServerVersion()}>{t("sheetEditorUi.serverVersion")}</button>
          <button className="excel-tool" onClick={() => void overwriteServer()}>{t("sheetEditorUi.overwriteLocal")}</button>
        </div>
      )}
      {restoredLocal && status !== "saved" && (
        <div className="border-b border-app-border bg-app-surface px-3 py-1.5 text-xs text-tx-secondary">{t("sheetEditorUi.restored")}</div>
      )}
      {status === "failed" && saveState.message && (
        <div className="border-b border-app-border bg-red-50 px-3 py-1.5 text-xs text-red-600 dark:bg-red-950/40" role="alert">{t("sheetEditorUi.saveErrorRetained", { message: localizeSheetMessage(saveState.message, t) || saveState.message })}</div>
      )}

      <div className="flex flex-wrap items-center gap-1 border-b border-app-border bg-app-surface px-2 py-1.5">
        <input ref={xlsxInputRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden"
          onChange={(event) => void importFile(event.target.files?.[0], "xlsx")} />
        <input ref={csvInputRef} type="file" accept=".csv,text/csv" className="hidden"
          onChange={(event) => void importFile(event.target.files?.[0], "csv")} />
        <button disabled={!canEdit || busy || loading} className="excel-tool" onClick={() => xlsxInputRef.current?.click()}><Upload size={14} />{t("sheetEditorUi.importXlsx")}</button>
        <button disabled={!canEdit || busy || loading} className="excel-tool" onClick={() => csvInputRef.current?.click()}><Upload size={14} />{t("sheetEditorUi.importCsv")}</button>
        <span className="mx-1 h-5 w-px bg-app-border" />
        <button disabled={loading || !!loadError} className="excel-tool" onClick={() => void exportXlsx()}><Download size={14} />{t("sheetEditorUi.exportXlsx")}</button>
        <button disabled={loading || !!loadError} className="excel-tool" onClick={() => void exportCsv()}><Download size={14} />{t("sheetEditorUi.exportCsv")}</button>
        <span className="mx-1 h-5 w-px bg-app-border" />
        <label className="excel-find">
          <Search size={13} />
          <input
            ref={findInputRef}
            value={findQuery}
            disabled={loading || !!loadError}
            onChange={(event) => {
              const next = event.target.value;
              setFindQuery(next);
              runExcelFind(next, true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (findMatches.length > 0) stepExcelFind(event.shiftKey ? -1 : 1);
                else runExcelFind(findQuery, true);
              } else if (event.key === "Escape" && findQuery) {
                event.preventDefault();
                setFindQuery("");
                setFindMatches([]);
                setFindIndex(0);
              }
            }}
            placeholder={t("sheetEditorUi.excelFindPlaceholder")}
            aria-label={t("sheetEditorUi.excelFind")}
          />
          {findQuery && (
            <span className="shrink-0 text-[11px] tabular-nums text-tx-tertiary">
              {findMatches.length > 0 ? `${Math.min(findIndex + 1, findMatches.length)}/${findMatches.length}` : "0"}
            </span>
          )}
          {findQuery && findMatches.length > 0 && (
            <>
              <button type="button" onClick={() => stepExcelFind(-1)} aria-label={t("sheetEditorUi.previous")} title={t("sheetEditorUi.previousShortcut")}><ChevronUp size={12} /></button>
              <button type="button" onClick={() => stepExcelFind(1)} aria-label={t("sheetEditorUi.next")} title={t("sheetEditorUi.nextShortcut")}><ChevronDown size={12} /></button>
            </>
          )}
          {findQuery && (
            <button
              type="button"
              onClick={() => { setFindQuery(""); setFindMatches([]); setFindIndex(0); }}
              aria-label={t("sheetEditorUi.clearFind")}
            >
              <X size={12} />
            </button>
          )}
        </label>
        {canEdit && !loading && !loadError && (
          <>
            <span className="mx-1 h-5 w-px bg-app-border" />
            <button
              type="button"
              className={cn(
                "excel-tool font-medium text-indigo-600 dark:text-indigo-300",
                showAiAssistant && "bg-indigo-500/12",
              )}
              onClick={() => setShowAiAssistant((v) => !v)}
              aria-expanded={showAiAssistant}
              title={t("sheetEditorUi.aiTitle")}
            >
              <Sparkles size={14} />{t("sheetEditorUi.aiAssistant")}
            </button>
          </>
        )}
      </div>

      <div className="relative min-h-0 flex-1">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-app-bg text-tx-tertiary">
            <Loader2 className="mr-2 animate-spin" size={18} />{t("sheetEditorUi.excelLoading")}
          </div>
        )}
        {loadError && !loading && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 text-tx-secondary">
            <FileSpreadsheet size={28} />
            <span>{localizeSheetMessage(loadError.message, t) || t("sheetEditorUi." + loadError.kind)}</span>
            <button className="rounded-md border border-app-border px-3 py-1.5 text-sm" onClick={() => setReloadKey((value) => value + 1)}>{t("sheetEditorUi.reload")}</button>
          </div>
        )}
        <div ref={containerRef} className="h-full w-full" />
      </div>
      <style>{`
        .excel-tool { display:inline-flex;align-items:center;gap:4px;border-radius:6px;padding:5px 8px;font-size:12px;color:var(--text-secondary); }
        .excel-tool:hover:not(:disabled) { background:var(--app-hover);color:var(--text-primary); }
        .excel-tool:disabled { opacity:.35;cursor:not-allowed; }
        .excel-find { display:flex;min-height:28px;min-width:190px;align-items:center;gap:5px;border:1px solid var(--app-border);border-radius:6px;background:var(--app-bg);padding:0 7px;color:var(--text-tertiary); }
        .excel-find input { min-width:0;flex:1;background:transparent;font-size:12px;color:var(--text-primary);outline:none; }
        .excel-find button { display:flex;align-items:center;justify-content:center;border-radius:4px;padding:2px; }
        .excel-find button:hover { background:var(--app-hover);color:var(--text-primary); }
      `}</style>
    </section>
    {showAiAssistant && canEdit && !loading && !loadError && (
      <EditorAgentPanel
        key={`excel-ai-${noteId}`}
        note={excelVirtualNote}
        editor={() => excelEditorHandle}
        onClose={() => setShowAiAssistant(false)}
      />
    )}
    </div>
  );
}
