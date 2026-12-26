/**
 * 同步设置 Tab 容器（Phase 7 接线）。
 *
 * 把「同步设置」与「冲突中心」组合成设置页的一个入口。
 * 单独拆一个容器而不是直接塞进 SettingsModal，原因：
 * - deviceId 需要在两个子组件间共享（冲突解决要标记是哪台设备的选择）；
 * - Sync V2 关闭时整个区域都不该渲染，判定逻辑集中在这里更清楚；
 * - SettingsModal 已经很长，不该继续堆同步相关状态。
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from 'react-i18next';
import { Capacitor } from "@capacitor/core";
import { AlertTriangle, CheckCircle2, Download, FolderInput, Loader2 } from "lucide-react";

import { ConflictCenter } from "@/components/settings/ConflictCenter";
import { SyncSettingsPanel } from "@/components/settings/SyncSettingsPanel";
import ServerConnectionSettings from "@/components/settings/ServerConnectionSettings";
import {
  SyncV2DisabledError,
  fetchSyncDiagnostics,
  copySyncScopeToPersonal,
  exportSyncScope,
  fetchSyncScopes,
  type SyncScopeStatus,
} from "@/lib/syncLocalApi";
import {
  getAppInfo,
  getLiteMigrationProgress,
  startLiteMigration,
  resetDesktopLocalAuth,
  type LiteMigrationProgress,
} from "@/lib/desktopBridge";
import { getServerUrl } from "@/lib/api";
import { getAccessToken, getRefreshToken } from "@/lib/authSession";
import { isAndroidNativeRuntime } from "@/lib/mobileLocalMode";
import { getQueueLength } from '@/lib/offlineQueue';
import { isLocalAccountBootstrapFailure, needsLocalAccountRecovery } from '@/lib/desktopLocalSession';
import MobileSyncSettings from "./MobileSyncSettings";

export default function SyncSettingsTab() {
  return <SyncSettingsContent mobile={isAndroidNativeRuntime()} />;
}

function SyncSettingsContent({ mobile }: { mobile: boolean }) {
  const { t } = useTranslation();
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [directServer, setDirectServer] = useState(false);
  const [checkingRuntime, setCheckingRuntime] = useState(!mobile);
  const [queueBlocked, setQueueBlocked] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [legacyLite, setLegacyLite] = useState(false);
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [migration, setMigration] = useState<LiteMigrationProgress | null>(null);
  const [previousMigratedServer, setPreviousMigratedServer] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const appInfo = await getAppInfo();
        // 网页和 iOS 直接读写服务器，没有本机同步可管理。
        if (!mobile && !appInfo) {
          if (!cancelled) setDirectServer(true);
          return;
        }
        const completedThisSession = sessionStorage.getItem("nowen-lite-migration-complete-this-session") === "1";
        const connectedUrl = getServerUrl();
        const directRemoteSession = !!appInfo && /^https?:\/\//i.test(connectedUrl)
          && !/^(?:https?:\/\/)(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(connectedUrl);
        if (appInfo && ((appInfo.mode === "lite" && appInfo.runtime !== "local") || directRemoteSession || completedThisSession)) {
          if (appInfo.localRuntimeAvailable === false) {
            if (!cancelled) setRemoteOnly(true);
            return;
          }
          const result = await getLiteMigrationProgress();
          if (!cancelled) {
            const normalizedConnected = connectedUrl.trim().replace(/\/+$/, "");
            const progress = result.progress || { stage: "pending" as const };
            const completedOtherServer = progress.stage === "complete"
              && Boolean(progress.remoteUrl && normalizedConnected && progress.remoteUrl.replace(/\/+$/, "") !== normalizedConnected);
            setLegacyLite(true);
            setPreviousMigratedServer(completedOtherServer ? (progress.remoteUrl || null) : null);
            setMigration(completedOtherServer ? { stage: "pending" } : progress);
          }
          return;
        }
        const diag = await fetchSyncDiagnostics();
        if (!cancelled) setDeviceId(diag.deviceId ?? null);
      } catch (error) {
        // Flag 关闭是默认状态，不是错误：安静地不渲染同步 UI。
        if (!cancelled && error instanceof SyncV2DisabledError) setDisabled(true);
      } finally {
        if (!cancelled) setCheckingRuntime(false);
      }
    })();
    return () => { cancelled = true; };
  }, [reloadKey, mobile]);

  if (checkingRuntime) return <p className="text-sm text-muted-foreground">{t("syncSettingsTab.loading")}</p>;
  if (directServer && Capacitor.isNativePlatform()) return <div className="space-y-8">
    <ServerConnectionSettings />
    <p className="text-sm text-muted-foreground">{t("syncSettingsTab.directServerHint")}</p>
  </div>;
  if (directServer) return <p className="text-sm text-muted-foreground">
    {t("syncSettingsTab.browserServerHint")}
  </p>;

  if (legacyLite) {
    return (
      <LiteMigrationWizard
        progress={migration}
        previousRemoteUrl={previousMigratedServer}
        onProgress={setMigration}
      />
    );
  }
  if (remoteOnly) return <section className="space-y-3 text-sm">
    <h3 className="font-medium">{t('offlineAvailability.downloadTitle', {defaultValue:'下载到本机，支持离线使用'})}</h3>
    <p>{t('offlineAvailability.installFull', {defaultValue:'当前 Lite 安装包提供在线访问。请安装完整版客户端，在同步设置连接原 NAS 账号后下载笔记和附件。'})}</p>
    <p className="text-muted-foreground">{t('offlineAvailability.keepLiteData', {defaultValue:'安装前请先完成当前设备待同步修改的上传；原账号配置和本机缓存会保留。'})}</p>
  </section>;

  if (disabled) {
    return (
      <div className="space-y-8">
        <ServerConnectionSettings />
        <p className="text-sm text-muted-foreground">{t("syncSettingsTab.disabledHint")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <ServerConnectionSettings />
      {mobile ? <MobileSyncSettings /> : <SyncSettingsPanel onQueueBlocked={setQueueBlocked} />}
      <WorkspaceScopePanel />
      {/* 冲突解决后刷新 deviceId 与诊断，避免显示已处理的冲突数 */}
      <ConflictCenter
        queueBlocked={queueBlocked}
        deviceId={deviceId}
        onResolved={() => setReloadKey((n) => n + 1)}
      />
    </div>
  );
}

