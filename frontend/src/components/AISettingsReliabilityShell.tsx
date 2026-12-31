import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Database, Loader2, Power, RefreshCw, ShieldCheck } from "lucide-react";
import { isDesktop } from "@/lib/desktopBridge";
import AIAccountConnections from "./AIAccountConnections";
import LocalCliPanel, { UnavailableLocalCliPanel } from "./LocalCliPanel";
import OriginalAISettingsPanel from "./AISettingsPanel";
import EmbeddingSettingsPanel from "./EmbeddingSettingsPanel";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import { getReliableAIStatus, setReliableAIEnabled, type ReliableStatus } from "@/lib/aiReliable";
import { cn } from "@/lib/utils";

/** `serverSettings`: administrators' server-wide switches, shown below the manual AI switch and never dimmed with it. */
export default function AISettingsReliabilityShell({ serverSettings }: { serverSettings?: React.ReactNode } = {}) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const aiAvailable = useAIConnectionAvailable();
  const [status, setStatus] = useState<ReliableStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      setStatus(await getReliableAIStatus());
    } catch (reason) {
      if (!silent) setError((reason as Error)?.message || tRef.current("aiSettingsI18n.loadFailed"));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const handleSettingsChanged = () => void refresh();
    window.addEventListener("nowen:ai-settings-changed", handleSettingsChanged);
    window.addEventListener("nowen:ai-profiles-changed", handleSettingsChanged);
    return () => {
      window.removeEventListener("nowen:ai-settings-changed", handleSettingsChanged);
      window.removeEventListener("nowen:ai-profiles-changed", handleSettingsChanged);
    };
  }, [refresh]);

  const queuedJobs = (status?.index.pending || 0) + (status?.index.processing || 0);
  useEffect(() => {
    if (!aiAvailable || queuedJobs <= 0) return;
    const timer = window.setInterval(() => void refresh(true), 5_000);
    return () => window.clearInterval(timer);
  }, [aiAvailable, queuedJobs, refresh]);

  const vectorState = status?.index.vectorState || (status?.index.vectorAvailable ? "ready" : "unavailable");
  const vectorEngineText = loading
    ? t("aiSettingsI18n.loading")
    : !status?.index.configured
      ? t("aiSettingsI18n.notConfigured")
      : vectorState === "ready"
        ? (status.index.vectorDimension ? t("aiSettingsI18n.dimension", { count: status.index.vectorDimension }) : t("aiSettingsI18n.available"))
        : vectorState === "initializing"
          ? (queuedJobs ? t("aiSettingsI18n.initializingPending", { count: queuedJobs }) : t("aiSettingsI18n.initializing"))
          : t("aiSettingsI18n.extensionFailed");
  const vectorEngineTone = vectorState === "ready"
    ? "text-emerald-600 dark:text-emerald-400"
    : vectorState === "initializing"
      ? "text-blue-600 dark:text-blue-400"
      : "text-red-600 dark:text-red-400";

  const toggle = async () => {
    if (!status || saving) return;
    setSaving(true);
    setError("");
    try {
      const next = await setReliableAIEnabled(!status.enabled);
      setStatus(next);
      window.dispatchEvent(new CustomEvent("nowen:ai-manual-enabled-changed", {
        detail: { enabled: next.enabled },
      }));
    } catch (reason) {
      setError((reason as Error)?.message || t("aiSettingsI18n.toggleFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-start gap-3">
          <div className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
            status?.enabled
              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : "bg-zinc-500/10 text-zinc-500",
          )}>
            <Power size={19} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t("aiSettingsI18n.title")}</h3>
              {status && (
                <span className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] font-medium",
                  status.enabled
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "bg-zinc-500/10 text-zinc-500",
                )}>
                  {status.enabled ? t("aiSettingsI18n.enabled") : t("aiSettingsI18n.disabled")}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
              {t("aiSettingsI18n.description")}
            </p>
          </div>
          <button
            type="button"
            disabled={loading || saving || !status}
            onClick={() => void toggle()}
            className={cn(
              "relative h-7 w-12 shrink-0 rounded-full transition disabled:cursor-not-allowed disabled:opacity-50",
              status?.enabled ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700",
            )}
            aria-label={status?.enabled ? t("aiSettingsI18n.disableAction") : t("aiSettingsI18n.enableAction")}
          >
            <span className={cn(
              "absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all",
              status?.enabled ? "left-6" : "left-1",
            )} />
          </button>
        </div>

        {aiAvailable && <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><ShieldCheck size={12} />{t("aiSettingsI18n.chatModel")}</div>
            <div className="mt-1 truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
              {loading ? t("aiSettingsI18n.loading") : `${status?.provider || t("aiSettingsI18n.notConfigured")} / ${status?.model || t("aiSettingsI18n.notSelected")}`}
            </div>
          </div>
          <div className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><Database size={12} />{t("aiSettingsI18n.embeddingModel")}</div>
            <div className="mt-1 truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
              {loading ? t("aiSettingsI18n.loading") : status?.embeddingModel || t("aiSettingsI18n.embeddingFallback")}
            </div>
          </div>
          <div className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><RefreshCw size={12} />{t("aiSettingsI18n.knowledgeIndex")}</div>
            <div className={cn(
              "mt-1 truncate text-xs font-medium",
              status?.index.stale ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400",
            )}>
              {loading ? t("aiSettingsI18n.loading") : status?.index.stale
                ? t("aiSettingsI18n.indexQueue", { pending: queuedJobs, failed: status.index.failed })
                : t("aiSettingsI18n.indexedNotes", { indexed: status?.index.indexedNotes || 0, total: status?.index.totalNotes || 0 })}
            </div>
          </div>
          <div className="rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><Database size={12} />{t("aiSettingsI18n.vectorEngine")}</div>
            <div className={cn("mt-1 truncate text-xs font-medium", vectorEngineTone)}>
              {vectorEngineText}
            </div>
          </div>
        </div>}

        {(saving || error || status?.configurationError) && (
          <div className={cn(
            "mt-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs",
            error || status?.configurationError
              ? "border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300"
              : "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-300",
          )}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : <AlertTriangle size={14} />}
            {saving ? t("aiSettingsI18n.switching") : error || status?.configurationError?.error}
          </div>
        )}
      </section>

      {status && <AIAccountConnections enabled={status.enabled} preferred={status.serverDoubao?"doubao":status.serverWorkBuddy?"workbuddy":undefined} />}
      {status && isDesktop() && !status.serverWorkBuddy && !status.serverDoubao && (status.localCli
        ? <LocalCliPanel config={status.localCli} aiEnabled={status.enabled} />
        : <UnavailableLocalCliPanel />)}
      {serverSettings}

      <div className={cn(!status?.enabled && "rounded-2xl ring-1 ring-zinc-200 opacity-80 dark:ring-zinc-800")}>
        <OriginalAISettingsPanel />
      </div>

      <div className={cn("nowen-embedding-settings", !status?.enabled && "rounded-2xl ring-1 ring-zinc-200 opacity-80 dark:ring-zinc-800")}>
        <style>{`.nowen-embedding-settings > section > div.mt-5.grid > div:nth-child(4) { display: none; }`}</style>
        {aiAvailable && status?.index.configured && !status.index.vectorAvailable && queuedJobs > 0 && (
          <div className="mb-3 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-700 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-300">
            {t("aiSettingsI18n.indexHint")}
          </div>
        )}
        <EmbeddingSettingsPanel showIndexControls={aiAvailable} />
      </div>
    </div>
  );
}
