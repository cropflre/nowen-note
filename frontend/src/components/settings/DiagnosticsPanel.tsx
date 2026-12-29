import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleHelp, Copy, Download, FileJson, Loader2, RefreshCw, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { api } from "@/lib/api";
import { formatAppDateTime } from "@/lib/dateTime";
import { isAndroidNativeRuntime, requestMobileAccountLogin } from "@/lib/mobileLocalMode";
import { retryAttachmentUploads, triggerSyncNow } from "@/lib/syncLocalApi";
import {
  buildAdminDiagnosticItems,
  buildDiagnosticItems,
  buildDiagnosticReport,
  collectDiagnostics,
  fetchAdminDiagnostics,
  runDatabaseCheck,
  type AdminServerDiagnostics,
  type DatabaseCheckResponse,
  type DiagnosticAction,
  type DiagnosticItem,
  type DiagnosticSnapshot,
  type DiagnosticStatus,
} from "@/lib/systemDiagnostics";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import UnsentEdits from "./UnsentEdits";
import { SettingsBentoCard } from "./shell/SettingsVisualKit";
import { reloadApp } from "@/lib/nativeRuntimeReload";

const STATUS_STYLE: Record<DiagnosticStatus, { icon: typeof CheckCircle2; className: string }> = {
  ok: { icon: CheckCircle2, className: "text-emerald-700 dark:text-emerald-300" },
  attention: { icon: AlertTriangle, className: "text-amber-700 dark:text-amber-300" },
  error: { icon: XCircle, className: "text-rose-700 dark:text-rose-300" },
  unknown: { icon: CircleHelp, className: "text-tx-secondary" },
};

