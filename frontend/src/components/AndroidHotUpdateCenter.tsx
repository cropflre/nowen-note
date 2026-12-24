import { translatePlatformMessage } from "@/lib/platformUiMessages";
import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { getHotUpdateController, useHotUpdateSnapshot } from "@/lib/hotUpdate";
import "@/components/center-playful.css";

/**
 * 安卓热更新的常驻入口：按计划检查更新；新版本下载完成后，在底部提示"重启以更新"。
 * 不点也没关系，下次打开应用时自动生效。其他平台什么都不渲染。
 */
export default function AndroidHotUpdateCenter() {
  const { t } = useTranslation();
  const controller = getHotUpdateController();
  const snapshot = useHotUpdateSnapshot();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => controller.startScheduler(), [controller]);

  if (snapshot.phase !== "ready" || !snapshot.pending) return null;
  const key = snapshot.pending.bundleId ?? "builtin";
  if (dismissed === key) return null;

  const apply = () => {
    setApplying(true);
    void controller.apply().finally(() => setApplying(false));
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-[10000] flex justify-center pointer-events-none"
      style={{ paddingBottom: "calc(var(--safe-area-bottom, 0px) + 12px)" }}
    >
      <div
        role="status"
        className="nowen-center-pop pointer-events-auto flex w-[min(92vw,28rem)] items-center gap-2.5 rounded-full border border-white/15 bg-zinc-900/95 px-4 py-2.5 text-sm text-white shadow-xl backdrop-blur-xl dark:bg-zinc-800/95"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
        <RefreshCw className={`h-4 w-4 shrink-0 ${applying ? "animate-spin" : ""}`} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{translatePlatformMessage(t, snapshot.message)}</span>
        <button
          type="button"
          onClick={apply}
          disabled={applying}
          className="nowen-center-pill shrink-0 rounded-full bg-white/20 px-3 py-1 text-xs font-medium hover:bg-white/30 disabled:opacity-60"
        >
          {applying ? t("platformUi.restarting") : t("platformUi.restart")}
        </button>
        <button
          type="button"
          onClick={() => setDismissed(key)}
          className="nowen-center-close shrink-0 rounded-full p-1 hover:bg-white/20"
          aria-label={t("platformUi.nextOpen")}
          title={t("platformUi.nextOpen")}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
