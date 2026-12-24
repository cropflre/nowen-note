import React, { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { formatAppDateTime, formatAppTime } from "@/lib/dateTime";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  FolderOpen,
  FolderSync,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  SkipForward,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { confirm } from "@/components/ui/confirm";
import { runFolderSyncOnce } from "@/lib/folderSyncRunner";
import { openNoteAppPath } from "@/lib/noteDeepLink";
import {
  getFolderSyncPreferences,
  pushFolderSyncPreferences,
  sanitizeFolderSyncExcludePatterns,
  type FolderSyncPreferences,
} from "@/lib/folderSyncPreferences";
import type {
  FolderSyncConfig,
  FolderSyncIndexItem,
  FolderSyncLogItem,
  FolderSyncScanResult,
} from "@/lib/desktopBridge";

const FILE_TYPES = [".md", ".markdown", ".txt", ".html", ".htm", ".pdf", ".docx"];
const INTERVALS: Array<{ value: number | null; label: string }> = [
  { value: null, label: "folderSync.intervalManual" },
  { value: 10, label: "folderSync.interval10m" },
  { value: 30, label: "folderSync.interval30m" },
  { value: 60, label: "folderSync.interval1h" },
  { value: 360, label: "folderSync.interval6h" },
  { value: 1440, label: "folderSync.interval1d" },
];

type NotebookOption = { id: string; name: string; scope: string; scopeKey?: string };
function notebookLabel(t: TFunction, option: NotebookOption): string {
  return `${option.scopeKey ? t(option.scopeKey) : option.scope} / ${option.name}`;
}
type IndexFilter = "all" | "conflict" | "error" | "skipped" | "deleted";

function getFolderSync() {
  return (window as any).nowenDesktop?.folderSync as import("@/lib/desktopBridge").FolderSyncAPI | undefined;
}

function isDesktop(): boolean {
  return !!(window as any).nowenDesktop?.isDesktop && !!getFolderSync();
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function statusLabel(t: TFunction, status: string): string {
  return t(`folderSyncUi.statuses.${status}`, { defaultValue: status });
}

function conflictPolicyLabel(t: TFunction, policy: FolderSyncPreferences["conflictPolicy"]): string {
  return t(`folderSyncUi.conflictPolicies.${policy}`, { defaultValue: t("folderSyncUi.conflictPolicies.protect") });
}

// Keep filesystem paths and original diagnostics intact. Known fixed errors use localized UI copy.
function syncErrorLabel(t: TFunction, value: string): string {
  const messages: Record<string, string> = {
    "未配置目标笔记本": "noTarget",
    "文件夹同步仅桌面端可用": "desktopOnly",
    "扫描失败": "scanFailed",
    "获取待同步文件失败": "pendingFailed",
    "Nowen 笔记存在本地编辑": "localEdits",
    "同步失败": "syncFailed",
    "读取附件失败": "readAttachmentFailed",
    "已保留 Nowen 编辑并停止跟踪该源文件": "detachedMessage",
    "SYNC_CONFLICT:排除规则已达到上限，无法安全停止跟踪；请先删除一条排除规则": "excludeLimit",
  };
  if (Object.hasOwn(messages, value)) return t(`folderSyncUi.${messages[value]}`);
  const templates: Array<[RegExp, string]> = [
    [/^删除策略执行失败: (.+)$/, "deletePolicyFailed"],
    [/^停止跟踪失败: (.+)$/, "detachFailed"],
    [/^SYNC_CONFLICT:(.+)$/, "conflictDetails"],
  ];
  for (const [pattern, key] of templates) {
    const match = value.match(pattern);
    if (match) return t(`folderSyncUi.${key}`, { detail: syncErrorLabel(t, match[1]) });
  }
  return value;
}

function StatusIcon({ status }: { status: string }) {
  if (status === "conflict") return <ShieldAlert size={12} className="text-amber-500" />;
  if (status === "error" || status === "deleted") return <XCircle size={12} className={status === "error" ? "text-red-500" : "text-orange-500"} />;
  if (status === "skipped") return <SkipForward size={12} className="text-zinc-400" />;
  if (status === "new") return <Plus size={12} className="text-emerald-500" />;
  if (status === "changed" || status === "renamed") return <AlertTriangle size={12} className="text-amber-500" />;
  return <CheckCircle2 size={12} className="text-emerald-500" />;
}

function parsePatterns(value: string): string[] {
  return sanitizeFolderSyncExcludePatterns(value.split(/[\n,]/));
}

function ConfigCard({
  config,
  notebookOptions,
  busy,
  scanResult,
  onRun,
  onRemove,
  onSave,
  onOpenNote,
}: {
  config: FolderSyncConfig;
  notebookOptions: NotebookOption[];
  busy: boolean;
  scanResult: FolderSyncScanResult | null;
  onRun: () => Promise<void>;
  onRemove: () => Promise<void>;
  onSave: (basic: Partial<FolderSyncConfig>, preferences: FolderSyncPreferences) => Promise<void>;
  onOpenNote: (noteId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const configWithAdvanced = config as FolderSyncConfig & Partial<FolderSyncPreferences>;
  const [editing, setEditing] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [logs, setLogs] = useState<FolderSyncLogItem[]>([]);
  const [index, setIndex] = useState<FolderSyncIndexItem[]>([]);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [filter, setFilter] = useState<IndexFilter>("all");

  const [targetNotebookId, setTargetNotebookId] = useState(config.targetNotebookId || "");
  const [includeSubfolders, setIncludeSubfolders] = useState(config.includeSubfolders);
  const [fileTypes, setFileTypes] = useState(config.fileTypes);
  const [enabled, setEnabled] = useState(config.enabled);
  const [intervalMinutes, setIntervalMinutes] = useState<number | null>(config.intervalMinutes ?? null);
  const [preferences, setPreferences] = useState<FolderSyncPreferences>(() =>
    getFolderSyncPreferences(config.folderId, configWithAdvanced),
  );
  const [excludeText, setExcludeText] = useState(() => preferences.excludePatterns.join("\n"));

  useEffect(() => {
    setTargetNotebookId(config.targetNotebookId || "");
    setIncludeSubfolders(config.includeSubfolders);
    setFileTypes(config.fileTypes);
    setEnabled(config.enabled);
    setIntervalMinutes(config.intervalMinutes ?? null);
    const next = getFolderSyncPreferences(config.folderId, config as FolderSyncConfig & Partial<FolderSyncPreferences>);
    setPreferences(next);
    setExcludeText(next.excludePatterns.join("\n"));
  }, [config]);

  const stats = (scanResult?.ok ? scanResult : config.lastScanStats) as any;
  const targetOption = notebookOptions.find((option) => option.id === config.targetNotebookId);
  const targetLabel = targetOption ? notebookLabel(t, targetOption) : t("folderSyncUi.notSelected");

  const counts = useMemo(() => {
    const result: Record<IndexFilter, number> = { all: index.length, conflict: 0, error: 0, skipped: 0, deleted: 0 };
    for (const item of index) {
      if (item.status in result) result[item.status as IndexFilter] += 1;
    }
    return result;
  }, [index]);

  const filteredIndex = useMemo(
    () => filter === "all" ? index : index.filter((item) => item.status === filter),
    [filter, index],
  );

  const loadDetails = useCallback(async () => {
    const bridge = getFolderSync();
    if (!bridge) return;
    setDetailsLoading(true);
    try {
      const [nextIndex, nextLogs] = await Promise.all([
        bridge.getIndex(config.folderId),
        bridge.getLogs(config.folderId),
      ]);
      setIndex(Array.isArray(nextIndex) ? nextIndex : []);
      setLogs(Array.isArray(nextLogs) ? nextLogs : []);
    } finally {
      setDetailsLoading(false);
    }
  }, [config.folderId]);

  const toggleDetails = async () => {
    const next = !detailsOpen;
    setDetailsOpen(next);
    if (next) await loadDetails();
  };

  const save = async () => {
    const nextPreferences: FolderSyncPreferences = {
      ...preferences,
      excludePatterns: parsePatterns(excludeText),
    };
    await onSave({
      targetNotebookId: targetNotebookId || null,
      includeSubfolders,
      fileTypes,
      enabled: !!targetNotebookId && enabled,
      intervalMinutes,
    }, nextPreferences);
    setPreferences(nextPreferences);
    setExcludeText(nextPreferences.excludePatterns.join("\n"));
    setEditing(false);
  };

  return (
    <article className="overflow-hidden rounded-2xl border border-app-border/80 bg-app-elevated/80 shadow-xs backdrop-blur-sm transition-all hover:border-emerald-400/40 hover:shadow-sm">
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-lime-500/18 to-emerald-500/18 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-300">
                <FolderOpen size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <h4 className="truncate text-sm font-bold text-tx-primary" title={config.folderPath}>{config.folderPath}</h4>
                <p className="mt-0.5 truncate text-xs text-tx-secondary">{t("folderSyncUi.targetSummary", { target: targetLabel })}</p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
              <span className={cn(
                "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold",
                config.enabled
                  ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                  : "bg-app-hover/90 text-tx-tertiary",
              )}>
                <span className={cn("h-1.5 w-1.5 rounded-full", config.enabled ? "bg-emerald-500" : "bg-tx-tertiary")} />
                {t(config.enabled ? "folderSync.enabled" : "folderSync.disabled")}
              </span>
              <span className="rounded-full bg-app-surface px-2.5 py-0.5 font-medium text-tx-secondary ring-1 ring-app-border/60">
                {t(INTERVALS.find((item) => item.value === (config.intervalMinutes ?? null))?.label || "folderSyncUi.custom")}
              </span>
              <span className="rounded-full bg-app-surface px-2.5 py-0.5 font-medium text-tx-secondary ring-1 ring-app-border/60">
                {t("folderSyncUi.conflictSummary", { policy: conflictPolicyLabel(t, preferences.conflictPolicy) })}
              </span>
              <span className="rounded-full bg-app-surface px-2.5 py-0.5 font-medium text-tx-secondary ring-1 ring-app-border/60">
                {t("folderSyncUi.deletionSummary", { policy: t(`folderSyncUi.deletionPolicies.${preferences.deletionPolicy}`) })}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onRun}
              disabled={busy}
              className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-2 text-emerald-600 transition-all hover:-translate-y-0.5 hover:bg-emerald-500/15 disabled:translate-y-0 disabled:opacity-50 dark:text-emerald-300"
              title={t("folderSyncUi.scanNow")}
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
            </button>
            <button
              type="button"
              onClick={() => setEditing((value) => !value)}
              className="rounded-xl border border-app-border/75 bg-app-surface p-2 text-tx-secondary transition-all hover:border-emerald-400/40 hover:text-tx-primary"
              title={t("folderSync.editConfig")}
            >
              {editing ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
            <button
              type="button"
              onClick={onRemove}
              disabled={busy}
              className="rounded-xl p-2 text-tx-tertiary transition-colors hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-50"
              title={t("folderSyncUi.removeFolder")}
            >
              <Trash2 size={15} />
            </button>
          </div>
        </div>

        {(config.lastScanAt || config.lastSyncedAt) && (
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-tx-tertiary">
            {config.lastScanAt && <span><Clock size={11} className="mr-1 inline" />{t("folderSyncUi.scanTime", { date: formatAppDateTime(config.lastScanAt, undefined, undefined, locale) })}</span>}
            {config.lastSyncedAt && <span><CheckCircle2 size={11} className="mr-1 inline text-emerald-500" />{t("folderSyncUi.syncTime", { date: formatAppDateTime(config.lastSyncedAt, undefined, undefined, locale) })}</span>}
          </div>
        )}

        {stats && (
          <div className="mt-3.5 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {[
              ["folderSyncUi.fileCount", stats.total || 0, "text-tx-primary"],
              ["folderSync.statAdded", stats.added || 0, "text-emerald-600 dark:text-emerald-400"],
              ["folderSync.statChanged", stats.changed || 0, "text-amber-600 dark:text-amber-400"],
              ["folderSync.statDeleted", stats.deleted || 0, "text-orange-600 dark:text-orange-400"],
              ["folderSync.statSkipped", stats.skipped || 0, "text-tx-secondary"],
              ["folderSync.statErrors", stats.errors || 0, "text-rose-600 dark:text-rose-400"],
            ].map(([label, value, color]) => (
              <div key={String(label)} className="rounded-xl border border-app-border/60 bg-app-surface/75 px-2.5 py-2 text-center">
                <div className={cn("text-sm font-bold tabular-nums", String(color))}>{value}</div>
                <div className="mt-0.5 text-[10px] font-medium text-tx-tertiary">{t(String(label))}</div>
              </div>
            ))}
          </div>
        )}

        <button
          type="button"
          onClick={toggleDetails}
          className="mt-3.5 inline-flex items-center gap-1.5 rounded-xl bg-app-surface/80 px-3 py-1.5 text-xs font-semibold text-tx-secondary ring-1 ring-app-border/70 transition-all hover:border-emerald-400/40 hover:text-emerald-600 dark:hover:text-emerald-300"
        >
          <FileText size={13} />{t(detailsOpen ? "folderSyncUi.hideReport" : "folderSyncUi.showReport")}
        </button>
      </div>

      {editing && (
        <div className="space-y-4 border-t border-app-border/70 bg-app-surface/55 p-5">
          <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-3.5 text-xs leading-5 text-amber-800 dark:text-amber-200">
            <div className="mb-1 flex items-center gap-2 font-semibold"><ShieldAlert size={14} />{t("folderSyncUi.oneWayTitle")}</div>
            {t("folderSyncUi.oneWayDescription")}
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-tx-secondary">{t("folderSyncUi.targetNotebook")}</span>
            <select
              value={targetNotebookId}
              onChange={(event) => setTargetNotebookId(event.target.value)}
              className="w-full rounded-xl border border-app-border/80 bg-app-elevated px-3.5 py-2.5 text-sm text-tx-primary outline-none transition focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/15"
            >
              <option value="">{t("folderSyncUi.selectNotebook")}</option>
              {notebookOptions.map((option) => <option key={option.id} value={option.id}>{notebookLabel(t, option)}</option>)}
            </select>
          </label>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-tx-secondary">{t("folderSyncUi.scanInterval")}</span>
              <select
                value={intervalMinutes ?? ""}
                onChange={(event) => setIntervalMinutes(event.target.value ? Number(event.target.value) : null)}
                className="w-full rounded-xl border border-app-border/80 bg-app-elevated px-3.5 py-2.5 text-sm text-tx-primary outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/15"
              >
                {INTERVALS.map((item) => <option key={String(item.value)} value={item.value ?? ""}>{t(item.label)}</option>)}
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-tx-secondary">{t("folderSyncUi.editConflict")}</span>
              <select
                value={preferences.conflictPolicy}
                onChange={(event) => setPreferences((current) => ({ ...current, conflictPolicy: event.target.value as FolderSyncPreferences["conflictPolicy"] }))}
                className="w-full rounded-xl border border-app-border/80 bg-app-elevated px-3.5 py-2.5 text-sm text-tx-primary outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/15"
              >
                <option value="protect">{t("folderSyncUi.protectOption")}</option>
                <option value="copy">{t("folderSyncUi.copyOption")}</option>
                <option value="overwrite">{t("folderSyncUi.overwriteOption")}</option>
                <option value="detach">{t("folderSyncUi.detachOption")}</option>
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-tx-secondary">{t("folderSyncUi.sourceDeleted")}</span>
              <select
                value={preferences.deletionPolicy}
                onChange={(event) => setPreferences((current) => ({ ...current, deletionPolicy: event.target.value as FolderSyncPreferences["deletionPolicy"] }))}
                className="w-full rounded-xl border border-app-border/80 bg-app-elevated px-3.5 py-2.5 text-sm text-tx-primary outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/15"
              >
                <option value="keep">{t("folderSyncUi.keepNote")}</option>
                <option value="trash">{t("folderSyncUi.trashNote")}</option>
                <option value="detach">{t("folderSyncUi.detachNote")}</option>
              </select>
            </label>
            <div className="space-y-2.5 rounded-xl border border-app-border/80 bg-app-elevated/85 p-3.5">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-tx-primary">
                <input type="checkbox" checked={includeSubfolders} onChange={(event) => setIncludeSubfolders(event.target.checked)} className="h-3.5 w-3.5 rounded accent-emerald-600" />{t("folderSync.includeSubfolders")}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-tx-primary">
                <input type="checkbox" checked={preferences.preserveHierarchy} disabled={!includeSubfolders}
                  onChange={(event) => setPreferences((current) => ({ ...current, preserveHierarchy: event.target.checked }))} className="h-3.5 w-3.5 rounded accent-emerald-600" />
                {t("folderSyncUi.preserveHierarchy")}
              </label>
              {preferences.preserveHierarchy && (
                <p className="text-[11px] leading-5 text-amber-600 dark:text-amber-400">
                  {t("folderSyncUi.hierarchyHint")}
                </p>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-tx-primary">
                <input type="checkbox" checked={preferences.extractAttachmentText} onChange={(event) => setPreferences((current) => ({ ...current, extractAttachmentText: event.target.checked }))} className="h-3.5 w-3.5 rounded accent-emerald-600" />{t("folderSyncUi.extractText")}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-tx-primary">
                <input type="checkbox" checked={enabled} disabled={!targetNotebookId} onChange={(event) => setEnabled(event.target.checked)} className="h-3.5 w-3.5 rounded accent-emerald-600" />{t("folderSyncUi.autoSync")}
              </label>
            </div>
          </div>

          <div>
            <div className="mb-2 text-xs font-semibold text-tx-secondary">{t("folderSync.fileTypes")}</div>
            <div className="flex flex-wrap gap-2">
              {FILE_TYPES.map((extension) => (
                <button
                  key={extension}
                  type="button"
                  onClick={() => setFileTypes((current) => current.includes(extension) ? current.filter((item) => item !== extension) : [...current, extension])}
                  className={cn(
                    "rounded-full border px-3 py-1 font-mono text-xs font-medium transition-all",
                    fileTypes.includes(extension)
                      ? "border-emerald-500/45 bg-emerald-500/12 text-emerald-700 shadow-2xs dark:text-emerald-300"
                      : "border-app-border/80 bg-app-elevated text-tx-tertiary hover:border-emerald-400/40 hover:text-tx-primary",
                  )}
                >
                  {extension}
                </button>
              ))}
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-tx-secondary">{t("folderSyncUi.excludePatterns")}</span>
            <textarea
              value={excludeText}
              onChange={(event) => setExcludeText(event.target.value)}
              rows={4}
              placeholder={t("folderSyncUi.patternExample") + "\n**/draft/**\n*.tmp\nprivate-*"}
              className="w-full resize-y rounded-xl border border-app-border/80 bg-app-elevated px-3.5 py-2.5 font-mono text-xs text-tx-primary outline-none transition focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/15"
            />
            <span className="text-[11px] leading-relaxed text-tx-tertiary">{t("folderSyncUi.excludeHint")}</span>
          </label>

          <button
            type="button"
            onClick={save}
            disabled={busy || !fileTypes.length}
            className="inline-flex shrink-0 whitespace-nowrap items-center gap-2 rounded-xl bg-gradient-to-r from-lime-500 via-emerald-500 to-teal-500 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-emerald-500/20 transition-all hover:-translate-y-0.5 hover:shadow-md disabled:translate-y-0 disabled:opacity-50"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}{t("folderSyncUi.savePolicy")}
          </button>
        </div>
      )}

      {detailsOpen && (
        <div className="space-y-4 border-t border-app-border/70 bg-app-surface/40 p-5">
          {detailsLoading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-tx-tertiary"><Loader2 size={14} className="animate-spin text-emerald-500" />{t("folderSyncUi.loadingReport")}</div>
          ) : (
            <>
              <div>
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <h5 className="text-xs font-bold text-tx-secondary">{t("folderSyncUi.fileStatuses", { count: index.length })}</h5>
                  <div className="flex flex-wrap gap-1">
                    {(["all", "conflict", "error", "skipped", "deleted"] as IndexFilter[]).map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => setFilter(item)}
                        className={cn(
                          "rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all",
                          filter === item
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : "text-tx-tertiary hover:bg-app-hover hover:text-tx-primary",
                        )}
                      >
                        {item === "all" ? t("folderSync.filterAll") : statusLabel(t, item)} {counts[item] || ""}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto rounded-xl border border-app-border/80 bg-app-elevated/85">
                  {filteredIndex.length === 0 ? <p className="p-4 text-center text-xs text-tx-tertiary">{t("folderSyncUi.noMatches")}</p> : filteredIndex.map((item) => (
                    <div key={item.relativePath} className="group flex items-center gap-2 border-b border-app-border/60 px-3.5 py-2.5 text-xs last:border-0 hover:bg-app-hover/40">
                      <StatusIcon status={item.status} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-tx-primary" title={item.relativePath}>{item.relativePath}</div>
                        {item.error && <div className="truncate text-[10px] text-rose-500" title={syncErrorLabel(t, item.error)}>{syncErrorLabel(t, item.error)}</div>}
                      </div>
                      <span className="shrink-0 rounded-full bg-app-surface px-2 py-0.5 text-[10px] font-medium text-tx-secondary">{statusLabel(t, item.status)}</span>
                      <span className="w-14 shrink-0 text-right tabular-nums text-[10px] text-tx-tertiary">{formatBytes(item.size || 0)}</span>
                      {item.noteId && (
                        <button type="button" onClick={() => onOpenNote(item.noteId!)} className="rounded-lg p-1.5 text-emerald-600 opacity-75 transition-all hover:bg-emerald-500/12 hover:opacity-100 dark:text-emerald-300" title={t("folderSyncUi.openLinkedNote")}><ExternalLink size={12} /></button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h5 className="mb-2 text-xs font-bold text-tx-secondary">{t("folderSync.recentLogs")}</h5>
                <div className="max-h-40 overflow-y-auto rounded-xl border border-app-border/70 bg-app-elevated/85 p-3 font-mono text-[10px]">
                  {logs.length === 0 ? <p className="p-1 text-tx-tertiary">{t("folderSync.noLogs")}</p> : logs.slice().reverse().slice(0, 30).map((log) => (
                    <div key={log.id} className="flex gap-2 py-1">
                      <span className="shrink-0 text-tx-tertiary">{formatAppTime(log.createdAt, undefined, undefined, locale)}</span>
                      <span className={cn("shrink-0 font-semibold", log.type.includes("failed") || log.type === "error" ? "text-rose-500" : log.type.includes("warn") ? "text-amber-500" : "text-emerald-600 dark:text-emerald-400")}>[{log.type}]</span>
                      <span className="break-all text-tx-secondary">{log.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </article>
  );
}

export default function FolderSyncSettings() {
  const { t } = useTranslation();
  const [configs, setConfigs] = useState<FolderSyncConfig[]>([]);
  const [notebookOptions, setNotebookOptions] = useState<NotebookOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [lastScanResults, setLastScanResults] = useState<Record<string, FolderSyncScanResult>>({});

  const loadConfigs = useCallback(async () => {
    const bridge = getFolderSync();
    if (!bridge) return;
    try {
      setConfigs(await bridge.getConfigs());
    } catch (error) {
      console.warn("[FolderSyncSettings] unable to load configs", error);
    }
  }, []);

  const loadNotebookOptions = useCallback(async () => {
    const options: NotebookOption[] = [];
    const seen = new Set<string>();
    const add = (items: Array<{ id: string; name: string }>, scope: string, scopeKey?: string) => {
      for (const notebook of items || []) {
        if (!notebook?.id || seen.has(notebook.id)) continue;
        seen.add(notebook.id);
        options.push({ id: notebook.id, name: notebook.name, scope, scopeKey });
      }
    };

    try {
      const personal = await api.getNotebooks("personal");
      add(personal, "", "folderSyncUi.personalSpace");
    } catch {
      try { add(await api.getNotebooks(), "", "folderSyncUi.currentSpace"); } catch { /* ignore */ }
    }
    try {
      const workspaces = await api.getWorkspaces();
      for (const workspace of workspaces) {
        try { add(await api.getNotebooks(workspace.id), workspace.name); } catch { /* one inaccessible workspace must not block others */ }
      }
    } catch { /* workspace list is optional */ }
    setNotebookOptions(options);
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    await Promise.all([loadConfigs(), loadNotebookOptions()]);
    setLoading(false);
  }, [loadConfigs, loadNotebookOptions]);

  useEffect(() => { void reload(); }, [reload]);

  const selectFolder = async () => {
    const bridge = getFolderSync();
    if (!bridge) return;
    if (!notebookOptions.length) {
      toast.error(t("folderSyncUi.requireWritableNotebook"));
      return;
    }
    const selected = await bridge.selectFolder();
    if (selected.cancelled || !selected.path) return;
    if (configs.some((config) => config.folderPath === selected.path)) {
      toast.error(t("folderSync.duplicatePath"));
      return;
    }

    setBusyKey("create");
    try {
      const result = await bridge.saveConfig({
        folderPath: selected.path,
        targetNotebookId: notebookOptions[0].id,
        includeSubfolders: true,
        fileTypes: [".md", ".txt", ".html", ".pdf", ".docx"],
        enabled: false,
        intervalMinutes: null,
      });
      if (!result.ok) throw new Error(result.error || t("folderSyncUi.createFailed"));
      const preferences = getFolderSyncPreferences(result.config.folderId, result.config as any);
      await pushFolderSyncPreferences(bridge, result.config.folderId, preferences);
      await loadConfigs();
      toast.success(t("folderSyncUi.configAdded"));
    } catch (error: any) {
      toast.error(error?.message ? syncErrorLabel(t, String(error.message)) : t("folderSyncUi.createFailed"));
    } finally {
      setBusyKey(null);
    }
  };

  const runNow = async (folderId: string) => {
    setBusyKey(`run:${folderId}`);
    try {
      const result = await runFolderSyncOnce(folderId, { reason: "manual" });
      if (result.scanResult?.ok) setLastScanResults((current) => ({ ...current, [folderId]: result.scanResult! }));
      if (!result.ok) throw new Error(result.error || t("folderSyncUi.syncFailed"));
      const message = t("folderSyncUi.syncSummary", { imported: result.imported, updated: result.updated, deleted: result.deleted, detached: result.detached, skipped: result.skipped, conflicts: result.conflicts, failed: result.failed });
      if (result.conflicts || result.failed) toast.warning(message);
      else toast.success(message);
      await loadConfigs();
    } catch (error: any) {
      toast.error(error?.message ? syncErrorLabel(t, String(error.message)) : t("folderSyncUi.syncFailed"));
    } finally {
      setBusyKey(null);
    }
  };

  const save = async (folderId: string, basic: Partial<FolderSyncConfig>, preferences: FolderSyncPreferences) => {
    const bridge = getFolderSync();
    if (!bridge) return;
    setBusyKey(`save:${folderId}`);
    try {
      const result = await bridge.saveConfig({ folderId, ...basic });
      if (!result.ok) throw new Error(result.error || t("folderSyncUi.saveFailed"));
      await pushFolderSyncPreferences(bridge, folderId, preferences);
      await loadConfigs();
      toast.success(t("folderSyncUi.configSaved"));
    } catch (error: any) {
      toast.error(error?.message ? syncErrorLabel(t, String(error.message)) : t("folderSyncUi.saveFailed"));
      throw error;
    } finally {
      setBusyKey(null);
    }
  };

  const remove = async (folderId: string) => {
    if (!await confirm({ title: t("folderSyncUi.removeConfirmTitle"), description: t("folderSyncUi.removeConfirmDescription"), danger: true })) return;
    const bridge = getFolderSync();
    if (!bridge) return;
    setBusyKey(`remove:${folderId}`);
    try {
      await bridge.removeConfig(folderId);
      await loadConfigs();
      toast.success(t("folderSyncUi.configRemoved"));
    } finally {
      setBusyKey(null);
    }
  };

  if (!isDesktop()) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-app-border/80 bg-app-elevated/60 px-6 py-14 text-center backdrop-blur-sm">
        <motion.span
          whileHover={{ rotate: [0, -10, 10, 0], scale: 1.08 }}
          transition={{ duration: 0.45 }}
          className="mb-3.5 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-lime-500/20 via-emerald-400/18 to-teal-500/20 text-emerald-600 shadow-xs ring-1 ring-emerald-500/20 dark:text-emerald-300"
        >
          <FolderSync size={26} />
        </motion.span>
        <p className="text-sm font-bold text-tx-primary">{t("folderSyncUi.desktopOnly")}</p>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-tx-secondary">{t("folderSyncUi.desktopBoundary")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="relative overflow-hidden rounded-2xl border border-app-border/80 bg-gradient-to-br from-lime-500/[0.08] via-app-elevated/85 to-emerald-500/[0.07] p-5 shadow-xs backdrop-blur-sm">
        <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-emerald-400/15 blur-2xl" />
        <div className="relative flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3.5">
            <motion.span
              whileHover={{ rotate: [0, -10, 10, 0], scale: 1.08 }}
              transition={{ duration: 0.45 }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-lime-500/20 via-emerald-400/18 to-teal-500/20 text-emerald-600 shadow-xs ring-1 ring-emerald-500/25 dark:text-emerald-300"
            >
              <FolderSync size={20} />
            </motion.span>
            <div>
              <h3 className="text-base font-bold tracking-tight text-tx-primary">{t("folderSyncUi.title")}</h3>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-tx-secondary">
                {t("folderSyncUi.description")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={selectFolder}
            disabled={busyKey === "create"}
            className="inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-lime-500 via-emerald-500 to-teal-500 px-4 py-2.5 text-xs font-semibold text-white shadow-sm shadow-emerald-500/20 transition-all hover:-translate-y-0.5 hover:shadow-md disabled:translate-y-0 disabled:opacity-50"
          >
            {busyKey === "create" ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}{t("folderSyncUi.addFolder")}
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-sky-500/25 bg-sky-500/[0.06] px-4 py-3 text-xs leading-relaxed text-sky-800 dark:text-sky-200">
        {t("folderSyncUi.safetyBoundary")}
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-app-border/70 bg-app-elevated/60 py-12 text-sm text-tx-tertiary">
          <Loader2 size={16} className="animate-spin text-emerald-500" />{t("folderSyncUi.loadingConfigs")}
        </div>
      ) : configs.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed border-app-border/80 bg-app-elevated/55 px-6 py-12 text-center">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-300">
            <FolderOpen size={24} />
          </span>
          <p className="text-sm font-bold text-tx-primary">{t("folderSync.noConfigs")}</p>
          <p className="mt-1 text-xs text-tx-secondary">{t("folderSyncUi.noConfigsHint")}</p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {configs.map((config) => (
            <ConfigCard
              key={config.folderId}
              config={config}
              notebookOptions={notebookOptions}
              busy={busyKey?.includes(config.folderId) === true}
              scanResult={lastScanResults[config.folderId] || null}
              onRun={() => runNow(config.folderId)}
              onRemove={() => remove(config.folderId)}
              onSave={(basic, preferences) => save(config.folderId, basic, preferences)}
              onOpenNote={(noteId) => {
                window.dispatchEvent(new CustomEvent("nowen:close-settings"));
                openNoteAppPath(noteId);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
