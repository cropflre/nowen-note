import { PersonalIntegrity } from "./PersonalIntegrity";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Cloud,
  CloudOff,
  Copy,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  Server,
} from "lucide-react";
import { OfflineAvailability } from "./OfflineAvailability";
import { formatAppDateTime } from "@/lib/dateTime";
import { DESKTOP_SYNC_CHANGED_EVENT, notifyDesktopSyncChanged } from "@/lib/desktopSyncEvents";
import { allNoteSavesSettled } from "@/lib/noteSaves";
import { getAccountLibraries, isDesktop, type LibraryCatalog } from "@/lib/desktopBridge";
import { resolveDesktopAccountDisplay } from "@/lib/desktopAccountDisplay";
import { getServerUrl } from "@/lib/api";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import { buildSyncDiagnosticReport } from "@/lib/syncDiagnosticReport";
import * as syncLocalApi from "@/lib/syncLocalApi";
import {
  applyTreeQueueRepair,
  previewTreeQueueRepair,
  type TreeRepairPreview,
  connectSyncServer,
  disableSync,
  fetchSyncDiagnostics,
  fetchSyncSettings,
  loginSyncServer,
  startSyncBootstrap,
  SyncV2DisabledError,
  triggerSyncNow,
  type SyncBootstrapProgress,
  type SyncDiagnostics,
  type SyncSettingsResponse,
} from "@/lib/syncLocalApi";


