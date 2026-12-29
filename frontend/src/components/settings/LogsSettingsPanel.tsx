import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Clock,
  CloudOff,
  Crosshair,
  Download,
  Info,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { MOTION_DURATION, MOTION_EASE, popoverMotion } from "@/lib/motion";
import { isAndroidNativeRuntime, isMobileLocalMode } from "@/lib/mobileLocalMode";
import { getClientBreadcrumbs } from "@/lib/clientBreadcrumbs";
import {
  clearClientErrorLogs,
  getClientErrorLogs,
  getClientRuntimeMeta,
  subscribeClientErrorLogs,
  type ClientErrorLogEntry,
} from "@/lib/clientErrorLog";
import {
  getLocalTodayStartIso,
  logsApi,
  type LogScope,
  type LogsStatsResponse,
  type OperationLogEntry,
  type ServerErrorLogEntry,
} from "@/lib/logsApi";
import {
  buildMarkdownDiagnosticSummary,
  clientErrorToUnified,
  deduplicateClientAgainstServer,
  describeAnomaly,
  describeOperation,
  formatDetailsPretty,
  formatExactLogTime,
  formatRelativeLogTime,
  groupAnomalies,
  parseLogTimestamp,
  resolveLogsHealth,
  serverErrorToUnified,
  type GroupedAnomalyItem,
  type LogsHealthTone,
} from "@/lib/logsPresentation";
import LogsEmptyScene from "./LogsEmptyScene";
import { PlayfulSegmentedControl, SettingsBentoCard } from "./shell/SettingsVisualKit";

type LogsPrimaryTab = "anomalies" | "operations";
type AnomalyChannel = "all" | "client";
type TimeRangePreset = "all" | "1h" | "today" | "7d";

interface AroundWindowFilter {
  centerAt: string;
  dateFrom: string;
  dateTo: string;
}

const PAGE_SIZE = 30;
const AROUND_WINDOW_MS = 30_000;
const DIAGNOSTICS_ATTACH_TIMEOUT_MS = 3500;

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

