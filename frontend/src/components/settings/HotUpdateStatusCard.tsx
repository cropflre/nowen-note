import { translatePlatformMessage } from "@/lib/platformUiMessages";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { formatAppDateTime } from "@/lib/dateTime";
import { getHotUpdateController, useHotUpdateSnapshot } from "@/lib/hotUpdate";
import { SwitchRow } from "./preferences/PreferenceControls";

/**
 * 「关于」页的热更新卡片（仅安卓）：分别显示正在运行的版本、安装包版本和壳版本号，
 * 可以手动检查更新、立即重启生效，以及关闭 Wi-Fi 下的自动下载。
 */
export default function HotUpdateStatusCard() {
  const { t } = useTranslation();
  const controller = getHotUpdateController();
  const snapshot = useHotUpdateSnapshot();
  const [checking, setChecking] = useState(false);
  if (snapshot.phase === "unsupported") return null;

  const busy = checking || snapshot.phase === "checking" || snapshot.phase === "downloading";
  const runningLabel = snapshot.currentBundleId ? t("platformUi.hotUpdate") : t("platformUi.bundled");
  const lastCheck = snapshot.lastCheckAt ? formatAppDateTime(snapshot.lastCheckAt) : t("platformUi.neverCheck");

  const check = () => {
    setChecking(true);
    void controller.check({ manual: true }).finally(() => setChecking(false));
  };

  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-800/30 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t("platformUi.appUpdate")}</h3>
        <button
          type="button"
          onClick={check}
          disabled={busy || snapshot.phase === "disabled"}
          className="flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400 hover:text-accent-primary disabled:opacity-50"
        >
          <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
          {busy ? t("platformUi.checking") : t("platformUi.checkUpdate")}
        </button>
      </div>

      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-xs">
        <span className="text-zinc-500 dark:text-zinc-400">{t("platformUi.running")}</span>
        <span className="font-mono text-zinc-900 dark:text-zinc-100">
          v{snapshot.currentVersion}
          <span className="ml-2 font-sans text-zinc-400">{runningLabel}</span>
        </span>
        <span className="text-zinc-500 dark:text-zinc-400">{t("platformUi.installer")}</span>
        <span className="font-mono text-zinc-900 dark:text-zinc-100">
          {snapshot.runtime?.versionName ? `v${snapshot.runtime.versionName}` : "—"}
        </span>
        <span className="text-zinc-500 dark:text-zinc-400">{t("platformUi.shell")}</span>
        <span className="font-mono text-zinc-900 dark:text-zinc-100 break-all">{snapshot.runtime?.runtimeVersion || "—"}</span>
        <span className="text-zinc-500 dark:text-zinc-400">{t("platformUi.lastCheck")}</span>
        <span className="text-zinc-900 dark:text-zinc-100">{lastCheck}</span>
      </div>

      {snapshot.message && <p className="text-xs text-zinc-600 dark:text-zinc-300">{translatePlatformMessage(t, snapshot.message)}</p>}

      {snapshot.phase === "ready" && snapshot.pending && (
        <button
          type="button"
          onClick={() => void controller.apply()}
          className="w-full px-3 py-2 rounded-lg bg-accent-primary text-white text-sm font-medium hover:opacity-90"
        >
          {t("platformUi.restartUpdate")}
        </button>
      )}

      <div className="-mx-4 border-t border-zinc-200 dark:border-zinc-800">
        <SwitchRow
          title={t("platformUi.autoUpdate")}
          description={t("platformUi.autoAndroid")}
          checked={snapshot.autoDownload}
          onChange={(enabled) => controller.setAutoDownload(enabled)}
          disabled={snapshot.phase === "disabled"}
        />
      </div>
    </div>
  );
}
