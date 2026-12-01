import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DesktopDownloadError,
  automaticallyDownloadDesktopCopy,
  clearDesktopDirectRemote,
  isLocalAccountBootstrapFailure,
  needsLocalAccountRecovery,
  rememberDesktopDirectRemote,
} from '@/lib/desktopLocalSession';
import type { LiteMigrationProgress, NowenDesktopAPI } from '@/lib/desktopBridge';
import { getAccessToken, getRefreshToken } from '@/lib/authSession';
import { getServerUrl } from '@/lib/api';
import { exportQueueDiagnostics, getFailedQueueItems, getQueueLength, retryFailedQueueItems } from '@/lib/offlineQueue';
import { getOfflineQueueStorageKey } from '@/lib/offlineScope';
import { syncNow } from '@/lib/syncEngine';
import { toast } from '@/lib/toast';
import '@/loading-experience.css';

const DESKTOP_LOCAL_SYNC_HANDOFF_KEY = 'nowen-desktop-local-sync-handoff';

function formatSyncServerLabel(serverUrl: string): string {
  try {
    const parsed = new URL(serverUrl);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return serverUrl;
  }
}

export default function DesktopOfflineSyncGate({children}: {children:ReactNode}) {
  const { t } = useTranslation();
  const bridge = (window as unknown as {nowenDesktop?:NowenDesktopAPI}).nowenDesktop;
  const [ready,setReady] = useState(!bridge?.isDesktop);
  const [error,setError] = useState('');
  /** 失败的脱敏诊断，供用户转交支持人员；只在后端给出时才有。 */
  const [detail,setDetail] = useState('');
  /** 失败无法靠重试解决：已停止自动重试，只剩手动重试与继续在线使用。 */
  const [blocked,setBlocked] = useState(false);
  const [failedEdits,setFailedEdits] = useState(0);
  const [busy,setBusy] = useState(false);
  const [progress,setProgress] = useState<LiteMigrationProgress | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const recoverLocalAccount = useRef<(() => void) | null>(null);
  const continueOnline = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!bridge?.isDesktop || ready) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    // 最近一次失败是否不可重试：为真时，5 秒定时重试和「网络恢复」事件都不能再自动重跑。
    let permanent = false;
    const run = async (recover = false) => {
      if (running || cancelled) return;
      clearTimeout(timer);
      running = true;
      setBusy(true);
      setProgress(null);
      const token = getAccessToken() || '', serverUrl = getServerUrl();
      const scope = getOfflineQueueStorageKey();
      const current = () => !cancelled && getAccessToken() === token && getOfflineQueueStorageKey() === scope && getServerUrl() === serverUrl;
      try {
        if (recover) {
          const result = await bridge.resetLocalAuth!();
          if (!current() || result.cancelled) return;
          if (!result.ok) throw new Error(result.error || 'local-account-unavailable');
          setError('');
        }
        if (getQueueLength() > 0) await syncNow();
        if (!current()) return;
        const changed = await automaticallyDownloadDesktopCopy(bridge,serverUrl,token,getQueueLength,getRefreshToken());
        if (!current()) return;
        if (changed) {
          const info = await bridge.getAppInfo();
          if (!current()) return;
          if (!info?.localServerUrl) throw new Error('本地服务暂不可用，将自动重试。');
          try { sessionStorage.setItem(DESKTOP_LOCAL_SYNC_HANDOFF_KEY, serverUrl); } catch { /* ignore */ }
          localStorage.removeItem('nowen-prefer-cloud');
          clearDesktopDirectRemote();
          const url = new URL(window.location.href);
          url.searchParams.set('serverUrl',info.localServerUrl);
          window.location.replace(url.href);
          return;
        }
        try {
          const handedOffServer = sessionStorage.getItem(DESKTOP_LOCAL_SYNC_HANDOFF_KEY);
          if (handedOffServer) {
            sessionStorage.removeItem(DESKTOP_LOCAL_SYNC_HANDOFF_KEY);
            toast.info(t('offlineAvailability.localSyncHandoffNotice', { server: formatSyncServerLabel(handedOffServer) }));
          }
        } catch { /* ignore */ }
        setReady(true);
      } catch (reason) {
        if (!cancelled) {
          const message = reason instanceof Error ? reason.message : String(reason);
          setError(message);
          permanent = reason instanceof DesktopDownloadError && !reason.retryable;
          setBlocked(permanent);
          setDetail(reason instanceof DesktopDownloadError ? reason.diagnostic ?? '' : '');
          if (!recover && !permanent && !needsLocalAccountRecovery(message)) timer = setTimeout(()=>void run(),5000);
        }
      } finally {
        running = false;
        if (!cancelled) setBusy(false);
        if (current()) setFailedEdits(getFailedQueueItems().length);
      }
    };
    const online = () => { if (permanent) return; clearTimeout(timer); void run(); };
    retry.current = () => {
      if (running || cancelled) return;
      clearDesktopDirectRemote();
      retryFailedQueueItems();
      // 手动重试永远允许：用户可能已经在服务器上修复了数据。
      permanent = false;
      online();
    };
    recoverLocalAccount.current = () => { void run(true); };
    continueOnline.current = () => {
      if (running || cancelled) return;
      cancelled = true;
      clearTimeout(timer);
      rememberDesktopDirectRemote(getServerUrl());
      setReady(true);
    };
    window.addEventListener('online',online);
    void run();
    return () => { cancelled = true; retry.current = null; recoverLocalAccount.current = null; continueOnline.current = null; clearTimeout(timer); window.removeEventListener('online',online); };
  },[bridge,ready]);
  useEffect(() => {
    if (!bridge?.getLiteMigrationProgress || !busy || ready) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const serverUrl = getServerUrl(), scope = getOfflineQueueStorageKey();
    const current = () => !cancelled && getServerUrl() === serverUrl && getOfflineQueueStorageKey() === scope;
    const poll = async () => {
      try {
        const result = await bridge.getLiteMigrationProgress!();
        if (current() && result.ok && result.progress
          && (!result.progress.remoteUrl || result.progress.remoteUrl.replace(/\/+$/,'') === serverUrl.replace(/\/+$/,''))) {
          setProgress(result.progress);
        }
      } catch { /* Progress reads are optional; the download request owns success and failure. */ }
      finally { if (current()) timer = setTimeout(poll,1000); }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  },[bridge,busy,ready]);
  const exportEdits = () => {
    const url = URL.createObjectURL(new Blob([exportQueueDiagnostics()],{type:'application/json'}));
    const revoke = URL.revokeObjectURL.bind(URL);
    const link = document.createElement('a');
    link.href = url; link.download = `nowen-pending-edits-${Date.now()}.json`;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(()=>revoke(url),1000);
  };
  if (ready) return children;
  const stage = error && !busy ? 'failed' : progress?.stage === 'complete' ? 'switching' : progress?.stage || 'preparing';
  const attachmentsDone = Math.max(0,progress?.attachmentsDone || 0);
  const attachmentsTotal = attachmentsDone + Math.max(0,progress?.attachmentsPending || 0);
  const percent = stage === 'attachments' && attachmentsTotal > 0
    ? Math.floor(attachmentsDone / attachmentsTotal * 100) : undefined;
  return <div className="min-h-screen flex items-center justify-center bg-app-bg text-tx-primary px-6">
    <div role="status" className="w-full max-w-md space-y-3 text-center">
      <p>{t('offlineAvailability.automaticDownload')}</p>
      <p className="text-sm text-tx-tertiary">{t('offlineAvailability.automaticHint')}</p>
      <div className="space-y-2 text-sm">
        <div className="flex items-center justify-between gap-3 text-tx-secondary">
          <span>{t(`offlineAvailability.downloadStages.${stage}`)}</span>
          {percent !== undefined && <span className="tabular-nums">{percent}%</span>}
        </div>
        <div role="progressbar" aria-label={t('offlineAvailability.downloadProgress')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
          aria-valuetext={t(`offlineAvailability.downloadStages.${stage}`)}
          className="h-2 w-full overflow-hidden rounded-full bg-app-hover">
          <div aria-hidden="true"
            className={`h-full rounded-full bg-accent-primary transition-[width] duration-300 ${percent === undefined && busy ? 'motion-safe:animate-[nowen-note-progress_1.15s_ease-in-out_infinite]' : ''}`}
            style={{width:percent !== undefined ? `${percent}%` : busy ? '36%' : '0%'}} />
        </div>
        {progress && <p className="text-tx-tertiary tabular-nums">{t('offlineAvailability.downloadedEntries',{
          downloaded:progress.downloaded || 0,applied:progress.applied || 0,
        })}</p>}
        {attachmentsTotal > 0 && <p className="text-tx-tertiary tabular-nums">{t('offlineAvailability.downloadedAttachments',{
          done:attachmentsDone,total:attachmentsTotal,
        })}</p>}
      </div>
      {error && <p className="text-sm text-amber-600">{needsLocalAccountRecovery(error) ? t('offlineAvailability.localAccountRecoveryHint')
        : isLocalAccountBootstrapFailure(error) ? t('offlineAvailability.localAccountUnavailableHint',{code:error}) : error}</p>}
      {failedEdits > 0 && <div className="space-y-3 text-sm">
        <p>{t('offlineAvailability.legacyEditsRetained',{count:failedEdits})}</p>
        <div className="flex justify-center gap-3">
          <button type="button" onClick={exportEdits} className="rounded border border-app-border px-3 py-2">{t('offlineAvailability.exportLegacyEdits')}</button>
        </div>
      </div>}
      {error && <div className="space-y-3 text-sm">
        <p className="text-tx-tertiary">{t(blocked ? 'offlineAvailability.structureHint' : 'offlineAvailability.onlineOnlyHint')}</p>
        {detail && <p className="select-text break-words text-xs text-tx-tertiary">{t('offlineAvailability.diagnostic',{detail})}</p>}
        <div className="flex flex-wrap justify-center gap-3">
          {needsLocalAccountRecovery(error) && bridge?.resetLocalAuth && <button type="button" disabled={busy} onClick={()=>recoverLocalAccount.current?.()} className="rounded border border-app-border px-3 py-2 disabled:opacity-50">{t('offlineAvailability.recoverLocalAccount')}</button>}
          <button type="button" disabled={busy} onClick={()=>retry.current?.()} className="rounded border border-app-border px-3 py-2 disabled:opacity-50">{t('offlineAvailability.retryLegacyEdits')}</button>
          <button type="button" disabled={busy} onClick={()=>continueOnline.current?.()} className="rounded border border-app-border px-3 py-2 disabled:opacity-50">{t('offlineAvailability.continueOnline')}</button>
        </div>
      </div>}
    </div>
  </div>;
}
