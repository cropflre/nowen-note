import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { connectSyncServer, disableSync, fetchOfflineReadiness, triggerSyncNow, type OfflineReadiness, type SyncDiagnostics } from "@/lib/syncLocalApi";
import { getServerUrl } from "@/lib/api";
import { formatAppDateTime } from "@/lib/dateTime";
import { hasSavedMobileAccountSession, isMobileLocalMode, requestMobileAccountLogin, resumeMobileAccountMode } from "@/lib/mobileLocalMode";
import { OfflineAvailability } from "./OfflineAvailability";
import { AttachmentUploads } from "./AttachmentUploads";
import { reloadApp } from "@/lib/nativeRuntimeReload";
import { openInternalNoteLink } from "@/lib/blockNavigation";
import { refreshMobileSyncStatus, useMobileSyncStatus } from "@/lib/useMobileSyncStatus";

/** 逐个核对附件文件，展开后才做；没核对完就接着核对下一批。 */
function OfflineCheck({ diagnostics }: { diagnostics: SyncDiagnostics | null }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState<OfflineReadiness | null>(null);
  const downloads = diagnostics?.attachmentDownloads;
  const version = `${downloads?.pending}/${downloads?.failed}/${diagnostics?.lastSyncAt}`;
  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = async () => {
      const next = await fetchOfflineReadiness().catch(() => null);
      if (!active) return;
      if (next) setOffline(next);
      if (next?.verificationPending) timer = setTimeout(() => { void check(); }, 1000);
    };
    void check();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [open, version]);
  return <div className="space-y-2">
    <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-1 text-left text-sm font-medium active:bg-app-hover">
      {t("mobileSyncState.checkOffline")}
      <ChevronDown size={16} aria-hidden="true" className={`shrink-0 text-tx-tertiary transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <OfflineAvailability offline={offline ?? undefined} />}
  </div>;
}

const openNote = (noteId: string) => {
  window.dispatchEvent(new CustomEvent("nowen:close-settings"));
  openInternalNoteLink(`note:${noteId}`);
};

export default function MobileSyncSettings() {
  const { t, i18n } = useTranslation();
  const { settings, diagnostics, state, readFailed } = useMobileSyncStatus();
  const [busy, setBusy] = useState(false);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? (readFailed ? "mobileSync.settingsReadFailed" : null);
  const syncEnabled = settings?.mode === "server";
  // 独立的「仅此设备」空间与账号库是两份数据；在账号库里关掉同步只是暂停，笔记都还在。
  const localSpace = isMobileLocalMode();
  const savedAccount = localSpace && hasSavedMobileAccountSession();
  const resumeAccount = () => {
    if (!resumeMobileAccountMode()) requestMobileAccountLogin();
    void reloadApp();
  };
  const loginOtherAccount = () => {
    requestMobileAccountLogin();
    void reloadApp();
  };
  const changeMode = async (enabled: boolean) => {
    if (enabled && savedAccount) {
      resumeAccount();
      return;
    }
    if (enabled && (localSpace || !settings?.authorized)) {
      requestMobileAccountLogin();
      void reloadApp();
      return;
    }
    setBusy(true); setError(null);
    try {
      if (enabled) await connectSyncServer({ serverUrl: settings?.profiles[0]?.serverUrl || getServerUrl() });
      else await disableSync();
      await refreshMobileSyncStatus();
    } catch {
      setError("mobileSync.settingsChangeFailed");
    } finally { setBusy(false); }
  };
  const syncNow = async () => {
    setBusy(true); setError(null);
    try { await triggerSyncNow(); await refreshMobileSyncStatus(); }
    catch { setError("mobileSync.startFailed"); }
    finally { setBusy(false); }
  };
  const waitingDownloads = (diagnostics?.attachmentDownloads?.pending ?? 0) + (diagnostics?.attachmentDownloads?.failed ?? 0);
  const syncLabel = state?.action === "retry" ? t("mobileSyncState.retry") : t("mobileSync.syncNow");
  const primaryButton = "min-h-[44px] rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-4 py-2 text-sm font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98]";
  return <div className="space-y-4">
    <section className="space-y-3">
      <h3 className="text-sm font-semibold tracking-tight">{t("mobileSync.title")}</h3>
      {savedAccount && <div className="space-y-2.5 rounded-2xl border border-indigo-400/40 bg-indigo-500/[0.06] p-4 backdrop-blur-sm">
        <p className="text-sm font-semibold">{t("mobileSync.localSpaceTitle")}</p>
        <p className="text-xs leading-relaxed text-tx-tertiary">{t("mobileSync.localSpaceHint")}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3.5 py-2 text-sm font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98]" onClick={resumeAccount}>{t("mobileSync.resumeAccount")}</button>
          <button type="button" className="rounded-xl border border-app-border/90 bg-app-bg/80 px-3.5 py-2 text-sm font-medium shadow-xs transition-all hover:border-indigo-400/50 hover:bg-indigo-500/[0.06] active:scale-[0.98]" onClick={loginOtherAccount}>{t("mobileSync.loginOtherAccount")}</button>
        </div>
      </div>}
      {settings ? <>
        <label className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 shadow-sm backdrop-blur-md transition-all ${!syncEnabled ? "border-indigo-500/50 bg-indigo-500/[0.06] ring-1 ring-indigo-500/20" : "border-app-border/80 bg-app-surface/80 hover:border-app-border"}`}>
          <input type="radio" name="mobile-sync-mode" className="mt-1 accent-indigo-500" checked={!syncEnabled} disabled={busy}
            onChange={() => { void changeMode(false); }} />
          <span className="space-y-1">
            <span className="block text-sm font-semibold">{localSpace ? t("mobileSync.deviceOnly") : t("mobileSync.pauseAccountSync")}</span>
            <span className="block text-xs text-tx-tertiary">{localSpace ? t("mobileSync.deviceOnlyHint") : t("mobileSync.pauseAccountSyncHint")}</span>
          </span>
        </label>
        <label className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-4 shadow-sm backdrop-blur-md transition-all ${syncEnabled ? "border-indigo-500/50 bg-indigo-500/[0.06] ring-1 ring-indigo-500/20" : "border-app-border/80 bg-app-surface/80 hover:border-app-border"}`}>
          <input type="radio" name="mobile-sync-mode" className="mt-1 accent-indigo-500" checked={syncEnabled} disabled={busy}
            onChange={() => { void changeMode(true); }} />
          <span className="space-y-1">
            <span className="block text-sm font-semibold">{t("mobileSync.ownServer")}</span>
            <span className="block text-xs text-tx-tertiary">{t("mobileSync.ownServerHint")}</span>
            {syncEnabled && <span className="mt-1 inline-block rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">{t("mobileSync.connected", { url: settings.activeProfile?.serverUrl || "" })}</span>}
          </span>
        </label>
        <p className="text-xs text-tx-tertiary">{t("mobileSync.devicesHint")}</p>
      </> : <p className="rounded-2xl border border-app-border/70 bg-app-surface/70 px-4 py-3 text-sm text-tx-tertiary backdrop-blur-sm">{error ? t(error) : t("mobileSync.loadingSettings")}</p>}
    </section>
    {!syncEnabled && settings?.authorizationState === "expired" && <div className="space-y-2.5 rounded-2xl border border-amber-400/40 bg-amber-500/[0.08] p-4 text-xs backdrop-blur-sm">
      <p className="font-medium text-amber-800 dark:text-amber-200">{t("offlineAvailability.authExpired")}</p>
      <button type="button" className="rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3.5 py-2 font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98]" onClick={() => { requestMobileAccountLogin(); void reloadApp(); }}>{t("auth.loginButton")}</button>
    </div>}
    {syncEnabled && <>
      <section className="space-y-3 rounded-2xl border border-app-border/80 bg-app-surface/85 p-4 shadow-sm backdrop-blur-md">
        <h3 className="text-sm font-semibold tracking-tight">{t("mobileSync.statusTitle")}</h3>
        <p data-mobile-sync-state={state?.kind} className="text-sm font-medium text-tx-secondary">{state ? t(`mobileSyncState.${state.text}`, state.values) : t("mobileSyncState.loading")}</p>
        {state?.kind === "problem" && <p className="break-words text-xs text-tx-tertiary">{diagnostics?.lastError === "WORKSPACE_READ_ONLY"
          ? t("mobileSyncState.readOnlyWorkspace") : t("mobileSyncState.errorCode", { code: diagnostics?.lastError })}</p>}
        {waitingDownloads > 0 && <p className="text-xs text-tx-tertiary">{t("mobileSyncState.pendingDownloads", { count: waitingDownloads })}</p>}
        {!!diagnostics?.attachmentDownloads?.noSpace && <p className="text-xs text-amber-700 dark:text-amber-400">{t("mobileSyncState.downloadsNoSpace", { action: syncLabel })}</p>}
        <p className="text-xs text-tx-tertiary tabular-nums">{t("mobileSync.lastSync", { time: diagnostics?.lastSyncAt ? formatAppDateTime(diagnostics.lastSyncAt, undefined, undefined, i18n.language) : t("mobileSync.neverSynced") })}</p>
        <div className="flex flex-wrap gap-2">
          {state?.kind === "authExpired" && <button type="button" className={primaryButton} onClick={loginOtherAccount}>{t("mobileSyncState.login")}</button>}
          {state?.kind === "conflicts" && <button type="button" className={primaryButton} onClick={() => document.querySelector("[data-sync-conflict-center]")?.scrollIntoView({ behavior: "smooth" })}>{t("mobileSyncState.viewConflicts")}</button>}
          {state?.kind !== "authExpired" && <button type="button" disabled={busy} className="min-h-[44px] rounded-xl border border-app-border/90 bg-app-bg/80 px-4 py-2 text-sm font-medium shadow-xs transition-all hover:border-indigo-400/50 hover:bg-indigo-500/[0.06] active:scale-[0.98] disabled:opacity-50" onClick={() => void syncNow()}>
            {busy ? t("mobileSync.requestingSync") : syncLabel}
          </button>}
        </div>
      </section>
      <AttachmentUploads version={diagnostics} onOpenNote={openNote} />
    </>}
    {settings && !localSpace && <OfflineCheck diagnostics={diagnostics} />}
    {settings && error && <p className="text-xs text-tx-tertiary">{t(error)}</p>}
  </div>;
}