async function saveJsonFile(filename: string, content: string): Promise<void> {
  if (isAndroidNativeRuntime()) {
    const { Directory, Encoding, Filesystem } = await import("@capacitor/filesystem");
    await Filesystem.writeFile({
      path: filename,
      data: content,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
    });
    return;
  }
  try {
    const { saveAs } = await import("file-saver");
    saveAs(new Blob([content], { type: "application/json;charset=utf-8" }), filename);
  } catch {
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}

function LevelPill({ level, label }: { level: string; label: string }) {
  const style =
    level === "fatal" || level === "error"
      ? "bg-rose-500/12 text-rose-600 ring-rose-500/25 dark:bg-rose-500/15 dark:text-rose-300"
      : level === "warn"
        ? "bg-amber-500/12 text-amber-700 ring-amber-500/25 dark:bg-amber-500/15 dark:text-amber-300"
        : "bg-sky-500/10 text-sky-700 ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-300";

  const Icon =
    level === "fatal" || level === "error"
      ? AlertCircle
      : level === "warn"
        ? AlertTriangle
        : Info;

  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset", style)}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function LogsListSkeleton() {
  return (
    <div className="space-y-2 py-1" aria-busy="true" aria-live="polite">
      {[0, 1, 2, 3].map((idx) => (
        <div
          key={idx}
          className="flex items-center gap-3 rounded-xl border border-zinc-200/60 bg-white/55 px-3.5 py-3 dark:border-zinc-800/70 dark:bg-zinc-900/40"
        >
          <div className="nowen-skeleton-bar h-5 w-12 shrink-0 rounded-full bg-zinc-200/70 dark:bg-zinc-800/80" />
          <div className="min-w-0 flex-1 space-y-2">
            <div
              className="nowen-skeleton-bar h-3.5 rounded-md bg-zinc-200/70 dark:bg-zinc-800/80"
              style={{ width: `${62 + (idx % 3) * 12}%` }}
            />
            <div className="nowen-skeleton-bar h-2.5 w-32 rounded-md bg-zinc-200/50 dark:bg-zinc-800/60" />
          </div>
          <div className="nowen-skeleton-bar h-3 w-14 shrink-0 rounded-md bg-zinc-200/60 dark:bg-zinc-800/70" />
        </div>
      ))}
    </div>
  );
}

const HEALTH_THEME: Record<
  LogsHealthTone,
  {
    topGlow: string;
    emblemBg: string;
    ringColor: string;
    dotColor: string;
    icon: typeof Sparkles;
  }
> = {
  calm: {
    topGlow: "from-emerald-500/12 via-teal-400/6 to-transparent",
    emblemBg: "from-emerald-500/20 to-teal-500/15 text-emerald-600 ring-emerald-500/25 dark:text-emerald-300",
    ringColor: "bg-emerald-400/40",
    dotColor: "bg-emerald-500",
    icon: Sparkles,
  },
  gentle: {
    topGlow: "from-amber-500/12 via-orange-400/6 to-transparent",
    emblemBg: "from-amber-500/20 to-orange-500/15 text-amber-600 ring-amber-500/25 dark:text-amber-300",
    ringColor: "bg-amber-400/35",
    dotColor: "bg-amber-500",
    icon: AlertTriangle,
  },
  alert: {
    topGlow: "from-rose-500/14 via-red-500/6 to-transparent",
    emblemBg: "from-rose-500/20 to-red-500/15 text-rose-600 ring-rose-500/30 dark:text-rose-300",
    ringColor: "bg-rose-400/35",
    dotColor: "bg-rose-500",
    icon: AlertCircle,
  },
  offline: {
    topGlow: "from-sky-500/12 via-indigo-400/6 to-transparent",
    emblemBg: "from-sky-500/20 to-indigo-500/15 text-sky-600 ring-sky-500/25 dark:text-sky-300",
    ringColor: "bg-sky-400/35",
    dotColor: "bg-sky-500",
    icon: CloudOff,
  },
};

export default function LogsSettingsPanel({ isAdmin }: LogsSettingsPanelProps) {
  const { t, i18n } = useTranslation();
  const reducedMotion = useReducedMotion();
  const localOnly = isMobileLocalMode();

  const [primaryTab, setPrimaryTab] = useState<LogsPrimaryTab>("anomalies");
  const [anomalyChannel, setAnomalyChannel] = useState<AnomalyChannel>(localOnly ? "client" : "all");
  const [scope, setScope] = useState<LogScope>("mine");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [levelFilter, setLevelFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [timePreset, setTimePreset] = useState<TimeRangePreset>("all");
  const [aroundWindow, setAroundWindow] = useState<AroundWindowFilter | null>(null);
  const [page, setPage] = useState(0);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [privacyTipOpen, setPrivacyTipOpen] = useState(false);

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

  // Admin cleanup panel state
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupTarget, setCleanupTarget] = useState<"all" | "errors" | "operations">("all");
  const [cleanupDays, setCleanupDays] = useState<number>(30);
  const [cleaning, setCleaning] = useState(false);

  const copyTimerRef = useRef<number | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  // Close "more" popover on outside click or Escape
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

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
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Keep scope valid when switching tabs or role changes
  useEffect(() => {
    if (!isAdmin && scope !== "mine") {
      setScope("mine");
    } else if (primaryTab === "operations" && scope === "system") {
      setScope("all");
    }
  }, [isAdmin, primaryTab, scope]);

  const effectiveStatsScope: "mine" | "all" = isAdmin && scope !== "mine" ? "all" : "mine";
  const isClientChannel = localOnly || (primaryTab === "anomalies" && anomalyChannel === "client");

  const activeTimeBounds = useMemo<{ dateFrom?: string; dateTo?: string }>(() => {
    if (aroundWindow) {
      return { dateFrom: aroundWindow.dateFrom, dateTo: aroundWindow.dateTo };
    }
    if (timePreset === "1h") {
      return { dateFrom: new Date(Date.now() - 3_600_000).toISOString() };
    }
    if (timePreset === "today") {
      return { dateFrom: getLocalTodayStartIso() };
    }
    if (timePreset === "7d") {
      return { dateFrom: new Date(Date.now() - 7 * 86_400_000).toISOString() };
    }
    return {};
  }, [aroundWindow, timePreset]);

  const fetchData = useCallback(async () => {
    if (localOnly) return;
    setLoading(true);
    setLoadError(null);
    try {
      const todaySince = getLocalTodayStartIso();
      const statsPromise = logsApi.getStats(effectiveStatsScope, { todaySince });
      if (primaryTab === "anomalies" && anomalyChannel === "all") {
        const [statsRes, errorsRes] = await Promise.all([
          statsPromise,
          logsApi.getErrors({
            scope: isAdmin ? scope : "mine",
            level: levelFilter || undefined,
            source: sourceFilter || undefined,
            search: debouncedSearch || undefined,
            dateFrom: activeTimeBounds.dateFrom,
            dateTo: activeTimeBounds.dateTo,
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
          }),
        ]);
        setStats(statsRes);
        setErrorLogs(errorsRes.logs);
        setErrorTotal(errorsRes.total);
      } else if (primaryTab === "operations") {
        const [statsRes, opsRes] = await Promise.all([
          statsPromise,
          logsApi.getOperations({
            scope: isAdmin && scope !== "mine" ? "all" : "mine",
            level: levelFilter || undefined,
            category: categoryFilter || undefined,
            search: debouncedSearch || undefined,
            dateFrom: activeTimeBounds.dateFrom,
            dateTo: activeTimeBounds.dateTo,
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
  }, [
    activeTimeBounds.dateFrom,
    activeTimeBounds.dateTo,
    anomalyChannel,
    categoryFilter,
    debouncedSearch,
    effectiveStatsScope,
    isAdmin,
    levelFilter,
    localOnly,
    page,
    primaryTab,
    scope,
    sourceFilter,
  ]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const filteredClientLogs = useMemo(() => {
    const q = debouncedSearch.toLowerCase();
    const fromMs = activeTimeBounds.dateFrom ? (parseLogTimestamp(activeTimeBounds.dateFrom)?.getTime() ?? null) : null;
    const toMs = activeTimeBounds.dateTo ? (parseLogTimestamp(activeTimeBounds.dateTo)?.getTime() ?? null) : null;
    return clientLogs.filter((entry) => {
      if (levelFilter && entry.level !== levelFilter) return false;
      if (sourceFilter && entry.source !== sourceFilter) return false;
      if (fromMs !== null || toMs !== null) {
        const entryMs = parseLogTimestamp(entry.createdAt)?.getTime() ?? 0;
        if (fromMs !== null && entryMs < fromMs) return false;
        if (toMs !== null && entryMs > toMs) return false;
      }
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
  }, [activeTimeBounds.dateFrom, activeTimeBounds.dateTo, clientLogs, debouncedSearch, levelFilter, sourceFilter]);

  /**
   * Unified anomaly list:
   * - In "client" channel (or offline localOnly): grouped local client errors.
   * - In "all" channel: grouped server errors; on page 0 without server-only filters,
   *   also surface unique client-only runtime crashes (e.g. React boundary / window errors)
   *   deduplicated by requestId so users don't have to hunt across two tabs.
   */
  const groupedAnomalies = useMemo<GroupedAnomalyItem[]>(() => {
    if (isClientChannel) {
      const slice = filteredClientLogs.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      return groupAnomalies(slice.map(clientErrorToUnified));
    }
    const serverUnified = errorLogs.map(serverErrorToUnified);
    const shouldBlendLocalOnlyErrors =
      page === 0 && !sourceFilter && scope === "mine";
    if (!shouldBlendLocalOnlyErrors) {
      return groupAnomalies(serverUnified);
    }
    const uniqueClient = deduplicateClientAgainstServer(errorLogs, filteredClientLogs).filter(
      (entry) => entry.source !== "api_error",
    );
    const blended = [...serverUnified, ...uniqueClient.map(clientErrorToUnified)].sort((a, b) => {
      const ta = parseLogTimestamp(a.createdAt)?.getTime() ?? 0;
      const tb = parseLogTimestamp(b.createdAt)?.getTime() ?? 0;
      return tb - ta;
    });
    return groupAnomalies(blended);
  }, [errorLogs, filteredClientLogs, isClientChannel, page, scope, sourceFilter]);

  const health = useMemo(
    () => resolveLogsHealth({ localOnly, stats, clientLogs }),
    [clientLogs, localOnly, stats],
  );
  const healthTheme = HEALTH_THEME[health.tone];
  const HealthIcon = healthTheme.icon;

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (levelFilter) count += 1;
    if (primaryTab === "anomalies" && sourceFilter) count += 1;
    if (primaryTab === "operations" && categoryFilter) count += 1;
    if (isAdmin && !localOnly && !isClientChannel && scope !== "mine") count += 1;
    if (!localOnly && primaryTab === "anomalies" && anomalyChannel === "client") count += 1;
    if (aroundWindow || timePreset !== "all") count += 1;
    return count;
  }, [anomalyChannel, aroundWindow, categoryFilter, isAdmin, isClientChannel, levelFilter, localOnly, primaryTab, scope, sourceFilter, timePreset]);

  const hasSearchOrFilter = Boolean(debouncedSearch || activeFilterCount > 0);

  const resetAllFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setLevelFilter("");
    setSourceFilter("");
    setCategoryFilter("");
    setTimePreset("all");
    setAroundWindow(null);
    setScope("mine");
    if (!localOnly) setAnomalyChannel("all");
    setPage(0);
  };

  const handleTraceSearch = (query: string) => {
    if (!query) return;
    setSearchInput(query);
    setDebouncedSearch(query);
    setLevelFilter("");
    setSourceFilter("");
    setCategoryFilter("");
    setTimePreset("all");
    setAroundWindow(null);
    if (!localOnly) setAnomalyChannel("all");
    setExpandedId(null);
    setPage(0);
  };

  const handleInspectAroundTime = (timestamp: string) => {
    const center = parseLogTimestamp(timestamp);
    if (!center) return;
    const ms = center.getTime();
    setAroundWindow({
      centerAt: timestamp,
      dateFrom: new Date(ms - AROUND_WINDOW_MS).toISOString(),
      dateTo: new Date(ms + AROUND_WINDOW_MS).toISOString(),
    });
    setTimePreset("all");
    setSearchInput("");
    setDebouncedSearch("");
    setLevelFilter("");
    setSourceFilter("");
    setCategoryFilter("");
    setExpandedId(null);
    setPage(0);
  };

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
    const viewLabel = primaryTab === "operations" ? "operations" : isClientChannel ? "client" : "anomalies";
    const markdown = buildMarkdownDiagnosticSummary({
      clientMeta: getClientRuntimeMeta(),
      viewLabel,
      scope: isAdmin ? scope : "mine",
      anomalies: primaryTab === "anomalies" ? groupedAnomalies : undefined,
      operations: primaryTab === "operations" ? operationLogs : undefined,
      breadcrumbs: getClientBreadcrumbs(8),
    });
    await handleCopyText("summary", markdown, true);
  };

  const handleExportBundle = async () => {
    setExporting(true);
    try {
      const clientMeta = getClientRuntimeMeta();
      const bounded = <T,>(promise: Promise<T>): Promise<T | null> =>
        Promise.race([
          promise.catch(() => null),
          new Promise<null>((resolve) => {
            window.setTimeout(() => resolve(null), DIAGNOSTICS_ATTACH_TIMEOUT_MS);
          }),
        ]);

      const [serverBundle, diagnosticsReport] = await Promise.all([
        localOnly
          ? Promise.resolve(null)
          : logsApi.exportBundle({ scope: effectiveStatsScope, limit: 300 }),
        bounded(
          import("@/lib/systemDiagnostics").then(async (mod) => {
            const [snapshot, adminDiag] = await Promise.all([
              mod.collectDiagnostics().catch(() => null),
              isAdmin && !localOnly ? mod.fetchAdminDiagnostics().catch(() => null) : Promise.resolve(null),
            ]);
            if (!snapshot) return null;
            const items = [
              ...mod.buildDiagnosticItems(snapshot),
              ...(isAdmin ? mod.buildAdminDiagnosticItems(adminDiag, null) : []),
            ];
            return mod.buildDiagnosticReport(snapshot, items, isAdmin ? adminDiag : null, null);
          }),
        ),
      ]);

      const bundle = {
        format: "nowen-diagnostic-bundle",
        formatVersion: 2,
        exportedAt: new Date().toISOString(),
        clientVersion: clientMeta.version,
        clientMeta,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
        diagnostics: diagnosticsReport,
        server: serverBundle,
        clientErrors: getClientErrorLogs(),
        breadcrumbs: getClientBreadcrumbs(20),
      };

      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      await saveJsonFile(`nowen-logs-${stamp}.json`, JSON.stringify(bundle, null, 2));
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
        clientMeta: { ...getClientRuntimeMeta() },
        breadcrumbs: getClientBreadcrumbs(12),
      });
      setReportedClientIds((prev) => ({ ...prev, [entry.id]: true }));
      toast.success(t("logs.feedback.reportSuccess"));
      void fetchData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t("logs.feedback.reportFailed", { message: msg }));
    }
  };

  const handleSwitchPrimaryTab = (next: LogsPrimaryTab) => {
    setPrimaryTab(next);
    setLevelFilter("");
    setSourceFilter("");
    setCategoryFilter("");
    setExpandedId(null);
    setPage(0);
  };

  const handleSwitchChannel = (next: AnomalyChannel) => {
    setPrimaryTab("anomalies");
    setAnomalyChannel(next);
    setSourceFilter("");
    setLevelFilter("");
    setExpandedId(null);
    setPage(0);
  };

  const totalCount =
    primaryTab === "operations"
      ? operationTotal
      : isClientChannel
        ? filteredClientLogs.length
        : errorTotal;

  const pageFrom = totalCount === 0 ? 0 : page * PAGE_SIZE + 1;
  const pageTo = Math.min((page + 1) * PAGE_SIZE, totalCount);
  const hasPrev = page > 0;
  const hasNext = (page + 1) * PAGE_SIZE < totalCount;

  const healthHeadline =
    health.tone === "calm"
      ? t("logs.health.calmTitle")
      : health.tone === "gentle"
        ? t("logs.health.gentleTitle", { count: health.todayWarn })
        : health.tone === "alert"
          ? t("logs.health.alertTitle", { count: health.todaySevere })
          : t("logs.health.offlineTitle");

  const healthSubtitle =
    health.tone === "calm"
      ? t("logs.health.calmSubtitle")
      : health.tone === "gentle"
        ? t("logs.health.gentleSubtitle")
        : health.tone === "alert"
          ? t("logs.health.alertSubtitle")
          : t("logs.empty.localOnlyHint");

  const hasMoreActions = (isAdmin && !localOnly) || clientLogs.length > 0;

  return (
    <div className="space-y-3.5">
      {/* 1. 系统晴雨表：一句话健康结论 + 紧凑数字胶囊 + 主排障按钮 */}
      <SettingsBentoCard spotlight className="overflow-visible p-4">
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 h-20 rounded-t-2xl bg-gradient-to-b",
            healthTheme.topGlow,
          )}
        />

        <div className="relative flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            {/* 呼吸感状态小徽章 */}
            <div className="relative mt-0.5 shrink-0">
              {health.tone === "calm" && (
                <span
                  aria-hidden="true"
                  className={cn("nowen-pulse-ring absolute inset-0 rounded-2xl", healthTheme.ringColor)}
                />
              )}
              <div
                className={cn(
                  "relative flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br ring-1 ring-inset transition-transform duration-200 hover:-rotate-6 hover:scale-105",
                  healthTheme.emblemBg,
                )}
              >
                <HealthIcon className="h-[18px] w-[18px]" aria-hidden="true" />
              </div>
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold tracking-tight text-tx-primary">
                  {healthHeadline}
                </h3>
                <button
                  type="button"
                  onClick={() => setPrivacyTipOpen((v) => !v)}
                  title={t("logs.privacyNotice")}
                  aria-expanded={privacyTipOpen}
                  className="nowen-tactile-btn inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-500/20 hover:bg-emerald-500/15 dark:text-emerald-300"
                >
                  <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{t("logs.privacyShort")}</span>
                </button>
                {!isAdmin && !localOnly && (
                  <span className="inline-flex items-center rounded-full bg-zinc-500/8 px-2 py-0.5 text-[10px] font-medium text-tx-tertiary">
                    {t("logs.userScopeShort")}
                  </span>
                )}
              </div>

              <p className="mt-0.5 text-xs text-tx-secondary">{healthSubtitle}</p>

              {/* 紧凑可点击数据胶囊：替代原本 4 张占空间的纯数字大卡 */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                {!localOnly && (
                  <button
                    type="button"
                    onClick={() => handleSwitchChannel("all")}
                    className={cn(
                      "nowen-tactile-btn inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium transition-colors",
                      primaryTab === "anomalies" && anomalyChannel === "all"
                        ? "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                        : "border-zinc-200/80 bg-white/75 text-tx-secondary hover:text-tx-primary dark:border-zinc-700/75 dark:bg-zinc-900/60",
                    )}
                  >
                    <span>{t("logs.stats.todayErrors")}</span>
                    <span className="font-mono font-semibold tabular-nums">
                      {stats?.errors.todayCount ?? 0}
                    </span>
                    <span className="opacity-40">·</span>
                    <span className="text-tx-tertiary">{t("logs.stats.totalShort")}</span>
                    <span className="font-mono font-semibold tabular-nums">
                      {stats?.errors.total ?? 0}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleSwitchChannel("client")}
                  className={cn(
                    "nowen-tactile-btn inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium transition-colors",
                    isClientChannel
                      ? "border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300"
                      : "border-zinc-200/80 bg-white/75 text-tx-secondary hover:text-tx-primary dark:border-zinc-700/75 dark:bg-zinc-900/60",
                  )}
                >
                  <span>{t("logs.stats.clientShort")}</span>
                  <span
                    className={cn(
                      "font-mono font-semibold tabular-nums",
                      clientLogs.length > 0 && "text-violet-600 dark:text-violet-300",
                    )}
                  >
                    {clientLogs.length}
                  </span>
                </button>

                {!localOnly && (
                  <button
                    type="button"
                    onClick={() => handleSwitchPrimaryTab("operations")}
                    className={cn(
                      "nowen-tactile-btn inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium transition-colors",
                      primaryTab === "operations"
                        ? "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                        : "border-zinc-200/80 bg-white/75 text-tx-secondary hover:text-tx-primary dark:border-zinc-700/75 dark:bg-zinc-900/60",
                    )}
                  >
                    <span>{t("logs.stats.todayOperations")}</span>
                    <span className="font-mono font-semibold tabular-nums">
                      {stats?.operations.todayCount ?? 0}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 右侧主行动区：一键求助放明面，低频操作收进更多菜单 */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:self-start">
            <button
              type="button"
              onClick={() => void handleCopySummary()}
              className="nowen-tactile-btn inline-flex items-center gap-1.5 rounded-xl bg-accent-primary px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50"
            >
              {copiedKey === "summary" ? (
                <Check className="nowen-badge-pop h-3.5 w-3.5 text-emerald-200" aria-hidden="true" />
              ) : (
                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copiedKey === "summary" ? t("logs.filters.copied") : t("logs.filters.copySummary")}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleExportBundle()}
              disabled={exporting}
              className="nowen-tactile-btn inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/85 bg-white/85 px-2.5 py-1.5 text-xs font-medium text-tx-secondary hover:border-zinc-300 hover:text-tx-primary disabled:opacity-50 dark:border-zinc-700/80 dark:bg-zinc-900/75"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{t("logs.filters.exportJson")}</span>
            </button>

            {!localOnly && !isClientChannel && (
              <button
                type="button"
                onClick={() => void fetchData()}
                disabled={loading}
                aria-label={t("logs.filters.refresh")}
                title={t("logs.filters.refresh")}
                className="nowen-tactile-btn inline-flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200/85 bg-white/85 text-tx-secondary hover:border-zinc-300 hover:text-tx-primary disabled:opacity-50 dark:border-zinc-700/80 dark:bg-zinc-900/75"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden="true" />
              </button>
            )}

            {hasMoreActions && (
              <div className="relative" ref={moreMenuRef}>
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  aria-label={t("logs.filters.moreActions")}
                  title={t("logs.filters.moreActions")}
                  aria-expanded={moreOpen}
                  className="nowen-tactile-btn inline-flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200/85 bg-white/85 text-tx-secondary hover:border-zinc-300 hover:text-tx-primary dark:border-zinc-700/80 dark:bg-zinc-900/75"
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </button>

                <AnimatePresence>
                  {moreOpen && (
                    <motion.div
                      {...(reducedMotion ? {} : popoverMotion)}
                      className="absolute right-0 top-10 z-30 min-w-[176px] rounded-xl border border-zinc-200/85 bg-white/95 p-1.5 shadow-lg backdrop-blur-xl dark:border-zinc-700/85 dark:bg-zinc-900/95"
                    >
                      {clientLogs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            clearClientErrorLogs();
                            setPage(0);
                            setMoreOpen(false);
                            toast.success(t("logs.feedback.clientCleared"));
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-tx-secondary hover:bg-zinc-100 hover:text-tx-primary dark:hover:bg-zinc-800"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-violet-500" aria-hidden="true" />
                          <span>{t("logs.filters.clearClient")}</span>
                        </button>
                      )}

                      {isAdmin && !localOnly && (
                        <button
                          type="button"
                          onClick={() => {
                            setCleanupOpen(true);
                            setMoreOpen(false);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-rose-600 hover:bg-rose-500/10 dark:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t("logs.filters.cleanup")}</span>
                        </button>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}
          </div>
        </div>

        {/* 点开小盾牌后的隐私详细说明（平时不占空间） */}
        <AnimatePresence initial={false}>
          {privacyTipOpen && (
            <motion.div
              initial={reducedMotion ? false : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={reducedMotion ? undefined : { opacity: 0, height: 0 }}
              transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
              className="overflow-hidden"
            >
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/6 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <span>
                  {t("logs.privacyNotice")}
                  {!isAdmin && !localOnly ? ` · ${t("logs.userScopeHint")}` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setPrivacyTipOpen(false)}
                  aria-label="close"
                  className="shrink-0 opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </SettingsBentoCard>

      {/* 2. 管理员清理历史日志面板（仅按需弹出，保持安全严肃） */}
      <AnimatePresence initial={false}>
        {isAdmin && cleanupOpen && (
          <motion.div
            initial={reducedMotion ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
            className="rounded-2xl border border-rose-500/25 bg-rose-500/6 p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                  {t("logs.cleanupDialog.title")}
                </h4>
                <p className="mt-0.5 text-[11px] text-tx-secondary">
                  {t("logs.cleanupDialog.description")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCleanupOpen(false)}
                aria-label="close"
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
                  className="rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1 text-xs text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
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
                  className="rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1 text-xs text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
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
                  className="nowen-tactile-btn rounded-xl px-2.5 py-1 text-xs text-tx-secondary hover:bg-zinc-500/10"
                >
                  {t("logs.cleanupDialog.cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCleanup()}
                  disabled={cleaning}
                  className="nowen-tactile-btn inline-flex items-center gap-1 rounded-xl bg-rose-600 px-3 py-1 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {cleaning && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                  <span>{t("logs.cleanupDialog.confirm")}</span>
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3. 主日志卡片：极简两视图 + 轻量搜索 + 可折叠筛选抽屉 */}
      <SettingsBentoCard spotlight={false} className="p-3.5 sm:p-4 space-y-3">
        {/* 单行清爽顶栏 */}
        <div className="flex flex-wrap items-center gap-2">
          <PlayfulSegmentedControl<LogsPrimaryTab>
            layoutId="settings-logs-primary"
            ariaLabel={t("logs.title")}
            value={primaryTab}
            onChange={handleSwitchPrimaryTab}
            options={
              localOnly
                ? [{ value: "anomalies", label: t("logs.tabs.anomalies") }]
                : [
                    { value: "anomalies", label: t("logs.tabs.anomalies") },
                    { value: "operations", label: t("logs.tabs.operations") },
                  ]
            }
          />

          <div className="relative min-w-[180px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tx-tertiary"
              aria-hidden="true"
            />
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

          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            className={cn(
              "nowen-tactile-btn inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors",
              filtersOpen || activeFilterCount > 0
                ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary dark:text-sky-300"
                : "border-zinc-200/80 bg-white/80 text-tx-secondary hover:border-zinc-300 hover:text-tx-primary dark:border-zinc-700/80 dark:bg-zinc-900/70",
            )}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("logs.filters.toggle")}</span>
            {activeFilterCount > 0 && (
              <span className="nowen-badge-pop inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent-primary px-1 font-mono text-[10px] font-semibold text-white">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>

        {/* 已生效筛选药丸（即使筛选抽屉收起，也一眼看清当前过滤） */}
        {activeFilterCount > 0 && !filtersOpen && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {!localOnly && primaryTab === "anomalies" && anomalyChannel === "client" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-violet-500/10 px-2 py-0.5 font-medium text-violet-700 dark:text-violet-300">
                <span>{t("logs.tabs.client")}</span>
                <button
                  type="button"
                  onClick={() => handleSwitchChannel("all")}
                  aria-label="remove"
                  className="hover:opacity-70"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {isAdmin && !localOnly && !isClientChannel && scope !== "mine" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-2 py-0.5 font-medium text-indigo-700 dark:text-indigo-300">
                <span>{t(`logs.scope.${scope}`)}</span>
                <button
                  type="button"
                  onClick={() => {
                    setScope("mine");
                    setPage(0);
                  }}
                  aria-label="remove"
                  className="hover:opacity-70"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {levelFilter && (
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 font-medium text-tx-secondary">
                <span>{t(`logs.levels.${levelFilter}`, { defaultValue: levelFilter })}</span>
                <button
                  type="button"
                  onClick={() => {
                    setLevelFilter("");
                    setPage(0);
                  }}
                  aria-label="remove"
                  className="hover:opacity-70"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {primaryTab === "anomalies" && sourceFilter && (
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 font-medium text-tx-secondary">
                <span>{t(`logs.sources.${sourceFilter}`, { defaultValue: sourceFilter })}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSourceFilter("");
                    setPage(0);
                  }}
                  aria-label="remove"
                  className="hover:opacity-70"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {primaryTab === "operations" && categoryFilter && (
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 font-medium text-tx-secondary">
                <span>{t(`logs.categories.${categoryFilter}`, { defaultValue: categoryFilter })}</span>
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter("");
                    setPage(0);
                  }}
                  aria-label="remove"
                  className="hover:opacity-70"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {(aroundWindow || timePreset !== "all") && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2 py-0.5 font-medium text-sky-700 dark:text-sky-300">
                <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  {aroundWindow
                    ? t("logs.filters.aroundTimeChip", {
                        time: formatExactLogTime(aroundWindow.centerAt, i18n.language).slice(-8),
                      })
                    : t(`logs.filters.timeRange.${timePreset}`)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setAroundWindow(null);
                    setTimePreset("all");
                    setPage(0);
                  }}
                  aria-label="remove"
                  className="hover:opacity-70"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            <button
              type="button"
              onClick={resetAllFilters}
              className="ml-auto inline-flex items-center gap-1 text-[11px] text-tx-tertiary hover:text-tx-primary"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>{t("logs.filters.reset")}</span>
            </button>
          </div>
        )}

        {/* 可折叠高级筛选托盘 */}
        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              initial={reducedMotion ? false : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={reducedMotion ? undefined : { opacity: 0, height: 0 }}
              transition={{ duration: MOTION_DURATION.normal, ease: MOTION_EASE.enter }}
              className="overflow-hidden"
            >
              <div className="space-y-2.5 rounded-xl border border-zinc-200/70 bg-zinc-50/75 p-3 dark:border-zinc-800/80 dark:bg-zinc-950/45">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {/* 异常来源通道：全部异常 vs 仅本机 */}
                  {primaryTab === "anomalies" && !localOnly && (
                    <PlayfulSegmentedControl<AnomalyChannel>
                      layoutId="settings-logs-channel"
                      ariaLabel={t("logs.tabs.anomalies")}
                      value={anomalyChannel}
                      onChange={handleSwitchChannel}
                      options={[
                        { value: "all", label: t("logs.channels.all") },
                        { value: "client", label: `${t("logs.tabs.client")} (${clientLogs.length})` },
                      ]}
                    />
                  )}

                  {/* 管理员视角切换 */}
                  {isAdmin && !localOnly && !isClientChannel && (
                    <PlayfulSegmentedControl<LogScope>
                      layoutId="settings-logs-scope"
                      ariaLabel={t("logs.scope.all")}
                      value={scope}
                      onChange={(next) => {
                        setScope(next);
                        setPage(0);
                      }}
                      options={
                        primaryTab === "anomalies"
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

                <div className="flex flex-wrap items-center gap-2">
                  {/* 时间范围快捷切换 */}
                  <PlayfulSegmentedControl<TimeRangePreset>
                    layoutId="settings-logs-time-range"
                    ariaLabel={t("logs.filters.timeRangeLabel")}
                    value={aroundWindow ? "all" : timePreset}
                    onChange={(next) => {
                      setAroundWindow(null);
                      setTimePreset(next);
                      setPage(0);
                    }}
                    options={[
                      { value: "all", label: t("logs.filters.timeRange.all") },
                      { value: "1h", label: t("logs.filters.timeRange.1h") },
                      { value: "today", label: t("logs.filters.timeRange.today") },
                      { value: "7d", label: t("logs.filters.timeRange.7d") },
                    ]}
                  />

                  {/* 级别筛选 */}
                  <select
                    aria-label={t("logs.filters.allLevels")}
                    value={levelFilter}
                    onChange={(e) => {
                      setLevelFilter(e.target.value);
                      setPage(0);
                    }}
                    className="rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900"
                  >
                    <option value="">{t("logs.filters.allLevels")}</option>
                    {primaryTab === "anomalies" && !isClientChannel && (
                      <option value="fatal">{t("logs.levels.fatal")}</option>
                    )}
                    <option value="error">{t("logs.levels.error")}</option>
                    <option value="warn">{t("logs.levels.warn")}</option>
                    {primaryTab === "operations" && (
                      <option value="info">{t("logs.levels.info")}</option>
                    )}
                  </select>

                  {/* 来源 / 分类筛选 */}
                  {primaryTab === "anomalies" && !isClientChannel && (
                    <select
                      aria-label={t("logs.filters.allSources")}
                      value={sourceFilter}
                      onChange={(e) => {
                        setSourceFilter(e.target.value);
                        setPage(0);
                      }}
                      className="rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900"
                    >
                      <option value="">{t("logs.filters.allSources")}</option>
                      <option value="http">{t("logs.sources.http")}</option>
                      <option value="client">{t("logs.sources.client")}</option>
                      <option value="system">{t("logs.sources.system")}</option>
                      {isAdmin && <option value="server_console">{t("logs.sources.server_console")}</option>}
                    </select>
                  )}

                  {primaryTab === "anomalies" && isClientChannel && (
                    <select
                      aria-label={t("logs.filters.allSources")}
                      value={sourceFilter}
                      onChange={(e) => {
                        setSourceFilter(e.target.value);
                        setPage(0);
                      }}
                      className="rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900"
                    >
                      <option value="">{t("logs.filters.allSources")}</option>
                      <option value="api_error">{t("logs.sources.api_error")}</option>
                      <option value="window_error">{t("logs.sources.window_error")}</option>
                      <option value="unhandled_rejection">{t("logs.sources.unhandled_rejection")}</option>
                      <option value="react_boundary">{t("logs.sources.react_boundary")}</option>
                    </select>
                  )}

                  {primaryTab === "operations" && (
                    <select
                      aria-label={t("logs.filters.allCategories")}
                      value={categoryFilter}
                      onChange={(e) => {
                        setCategoryFilter(e.target.value);
                        setPage(0);
                      }}
                      className="rounded-xl border border-zinc-200/80 bg-white px-2.5 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none dark:border-zinc-700/80 dark:bg-zinc-900"
                    >
                      <option value="">{t("logs.filters.allCategories")}</option>
                      {OPERATION_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {t(`logs.categories.${cat}`, { defaultValue: cat })}
                        </option>
                      ))}
                    </select>
                  )}

                  {hasSearchOrFilter && (
                    <button
                      type="button"
                      onClick={resetAllFilters}
                      className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-tx-tertiary hover:bg-zinc-500/10 hover:text-tx-primary"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>{t("logs.filters.reset")}</span>
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 加载错误提示 */}
        {loadError && !isClientChannel && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/8 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t("logs.feedback.loadFailed", { message: loadError })}</span>
          </div>
        )}

        {/* 日志列表主体 */}
        {loading && !isClientChannel ? (
          <LogsListSkeleton />
        ) : primaryTab === "anomalies" ? (
          groupedAnomalies.length === 0 ? (
            <LogsEmptyScene
              variant={hasSearchOrFilter ? "filtered" : isClientChannel ? "client" : "calm"}
              title={
                hasSearchOrFilter
                  ? t("logs.empty.filteredTitle")
                  : isClientChannel
                    ? t("logs.empty.clientTitle")
                    : t("logs.empty.calmTitle")
              }
              subtitle={
                hasSearchOrFilter
                  ? t("logs.empty.filteredSubtitle")
                  : isClientChannel
                    ? t("logs.empty.client")
                    : t("logs.empty.errors")
              }
              actionLabel={hasSearchOrFilter ? t("logs.filters.reset") : undefined}
              onAction={hasSearchOrFilter ? resetAllFilters : undefined}
            />
          ) : (
            <div className="divide-y divide-zinc-200/60 overflow-hidden rounded-xl border border-zinc-200/70 dark:divide-zinc-800/80 dark:border-zinc-800/80">
              {groupedAnomalies.map((group) => {
                const item = group.primary;
                const expanded = expandedId === group.key;
                const friendly = describeAnomaly(item, t);
                const actorLabel = item.userId
                  ? (item.displayName || item.username || item.userId.slice(0, 8))
                  : t("logs.item.systemActor");
                const exactTime = formatExactLogTime(group.latestAt, i18n.language);
                const relativeTime = formatRelativeLogTime(group.latestAt, t);
                const clientEntry = item.clientEntry;
                const isReported = clientEntry ? !!reportedClientIds[clientEntry.id] : false;

                return (
                  <div
                    key={group.key}
                    className="bg-white/60 transition-colors hover:bg-zinc-50/90 dark:bg-zinc-900/40 dark:hover:bg-zinc-900/75"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : group.key)}
                      aria-expanded={expanded}
                      className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left"
                    >
                      <div className="mt-0.5 shrink-0">
                        <LevelPill
                          level={item.level}
                          label={t(`logs.levels.${item.level}`, { defaultValue: item.level })}
                        />
                      </div>

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="break-words text-xs font-medium leading-5 text-tx-primary">
                            {friendly.headline}
                          </p>
                          {group.count > 1 && (
                            <span
                              title={t("logs.item.mergedHint", { count: group.count })}
                              className="nowen-badge-pop inline-flex items-center rounded-full bg-amber-500/12 px-1.5 py-0.2 font-mono text-[10px] font-semibold tabular-nums text-amber-700 ring-1 ring-inset ring-amber-500/20 dark:text-amber-300"
                            >
                              ×{group.count}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-tx-tertiary">
                          <span
                            className={cn(
                              "rounded-md px-1.5 py-0.2 text-[10px] font-medium",
                              item.origin === "client"
                                ? "bg-violet-500/10 text-violet-600 dark:text-violet-300"
                                : "bg-zinc-500/10 text-tx-secondary",
                            )}
                          >
                            {item.origin === "client"
                              ? t("logs.item.localOrigin")
                              : t(`logs.sources.${item.source}`, { defaultValue: item.source })}
                          </span>

                          {isAdmin && scope !== "mine" && item.origin === "server" && (
                            <span className="rounded-md bg-indigo-500/10 px-1.5 py-0.2 text-[10px] text-indigo-600 dark:text-indigo-300">
                              {actorLabel}
                            </span>
                          )}

                          {friendly.secondary && (
                            <span className="min-w-0 truncate text-[11px] text-tx-tertiary">
                              {friendly.secondary}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="mt-0.5 flex shrink-0 items-center gap-1.5 text-[11px] text-tx-tertiary">
                        <span className="font-mono tabular-nums" title={exactTime}>
                          {relativeTime}
                        </span>
                        <ChevronDown
                          className={cn(
                            "h-4 w-4 transition-transform duration-200",
                            expanded && "rotate-180",
                          )}
                          aria-hidden="true"
                        />
                      </div>
                    </button>

                    <AnimatePresence initial={false}>
                      {expanded && (
                        <motion.div
                          initial={reducedMotion ? false : { opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={reducedMotion ? undefined : { opacity: 0, height: 0 }}
                          transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
                          className="overflow-hidden"
                        >
                          <div className="space-y-2.5 border-t border-zinc-200/60 bg-zinc-50/75 px-3.5 py-3 text-xs dark:border-zinc-800/70 dark:bg-zinc-950/50">
                            {group.count > 1 && (
                              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                {t("logs.item.mergedSummary", {
                                  count: group.count,
                                  latest: exactTime,
                                  earliest: formatExactLogTime(group.earliestAt, i18n.language),
                                })}
                              </p>
                            )}

                            <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-tx-tertiary">{t("logs.item.time")}: </span>
                                <span className="font-mono tabular-nums text-tx-primary">{exactTime}</span>
                                <button
                                  type="button"
                                  onClick={() => handleInspectAroundTime(group.latestAt)}
                                  className="inline-flex items-center gap-0.5 rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                                  title={t("logs.item.aroundTime")}
                                >
                                  <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span>{t("logs.item.aroundTime")}</span>
                                </button>
                              </div>
                              <div>
                                <span className="text-tx-tertiary">{t("logs.item.source")}: </span>
                                <span className="text-tx-primary">
                                  {t(`logs.sources.${item.source}`, { defaultValue: item.source })}
                                </span>
                              </div>
                              {item.httpStatus > 0 && (
                                <div>
                                  <span className="text-tx-tertiary">{t("logs.item.status")}: </span>
                                  <span className="rounded bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-600 dark:text-rose-300">
                                    HTTP {item.httpStatus}
                                  </span>
                                </div>
                              )}
                              {item.errorCode && (
                                <div>
                                  <span className="text-tx-tertiary">{t("logs.item.errorCode")}: </span>
                                  <code className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[10px] text-tx-primary">
                                    {item.errorCode}
                                  </code>
                                </div>
                              )}
                              {item.requestId && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-tx-tertiary">{t("logs.item.requestId")}:</span>
                                  <code className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[11px] text-tx-primary">
                                    {item.requestId}
                                  </code>
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyText(`req-${group.key}`, item.requestId)}
                                    className="text-tx-tertiary hover:text-tx-primary"
                                    title={t("logs.item.copyEntry")}
                                    aria-label={t("logs.item.copyEntry")}
                                  >
                                    {copiedKey === `req-${group.key}` ? (
                                      <Check className="nowen-badge-pop h-3 w-3 text-emerald-500" />
                                    ) : (
                                      <ClipboardCopy className="h-3 w-3" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleTraceSearch(item.requestId)}
                                    className="inline-flex items-center gap-0.5 rounded-md bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                                  >
                                    <Crosshair className="h-2.5 w-2.5" aria-hidden="true" />
                                    <span>{t("logs.item.traceRequest")}</span>
                                  </button>
                                </div>
                              )}
                              {item.fingerprint && (
                                <div className="flex items-center gap-1.5">
                                  <span className="text-tx-tertiary">{t("logs.item.fingerprint")}:</span>
                                  <button
                                    type="button"
                                    onClick={() => handleTraceSearch(item.fingerprint!)}
                                    className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[10px] text-tx-primary hover:bg-zinc-500/20"
                                    title={t("logs.item.traceFingerprint")}
                                  >
                                    {item.fingerprint}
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
                                <div className="sm:col-span-2 break-all">
                                  <span className="text-tx-tertiary">{t("logs.item.route")}: </span>
                                  <span className="font-mono text-tx-primary">
                                    {item.method ? `${item.method} ` : ""}{item.route}
                                  </span>
                                </div>
                              )}
                              {item.message && item.message !== friendly.headline && (
                                <div className="sm:col-span-2 break-words">
                                  <span className="text-tx-tertiary">{t("logs.item.rawMessage")}: </span>
                                  <span className="font-mono text-tx-secondary">{item.message}</span>
                                </div>
                              )}
                            </div>

                            {item.details && (
                              <div>
                                <div className="mb-1 text-[11px] text-tx-tertiary">{t("logs.item.details")}</div>
                                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-zinc-200/70 bg-white/85 p-2.5 font-mono text-[11px] text-tx-secondary dark:border-zinc-800 dark:bg-zinc-900/90">
                                  {formatDetailsPretty(item.details)}
                                </pre>
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-end gap-2">
                              {clientEntry && !localOnly && (
                                <button
                                  type="button"
                                  disabled={isReported}
                                  onClick={() => void handleReportClientError(clientEntry)}
                                  className="nowen-tactile-btn inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1 text-[11px] text-tx-secondary hover:text-tx-primary disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900"
                                >
                                  {isReported ? (
                                    <Check className="h-3 w-3 text-emerald-500" />
                                  ) : (
                                    <UploadCloud className="h-3 w-3" />
                                  )}
                                  <span>{isReported ? t("logs.item.reported") : t("logs.item.reportToServer")}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopyText(
                                    `entry-${group.key}`,
                                    JSON.stringify(item.serverEntry ?? item.clientEntry ?? item, null, 2),
                                  )
                                }
                                className="nowen-tactile-btn inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1 text-[11px] text-tx-secondary hover:text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
                              >
                                {copiedKey === `entry-${group.key}` ? (
                                  <Check className="nowen-badge-pop h-3 w-3 text-emerald-500" />
                                ) : (
                                  <ClipboardCopy className="h-3 w-3" />
                                )}
                                <span>
                                  {copiedKey === `entry-${group.key}`
                                    ? t("logs.filters.copied")
                                    : t("logs.item.copyEntry")}
                                </span>
                              </button>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </div>
          )
        ) : operationLogs.length === 0 ? (
          <LogsEmptyScene
            variant={hasSearchOrFilter ? "filtered" : "operations"}
            title={hasSearchOrFilter ? t("logs.empty.filteredTitle") : t("logs.empty.operationsTitle")}
            subtitle={hasSearchOrFilter ? t("logs.empty.filteredSubtitle") : t("logs.empty.operations")}
            actionLabel={hasSearchOrFilter ? t("logs.filters.reset") : undefined}
            onAction={hasSearchOrFilter ? resetAllFilters : undefined}
          />
        ) : (
          <div className="divide-y divide-zinc-200/60 overflow-hidden rounded-xl border border-zinc-200/70 dark:divide-zinc-800/80 dark:border-zinc-800/80">
            {operationLogs.map((item) => {
              const expanded = expandedId === item.id;
              const op = describeOperation(item, t);
              const actorLabel = item.userId
                ? (item.displayName || item.username || item.userId.slice(0, 8))
                : t("logs.item.systemActor");
              const exactTime = formatExactLogTime(item.createdAt, i18n.language);
              const relativeTime = formatRelativeLogTime(item.createdAt, t);

              return (
                <div
                  key={item.id}
                  className="bg-white/60 transition-colors hover:bg-zinc-50/90 dark:bg-zinc-900/40 dark:hover:bg-zinc-900/75"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : item.id)}
                    aria-expanded={expanded}
                    className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left"
                  >
                    <div className="mt-0.5 shrink-0">
                      <LevelPill
                        level={item.level}
                        label={t(`logs.levels.${item.level}`, { defaultValue: item.level })}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="break-words text-xs font-medium leading-5 text-tx-primary">
                        {op.headline}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-tx-tertiary">
                        <span className="rounded-md bg-zinc-500/10 px-1.5 py-0.2 text-[10px] font-medium text-tx-secondary">
                          {t(`logs.categories.${item.category}`, { defaultValue: item.category })}
                        </span>
                        {isAdmin && scope !== "mine" && (
                          <span className="rounded-md bg-indigo-500/10 px-1.5 py-0.2 text-[10px] text-indigo-600 dark:text-indigo-300">
                            {actorLabel}
                          </span>
                        )}
                        {item.ip && <span className="font-mono text-[10px]">{item.ip}</span>}
                      </div>
                    </div>
                    <div className="mt-0.5 flex shrink-0 items-center gap-1.5 text-[11px] text-tx-tertiary">
                      <span className="font-mono tabular-nums" title={exactTime}>
                        {relativeTime}
                      </span>
                      <ChevronDown
                        className={cn(
                          "h-4 w-4 transition-transform duration-200",
                          expanded && "rotate-180",
                        )}
                        aria-hidden="true"
                      />
                    </div>
                  </button>

                  <AnimatePresence initial={false}>
                    {expanded && (
                      <motion.div
                        initial={reducedMotion ? false : { opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={reducedMotion ? undefined : { opacity: 0, height: 0 }}
                        transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
                        className="overflow-hidden"
                      >
                        <div className="space-y-2.5 border-t border-zinc-200/60 bg-zinc-50/75 px-3.5 py-3 text-xs dark:border-zinc-800/70 dark:bg-zinc-950/50">
                          <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-tx-tertiary">{t("logs.item.time")}: </span>
                              <span className="font-mono tabular-nums text-tx-primary">{exactTime}</span>
                              <button
                                type="button"
                                onClick={() => handleInspectAroundTime(item.createdAt)}
                                className="inline-flex items-center gap-0.5 rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                                title={t("logs.item.aroundTime")}
                              >
                                <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>{t("logs.item.aroundTime")}</span>
                              </button>
                            </div>
                            <div>
                              <span className="text-tx-tertiary">{t("logs.item.actionCode")}: </span>
                              <code className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[10px] text-tx-primary">
                                {op.rawAction}
                              </code>
                            </div>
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
                            {(item.targetType || item.targetId) && (
                              <div className="sm:col-span-2 break-all">
                                <span className="text-tx-tertiary">{t("logs.item.target")}: </span>
                                <span className="font-mono text-tx-primary">
                                  {[item.targetType, item.targetId].filter(Boolean).join(": ")}
                                </span>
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
                              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-zinc-200/70 bg-white/85 p-2.5 font-mono text-[11px] text-tx-secondary dark:border-zinc-800 dark:bg-zinc-900/90">
                                {formatDetailsPretty(item.details)}
                              </pre>
                            </div>
                          )}

                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => void handleCopyText(`op-${item.id}`, JSON.stringify(item, null, 2))}
                              className="nowen-tactile-btn inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1 text-[11px] text-tx-secondary hover:text-tx-primary dark:border-zinc-700 dark:bg-zinc-900"
                            >
                              {copiedKey === `op-${item.id}` ? (
                                <Check className="nowen-badge-pop h-3 w-3 text-emerald-500" />
                              ) : (
                                <ClipboardCopy className="h-3 w-3" />
                              )}
                              <span>
                                {copiedKey === `op-${item.id}`
                                  ? t("logs.filters.copied")
                                  : t("logs.item.copyEntry")}
                              </span>
                            </button>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
          </div>
        )}

        {/* 分页条 */}
        {totalCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-tx-tertiary">
            <span className="tabular-nums">{t("logs.pagination.showing", { from: pageFrom, to: pageTo, total: totalCount })}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!hasPrev || loading}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="nowen-tactile-btn inline-flex items-center gap-1 rounded-xl border border-zinc-200/80 px-2.5 py-1 text-xs text-tx-secondary hover:text-tx-primary disabled:opacity-40 dark:border-zinc-700/80"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("logs.pagination.prev")}</span>
              </button>
              <button
                type="button"
                disabled={!hasNext || loading}
                onClick={() => setPage((p) => p + 1)}
                className="nowen-tactile-btn inline-flex items-center gap-1 rounded-xl border border-zinc-200/80 px-2.5 py-1 text-xs text-tx-secondary hover:text-tx-primary disabled:opacity-40 dark:border-zinc-700/80"
              >
                <span>{t("logs.pagination.next")}</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </SettingsBentoCard>
    </div>
  );
}
