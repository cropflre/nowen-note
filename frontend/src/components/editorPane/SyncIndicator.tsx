import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { formatAppDateTime, formatAppTime, parseServerTime } from "@/lib/dateTime";
import { AlertTriangle, Check, Cloud, CloudOff, RefreshCw } from "lucide-react";
import { SyncStatus } from "@/store/AppContext";
import { cn } from "@/lib/utils";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import { hasPendingNoteSyncConflict } from "@/lib/noteSyncSafety";
import { useOfflineQueue } from "@/hooks/useOfflineQueue";
import { describeUnsentReason, needsAttention } from "@/lib/unsentEdits";
import { useTranslation } from "react-i18next";

export function SyncIndicator({
  syncStatus,
  lastSyncedAt,
  onManualSync,
  noteId,
  noteUpdatedAt,
}: {
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  onManualSync: () => void;
  noteId: string;
  noteUpdatedAt: string;
}) {
  const { t, i18n } = useTranslation();
  const android = isAndroidNativeRuntime();
  // Android 的修改先写入本机数据库，排队上传由 SyncStatusBadge 说明，这里仍是“已保存到本机”。
  // 其它端没有这一层，服务器还没收到的修改不能显示成“已同步”。
  const waiting = syncStatus === "queued" || syncStatus === "offline";
  // 协同输入可能每个按键都收到回执。只合并连续的成功提示，失败和离线状态立即显示。
  const [savingNote, setSavingNote] = useState<string | null>(null);
  useEffect(() => {
    if (syncStatus === "saved" && savingNote === noteId) {
      const timer = window.setTimeout(() => setSavingNote(null), 150);
      return () => window.clearTimeout(timer);
    }
    setSavingNote(syncStatus === "saving" ? noteId : null);
  }, [noteId, syncStatus, savingNote]);

  const displayStatus: SyncStatus = syncStatus === "saved" && savingNote === noteId
    ? "saving"
    : waiting ? (android ? "idle" : "queued") : syncStatus;
  const queue = useOfflineQueue();
  const refused = displayStatus === "queued" || displayStatus === "error"
    ? queue.find((item) => item.noteId === noteId && needsAttention(item))
    : undefined;
  const conflict = displayStatus === "queued" && !refused && hasPendingNoteSyncConflict(noteId);
  // 协同初次连接和重连也会收到回执。回执决定保存状态，显示时间只取当前笔记的修改时间。
  const savedAt = lastSyncedAt && (displayStatus === "saved" || displayStatus === "idle")
    ? parseServerTime(noteUpdatedAt)
    : null;
  const savedTime = savedAt ? formatAppTime(savedAt, undefined, undefined, i18n.resolvedLanguage) : "";

  const getTooltip = () => {
    if (refused) return t("unsentEdits.indicatorHint", { reason: describeUnsentReason(refused) });
    switch (displayStatus) {
      case "saving": return t('editor.saving');
      case "error": return t('editor.saveFailed');
      case "queued": return conflict ? t('editor.conflictHint') : t('editor.queuedHint');
      case "saved":
        return savedAt
          ? `${t('editor.allSaved')}：${formatAppDateTime(savedAt, undefined, undefined, i18n.resolvedLanguage)}`
          : t('editor.allSaved');
      default:
        if (savedAt) {
          const diff = Date.now() - savedAt.getTime();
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
      className="flex min-w-0 items-center gap-1.5 whitespace-nowrap px-2 py-1 rounded-md text-[11px] transition-colors hover:bg-app-hover group"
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
        {(displayStatus === "error" || displayStatus === "queued") && (
          <motion.div
            key={displayStatus}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            {displayStatus === "error" || refused || conflict
              ? <AlertTriangle size={13} className={displayStatus === "error" || refused ? "text-accent-danger" : "text-amber-700 dark:text-amber-400"} />
              : <CloudOff size={13} className="text-amber-700 dark:text-amber-400" />}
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
        displayStatus === "saved" && "text-green-600",
        (displayStatus === "error" || refused) && "text-accent-danger",
        displayStatus === "queued" && !refused && "text-amber-700 dark:text-amber-400",
        displayStatus === "idle" && "text-tx-tertiary group-hover:text-tx-secondary",
      )}>
        {displayStatus === "saving" && t('editor.savingStatus')}
        {refused && t("unsentEdits.indicator")}
        {displayStatus === "error" && !refused && t('editor.saveFailedStatus')}
        {displayStatus === "queued" && !refused && (conflict ? t('syncBadge.receipt.conflict') : t('editor.queuedStatus'))}
        {displayStatus === "saved" && (
          <>
            {android ? t("coreUiI18n.savedOnDevice") : t('editor.savedStatus')}
            {!android && savedTime && (
              <span className="ml-1 hidden opacity-70 2xl:inline">
                · {savedTime}
              </span>
            )}
          </>
        )}
        {displayStatus === "idle" && (
          lastSyncedAt
            ? <>{android ? t("coreUiI18n.savedOnDevice") : t('editor.synced')}{savedTime && <span className="ml-1 hidden sm:inline opacity-70">· {savedTime}</span>}</>
            : t('editor.sync')
        )}
      </span>
    </button>
  );
}