function normalizeSyncServerInput(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function notifyWorkspaceSyncRefresh(reason = "sync-v2"): void {
  notifyDesktopSyncChanged({ refreshWorkspace: true, reason });
}

/**
 * 同步是可选能力：展示一目了然的当前状态，提供一键同步/连接/关闭，
 * 将设备 ID、游标等工程师字段默认收入「高级诊断」折叠区。
 */
export function SyncSettingsPanel({ onQueueBlocked }: { onQueueBlocked?: (blocked: boolean) => void } = {}) {
  const { i18n, t } = useTranslation();
  const [settings, setSettings] = useState<SyncSettingsResponse | null>(null);
  const [diagnostics, setDiagnostics] = useState<SyncDiagnostics | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<"login" | "bootstrap" | "resume" | "disable" | "sync" | "repair" | null>(null);
  const [preview, setPreview] = useState<{
    profileId: string; entityId: string; token: string; change: TreeRepairPreview["changes"][number];
  } | null>(null);
  const busy = action !== null;
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [twoFactorTicket, setTwoFactorTicket] = useState("");
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [confirmServerSwitch, setConfirmServerSwitch] = useState(false);
  const [copiedDiagnostic, setCopiedDiagnostic] = useState(false);
  const [bootstrapStage, setBootstrapStage] = useState<SyncBootstrapProgress["status"] | null>(null);

  const [catalog, setCatalog] = useState<LibraryCatalog | null>(null);
  const [separate, setSeparate] = useState(false);
  const [online, setOnline] = useState<boolean>(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const library = catalog?.libraries.find(item => item.id === catalog.activeId);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    if (!settings?.supportsAccountLibraries) return;
    let cancelled = false;
    void getAccountLibraries()?.list().then(result => {
      if (cancelled || !result) return;
      setCatalog(result);
      const current = result.libraries.find(item => item.id === result.activeId);
      if (current) {
        setServerUrl(value => value || current.serverUrl);
        setUsername(value => value || current.username);
      }
    }).catch(() => { if (!cancelled) setError(t("desktopSyncPanel.libraryError")); });
    return () => { cancelled = true; };
  }, [settings?.supportsAccountLibraries, t]);

  const switchLibrary = async (target: string | syncLocalApi.AccountLibrary) => {
    setAction("login");
    setError(null);
    setNotice(null);
    try {
      window.dispatchEvent(new CustomEvent("nowen:before-note-switch"));
      await allNoteSavesSettled();
      const result = await getAccountLibraries()?.switchTo(target);
      if (result?.current) setNotice(t("desktopSyncPanel.currentLibrary"));
      else if (!result?.ok && !result?.canceled) setError(t("desktopSyncPanel.libraryError"));
    } catch {
      setError(t("desktopSyncPanel.libraryError"));
    } finally {
      setAction(null);
    }
  };

  const toggleSeparate = () => {
    setError(null);
    setNotice(null);
    setPassword("");
    setTwoFactorCode("");
    setTwoFactorTicket("");
    setConfirmServerSwitch(false);
    setUsername(separate ? library?.username || "" : "");
    setServerUrl(settings?.activeProfile?.serverUrl || settings?.profiles[0]?.serverUrl || library?.serverUrl || "");
    setSeparate(!separate);
  };

  const reload = useCallback(async () => {
    try {
      const next = await fetchSyncSettings();
      setSettings(next);
      setSettingsError(null);
      const savedUrl = next.activeProfile?.serverUrl || next.profiles[0]?.serverUrl;
      if (savedUrl) {
        setServerUrl((current) => current || savedUrl);
      }
      setUnavailable(false);
      setDiagnosticsError(null);
      setDiagnostics((current) => current?.profileId === (next.activeProfile?.id ?? null) ? current : null);
      if (next.profiles.length > 0) {
        try {
          setDiagnostics(await fetchSyncDiagnostics());
        } catch (err) {
          setDiagnosticsError(err instanceof Error ? err.message : String(err));
        }
      }
    } catch (err) {
      if (err instanceof SyncV2DisabledError) {
        setUnavailable(true);
      } else {
        setSettingsError(err instanceof Error ? err.message : String(err));
        setDiagnostics(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const queueIssues = settings?.mode === "server" && settings.activeProfile?.id === diagnostics?.profileId
    ? diagnostics?.treeQueueIssues ?? [] : [];
  const blocked = settings?.mode === "server" && (diagnostics?.lastError === "VERSION_CONFLICT" || queueIssues.length > 0);
  useEffect(() => { onQueueBlocked?.(blocked); }, [blocked, onQueueBlocked]);

  const activePendingDownloads = Math.max(
    0,
    (diagnostics?.offline?.attachments.pendingDownloads ?? 0)
      - (diagnostics?.offline?.attachments.deferredDownloads ?? 0),
  );
  const activeAttachmentTransfer = Boolean(
    diagnostics?.offline
    && (activePendingDownloads > 0 || diagnostics.offline.verificationPending),
  );
  const pollMs = activeAttachmentTransfer ? 2500 : 5000;

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => { void reload(); }, pollMs);
    const onSyncChanged = (event: Event) => {
      const reason = (event as CustomEvent<{ reason?: string }>).detail?.reason;
      if (reason && reason.startsWith("sync-conflict")) setNotice(null);
      void reload();
    };
    window.addEventListener(DESKTOP_SYNC_CHANGED_EVENT, onSyncChanged);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(DESKTOP_SYNC_CHANGED_EVENT, onSyncChanged);
    };
  }, [reload, pollMs]);

  const bootstrap = async () => {
    setAction("bootstrap");
    setBootstrapStage("preparing");
    let fetchBootstrapProgress: (() => Promise<SyncBootstrapProgress>) | undefined;
    try {
      const candidate = (syncLocalApi as Record<string, unknown>).fetchSyncBootstrapProgress;
      if (typeof candidate === "function") {
        fetchBootstrapProgress = candidate as () => Promise<SyncBootstrapProgress>;
      }
    } catch {
      /* partial test mocks may omit optional exports */
    }
    const pollTimer = fetchBootstrapProgress
      ? window.setInterval(() => {
        void fetchBootstrapProgress!()
          .then((progress) => {
            if (progress?.status) setBootstrapStage(progress.status);
          })
          .catch(() => { /* 忽略轮询抖动 */ });
      }, 1500)
      : null;
    try {
      const progress = await startSyncBootstrap();
      setBootstrapStage(progress.status);
      if (progress.status === "failed") {
        throw new Error(progress.error || t("desktopSyncPanel.bootstrapFailed"));
      }
      notifyWorkspaceSyncRefresh();
      setNotice(progress.status === "ready" && progress.engineRunning
        ? t("desktopSyncPanel.bootstrapDone")
        : t("desktopSyncPanel.bootstrapIncomplete"));
    } finally {
      if (pollTimer !== null) window.clearInterval(pollTimer);
    }
  };

  const normalizedTargetUrl = normalizeSyncServerInput(serverUrl).replace(/\/+$/, "").toLowerCase();
  const switchedFromProfile = (() => {
    if (separate) return null;
    const localNotes = settings?.localNoteCount ?? 0;
    if (!localNotes || !/^https?:\/\//i.test(normalizedTargetUrl)) return null;
    const syncedProfiles = (settings?.profiles || []).filter((p) => Boolean(p.remoteUserId || p.enabled));
    if (syncedProfiles.length === 0) return null;
    const sameServer = syncedProfiles.some(
      (p) => p.serverUrl.trim().replace(/\/+$/, "").toLowerCase() === normalizedTargetUrl,
    );
    return sameServer ? null : syncedProfiles[0];
  })();

  const handleConnect = async () => {
    if (busy) return;
    const trimmed = normalizeSyncServerInput(serverUrl);
    if (!/^https?:\/\//i.test(trimmed)) {
      setError(t("desktopSyncPanel.invalidUrl"));
      return;
    }
    if (trimmed !== serverUrl) setServerUrl(trimmed);
    if (switchedFromProfile && !confirmServerSwitch && !twoFactorTicket) {
      setError(t("desktopSyncPanel.switchConfirmRequired"));
      return;
    }
    if (!twoFactorTicket && (!username.trim() || !password)) {
      setError(t("desktopSyncPanel.credentialsRequired"));
      return;
    }
    if (twoFactorTicket && !twoFactorCode.trim()) {
      setError(t("desktopSyncPanel.twoFactorRequired"));
      return;
    }
    setPreview(null);
    setAction("login");
    setError(null);
    setNotice(null);
    try {
      const input = twoFactorTicket
        ? { serverUrl: trimmed, ticket: twoFactorTicket, code: twoFactorCode.trim() }
        : { serverUrl: trimmed, username: username.trim(), password };
      const result = separate ? await syncLocalApi.prepareAccountLibrary(input) : await loginSyncServer(input);
      if (result.requiresTwoFactor) {
        setTwoFactorTicket(result.ticket);
        setTwoFactorCode("");
        setNotice(t("desktopSyncPanel.twoFactorNotice", { username: result.username }));
        return;
      }
      setPassword("");
      setTwoFactorTicket("");
      setTwoFactorCode("");
      if ("library" in result) {
        await switchLibrary(result.library);
        return;
      }
      if (separate) throw new Error(t("desktopSyncPanel.libraryError"));
      if (result.bootstrapRequired) {
        await bootstrap();
      } else {
        notifyWorkspaceSyncRefresh();
        setNotice(result.reusedAddress ? t("desktopSyncPanel.addressReused") : t("desktopSyncPanel.loginSuccess"));
      }
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setAction(null);
    }
  };

  const handleBootstrap = async () => {
    if (busy) return;
    setAction("bootstrap");
    setError(null);
    setNotice(null);
    try {
      await bootstrap();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setAction(null);
    }
  };

  const handleResume = async () => {
    if (busy) return;
    const target = serverUrl.trim() || settings?.profiles[0]?.serverUrl || "";
    if (!target) return;
    setAction("resume");
    setError(null);
    setNotice(null);
    try {
      const result = await connectSyncServer({ serverUrl: target });
      notifyWorkspaceSyncRefresh();
      setNotice(result.engineRunning ? t("desktopSyncPanel.resumedNotice") : t("desktopSyncPanel.serverSavedNotice"));
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setAction(null);
    }
  };

  const handleQueueRepair = async (entityId: string, token?: string) => {
    const profileId = settings?.activeProfile?.id;
    if (busy || !profileId || profileId !== diagnostics?.profileId) return;
    setAction("repair");
    setPreview(null);
    setError(null);
    setNotice(null);
    try {
      if (!token) {
        const result = await previewTreeQueueRepair(entityId);
        setPreview({ profileId, entityId, token: result.token, change: result.changes[0] });
        return;
      }
      const result = await applyTreeQueueRepair(entityId, token);
      setNotice(t("desktopSyncPanel.repairDone", { file: result.backupFilename }));
      notifyWorkspaceSyncRefresh("tree-queue-repair");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setAction(null);
    }
  };

  const handleSyncNow = async () => {
    if (busy) return;
    setAction("sync");
    setError(null);
    setNotice(null);
    try {
      const result = await triggerSyncNow();
      notifyWorkspaceSyncRefresh("sync-now");
      const pending = result.status?.pendingMutations ?? result.status?.pendingCount ?? 0;
      if (!result.engineRunning && result.message) {
        setNotice(t("desktopSyncPanel.notEnabledNotice"));
      } else if (result.rerunRequested) {
        setNotice(t("desktopSyncPanel.rerunNotice"));
      } else if (result.inProgress || result.status?.state === "syncing") {
        setNotice(t("desktopSyncPanel.syncRunningNotice"));
      } else if (result.status?.state === "error") {
        const code = result.status.lastError || "SERVER_ERROR";
        setError(t(`desktopSyncPanel.errors.${code}`, { defaultValue: t("desktopSyncPanel.syncErrorCode", { code }) }));
      } else if (result.status?.state === "offline") {
        setNotice(t("desktopSyncPanel.offlineNotice"));
      } else if ((result.status?.conflictCount ?? 0) > 0) {
        setNotice(t("desktopSyncPanel.conflictNotice", { count: result.status?.conflictCount ?? 0 }));
      } else if (pending > 0) {
        setNotice(t("desktopSyncPanel.pendingNotice", { count: pending }));
      } else {
        setNotice(t("desktopSyncPanel.syncChecked"));
      }
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setAction(null);
    }
  };

  const handleDisable = async () => {
    if (busy) return;
    setPreview(null);
    setAction("disable");
    setError(null);
    setNotice(null);
    try {
      await disableSync();
      notifyDesktopSyncChanged({ reason: "sync-disabled" });
      setNotice(t("desktopSyncPanel.disableNotice"));
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await reload();
    } finally {
      setAction(null);
    }
  };

  const scrollToConflicts = () => {
    try {
      document.querySelector<HTMLElement>("[data-sync-conflict-center]")?.scrollIntoView?.({
        behavior: "smooth",
        block: "start",
      });
    } catch { /* ignore */ }
  };

  const handleCopyDiagnostic = async () => {
    if (!diagnostics) return;
    const timezone = (() => {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; }
    })();
    const payload = JSON.stringify(buildSyncDiagnosticReport({
      diagnostics,
      settings,
      appVersion: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : null,
      runtime: isAndroidNativeRuntime() ? "mobile" : isDesktop() ? "desktop" : "web",
      online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
      timezone,
    }), null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedDiagnostic(true);
      window.setTimeout(() => setCopiedDiagnostic(false), 2000);
    } catch { /* ignore clipboard failure */ }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("desktopSyncPanel.loading")}
      </div>
    );
  }

  if (unavailable) {
    return (
      <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
        {t("desktopSyncPanel.disabledHint")}
      </div>
    );
  }

  if (settingsError || !settings) {
    return (
      <div className="space-y-3 rounded-xl border p-4 text-sm" role="alert">
        <p className="flex items-center gap-2 font-medium">
          <AlertTriangle className="h-4 w-4 text-destructive" />
          {t("desktopSyncPanel.loadFailed")}
        </p>
        <p className="break-words text-xs text-muted-foreground">{settingsError}</p>
        <button type="button" onClick={() => { setLoading(true); void reload(); }} className="rounded-lg border px-3 py-1.5 text-xs hover:bg-muted">
          {t("desktopSyncPanel.retry")}
        </button>
      </div>
    );
  }

  const mode = settings.mode;
  const activeProfile = settings.activeProfile;
  const authorizationExpired = settings.authorizationState === "expired";
  const showLogin = !settings.authorized;
  const canResume = mode === "device-only" && settings.authorized;
  const status = authorizationExpired ? t("desktopSyncPanel.needLogin")
    : canResume ? t("desktopSyncPanel.paused")
      : mode === "device-only" ? t("desktopSyncPanel.notEnabled")
        : showLogin ? t("desktopSyncPanel.waitingLogin")
          : settings.engineRunning ? t("desktopSyncPanel.enabled") : t("desktopSyncPanel.waitingFirstSync");
  const progressLabel = action === "login" ? t("desktopSyncPanel.loggingIn")
    : action === "bootstrap" ? t("desktopSyncPanel.initializing")
      : action === "resume" ? t("desktopSyncPanel.resuming")
        : action === "sync" ? t("desktopSyncPanel.syncing") : t("desktopSyncPanel.disabling");

  const uploads = diagnostics?.attachmentUploads;
  const uploadSummary = [
    (diagnostics?.recovery?.activePendingMutations ?? diagnostics?.pendingMutations) ? t("desktopSyncPanel.pendingChanges", { count: diagnostics?.recovery?.activePendingMutations ?? diagnostics?.pendingMutations }) : "",
    diagnostics?.recovery?.frozenPendingMutations ? t("conflictCenter.frozenPending", { count: diagnostics.recovery.frozenPendingMutations }) : "",
    uploads?.pending ? t("desktopSyncPanel.pendingAttachments", { count: uploads.pending }) : "",
    uploads?.failed ? t("desktopSyncPanel.failedUploads", { count: uploads.failed }) : "",
    uploads?.unconfirmed ? t("desktopSyncPanel.unconfirmed", { count: uploads.unconfirmed }) : "",
  ].filter(Boolean).join(" · ");
  const hasSyncError = Boolean(mode === "server" && diagnostics?.lastError);
  const formattedLastSync = diagnostics?.lastSyncAt
    ? formatAppDateTime(diagnostics.lastSyncAt, undefined, undefined, i18n.language)
    : t("desktopSyncPanel.neverSynced");
  const diagnosticDetail = diagnostics?.lastErrorDiagnostic;
  const diagnosticSummary = diagnosticDetail
    ? Object.entries(diagnosticDetail)
      .filter(([, value]) => typeof value === "string" && value.length > 0)
      .map(([key, value]) => `${key}=${value}`)
      .join(" · ")
    : "";

  const accountDisplay = resolveDesktopAccountDisplay({
    isDesktop: true,
    serverUrl: getServerUrl() || "http://127.0.0.1",
    online,
    syncSettings: {
      ...settings,
      lastError: diagnostics?.lastError ?? settings.lastError ?? null,
    },
    activeLibrary: library ?? null,
  }, t);

  const statusToneClass = authorizationExpired || hasSyncError
    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
    : mode === "server" && settings.engineRunning
      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
      : "bg-muted text-muted-foreground";

  return (
    <div className="space-y-4">
      <section className="space-y-4" aria-label={t("desktopSyncPanel.title")} aria-busy={busy}>
        {/* 主状态卡：状态 + 一键操作 + 3 项通俗概览 */}
        <div className="space-y-4 rounded-xl border border-app-border bg-app-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted/80">
                {authorizationExpired || hasSyncError ? (
                  <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                ) : mode === "server" && settings.engineRunning ? (
                  activeAttachmentTransfer ? (
                    <Loader2 className="h-4 w-4 animate-spin text-accent-primary" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  )
                ) : mode === "server" ? (
                  <Cloud className="h-4 w-4 text-accent-primary" />
                ) : canResume ? (
                  <CloudOff className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <HardDrive className="h-4 w-4 text-muted-foreground" />
                )}
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">{t("desktopSyncPanel.title")}</h3>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${statusToneClass}`} role="status">
                    {status}
                  </span>
                  {accountDisplay?.libraryLabel ? (
                    <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                      {accountDisplay.libraryLabel}
                    </span>
                  ) : null}
                </div>
                {activeProfile ? (
                  <p className="mt-0.5 break-all text-xs text-muted-foreground">
                    {accountDisplay ? `${accountDisplay.label} · ` : (activeProfile.name?.startsWith("@") && activeProfile.remoteUserId ? activeProfile.name + " · " : "")}
                    {activeProfile.serverUrl}
                  </p>
                ) : accountDisplay ? (
                  <p className="mt-0.5 text-xs text-muted-foreground">{accountDisplay.label}</p>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {mode === "server" && settings.engineRunning ? (
                <button
                  type="button"
                  onClick={() => { void handleSyncNow(); }}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {action === "sync" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {action === "sync" ? progressLabel : t("desktopSyncPanel.syncNow")}
                </button>
              ) : null}
              {mode === "server" ? (
                <button
                  type="button"
                  onClick={() => { void handleDisable(); }}
                  disabled={busy}
                  className="rounded-lg border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
                >
                  {action === "disable" ? progressLabel : t("desktopSyncPanel.disableSync")}
                </button>
              ) : null}
            </div>
          </div>

          {(!hasSyncError || authorizationExpired || showLogin) && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {authorizationExpired ? t("desktopSyncPanel.expiredHint")
              : mode === "device-only" ? t("desktopSyncPanel.deviceOnlyHint")
                : showLogin ? t("desktopSyncPanel.loginHint")
                  : settings.engineRunning ? t("desktopSyncPanel.connectedHint")
                    : t("desktopSyncPanel.firstSyncHint")}
          </p>
          )}

          {action === "bootstrap" && bootstrapStage ? (
            <div role="status" className="flex items-center gap-2 rounded-lg border border-indigo-500/25 bg-indigo-500/8 px-3 py-2 text-xs text-indigo-700 dark:text-indigo-300">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              <span>{t(`desktopSyncPanel.stages.${bootstrapStage}`, { defaultValue: t("desktopSyncPanel.initializing") })}</span>
            </div>
          ) : null}

          {settings.authorized && mode === "server" && !settings.engineRunning ? (
            <button
              type="button"
              onClick={() => { void handleBootstrap(); }}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              {action === "bootstrap" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {action === "bootstrap" ? progressLabel : t("desktopSyncPanel.continueFirstSync")}
            </button>
          ) : null}

          {canResume ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2.5 text-xs">
              <span className="break-all text-muted-foreground">
                {t("desktopSyncPanel.lastConnection", { url: settings.profiles[0]?.serverUrl || serverUrl })}
              </span>
              <button
                type="button"
                onClick={() => { void handleResume(); }}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                {action === "resume" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {action === "resume" ? progressLabel : t("desktopSyncPanel.resumeSync")}
              </button>
            </div>
          ) : null}

          {/* 简明三格概览（人话、本地时区） */}
          {mode === "server" && diagnostics ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="rounded-lg bg-muted/40 px-3 py-2">
                <p className="text-[11px] text-muted-foreground">{t("desktopSyncPanel.lastSync")}</p>
                <p className="mt-0.5 text-xs font-medium">{formattedLastSync}</p>
              </div>
              <div className="rounded-lg bg-muted/40 px-3 py-2">
                <p className="text-[11px] text-muted-foreground">{t("desktopSyncPanel.waitingUploads")}</p>
                <p className="mt-0.5 text-xs font-medium">
                  {uploadSummary || t("desktopSyncPanel.noneWaitingUploads")}
                </p>
              </div>
              {diagnostics.conflictCount > 0 ? (
                <button
                  type="button"
                  onClick={scrollToConflicts}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-left transition-colors hover:bg-amber-500/15"
                >
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">{t("desktopSyncPanel.conflictCheckAction")}</p>
                  <p className="mt-0.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
                    {t("desktopSyncPanel.pendingConflicts", { count: diagnostics.recovery?.activeConflicts ?? diagnostics.conflictCount })}
                    {diagnostics.recovery?.frozenConflicts ? ` · ${t("conflictCenter.frozenHeading", { count: diagnostics.recovery.frozenConflicts })}` : ""}
                  </p>
                </button>
              ) : (
                <div className="rounded-lg bg-muted/40 px-3 py-2">
                  <p className="text-[11px] text-muted-foreground">{t("desktopSyncPanel.conflictCheck")}</p>
                  <p className="mt-0.5 text-xs font-medium">{blocked ? t("desktopSyncPanel.checkQueue") : t("desktopSyncPanel.noConflicts")}</p>
                </div>
              )}
            </div>
          ) : null}

          {mode === "server" && !diagnostics ? (
            <button type="button" onClick={() => { void reload(); }} disabled={busy} className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
              {t("desktopSyncPanel.refreshStatus")}
            </button>
          ) : null}

          {/* 出错时直接醒目展示人话原因 + 复制诊断，无需展开折叠区 */}
          {hasSyncError && diagnostics?.lastError ? (
            <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <p className="flex items-start gap-2 text-destructive">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{t(`desktopSyncPanel.errors.${diagnostics.lastError}`, { defaultValue: t("desktopSyncPanel.syncErrorCode", { code: diagnostics.lastError }) })}</span>
                </p>
                <button
                  type="button"
                  onClick={() => { void handleCopyDiagnostic(); }}
                  className="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {copiedDiagnostic ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedDiagnostic ? t("desktopSyncPanel.copied") : t("desktopSyncPanel.copyDiagnostics")}
                </button>
              </div>
              {diagnosticSummary ? (
                <p className="break-all font-mono text-[11px] text-muted-foreground">
                  {t("desktopSyncPanel.redactedDetail", { detail: diagnosticSummary })}
                </p>
              ) : null}
            </div>
          ) : null}
          {isDesktop() && mode === "server" && activeProfile && settings.authorized && diagnostics?.profileId === activeProfile.id && (
            <PersonalIntegrity key={activeProfile.id} profileId={activeProfile.id} reload={reload}
              failed={diagnostics.retryableWrites} disabled={busy || diagnostics.engineStatus?.state === "syncing"} />
          )}
          {queueIssues.length > 0 && (
            <section aria-label={t("desktopSyncPanel.checkQueue")} className="max-h-80 space-y-2 overflow-auto rounded-lg border border-app-border p-3 text-xs">
              {queueIssues.map(issue => {
                const plan = preview?.entityId === issue.entityId && preview.profileId === activeProfile?.id ? preview : null;
                return (
                  <div key={issue.entityId} className="space-y-2 border-b border-app-border pb-2 last:border-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 break-all">
                        <p className="font-medium">{issue.title || issue.entityId}</p>
                        <p className="text-muted-foreground">
                          {issue.operation === "delete" ? t("desktopSyncPanel.treeDelete") : t("desktopSyncPanel.treeChange")}
                          {" · "}{issue.reason === "MISSING_DEPENDENCY" ? t("desktopSyncPanel.dependency")
                            : issue.reason === "VERSION_CONFLICT" ? t("desktopSyncPanel.treeBlocked") : t("desktopSyncPanel.treeFailed")}
                        </p>
                      </div>
                      {!plan && settings.authorized && (
                        <button type="button" disabled={busy} onClick={() => void handleQueueRepair(issue.entityId)}
                          className="rounded-lg border px-3 py-2 hover:bg-muted disabled:opacity-50">
                          {t("desktopSyncPanel.previewRepair")}
                        </button>
                      )}
                    </div>
                    {plan && (
                      <div className="space-y-2 rounded-lg bg-muted/40 p-3">
                        {plan.change.remote ? (
                          <div className="grid gap-2 sm:grid-cols-2">
                            {[plan.change.local, plan.change.remote].map((node, index) => node && (
                              <div key={index} className="break-all">
                                <p className="font-medium">{index ? t("conflictCenter.remoteVersion") : t("conflictCenter.localVersion")}</p>
                                <p>{t("conflictCenter.treeFields.parentId")} · {node.parentTitle || node.parentId || t("desktopSyncPanel.rootFolder")}</p>
                                <p>{t("conflictCenter.treeFields.sortOrder")} · {node.sortOrder}</p>
                              </div>
                            ))}
                          </div>
                        ) : <p>{t("desktopSyncPanel.deleteConfirmed")}</p>}
                        <p className="leading-relaxed">{t("desktopSyncPanel.repairWarning")}</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" disabled={busy} onClick={() => setPreview(null)}
                            className="rounded-lg border px-3 py-2 hover:bg-muted">{t("conflictCenter.cancel")}</button>
                          <button type="button" disabled={busy} onClick={() => void handleQueueRepair(issue.entityId, plan.token)}
                            className="rounded-lg bg-destructive px-3 py-2 text-destructive-foreground disabled:opacity-50">
                            {t("desktopSyncPanel.applyRepair")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              {action === "repair" && <p role="status">{t("desktopSyncPanel.repairing")}</p>}
            </section>
          )}
        </div>

        {settings.libraryBlocked && (
          <p role="alert" className="rounded-lg bg-amber-500/10 p-3 text-xs">{t("desktopSyncPanel.blockedLibrary")}</p>
        )}
        {catalog && (
          <div className="space-y-2 rounded-xl border border-app-border bg-app-surface p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                {t("desktopSyncPanel.localLibrary")}
                <select className="max-w-full rounded-lg border bg-app-surface p-2" disabled={busy || separate}
                  value={catalog.activeId} onChange={event => void switchLibrary(event.target.value)}>
                  <option value="default">{t("desktopSyncPanel.defaultLibrary")}</option>
                  {catalog.libraries.map(item => (
                    <option key={item.id} value={item.id}>@{item.username} · {item.serverUrl}</option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={toggleSeparate} disabled={busy} className="rounded-lg border px-3 py-2 hover:bg-muted">
                {t(separate ? "desktopSyncPanel.cancelLibrary" : "desktopSyncPanel.addLibrary")}
              </button>
            </div>
            <p className="leading-relaxed text-muted-foreground">{t("desktopSyncPanel.libraryHint")}</p>
          </div>
        )}
        {(showLogin && !settings.libraryBlocked) || separate ? (
          <form noValidate className="space-y-3 rounded-xl border border-app-border bg-app-surface p-4" onSubmit={(event) => { event.preventDefault(); void handleConnect(); }}>
            <div className="space-y-1">
              <h4 className="flex items-center gap-2 text-sm font-medium">
                <Server className="h-4 w-4" />
                {t(separate ? "desktopSyncPanel.addLibrary" : "desktopSyncPanel.connectTitle")}
              </h4>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(separate ? "desktopSyncPanel.separateHint" : "desktopSyncPanel.connectHint")}
              </p>
            </div>
            <label className="block space-y-1.5 text-xs">
              <span>{t("desktopSyncPanel.serverAddress")}</span>
              <input
                type="url"
                value={serverUrl}
                onChange={(event) => {
                  setServerUrl(event.target.value);
                  setConfirmServerSwitch(false);
                }}
                onBlur={() => {
                  const normalized = normalizeSyncServerInput(serverUrl);
                  if (normalized && normalized !== serverUrl) setServerUrl(normalized);
                }}
                placeholder={t("desktopSyncPanel.serverPlaceholder")}
                className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm"
                disabled={busy || !!twoFactorTicket}
                required
              />
            </label>
            {switchedFromProfile ? (
              <div
                role="alert"
                className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"
              >
                <p className="flex items-start gap-1.5 font-medium">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {t("desktopSyncPanel.switchWarning", { count: settings?.localNoteCount ?? 0, url: switchedFromProfile.serverUrl })}
                  </span>
                </p>
                <p className="leading-relaxed opacity-90">
                  {t("desktopSyncPanel.switchWarningDesc")}
                </p>
                <label className="flex cursor-pointer items-center gap-2 pt-0.5 font-medium">
                  <input
                    type="checkbox"
                    checked={confirmServerSwitch}
                    onChange={(event) => setConfirmServerSwitch(event.target.checked)}
                    disabled={busy}
                    className="h-3.5 w-3.5 rounded border-amber-500/60"
                  />
                  <span>{t("desktopSyncPanel.switchConfirm")}</span>
                </label>
              </div>
            ) : null}
            {twoFactorTicket ? (
              <label className="block space-y-1.5 text-xs">
                <span>{t("desktopSyncPanel.twoFactorCode")}</span>
                <input
                  type="text"
                  autoComplete="one-time-code"
                  value={twoFactorCode}
                  onChange={(event) => setTwoFactorCode(event.target.value)}
                  className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm"
                  disabled={busy}
                  required
                />
              </label>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs">
                  <span>{t("desktopSyncPanel.account")}</span>
                  <input
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm"
                    disabled={busy}
                    required
                  />
                </label>
                <label className="block space-y-1.5 text-xs">
                  <span>{t("desktopSyncPanel.password")}</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm"
                    disabled={busy}
                    required
                  />
                </label>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {busy ? progressLabel : separate ? t("desktopSyncPanel.verifyLibrary") : twoFactorTicket ? t("desktopSyncPanel.verifySync") : t("desktopSyncPanel.loginSync")}
              </button>
              {twoFactorTicket ? (
                <button
                  type="button"
                  onClick={() => { setTwoFactorTicket(""); setTwoFactorCode(""); setNotice(null); setError(null); }}
                  disabled={busy}
                  className="rounded-lg border px-3 py-2 text-xs disabled:opacity-50"
                >
                  {t("desktopSyncPanel.backCredentials")}
                </button>
              ) : null}
            </div>
          </form>
        ) : null}

        {/* 离线附件进度卡：仅已开启同步或有离线副本数据时展示 */}
        {(mode === "server" || diagnostics?.offline?.supported) ? (
          <OfflineAvailability offline={diagnostics?.offline} />
        ) : null}

        {notice ? (
          <p role="status" className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {notice}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="flex items-start gap-2 break-words rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {error}
          </p>
        ) : null}
        {diagnosticsError ? (
          <p role="alert" className="break-words text-xs text-destructive">{t("desktopSyncPanel.diagnosticsUnavailable", { detail: diagnosticsError })}</p>
        ) : null}
      </section>

      {mode === "server" && diagnostics ? (
        <SyncDiagnosticsPanel
          diagnostics={diagnostics}
          locale={i18n.language}
          onRefresh={reload}
          onCopy={handleCopyDiagnostic}
          copied={copiedDiagnostic}
          disabled={busy}
        />
      ) : null}
    </div>
  );
}

/**
 * 同步诊断（默认折叠，供排查问题时展开查看与一键复制）。
 * 只展示标识符与计数，不含任何笔记正文或凭据。
 */

function SyncDiagnosticsPanel({
  diagnostics,
  locale,
  onRefresh,
  onCopy,
  copied,
  disabled,
}: {
  diagnostics: SyncDiagnostics;
  locale: string;
  onRefresh: () => Promise<void> | void;
  onCopy: () => Promise<void> | void;
  copied: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const rows: Array<[string, string]> = [
    [t("desktopSyncPanel.deviceId"), diagnostics.deviceId || "—"],
    [t("desktopSyncPanel.syncServer"), diagnostics.serverUrl || "—"],
    [t("desktopSyncPanel.localCursor"), String(diagnostics.localCursor)],
    [t("desktopSyncPanel.pendingEntries"), String(diagnostics.pendingMutations)],
    [t("desktopSyncPanel.unresolvedConflicts"), String(diagnostics.conflictCount)],
    ...(diagnostics.recovery ? [
      [t("conflictCenter.activePending"), String(diagnostics.recovery.activePendingMutations)] as [string, string],
      [t("conflictCenter.frozenPendingLabel"), String(diagnostics.recovery.frozenPendingMutations)] as [string, string],
      [t("conflictCenter.activeConflicts"), String(diagnostics.recovery.activeConflicts)] as [string, string],
      [t("conflictCenter.frozenConflictLabel"), String(diagnostics.recovery.frozenConflicts)] as [string, string],
    ] : []),
    [t("desktopSyncPanel.recentSync"), diagnostics.lastSyncAt ? formatAppDateTime(diagnostics.lastSyncAt, undefined, undefined, locale) : "—"],
    [t("desktopSyncPanel.recentContact"), diagnostics.lastSeenAt ? formatAppDateTime(diagnostics.lastSeenAt, undefined, undefined, locale) : "—"],
    [t("desktopSyncPanel.recentError"), diagnostics.lastError || t("desktopSyncPanel.none")],
  ];

  return (
    <details className="group rounded-xl border border-app-border bg-app-surface/40 text-xs">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-muted-foreground hover:text-foreground">
        <span className="flex items-center gap-1.5 font-medium">
          <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
          {t("desktopSyncPanel.advancedDiagnostics")}
        </span>
        <span className="text-[11px]">{t("desktopSyncPanel.advancedHint")}</span>
      </summary>

      <div className="space-y-3 border-t border-app-border px-4 py-3">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => { void onCopy(); }}
            disabled={disabled}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? t("desktopSyncPanel.copied") : t("desktopSyncPanel.copyDiagnostics")}
          </button>
          <button
            type="button"
            onClick={() => { void onRefresh(); }}
            disabled={disabled}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className="h-3 w-3" />
            {t("desktopSyncPanel.refresh")}
          </button>
        </div>

        <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="truncate font-mono" title={value}>{value}</dd>
            </div>
          ))}
        </dl>

        {diagnostics.pendingSample.length > 0 ? (
          <details className="rounded-lg border p-2.5 text-xs">
            <summary className="cursor-pointer text-muted-foreground">
              {diagnostics.pendingMutations > diagnostics.pendingSample.length
                ? t("desktopSyncPanel.pendingSampleMany", { shown: diagnostics.pendingSample.length, total: diagnostics.pendingMutations })
                : t("desktopSyncPanel.pendingSample", { count: diagnostics.pendingSample.length })}
            </summary>
            <ul className="mt-2 space-y-1">
              {diagnostics.pendingSample.map((item) => (
                <li key={`${item.entityType}-${item.entityId}`} className="font-mono">
                  {item.entityType} · {item.operation} · {t("desktopSyncPanel.retryCount", { count: item.retryCount })}
                  {item.lastError ? ` · ${item.lastError}` : ""}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-muted-foreground">
              {t("desktopSyncPanel.pendingSavedHint")}
            </p>
          </details>
        ) : null}
      </div>
    </details>
  );
}
