import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCopy,
  Download,
  FileWarning,
  Info,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import {
  clearClientErrorLogs,
  getClientErrorLogs,
  subscribeClientErrorLogs,
  type ClientErrorLogEntry,
} from "@/lib/clientErrorLog";
import {
  logsApi,
  type LogScope,
  type LogsStatsResponse,
  type OperationLogEntry,
  type ServerErrorLogEntry,
} from "@/lib/logsApi";
import { PlayfulSegmentedControl, SettingsBentoCard } from "./shell/SettingsVisualKit";

type LogsViewTab = "errors" | "operations" | "client";

const PAGE_SIZE = 30;

const OPERATION_CATEGORIES = [
  "auth",
  "note",
  "note_transfer",
  "notebook",
  "notebook_publication",
  "tag",
  "task",
  "share",
  "ai",
  "plugin",
  "system",
] as const;

export interface LogsSettingsPanelProps {
  isAdmin: boolean;
}

function parseUtcTimestamp(raw: string): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatLogTime(raw: string): string {
  const date = parseUtcTimestamp(raw);
  if (!date) return raw || "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDetailsPretty(raw: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fallback below */
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function LevelBadge({ level, label }: { level: string; label: string }) {
  const style =
    level === "fatal" || level === "error"
      ? "bg-rose-500/12 text-rose-600 ring-rose-500/25 dark:bg-rose-500/15 dark:text-rose-300"
      : level === "warn"
        ? "bg-amber-500/12 text-amber-700 ring-amber-500/25 dark:bg-amber-500/15 dark:text-amber-300"
        : "bg-sky-500/12 text-sky-700 ring-sky-500/25 dark:bg-sky-500/15 dark:text-sky-300";

  const Icon =
    level === "fatal" || level === "error"
      ? AlertCircle
      : level === "warn"
        ? AlertTriangle
        : Info;

  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset", style)}>
      <Icon className="h-3 w-3 shrink-0" />
      <span>{label}</span>
    </span>
  );
}

