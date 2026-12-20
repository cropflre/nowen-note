import { motion } from "framer-motion";
import { Loader2, ShieldCheck, Save, Upload, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatAppDateTime } from "@/lib/dateTime";
import { cn } from "@/lib/utils";

export default function DataProtectionOverview(props: {
  loading: boolean;
  available: boolean;
  healthy: boolean;
  lastBackup: string | null;
  automatic: boolean;
  schedule: string;
  location: string;
  busy: boolean;
  saving: boolean;
  onBackup: () => void;
  onRestore: () => void;
  onAutomaticChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const statusKey = props.loading
    ? "checking"
    : !props.available
      ? "unavailable"
      : props.healthy
        ? "protected"
        : props.lastBackup
          ? "attention"
          : "noBackup";

  return (
    <section className="group/card relative overflow-hidden rounded-2xl border border-app-border/80 bg-gradient-to-br from-emerald-500/[0.08] via-app-elevated/90 to-teal-500/[0.06] p-4 shadow-xs backdrop-blur-sm transition-colors hover:border-emerald-400/40">
      <div className="pointer-events-none absolute -right-12 -top-12 h-32 w-32 rounded-full bg-emerald-400/15 blur-2xl transition-opacity duration-300 group-hover/card:opacity-100 motion-reduce:transition-none" />

      <div className="relative flex flex-wrap items-center gap-2.5">
        <motion.span
          whileHover={{ rotate: [0, -10, 10, -4, 0], scale: 1.08 }}
          transition={{ duration: 0.45 }}
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl shadow-xs ring-1",
            props.healthy
              ? "bg-gradient-to-br from-emerald-500/20 via-teal-400/18 to-sky-500/20 text-emerald-600 ring-emerald-500/25 dark:text-emerald-300"
              : "bg-app-surface text-tx-tertiary ring-app-border/80",
          )}
        >
          <ShieldCheck size={18} />
        </motion.span>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h4 className="text-sm font-bold text-tx-primary">{t("dataManager.overview.protection")}</h4>
            {props.healthy && (
              <Sparkles size={12} className="text-emerald-500/80 transition-transform duration-200 group-hover/card:rotate-12 group-hover/card:scale-110 motion-reduce:transition-none" aria-hidden="true" />
            )}
          </div>
          <p className="text-[11px] text-tx-secondary">{t("dataManager.overview.fullBackupHint")}</p>
        </div>

        <span
          className={cn(
            "ml-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1",
            props.healthy
              ? "bg-emerald-500/12 text-emerald-700 ring-emerald-500/20 dark:text-emerald-300"
              : !props.available && !props.loading
                ? "bg-rose-500/12 text-rose-600 ring-rose-500/20 dark:text-rose-300"
                : "bg-amber-500/12 text-amber-700 ring-amber-500/20 dark:text-amber-300",
          )}
        >
          <span className="relative flex h-2 w-2">
            {(props.healthy || props.loading) && (
              <span
                className={cn(
                  "absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 motion-reduce:animate-none",
                  props.healthy ? "bg-emerald-400" : "bg-amber-400",
                )}
              />
            )}
            <span
              className={cn(
                "relative inline-flex h-2 w-2 rounded-full",
                props.healthy ? "bg-emerald-500" : !props.available && !props.loading ? "bg-rose-500" : "bg-amber-500",
              )}
            />
          </span>
          {t(`dataManager.overview.${statusKey}`)}
        </span>
      </div>

      <dl className="relative mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="rounded-xl border border-app-border/65 bg-app-surface/75 px-3 py-2">
          <dt className="text-[11px] font-medium text-tx-tertiary">{t("dataManager.overview.lastBackup")}</dt>
          <dd className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-tx-primary">
            {props.lastBackup ? formatAppDateTime(props.lastBackup) : t("dataManager.overview.noBackup")}
          </dd>
        </div>

        <div className="rounded-xl border border-app-border/65 bg-app-surface/75 px-3 py-2">
          <dt className="text-[11px] font-medium text-tx-tertiary">{t("dataManager.overview.automatic")}</dt>
          <dd className="mt-0.5">
            <label className="inline-flex max-w-full cursor-pointer items-center gap-1.5 text-xs font-semibold text-tx-primary">
              <input
                type="checkbox"
                checked={props.automatic}
                disabled={!props.available || props.saving || props.loading}
                onChange={(e) => props.onAutomaticChange(e.target.checked)}
                aria-label={t("dataManager.overview.automatic")}
                className="h-3.5 w-3.5 shrink-0 rounded accent-emerald-600"
              />
              <span className="truncate">{props.schedule}</span>
            </label>
          </dd>
        </div>

        <div className="rounded-xl border border-app-border/65 bg-app-surface/75 px-3 py-2">
          <dt className="text-[11px] font-medium text-tx-tertiary">{t("dataManager.overview.location")}</dt>
          <dd className="mt-0.5 truncate text-xs font-semibold text-tx-primary">{props.location}</dd>
        </div>
      </dl>

      <div className="relative mt-3.5 flex flex-wrap items-center gap-2">
        <motion.button
          type="button"
          whileHover={!props.available || props.loading || props.busy ? undefined : { y: -1 }}
          whileTap={!props.available || props.loading || props.busy ? undefined : { scale: 0.97 }}
          transition={{ duration: 0.12 }}
          disabled={!props.available || props.loading || props.busy}
          onClick={props.onBackup}
          className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-emerald-500/20 transition-shadow hover:shadow-md disabled:opacity-50"
        >
          {props.busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          {t("dataManager.overview.backupNow")}
        </motion.button>
        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.97 }}
          transition={{ duration: 0.12 }}
          onClick={props.onRestore}
          className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface px-3.5 py-2 text-xs font-semibold text-tx-primary transition-colors hover:border-emerald-400/50 hover:text-emerald-600 dark:hover:text-emerald-300"
        >
          <Upload size={14} />
          {t("dataManager.overview.restore")}
        </motion.button>
      </div>
    </section>
  );
}
