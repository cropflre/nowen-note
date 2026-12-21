import { motion, AnimatePresence } from "framer-motion";
import { formatAppDateTime, formatAppTime } from "@/lib/dateTime";
import { Cloud, RefreshCw, Check } from "lucide-react";
import { SyncStatus } from "@/store/AppContext";
import { cn } from "@/lib/utils";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import { useTranslation } from "react-i18next";

export function SyncIndicator({
  syncStatus,
  lastSyncedAt,
  onManualSync,
}: {
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  onManualSync: () => void;
}) {
  const { t, i18n } = useTranslation();
  const android = isAndroidNativeRuntime();
  // 失败、排队和离线状态继续保留在同步状态机中，但不再主动展示为失败提示。
  // 手动同步入口仍保持可见，真正冲突继续走独立的冲突处理流程。
  const displayStatus: SyncStatus =
    syncStatus === "error" || syncStatus === "queued" || syncStatus === "offline"
      ? "idle"
      : syncStatus;
  const formatFullTime = (ts: string) => {
    return formatAppDateTime(ts, undefined, ts, i18n.resolvedLanguage);
  };

  const getTooltip = () => {
    switch (displayStatus) {
      case "saving": return t('editor.saving');
      case "saved":
        return lastSyncedAt
          ? `${t('editor.allSaved')}：${formatFullTime(lastSyncedAt)}`
          : t('editor.allSaved');
      default:
        if (lastSyncedAt) {
          const diff = Date.now() - new Date(lastSyncedAt).getTime();
          if (diff < 10_000) return t('editor.justSaved');
          if (diff < 60_000) return t('editor.savedSecondsAgo', { count: Math.floor(diff / 1000) });
          if (diff < 3600_000) return t('editor.savedMinutesAgo', { count: Math.floor(diff / 60_000) });
          return t('editor.savedHoursAgo', { count: Math.floor(diff / 3600_000) });
        }
        return t('editor.clickToSync');
    }
  };

  return (
    <button
      onClick={onManualSync}
      disabled={syncStatus === "saving" || syncStatus === "offline"}
      title={getTooltip()}
      className="flex min-w-0 md:shrink-0 items-center gap-1.5 whitespace-nowrap px-2 py-1 rounded-md text-[11px] transition-colors hover:bg-app-hover group"
    >
      <AnimatePresence mode="wait">
        {displayStatus === "saving" && (
          <motion.div
            key="saving"
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1, rotate: 360 }}
            exit={{ opacity: 0, scale: 0.5 }}
            transition={{ rotate: { repeat: Infinity, duration: 1, ease: "linear" }, opacity: { duration: 0.15 } }}
          >
            <RefreshCw size={13} className="text-accent-primary" />
          </motion.div>
        )}
        {displayStatus === "saved" && (
          <motion.div
            key="saved"
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: [1.3, 1] }}
            exit={{ opacity: 0, scale: 0.5 }}
            transition={{ duration: 0.25 }}
          >
            <Check size={13} className="text-green-500" />
          </motion.div>
        )}
        {displayStatus === "idle" && (
          <motion.div
            key="idle"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            <Cloud size={13} className="text-tx-tertiary group-hover:text-tx-secondary transition-colors" />
          </motion.div>
        )}
      </AnimatePresence>

      <span className={cn(
        "truncate transition-colors",
        !android && "hidden sm:inline",
        displayStatus === "saving" && "text-accent-primary",
        displayStatus === "saved" && "text-green-500",
        displayStatus === "idle" && "text-tx-tertiary group-hover:text-tx-secondary",
      )}>
        {displayStatus === "saving" && t('editor.savingStatus')}
        {displayStatus === "saved" && (
          <>
            {android ? "已保存到本机" : t('editor.savedStatus')}
            {!android && lastSyncedAt && (
              <span className="ml-1 hidden opacity-70 2xl:inline">
                · {formatAppTime(lastSyncedAt, undefined, lastSyncedAt, i18n.resolvedLanguage)}
              </span>
            )}
          </>
        )}
        {displayStatus === "idle" && (
          lastSyncedAt
            ? <>{android ? "已保存到本机" : t('editor.synced')}<span className="ml-1 hidden sm:inline opacity-70">· {formatAppTime(lastSyncedAt, undefined, lastSyncedAt, i18n.resolvedLanguage)}</span></>
            : t('editor.sync')
        )}
      </span>
    </button>
  );
}