export default function LogsSettingsPanel({ isAdmin }: LogsSettingsPanelProps) {
  const { t } = useTranslation();
  const localOnly = isMobileLocalMode();

  const [activeView, setActiveView] = useState<LogsViewTab>(localOnly ? "client" : "errors");
  const [scope, setScope] = useState<LogScope>("mine");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [levelFilter, setLevelFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [page, setPage] = useState(0);

  const [stats, setStats] = useState<LogsStatsResponse | null>(null);
  const [errorLogs, setErrorLogs] = useState<ServerErrorLogEntry[]>([]);
  const [errorTotal, setErrorTotal] = useState(0);
  const [operationLogs, setOperationLogs] = useState<OperationLogEntry[]>([]);
  const [operationTotal, setOperationTotal] = useState(0);
  const [clientLogs, setClientLogs] = useState<ClientErrorLogEntry[]>(() => getClientErrorLogs());

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [reportedClientIds, setReportedClientIds] = useState<Record<string, boolean>>({});

  // Cleanup drawer state (admin only)
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupTarget, setCleanupTarget] = useState<"all" | "errors" | "operations">("all");
  const [cleanupDays, setCleanupDays] = useState<number>(30);
  const [cleaning, setCleaning] = useState(false);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  // Subscribe to live client error log updates
  useEffect(() => {
    setClientLogs(getClientErrorLogs());
    return subscribeClientErrorLogs(() => {
      setClientLogs(getClientErrorLogs());
    });
  }, []);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Keep scope valid when switching tabs or role changes
  useEffect(() => {
    if (!isAdmin && scope !== "mine") {
      setScope("mine");
    } else if (activeView === "operations" && scope === "system") {
      setScope("all");
    }
  }, [activeView, isAdmin, scope]);

  const effectiveStatsScope: "mine" | "all" = isAdmin && scope !== "mine" ? "all" : "mine";

  const fetchData = useCallback(async () => {
    if (localOnly) return;
    setLoading(true);
    setLoadError(null);
    try {
      const statsPromise = logsApi.getStats(effectiveStatsScope);
      if (activeView === "errors") {
        const [statsRes, errorsRes] = await Promise.all([
          statsPromise,
          logsApi.getErrors({
            scope: isAdmin ? scope : "mine",
            level: levelFilter || undefined,
            source: sourceFilter || undefined,
            search: debouncedSearch || undefined,
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
          }),
        ]);
        setStats(statsRes);
        setErrorLogs(errorsRes.logs);
        setErrorTotal(errorsRes.total);
      } else if (activeView === "operations") {
        const [statsRes, opsRes] = await Promise.all([
          statsPromise,
          logsApi.getOperations({
            scope: isAdmin && scope !== "mine" ? "all" : "mine",
            level: levelFilter || undefined,
            category: categoryFilter || undefined,
            search: debouncedSearch || undefined,
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
          }),
        ]);
        setStats(statsRes);
        setOperationLogs(opsRes.logs);
        setOperationTotal(opsRes.total);
      } else {
        const statsRes = await statsPromise;
        setStats(statsRes);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }, [activeView, categoryFilter, debouncedSearch, effectiveStatsScope, isAdmin, levelFilter, localOnly, page, scope, sourceFilter]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const filteredClientLogs = useMemo(() => {
    const q = debouncedSearch.toLowerCase();
    return clientLogs.filter((entry) => {
      if (levelFilter && entry.level !== levelFilter) return false;
      if (sourceFilter && entry.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        entry.message.toLowerCase().includes(q)
        || entry.route.toLowerCase().includes(q)
        || entry.requestId.toLowerCase().includes(q)
        || entry.errorCode.toLowerCase().includes(q)
        || entry.module.toLowerCase().includes(q)
        || entry.details.toLowerCase().includes(q)
      );
    });
  }, [clientLogs, debouncedSearch, levelFilter, sourceFilter]);

  const markCopied = (key: string) => {
    setCopiedKey(key);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleCopyText = async (key: string, text: string, showToast = false) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      markCopied(key);
      if (showToast) toast.success(t("logs.feedback.copySuccess"));
    } else if (showToast) {
      toast.error(t("logs.feedback.copyFailed"));
    }
  };

  const handleCopySummary = async () => {
    const appVersion = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "unknown";
    const lines: string[] = [
      `Nowen Note Diagnostic Summary`,
      `GeneratedAt: ${new Date().toISOString()}`,
      `ClientVersion: ${appVersion}`,
      `View: ${activeView} | Scope: ${isAdmin ? scope : "mine"}`,
      `---`,
    ];

    if (activeView === "errors") {
      for (const item of errorLogs.slice(0, 20)) {
        lines.push(
          `[${formatLogTime(item.createdAt)}] [${item.level.toUpperCase()}] [${item.source}]${item.httpStatus ? ` HTTP ${item.httpStatus}` : ""}${item.route ? ` ${item.method} ${item.route}` : ""}${item.requestId ? ` req=${item.requestId}` : ""} ${item.message}`,
        );
      }
    } else if (activeView === "operations") {
      for (const item of operationLogs.slice(0, 20)) {
        lines.push(
          `[${formatLogTime(item.createdAt)}] [${item.level.toUpperCase()}] [${item.category}] ${item.action}${item.targetId ? ` target=${item.targetType}:${item.targetId}` : ""}`,
        );
      }
    } else {
      for (const item of filteredClientLogs.slice(0, 20)) {
        lines.push(
          `[${formatLogTime(item.createdAt)}] [${item.level.toUpperCase()}] [${item.source}]${item.httpStatus ? ` HTTP ${item.httpStatus}` : ""}${item.route ? ` ${item.route}` : ""}${item.requestId ? ` req=${item.requestId}` : ""} ${item.message}`,
        );
      }
    }

    await handleCopyText("summary", lines.join("\n"), true);
  };

  const handleExportBundle = async () => {
    setExporting(true);
    try {
      const appVersion = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "unknown";
      const serverBundle = localOnly
        ? null
        : await logsApi.exportBundle({ scope: effectiveStatsScope, limit: 300 });

      const bundle = {
        exportedAt: new Date().toISOString(),
        clientVersion: appVersion,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
        server: serverBundle,
        clientErrors: getClientErrorLogs(),
      };

      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      link.href = url;
      link.download = `nowen-logs-${stamp}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success(t("logs.feedback.exportSuccess"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t("logs.feedback.exportFailed", { message: msg }));
    } finally {
      setExporting(false);
    }
  };

  const handleCleanup = async () => {
    setCleaning(true);
    try {
      const res = await logsApi.cleanup({ target: cleanupTarget, retentionDays: cleanupDays });
      toast.success(
        t("logs.cleanupDialog.done", {
          errors: res.deletedErrors,
          operations: res.deletedOperations,
        }),
      );
      setCleanupOpen(false);
      setPage(0);
      await fetchData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t("logs.feedback.cleanupFailed", { message: msg }));
    } finally {
      setCleaning(false);
    }
  };

  const handleReportClientError = async (entry: ClientErrorLogEntry) => {
    try {
      await logsApi.reportClientError({
        level: entry.level,
        module: entry.module,
        message: entry.message,
        details: entry.details,
        requestId: entry.requestId,
        route: entry.route,
        httpStatus: entry.httpStatus,
        errorCode: entry.errorCode,
      });
      setReportedClientIds((prev) => ({ ...prev, [entry.id]: true }));
      toast.success(t("logs.feedback.reportSuccess"));
      void fetchData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t("logs.feedback.reportFailed", { message: msg }));
    }
  };

  const handleSwitchView = (next: LogsViewTab) => {
    setActiveView(next);
    setLevelFilter("");
    setSourceFilter("");
    setCategoryFilter("");
    setExpandedId(null);
    setPage(0);
  };

  const totalCount =
    activeView === "errors"
      ? errorTotal
      : activeView === "operations"
        ? operationTotal
        : filteredClientLogs.length;

  const pageFrom = totalCount === 0 ? 0 : page * PAGE_SIZE + 1;
  const pageTo = Math.min((page + 1) * PAGE_SIZE, totalCount);
  const hasPrev = page > 0;
  const hasNext = (page + 1) * PAGE_SIZE < totalCount;

  const visibleClientLogs = filteredClientLogs.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  return (
    <div className="space-y-4">
      {/* 顶部隐私与权限说明 + 统计卡片 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>{t("logs.privacyNotice")}</span>
        </div>
        {!isAdmin && !localOnly && (
          <span className="text-[11px] opacity-80">{t("logs.userScopeHint")}</span>
        )}
      </div>

      {localOnly && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/8 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
          {t("logs.empty.localOnlyHint")}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <button
          type="button"
          onClick={() => !localOnly && handleSwitchView("errors")}
          disabled={localOnly}
          className={cn(
            "nowen-settings-card rounded-2xl p-3.5 text-left transition-all",
            !localOnly && "cursor-pointer hover:border-rose-400/50",
            activeView === "errors" && "ring-1 ring-rose-500/40",
          )}
        >
          <div className="text-[11px] font-medium text-tx-tertiary">{t("logs.stats.todayErrors")}</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            {localOnly ? "-" : (stats?.errors.todayCount ?? 0)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => !localOnly && handleSwitchView("errors")}
          disabled={localOnly}
          className={cn(
            "nowen-settings-card rounded-2xl p-3.5 text-left transition-all",
            !localOnly && "cursor-pointer hover:border-amber-400/50",
          )}
        >
          <div className="text-[11px] font-medium text-tx-tertiary">{t("logs.stats.totalErrors")}</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-tx-primary">
            {localOnly ? "-" : (stats?.errors.total ?? 0)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => !localOnly && handleSwitchView("operations")}
          disabled={localOnly}
          className={cn(
            "nowen-settings-card rounded-2xl p-3.5 text-left transition-all",
            !localOnly && "cursor-pointer hover:border-sky-400/50",
            activeView === "operations" && "ring-1 ring-sky-500/40",
          )}
        >
          <div className="text-[11px] font-medium text-tx-tertiary">{t("logs.stats.todayOperations")}</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-sky-600 dark:text-sky-400">
            {localOnly ? "-" : (stats?.operations.todayCount ?? 0)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => handleSwitchView("client")}
          className={cn(
            "nowen-settings-card rounded-2xl p-3.5 text-left transition-all cursor-pointer hover:border-violet-400/50",
            activeView === "client" && "ring-1 ring-violet-500/40",
          )}
        >
          <div className="text-[11px] font-medium text-tx-tertiary">{t("logs.stats.clientErrors")}</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-violet-600 dark:text-violet-400">
            {clientLogs.length}
          </div>
        </button>
      </div>

      {/* 主控制卡片 */}
      <SettingsBentoCard spotlight={false} className="p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <PlayfulSegmentedControl<LogsViewTab>
            layoutId="settings-logs-view"
            ariaLabel={t("logs.title")}
            value={activeView}
            onChange={handleSwitchView}
            options={
              localOnly
                ? [{ value: "client", label: t("logs.tabs.client") }]
                : [
                    { value: "errors", label: t("logs.tabs.errors") },
                    { value: "operations", label: t("logs.tabs.operations") },
                    { value: "client", label: `${t("logs.tabs.client")} (${clientLogs.length})` },
                  ]
            }
          />

          {/* 管理员视角切换 */}
          {isAdmin && !localOnly && activeView !== "client" && (
            <PlayfulSegmentedControl<LogScope>
              layoutId="settings-logs-scope"
              ariaLabel={t("logs.scope.all")}
              value={scope}
              onChange={(next) => {
                setScope(next);
                setPage(0);
              }}
              options={
                activeView === "errors"
                  ? [
                      { value: "mine", label: t("logs.scope.mine") },
                      { value: "all", label: t("logs.scope.all") },
                      { value: "system", label: t("logs.scope.system") },
                    ]
                  : [
                      { value: "mine", label: t("logs.scope.mine") },
                      { value: "all", label: t("logs.scope.all") },
                    ]
              }
            />
          )}
        </div>

        {/* 筛选与操作栏 */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tx-tertiary" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t("logs.filters.searchPlaceholder")}
              className="w-full rounded-xl border border-zinc-200/80 bg-white/80 py-1.5 pl-8 pr-7 text-xs text-tx-primary placeholder:text-tx-tertiary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900/70"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                aria-label="clear"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-tx-tertiary hover:text-tx-primary"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* 级别筛选 */}
          <select
            aria-label={t("logs.filters.allLevels")}
            value={levelFilter}
            onChange={(e) => {
              setLevelFilter(e.target.value);
              setPage(0);
            }}
            className="rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900/70"
          >
            <option value="">{t("logs.filters.allLevels")}</option>
            {activeView === "errors" && <option value="fatal">{t("logs.levels.fatal")}</option>}
            <option value="error">{t("logs.levels.error")}</option>
            <option value="warn">{t("logs.levels.warn")}</option>
            {activeView === "operations" && <option value="info">{t("logs.levels.info")}</option>}
          </select>

          {/* 来源 / 分类筛选 */}
          {activeView === "errors" && (
            <select
              aria-label={t("logs.filters.allSources")}
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPage(0);
              }}
              className="rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900/70"
            >
              <option value="">{t("logs.filters.allSources")}</option>
              <option value="http">{t("logs.sources.http")}</option>
              <option value="client">{t("logs.sources.client")}</option>
              <option value="system">{t("logs.sources.system")}</option>
              {isAdmin && <option value="server_console">{t("logs.sources.server_console")}</option>}
            </select>
          )}

          {activeView === "operations" && (
            <select
              aria-label={t("logs.filters.allCategories")}
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setPage(0);
              }}
              className="rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900/70"
            >
              <option value="">{t("logs.filters.allCategories")}</option>
              {OPERATION_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {t(`logs.categories.${cat}`, { defaultValue: cat })}
                </option>
              ))}
            </select>
          )}

          {activeView === "client" && (
            <select
              aria-label={t("logs.filters.allSources")}
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPage(0);
              }}
              className="rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900/70"
            >
              <option value="">{t("logs.filters.allSources")}</option>
              <option value="api_error">{t("logs.sources.api_error")}</option>
              <option value="window_error">{t("logs.sources.window_error")}</option>
              <option value="unhandled_rejection">{t("logs.sources.unhandled_rejection")}</option>
              <option value="react_boundary">{t("logs.sources.react_boundary")}</option>
            </select>
          )}

          {/* 工具按钮 */}
          <div className="flex flex-wrap items-center gap-1.5">
            {!localOnly && activeView !== "client" && (
              <button
                type="button"
                onClick={() => void fetchData()}
                disabled={loading}
                className="inline-flex items-center gap-1 rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-tx-secondary hover:border-zinc-300 hover:text-tx-primary disabled:opacity-50 dark:border-zinc-700/80 dark:bg-zinc-900/70"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
                <span>{t("logs.filters.refresh")}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleCopySummary()}
              className="inline-flex items-center gap-1 rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-tx-secondary hover:border-zinc-300 hover:text-tx-primary dark:border-zinc-700/80 dark:bg-zinc-900/70"
            >
              {copiedKey === "summary" ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              <span>{copiedKey === "summary" ? t("logs.filters.copied") : t("logs.filters.copySummary")}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleExportBundle()}
              disabled={exporting}
              className="inline-flex items-center gap-1 rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-tx-secondary hover:border-zinc-300 hover:text-tx-primary disabled:opacity-50 dark:border-zinc-700/80 dark:bg-zinc-900/70"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              <span>{t("logs.filters.exportJson")}</span>
            </button>

            {activeView === "client" && clientLogs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearClientErrorLogs();
                  setPage(0);
                  toast.success(t("logs.feedback.clientCleared"));
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-500/25 bg-rose-500/8 px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-500/15 dark:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t("logs.filters.clearClient")}</span>
              </button>
            )}

            {isAdmin && !localOnly && activeView !== "client" && (
              <button
                type="button"
                onClick={() => setCleanupOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-500/25 bg-rose-500/8 px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-500/15 dark:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t("logs.filters.cleanup")}</span>
              </button>
            )}
          </div>
        </div>

        {/* 管理员清理折叠面板 */}
        {isAdmin && cleanupOpen && (
          <div className="rounded-xl border border-rose-500/25 bg-rose-500/5 p-3.5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-rose-700 dark:text-rose-300">{t("logs.cleanupDialog.title")}</h4>
                <p className="mt-0.5 text-[11px] text-tx-secondary">{t("logs.cleanupDialog.description")}</p>
              </div>
              <button
                type="button"
                onClick={() => setCleanupOpen(false)}
                className="text-tx-tertiary hover:text-tx-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-1.5 text-xs text-tx-secondary">
                <span>{t("logs.cleanupDialog.targetLabel")}</span>
                <select
                  value={cleanupTarget}
                  onChange={(e) => setCleanupTarget(e.target.value as "all" | "errors" | "operations")}
                  className="rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-xs text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
                >
                  <option value="all">{t("logs.cleanupDialog.targetAll")}</option>
                  <option value="errors">{t("logs.cleanupDialog.targetErrors")}</option>
                  <option value="operations">{t("logs.cleanupDialog.targetOperations")}</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-xs text-tx-secondary">
                <span>{t("logs.cleanupDialog.retentionLabel")}</span>
                <select
                  value={cleanupDays}
                  onChange={(e) => setCleanupDays(Number(e.target.value))}
                  className="rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-xs text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
                >
                  <option value={7}>{t("logs.cleanupDialog.keep7")}</option>
                  <option value={30}>{t("logs.cleanupDialog.keep30")}</option>
                  <option value={90}>{t("logs.cleanupDialog.keep90")}</option>
                  <option value={0}>{t("logs.cleanupDialog.clearAll")}</option>
                </select>
              </label>

              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCleanupOpen(false)}
                  className="rounded-lg px-2.5 py-1 text-xs text-tx-secondary hover:bg-zinc-500/10"
                >
                  {t("logs.cleanupDialog.cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCleanup()}
                  disabled={cleaning}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {cleaning && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>{t("logs.cleanupDialog.confirm")}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 加载错误提示 */}
        {loadError && activeView !== "client" && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/8 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{t("logs.feedback.loadFailed", { message: loadError })}</span>
          </div>
        )}

        {/* 日志列表主体 */}
        {loading && activeView !== "client" ? (
          <div className="flex items-center justify-center py-12 text-xs text-tx-tertiary">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            <span>Loading...</span>
          </div>
        ) : activeView === "errors" ? (
          errorLogs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-tx-tertiary">
              <FileWarning className="mb-2 h-7 w-7 opacity-40" />
              <p>{t("logs.empty.errors")}</p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-200/60 overflow-hidden rounded-xl border border-zinc-200/70 dark:divide-zinc-800/80 dark:border-zinc-800/80">
              {errorLogs.map((item) => {
                const expanded = expandedId === item.id;
                const actorLabel = item.userId
                  ? (item.displayName || item.username || item.userId.slice(0, 8))
                  : t("logs.item.systemActor");
                return (
                  <div key={item.id} className="bg-white/60 transition-colors hover:bg-zinc-50/80 dark:bg-zinc-900/40 dark:hover:bg-zinc-900/70">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : item.id)}
                      className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left"
                    >
                      <div className="mt-0.5 shrink-0">
                        <LevelBadge
                          level={item.level}
                          label={t(`logs.levels.${item.level}`, { defaultValue: item.level })}
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-tx-tertiary">
                          <span className="font-mono tabular-nums">{formatLogTime(item.createdAt)}</span>
                          <span className="rounded bg-zinc-500/10 px-1.5 py-0.5 text-[10px] font-medium text-tx-secondary">
                            {t(`logs.sources.${item.source}`, { defaultValue: item.source })}
                          </span>
                          {item.httpStatus > 0 && (
                            <span className="rounded bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-600 dark:text-rose-300">
                              HTTP {item.httpStatus}
                            </span>
                          )}
                          {item.errorCode && (
                            <span className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[10px] text-tx-secondary">
                              {item.errorCode}
                            </span>
                          )}
                          {isAdmin && scope !== "mine" && (
                            <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-600 dark:text-indigo-300">
                              {actorLabel}
                            </span>
                          )}
                        </div>
                        <p className="break-words text-xs font-medium text-tx-primary">{item.message}</p>
                        {item.route && (
                          <p className="truncate font-mono text-[11px] text-tx-tertiary">
                            {item.method ? `${item.method} ` : ""}{item.route}
                          </p>
                        )}
                      </div>
                      <span className="mt-1 shrink-0 text-tx-tertiary">
                        {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </span>
                    </button>

                    {expanded && (
                      <div className="border-t border-zinc-200/60 bg-zinc-50/70 px-3.5 py-3 text-xs dark:border-zinc-800/70 dark:bg-zinc-950/50 space-y-2">
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 text-[11px]">
                          {item.requestId && (
                            <div className="flex items-center gap-1.5">
                              <span className="text-tx-tertiary">{t("logs.item.requestId")}:</span>
                              <code className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[11px] text-tx-primary">{item.requestId}</code>
                              <button
                                type="button"
                                onClick={() => void handleCopyText(`req-${item.id}`, item.requestId)}
                                className="text-tx-tertiary hover:text-tx-primary"
                                title={t("logs.item.copyEntry")}
                              >
                                {copiedKey === `req-${item.id}` ? <Check className="h-3 w-3 text-emerald-500" /> : <ClipboardCopy className="h-3 w-3" />}
                              </button>
                            </div>
                          )}
                          {item.module && (
                            <div>
                              <span className="text-tx-tertiary">{t("logs.item.module")}: </span>
                              <span className="font-mono text-tx-primary">{item.module}</span>
                            </div>
                          )}
                          {item.route && (
                            <div className="sm:col-span-2">
                              <span className="text-tx-tertiary">{t("logs.item.route")}: </span>
                              <span className="font-mono text-tx-primary">{item.method ? `${item.method} ` : ""}{item.route}</span>
                            </div>
                          )}
                        </div>
                        {item.details && (
                          <div>
                            <div className="mb-1 text-[11px] text-tx-tertiary">{t("logs.item.details")}</div>
                            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-zinc-200/70 bg-white/80 p-2.5 font-mono text-[11px] text-tx-secondary dark:border-zinc-800 dark:bg-zinc-900/90">
                              {formatDetailsPretty(item.details)}
                            </pre>
                          </div>
                        )}
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => void handleCopyText(`entry-${item.id}`, JSON.stringify(item, null, 2))}
                            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[11px] text-tx-secondary hover:text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
                          >
                            {copiedKey === `entry-${item.id}` ? <Check className="h-3 w-3 text-emerald-500" /> : <ClipboardCopy className="h-3 w-3" />}
                            <span>{copiedKey === `entry-${item.id}` ? t("logs.filters.copied") : t("logs.item.copyEntry")}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : activeView === "operations" ? (
          operationLogs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-tx-tertiary">
              <Terminal className="mb-2 h-7 w-7 opacity-40" />
              <p>{t("logs.empty.operations")}</p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-200/60 overflow-hidden rounded-xl border border-zinc-200/70 dark:divide-zinc-800/80 dark:border-zinc-800/80">
              {operationLogs.map((item) => {
                const expanded = expandedId === item.id;
                const actorLabel = item.userId
                  ? (item.displayName || item.username || item.userId.slice(0, 8))
                  : t("logs.item.systemActor");
                return (
                  <div key={item.id} className="bg-white/60 transition-colors hover:bg-zinc-50/80 dark:bg-zinc-900/40 dark:hover:bg-zinc-900/70">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : item.id)}
                      className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left"
                    >
                      <div className="mt-0.5 shrink-0">
                        <LevelBadge
                          level={item.level}
                          label={t(`logs.levels.${item.level}`, { defaultValue: item.level })}
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-tx-tertiary">
                          <span className="font-mono tabular-nums">{formatLogTime(item.createdAt)}</span>
                          <span className="rounded bg-zinc-500/10 px-1.5 py-0.5 text-[10px] font-medium text-tx-secondary">
                            {t(`logs.categories.${item.category}`, { defaultValue: item.category })}
                          </span>
                          {isAdmin && scope !== "mine" && (
                            <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-600 dark:text-indigo-300">
                              {actorLabel}
                            </span>
                          )}
                          {item.ip && <span className="font-mono text-[10px]">{item.ip}</span>}
                        </div>
                        <p className="break-words font-mono text-xs font-medium text-tx-primary">{item.action}</p>
                        {(item.targetType || item.targetId) && (
                          <p className="truncate font-mono text-[11px] text-tx-tertiary">
                            {[item.targetType, item.targetId].filter(Boolean).join(": ")}
                          </p>
                        )}
                      </div>
                      <span className="mt-1 shrink-0 text-tx-tertiary">
                        {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </span>
                    </button>

                    {expanded && (
                      <div className="border-t border-zinc-200/60 bg-zinc-50/70 px-3.5 py-3 text-xs dark:border-zinc-800/70 dark:bg-zinc-950/50 space-y-2">
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 text-[11px]">
                          <div>
                            <span className="text-tx-tertiary">{t("logs.item.actor")}: </span>
                            <span className="text-tx-primary">{actorLabel}</span>
                          </div>
                          {item.ip && (
                            <div>
                              <span className="text-tx-tertiary">{t("logs.item.ip")}: </span>
                              <span className="font-mono text-tx-primary">{item.ip}</span>
                            </div>
                          )}
                          {item.userAgent && (
                            <div className="sm:col-span-2 break-all">
                              <span className="text-tx-tertiary">{t("logs.item.userAgent")}: </span>
                              <span className="font-mono text-tx-secondary">{item.userAgent}</span>
                            </div>
                          )}
                        </div>
                        {item.details && (
                          <div>
                            <div className="mb-1 text-[11px] text-tx-tertiary">{t("logs.item.details")}</div>
                            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-zinc-200/70 bg-white/80 p-2.5 font-mono text-[11px] text-tx-secondary dark:border-zinc-800 dark:bg-zinc-900/90">
                              {formatDetailsPretty(item.details)}
                            </pre>
                          </div>
                        )}
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => void handleCopyText(`op-${item.id}`, JSON.stringify(item, null, 2))}
                            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[11px] text-tx-secondary hover:text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
                          >
                            {copiedKey === `op-${item.id}` ? <Check className="h-3 w-3 text-emerald-500" /> : <ClipboardCopy className="h-3 w-3" />}
                            <span>{copiedKey === `op-${item.id}` ? t("logs.filters.copied") : t("logs.item.copyEntry")}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : visibleClientLogs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-tx-tertiary">
            <FileWarning className="mb-2 h-7 w-7 opacity-40" />
            <p>{t("logs.empty.client")}</p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-200/60 overflow-hidden rounded-xl border border-zinc-200/70 dark:divide-zinc-800/80 dark:border-zinc-800/80">
            {visibleClientLogs.map((item) => {
              const expanded = expandedId === item.id;
              const isReported = !!reportedClientIds[item.id];
              return (
                <div key={item.id} className="bg-white/60 transition-colors hover:bg-zinc-50/80 dark:bg-zinc-900/40 dark:hover:bg-zinc-900/70">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : item.id)}
                    className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left"
                  >
                    <div className="mt-0.5 shrink-0">
                      <LevelBadge
                        level={item.level}
                        label={t(`logs.levels.${item.level}`, { defaultValue: item.level })}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-tx-tertiary">
                        <span className="font-mono tabular-nums">{formatLogTime(item.createdAt)}</span>
                        <span className="rounded bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-medium text-violet-600 dark:text-violet-300">
                          {t(`logs.sources.${item.source}`, { defaultValue: item.source })}
                        </span>
                        {item.httpStatus > 0 && (
                          <span className="rounded bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-600 dark:text-rose-300">
                            HTTP {item.httpStatus}
                          </span>
                        )}
                        {item.errorCode && (
                          <span className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[10px] text-tx-secondary">
                            {item.errorCode}
                          </span>
                        )}
                      </div>
                      <p className="break-words text-xs font-medium text-tx-primary">{item.message}</p>
                      {item.route && (
                        <p className="truncate font-mono text-[11px] text-tx-tertiary">{item.route}</p>
                      )}
                    </div>
                    <span className="mt-1 shrink-0 text-tx-tertiary">
                      {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </span>
                  </button>

                  {expanded && (
                    <div className="border-t border-zinc-200/60 bg-zinc-50/70 px-3.5 py-3 text-xs dark:border-zinc-800/70 dark:bg-zinc-950/50 space-y-2">
                      {item.requestId && (
                        <div className="flex items-center gap-1.5 text-[11px]">
                          <span className="text-tx-tertiary">{t("logs.item.requestId")}:</span>
                          <code className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[11px] text-tx-primary">{item.requestId}</code>
                        </div>
                      )}
                      {item.details && (
                        <div>
                          <div className="mb-1 text-[11px] text-tx-tertiary">{t("logs.item.details")}</div>
                          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-zinc-200/70 bg-white/80 p-2.5 font-mono text-[11px] text-tx-secondary dark:border-zinc-800 dark:bg-zinc-900/90">
                            {formatDetailsPretty(item.details)}
                          </pre>
                        </div>
                      )}
                      <div className="flex items-center justify-end gap-2">
                        {!localOnly && (
                          <button
                            type="button"
                            disabled={isReported}
                            onClick={() => void handleReportClientError(item)}
                            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[11px] text-tx-secondary hover:text-tx-primary disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900"
                          >
                            {isReported ? <Check className="h-3 w-3 text-emerald-500" /> : <UploadCloud className="h-3 w-3" />}
                            <span>{isReported ? t("logs.item.reported") : t("logs.item.reportToServer")}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleCopyText(`client-${item.id}`, JSON.stringify(item, null, 2))}
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[11px] text-tx-secondary hover:text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          {copiedKey === `client-${item.id}` ? <Check className="h-3 w-3 text-emerald-500" /> : <ClipboardCopy className="h-3 w-3" />}
                          <span>{copiedKey === `client-${item.id}` ? t("logs.filters.copied") : t("logs.item.copyEntry")}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 分页条 */}
        {totalCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-tx-tertiary">
            <span>{t("logs.pagination.showing", { from: pageFrom, to: pageTo, total: totalCount })}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!hasPrev || loading}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 px-2.5 py-1 text-xs text-tx-secondary hover:text-tx-primary disabled:opacity-40 dark:border-zinc-700/80"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>{t("logs.pagination.prev")}</span>
              </button>
              <button
                type="button"
                disabled={!hasNext || loading}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 px-2.5 py-1 text-xs text-tx-secondary hover:text-tx-primary disabled:opacity-40 dark:border-zinc-700/80"
              >
                <span>{t("logs.pagination.next")}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </SettingsBentoCard>
    </div>
  );
}