const buttonClass = cn(
  "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-app-border px-3 text-xs font-medium text-tx-primary transition-colors",
  "hover:bg-app-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50",
);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export default function DiagnosticsPanel({ isAdmin, onOpenSync }: { isAdmin: boolean; onOpenSync: () => void }) {
  const { t, i18n } = useTranslation();
  const [snapshot, setSnapshot] = useState<DiagnosticSnapshot | null>(null);
  const [admin, setAdmin] = useState<AdminServerDiagnostics | null>(null);
  const [check, setCheck] = useState<DatabaseCheckResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyAction, setBusyAction] = useState<DiagnosticAction | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setLoadFailed(false);
    const [nextSnapshot, nextAdmin] = await Promise.allSettled([
      collectDiagnostics(),
      isAdmin ? fetchAdminDiagnostics() : Promise.resolve(null),
    ]);
    if (id !== requestId.current) return;
    if (nextSnapshot.status === "fulfilled") setSnapshot(nextSnapshot.value);
    else setLoadFailed(true);
    setAdmin(nextAdmin.status === "fulfilled" ? nextAdmin.value : null);
    setLoading(false);
  }, [isAdmin]);

  useEffect(() => {
    void refresh();
    return () => { requestId.current += 1; };
  }, [refresh]);

  const items = snapshot ? buildDiagnosticItems(snapshot) : [];
  const adminItems = isAdmin && snapshot ? buildAdminDiagnosticItems(admin, check) : [];
  const allItems = [...items, ...adminItems];
  const problems = allItems.filter((item) => item.status === "error" || item.status === "attention").length;

  const describe = (item: DiagnosticItem) => {
    const { bytes, time, code, ...rest } = item.values ?? {};
    return t(`diagnostics.messages.${item.message}`, {
      ...rest,
      size: typeof bytes === "number" ? formatBytes(bytes) : "",
      time: typeof time === "string" ? formatAppDateTime(time, undefined, undefined, i18n.language) : "",
      reason: code ? t(`diagnostics.reasons.${code}`, { defaultValue: t("diagnostics.reasons.UNKNOWN") }) : "",
    });
  };

  const run = async (action: DiagnosticAction) => {
    if (action === "openConflicts") { onOpenSync(); return; }
    if (action === "relogin" && snapshot?.runtime === "desktop") { onOpenSync(); return; }
    if (action === "relogin" && snapshot?.runtime === "mobile") {
      requestMobileAccountLogin();
      void reloadApp();
      return;
    }
    setBusyAction(action);
    try {
      if (action === "relogin") {
        // 通用请求层遇到登录过期会走统一的重新登录流程，并保留待发队列。
        await api.getMe();
      } else if (action === "runDatabaseCheck") {
        setCheck(await runDatabaseCheck());
      } else {
        // 手机上已经停止自动重试的附件，只请求同步不会再传。
        if (action === "retryAttachments" && isAndroidNativeRuntime()) await retryAttachmentUploads();
        await triggerSyncNow();
        toast.success(t("diagnostics.syncRequested"));
        await refresh();
      }
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (action !== "relogin") toast.error(t(status === 429 ? "diagnostics.checkRateLimited" : "diagnostics.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const openReport = () => {
    if (snapshot) setReport(JSON.stringify(buildDiagnosticReport(snapshot, allItems, isAdmin ? admin : null, check), null, 2));
  };

  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(report!);
      toast.success(t("common.copied"));
    } catch {
      toast.error(t("common.copyFailed"));
    }
  };

  const saveReport = async () => {
    const filename = `nowen-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`;
    let isAndroidSaveError = (_error: unknown): _error is Error => false;
    try {
      const [{ saveGeneratedFile }, { AndroidSaveError, canUseAndroidFiles }] = await Promise.all([
        import("@/lib/generatedFileDownload"),
        import("@/lib/androidFileActions"),
      ]);
      isAndroidSaveError = (error: unknown): error is Error => error instanceof AndroidSaveError;
      const saved = await saveGeneratedFile(
        new Blob([report!], { type: "application/json;charset=utf-8" }),
        filename,
      );
      if (saved === "canceled") return;
      if (!canUseAndroidFiles()) toast.success(t("diagnostics.report.saved", { name: filename }));
    } catch (error) {
      toast.error(isAndroidSaveError(error) ? error.message : t("diagnostics.report.saveFailed"));
    }
  };

  const renderItems = (list: DiagnosticItem[]) => (
    <SettingsBentoCard as="div" spotlight={false} className="overflow-hidden">
      <ul className="divide-y divide-app-border/60">
        {list.map((item) => {
          const { icon: Icon, className } = STATUS_STYLE[item.status];
          return (
            <li key={item.id} data-diagnostic-item={item.id} data-diagnostic-status={item.status} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-tx-primary">{t(`diagnostics.items.${item.id}`)}</span>
                  <span className={cn("inline-flex items-center gap-1 text-xs font-medium", className)}>
                    <Icon size={13} aria-hidden="true" />
                    {t(`diagnostics.status.${item.status}`)}
                  </span>
                </div>
                <p className="mt-0.5 break-words text-xs leading-5 text-tx-secondary">{describe(item)}</p>
              </div>
              {item.action && (
                <button type="button" data-diagnostic-action={item.action} disabled={busyAction !== null || loading} onClick={() => void run(item.action!)} className={buttonClass}>
                  {busyAction === item.action && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                  {t(`diagnostics.actions.${item.action}`)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </SettingsBentoCard>
  );

  return (
    <div className="space-y-5" data-diagnostics-panel="">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-tx-secondary" role="status">
          {loading ? t("diagnostics.checking")
            : loadFailed ? t("diagnostics.loadFailed")
              : problems > 0 ? t("diagnostics.summaryProblems", { count: problems }) : t("diagnostics.summaryOk")}
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-diagnostics-refresh="" disabled={loading} onClick={() => void refresh()} className={buttonClass}>
            <RefreshCw size={13} className={loading ? "animate-spin" : undefined} aria-hidden="true" />
            {t("diagnostics.refresh")}
          </button>
          <button type="button" data-diagnostics-export="" disabled={loading || !snapshot} onClick={openReport} className={buttonClass}>
            <FileJson size={13} aria-hidden="true" />
            {t("diagnostics.report.open")}
          </button>
        </div>
      </div>

      {report !== null && (
        <SettingsBentoCard spotlight={false} className="space-y-3 p-4">
          <div>
            <h4 className="text-sm font-semibold text-tx-primary">{t("diagnostics.report.title")}</h4>
            <p className="mt-1 text-xs leading-5 text-tx-secondary">{t("diagnostics.report.privacy")}</p>
          </div>
          <pre tabIndex={0} data-diagnostics-report="" className="max-h-72 overflow-auto rounded-lg border border-app-border bg-app-bg p-3 text-[11px] leading-5 text-tx-primary">{report}</pre>
          <div className="flex flex-wrap gap-2">
            <button type="button" data-diagnostics-save="" onClick={() => void saveReport()} className={buttonClass}>
              <Download size={13} aria-hidden="true" />{t("diagnostics.report.save")}
            </button>
            <button type="button" onClick={() => void copyReport()} className={buttonClass}>
              <Copy size={13} aria-hidden="true" />{t("diagnostics.report.copy")}
            </button>
            <button type="button" onClick={() => setReport(null)} className={buttonClass}>{t("common.close")}</button>
          </div>
        </SettingsBentoCard>
      )}

      {/* 手机的修改先进本机库，由同步中心处理；其余平台没送到的都在这里。 */}
      {!isAndroidNativeRuntime() && <UnsentEdits onChanged={refresh} />}

      {items.length > 0 && renderItems(items)}
      {adminItems.length > 0 && (
        <section className="space-y-2">
          <h4 className="px-1 text-xs font-semibold text-tx-secondary">{t("diagnostics.adminTitle")}</h4>
          {renderItems(adminItems)}
        </section>
      )}
    </div>
  );
}
