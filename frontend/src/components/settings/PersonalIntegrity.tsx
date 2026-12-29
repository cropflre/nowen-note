import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ShieldCheck, RefreshCw } from "lucide-react";
import { allNoteSavesSettled } from "@/lib/noteSaves";
import { runPersonalCheck, retryFailedWrites, type IntegrityPreview } from "@/lib/syncLocalApi";
import { notifyDesktopSyncChanged } from "@/lib/desktopSyncEvents";

export function PersonalIntegrity({ profileId, disabled, failed, reload }: {
  profileId: string; disabled: boolean; failed?: number; reload: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [plan, setPlan] = useState<IntegrityPreview | null>(null);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function run(action: "preview" | "apply" | "retry") {
    if (pending.current || disabled || (action === "apply" && !plan?.token)) return;
    const controller = new AbortController();
    pending.current = controller;
    setWorking(true);
    setPlan(null);
    setMessage("");
    try {
      await allNoteSavesSettled();
      if (controller.signal.aborted) return;
      if (action === "retry") {
        await retryFailedWrites(profileId, controller.signal);
        await reload();
        return;
      }
      const result = await runPersonalCheck(profileId, controller.signal, action === "apply" ? plan?.token : undefined);
      if ("repaired" in result) {
        setMessage(t("desktopSyncPanel.integrityDone", { count: result.repaired }));
        notifyDesktopSyncChanged({ refreshWorkspace: true, reason: "integrity" });
        await reload();
      } else {
        const total = Object.values(result.differences).reduce((sum, n) => sum + n, 0);
        setMessage(t("desktopSyncPanel.integrityResult", { total, eligible: result.repairable }));
        if (result.repairable > 0) setPlan(result);
      }
    } catch {
      if (!controller.signal.aborted) setMessage(t("desktopSyncPanel.integrityUnavailable"));
    } finally {
      pending.current = null;
      setWorking(false);
    }
  }
  const button = "inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs hover:bg-muted disabled:opacity-50";
  return <div className="space-y-2 text-xs" aria-busy={working}>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={working || disabled} onClick={() => void run("preview")}>
        <ShieldCheck size={14} />{t("desktopSyncPanel.integrityCheck")}
      </button>
      {failed ? <button type="button" className={button} disabled={working || disabled} onClick={() => void run("retry")}>
        <RefreshCw size={14} />{t("desktopSyncPanel.retryFailed", { count: failed })}
      </button> : null}
    </div>
    {message && <p role="status" className="break-words text-muted-foreground">{message}</p>}
    {plan && <div className="space-y-2 rounded-lg border p-3">
      <p>{t("desktopSyncPanel.integrityWarning", { count: plan.repairable })}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={disabled} onClick={() => void run("apply")}>{t("desktopSyncPanel.integrityApply")}</button>
        <button type="button" className={button} onClick={() => setPlan(null)}>{t("common.cancel")}</button>
      </div>
    </div>}
  </div>;
}