function LiteMigrationWizard({progress,previousRemoteUrl,onProgress}:{
  progress: LiteMigrationProgress | null;
  previousRemoteUrl?: string | null;
  onProgress: (value:LiteMigrationProgress) => void;
}) {
  const { t } = useTranslation();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<string|null>(null);
  const stage = progress?.stage || "pending";
  const running = busy || ["preparing","downloading","applying","attachments","verifying","switching"].includes(stage);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(async () => {
      const result = await getLiteMigrationProgress();
      if (result.progress) onProgress(result.progress);
    },1500);
    return () => window.clearInterval(timer);
  },[running,onProgress]);

  const start = async (recover = false) => {
    if (getQueueLength() > 0) { setError(t('offlineAvailability.pendingWrites', {defaultValue:'请先完成本机待同步修改的上传，再下载到本机。原有修改会保留。'})); return; }
    const token = getAccessToken();
    if (!token) { setError(t("syncSettingsTab.authRequired")); return; }
    const serverUrl = getServerUrl();
    setBusy(true);
    try {
      if (recover) {
        const recovery = await resetDesktopLocalAuth();
        if (recovery.cancelled) return;
        if (!recovery.ok) throw new Error(recovery.error || recovery.reason || 'local-account-unavailable');
      }
      if (getAccessToken() !== token || getServerUrl() !== serverUrl) return;
      setError(null);
      const refreshToken = getRefreshToken();
      const result = refreshToken ? await startLiteMigration(serverUrl, token, refreshToken) : await startLiteMigration(serverUrl, token);
      if (result.progress) onProgress(result.progress);
      if (result.progress?.stage === "complete") {
        sessionStorage.setItem("nowen-lite-migration-complete-this-session","1");
      }
      if (!result.ok) setError(result.progress?.error || result.error || t("syncSettingsTab.migrationFailed"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  };

  return <section className="space-y-4 rounded-lg border p-4">
    <div>
      <h3 className="font-medium">{t('offlineAvailability.downloadTitle', {defaultValue:'下载到本机，支持离线使用'})}</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {t('offlineAvailability.migrationHint', {defaultValue:'当前正在直接访问服务器。下载会复制远端笔记与附件并核对完整性，完成前仍保持原有访问方式，且不会删除远端数据。本机已有笔记也将同步到该账号。'})}
      </p>
    </div>
    {previousRemoteUrl && stage !== "complete" ? (
      <div
        role="alert"
        className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-800 dark:text-amber-200"
      >
        {t("syncSettingsTab.previousServerWarning", { server: previousRemoteUrl })}
      </div>
    ) : null}
    <div className="rounded-md bg-muted/50 p-3 text-sm">
      <div className="flex items-center gap-2">
        {stage === "complete" ? <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          : running ? <Loader2 className="h-4 w-4 animate-spin" />
            : <AlertTriangle className="h-4 w-4 text-amber-600" />}
        <span>{t(`syncSettingsTab.migrationStages.${stage}`)}</span>
      </div>
      {progress ? <p className="mt-2 text-xs text-muted-foreground">
        {t("offlineAvailability.downloadedEntries", { downloaded: progress.downloaded || 0, applied: progress.applied || 0 })}
        {stage === "attachments" ? ` · ${t("syncSettingsTab.attachmentProgress", { done: progress.attachmentsDone || 0, pending: progress.attachmentsPending || 0 })}` : ""}
      </p> : null}
    </div>
    {(error || progress?.error) ? <p className="text-sm text-destructive">{needsLocalAccountRecovery(error || progress?.error || '') ? t('offlineAvailability.localAccountRecoveryHint')
      : isLocalAccountBootstrapFailure(error || progress?.error || '') ? t('offlineAvailability.localAccountUnavailableHint', { code: error || progress?.error })
        : error || progress?.error}</p> : null}
    {needsLocalAccountRecovery(error || '') && <button type="button" disabled={running} onClick={()=>void start(true)}
      className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">{t('offlineAvailability.recoverLocalAccount')}</button>}
    {stage === "complete" ? <p className="text-sm text-emerald-700">{t('offlineAvailability.migrationComplete', {defaultValue:'笔记已保存到本机。退出并重新打开应用后，可继续下载剩余附件；附件离线状态请在同步设置中核验。'})}</p>
      : <button type="button" disabled={running} onClick={() => { void start(); }}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">
          {running ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {stage === "failed" || stage === "auth_required" ? t("syncSettingsTab.retryMigration") : t("syncSettingsTab.startMigration")}
        </button>}
  </section>;
}

function WorkspaceScopePanel() {
  const { t } = useTranslation();
  const [items, setItems] = useState<SyncScopeStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setItems((await fetchSyncScopes()).items.filter((item) => item.workspaceId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const download = async (scope: SyncScopeStatus) => {
    setBusy(scope.scopeKey);
    setError(null);
    try {
      const payload = await exportSyncScope(scope.scopeKey);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `nowen-${scope.workspaceName || scope.workspaceId}-recovery.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const copy = async (scope: SyncScopeStatus) => {
    if (!window.confirm(t("conflictCenter.confirmCopyRecovery"))) return;
    setBusy(scope.scopeKey);
    setError(null);
    try {
      await copySyncScopeToPersonal(scope.scopeKey);
      await reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />{t("syncSettingsTab.loadingWorkspace")}
    </div>;
  }
  if (items.length === 0) return null;

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">{t("syncSettingsTab.workspaceSync")}</h3>
      <div className="space-y-2">
        {items.map((scope) => (
          <div key={scope.scopeKey} className="rounded-md border p-3 text-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">{scope.workspaceName || scope.workspaceId}</p>
                <p className="mt-1 text-muted-foreground">
                  {t("syncSettingsTab.workspaceSummary", {
                    role: scope.role ? t(`workspaceMembers.roles.${scope.role}`, { defaultValue: scope.role }) : t("syncSettingsTab.member"),
                    pending: scope.pendingMutations,
                    conflicts: scope.conflictCount,
                  })}
                </p>
              </div>
              <span className={scope.accessStatus === "access_revoked"
                ? "text-destructive"
                : scope.accessStatus === "replan_required"
                  ? "text-amber-600"
                  : "text-emerald-600"}
              >
                {scope.accessStatus === "access_revoked" ? t("syncSettingsTab.accessRevoked")
                  : scope.accessStatus === "replan_required" ? t("syncSettingsTab.replanning") : t("syncSettingsTab.syncing")}
              </span>
            </div>
            {scope.accessStatus === "access_revoked" ? (
              <div className="mt-3 space-y-2">
                <p className="flex gap-2 text-muted-foreground">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  {t("syncSettingsTab.revokedHint")}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy === scope.scopeKey}
                    onClick={() => { void download(scope); }}
                    className="inline-flex items-center gap-1 rounded border px-2 py-1 hover:bg-accent disabled:opacity-50">
                    <Download className="h-3.5 w-3.5" />{t("syncSettingsTab.exportLocal")}
                  </button>
                  <button type="button" disabled={busy === scope.scopeKey}
                    onClick={() => { void copy(scope); }}
                    className="inline-flex items-center gap-1 rounded border px-2 py-1 hover:bg-accent disabled:opacity-50">
                    <FolderInput className="h-3.5 w-3.5" />{t("syncSettingsTab.copyPersonal")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </section>
  );
}
