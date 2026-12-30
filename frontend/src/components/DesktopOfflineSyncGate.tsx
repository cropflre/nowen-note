import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DesktopDownloadError,
  automaticallyDownloadDesktopCopy,
  clearDesktopDirectRemote,
  isLocalAccountBootstrapFailure,
  isMigrationBusyError,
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

const KNOWN_QUIP_STAGES = new Set([
  'pending',
  'preparing',
  'downloading',
  'applying',
  'attachments',
  'verifying',
  'switching',
  'auth_required',
  'failed',
]);

function resolveStepIndex(stage: string): number {
  switch (stage) {
    case 'pending':
    case 'preparing':
      return 0;
    case 'downloading':
    case 'applying':
      return 1;
    case 'attachments':
      return 2;
    case 'verifying':
      return 3;
    case 'switching':
      return 4;
    default:
      return -1;
  }
}

/** 灵动俏皮的「云端 → 本地书桌」搬家小剧场 SVG 插画，自动响应亮/暗主题与当前阶段。 */
function CloudToDeskScene({
  stage,
  active,
  hasError,
}: {
  stage: string;
  active: boolean;
  hasError: boolean;
}) {
  const isDone = stage === 'switching';
  const isAttachments = stage === 'attachments';
  const isVerifying = stage === 'verifying';
  const accentColor = hasError
    ? 'var(--color-accent-warning, #f59e0b)'
    : isDone
      ? 'var(--color-accent-secondary, #22c55e)'
      : 'var(--color-accent-primary, #3b82f6)';

  return (
    <div className="relative mx-auto flex h-28 w-full max-w-[300px] items-center justify-center select-none" aria-hidden="true">
      {/* 柔和光晕底座 */}
      <div
        className="pointer-events-none absolute inset-x-10 top-4 bottom-2 rounded-full blur-2xl opacity-25 transition-colors duration-500"
        style={{ background: accentColor }}
      />

      <svg
        viewBox="0 0 260 112"
        className="relative z-10 h-full w-full overflow-visible"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* 四角闪烁小星光 */}
        <g
          className={active || isDone ? 'nowen-gate-sparkle' : ''}
          style={{ transformOrigin: '34px 24px', animationDelay: '0s' }}
        >
          <path d="M34 17 L35.8 22.2 L41 24 L35.8 25.8 L34 31 L32.2 25.8 L27 24 L32.2 22.2 Z" fill={accentColor} fillOpacity="0.72" />
        </g>
        <g
          className={active || isDone ? 'nowen-gate-sparkle' : ''}
          style={{ transformOrigin: '130px 16px', animationDelay: '0.8s' }}
        >
          <path d="M130 11 L131.3 14.7 L135 16 L131.3 17.3 L130 21 L128.7 17.3 L125 16 L128.7 14.7 Z" fill="var(--color-accent-secondary, #22c55e)" fillOpacity="0.78" />
        </g>
        <g
          className={active || isDone ? 'nowen-gate-sparkle' : ''}
          style={{ transformOrigin: '226px 26px', animationDelay: '1.4s' }}
        >
          <path d="M226 20 L227.4 24.6 L232 26 L227.4 27.4 L226 32 L224.6 27.4 L220 26 L224.6 24.6 Z" fill={accentColor} fillOpacity="0.62" />
        </g>

        {/* 云端到本机的弧形传送轨道 */}
        <path
          d="M 62 62 Q 130 18 198 62"
          stroke={accentColor}
          strokeOpacity={hasError ? 0.28 : 0.4}
          strokeWidth="2.2"
          strokeDasharray="5 6"
          strokeLinecap="round"
        />

        {/* 飞跃的小笔记 / 小附件纸片（仅在活跃搬运时起飞） */}
        {active && !hasError && (
          <g transform="translate(42, 16)">
            {[0, 0.7, 1.4].map((delay, idx) => (
              <g
                key={idx}
                className="nowen-gate-packet"
                style={{ animationDelay: `${delay}s` }}
              >
                {isAttachments ? (
                  <>
                    <rect
                      x="-9"
                      y="-7"
                      width="18"
                      height="14"
                      rx="4"
                      fill="var(--color-elevated, #ffffff)"
                      stroke={accentColor}
                      strokeWidth="1.6"
                    />
                    <circle cx="-3" cy="-2" r="2" fill="var(--color-accent-secondary, #22c55e)" />
                    <path d="M-6 4 L-1 0 L2 3 L5 0 L7 4 Z" fill={accentColor} fillOpacity="0.75" />
                  </>
                ) : (
                  <>
                    <rect
                      x="-8"
                      y="-10"
                      width="16"
                      height="20"
                      rx="3.5"
                      fill="var(--color-elevated, #ffffff)"
                      stroke={accentColor}
                      strokeWidth="1.6"
                    />
                    <line x1="-4.5" y1="-4" x2="4.5" y2="-4" stroke={accentColor} strokeWidth="1.6" strokeLinecap="round" />
                    <line x1="-4.5" y1="0" x2="3" y2="0" stroke="var(--color-text-tertiary, #9ca3af)" strokeWidth="1.5" strokeLinecap="round" />
                    <line x1="-4.5" y1="4" x2="4" y2="4" stroke="var(--color-text-tertiary, #9ca3af)" strokeWidth="1.5" strokeLinecap="round" />
                  </>
                )}
              </g>
            ))}
          </g>
        )}

        {/* 左侧：软萌小云朵 */}
        <g className={active && !hasError ? 'nowen-gate-cloud' : ''} style={{ transformOrigin: '52px 68px' }}>
          <ellipse cx="52" cy="96" rx="22" ry="4.5" fill="var(--color-text-primary, #111827)" fillOpacity="0.08" />
          <path
            d="M32 82 H74 C81.7 82 88 75.7 88 68 C88 60.8 82.6 54.9 75.6 54.1 C73.2 44.3 64.4 37 53.8 37 C42.1 37 32.5 46 31.5 57.5 C25.5 58.6 21 63.8 21 70 C21 76.6 26 82 32 82 Z"
            fill="var(--color-elevated, #ffffff)"
            stroke={accentColor}
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          {/* 小云朵表情 */}
          {hasError ? (
            <>
              <circle cx="46" cy="65" r="2.2" fill="var(--color-text-primary, #111827)" />
              <circle cx="60" cy="65" r="2.2" fill="var(--color-text-primary, #111827)" />
              <circle cx="53" cy="72" r="2.3" stroke="var(--color-accent-warning, #f59e0b)" strokeWidth="1.8" />
            </>
          ) : (
            <>
              <circle cx="45.5" cy="64" r="2.3" fill="var(--color-text-primary, #111827)" />
              <circle cx="60.5" cy="64" r="2.3" fill="var(--color-text-primary, #111827)" />
              {/* 害羞小腮红 */}
              <ellipse cx="40.5" cy="68.5" rx="3" ry="1.6" fill="#fb7185" fillOpacity="0.45" />
              <ellipse cx="65.5" cy="68.5" rx="3" ry="1.6" fill="#fb7185" fillOpacity="0.45" />
              <path
                d="M49.5 69.5 Q53 73.2 56.5 69.5"
                stroke="var(--color-text-primary, #111827)"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </>
          )}
        </g>

        {/* 右侧：本机小笔记本 / 书桌 */}
        <g className={active && !hasError ? 'nowen-gate-desk' : ''} style={{ transformOrigin: '206px 70px' }}>
          <ellipse cx="206" cy="96" rx="26" ry="4.5" fill="var(--color-text-primary, #111827)" fillOpacity="0.08" />
          {/* 屏幕外壳 */}
          <rect
            x="178"
            y="44"
            width="56"
            height="38"
            rx="8"
            fill="var(--color-elevated, #ffffff)"
            stroke={accentColor}
            strokeWidth="2.2"
          />
          {/* 屏幕内底色 */}
          <rect
            x="183.5"
            y="49.5"
            width="45"
            height="27"
            rx="4.5"
            fill={accentColor}
            fillOpacity="0.12"
          />
          {/* 屏幕内容随阶段变化 */}
          {isDone ? (
            <path
              d="M198 63.5 L203.5 68.8 L215 57.5"
              stroke="var(--color-accent-secondary, #22c55e)"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : isVerifying ? (
            <>
              <circle cx="204" cy="62" r="5.5" stroke={accentColor} strokeWidth="2" />
              <line x1="208.2" y1="66.2" x2="212.5" y2="70.5" stroke={accentColor} strokeWidth="2.2" strokeLinecap="round" />
            </>
          ) : hasError ? (
            <>
              <line x1="206" y1="56" x2="206" y2="64" stroke="var(--color-accent-warning, #f59e0b)" strokeWidth="2.4" strokeLinecap="round" />
              <circle cx="206" cy="69" r="1.6" fill="var(--color-accent-warning, #f59e0b)" />
            </>
          ) : (
            <>
              <line x1="190" y1="57" x2="216" y2="57" stroke={accentColor} strokeWidth="2.2" strokeLinecap="round" />
              <line x1="190" y1="63" x2="221" y2="63" stroke={accentColor} strokeOpacity="0.6" strokeWidth="2" strokeLinecap="round" />
              <line x1="190" y1="69" x2="209" y2="69" stroke="var(--color-accent-secondary, #22c55e)" strokeWidth="2" strokeLinecap="round" />
            </>
          )}
          {/* 笔记本底座 */}
          <path
            d="M171 84 H241 C242.1 84 243 84.9 243 86 C243 88.2 241.2 90 239 90 H173 C170.8 90 169 88.2 169 86 C169 84.9 169.9 84 171 84 Z"
            fill="var(--color-elevated, #ffffff)"
            stroke={accentColor}
            strokeWidth="2"
          />
          <rect x="200" y="85.8" width="12" height="2" rx="1" fill={accentColor} fillOpacity="0.5" />
        </g>
      </svg>
    </div>
  );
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
  /** 后端已有同一轮首次下载在跑（409 MIGRATION_BUSY）：静默续接进度观察，绝不闪现报错。 */
  const [observingInFlight,setObservingInFlight] = useState(false);
  const [progress,setProgress] = useState<LiteMigrationProgress | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const finalizeObserved = useRef<(() => void) | null>(null);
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
      setObservingInFlight(false);
      const token = getAccessToken() || '', serverUrl = getServerUrl();
      const normalizedServer = serverUrl.replace(/\/+$/, '');
      // 保留同一服务器已拉取的进度数据，避免重试或续接时计数器闪烁清零。
      setProgress((prev) => (
        prev && prev.remoteUrl && prev.remoteUrl.replace(/\/+$/, '') !== normalizedServer ? null : prev
      ));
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
          if (isMigrationBusyError(reason)) {
            // 后台已有下载任务在执行：不要标记失败、不要弹出错误提示，直接切入平滑观察模式。
            setError('');
            setBlocked(false);
            setDetail('');
            setObservingInFlight(true);
            if (!bridge.getLiteMigrationProgress) {
              timer = setTimeout(() => void run(), 3000);
            }
          } else {
            const message = reason instanceof Error ? reason.message : String(reason);
            setError(message);
            permanent = message === 'LOCAL_ACCOUNT_NOT_FOUND' || (reason instanceof DesktopDownloadError && !reason.retryable);
            setBlocked(permanent);
            setDetail(reason instanceof DesktopDownloadError ? reason.diagnostic ?? '' : '');
            if (!recover && !permanent && !needsLocalAccountRecovery(message)) timer = setTimeout(()=>void run(),5000);
          }
        }
      } finally {
        running = false;
        if (!cancelled) setBusy(false);
        if (current()) setFailedEdits(getFailedQueueItems().length);
      }
    };
    const online = () => { if (permanent) return; clearTimeout(timer); void run(); };
    finalizeObserved.current = () => {
      if (running || cancelled) return;
      clearTimeout(timer);
      void run();
    };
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
    return () => {
      cancelled = true;
      retry.current = null;
      finalizeObserved.current = null;
      recoverLocalAccount.current = null;
      continueOnline.current = null;
      clearTimeout(timer);
      window.removeEventListener('online',online);
    };
  },[bridge,ready]);

  const active = busy || observingInFlight;
  const observingInFlightRef = useRef(observingInFlight);
  observingInFlightRef.current = observingInFlight;

  useEffect(() => {
    if (!bridge?.getLiteMigrationProgress || !active || ready) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let consecutivePending = 0;
    const serverUrl = getServerUrl(), scope = getOfflineQueueStorageKey();
    const current = () => !cancelled && getServerUrl() === serverUrl && getOfflineQueueStorageKey() === scope;
    const poll = async () => {
      let handedBack = false;
      try {
        const result = await bridge.getLiteMigrationProgress!();
        if (current() && result.ok && result.progress
          && (!result.progress.remoteUrl || result.progress.remoteUrl.replace(/\/+$/,'') === serverUrl.replace(/\/+$/,''))) {
          setProgress(result.progress);
          if (observingInFlightRef.current) {
            const stageValue = result.progress.stage;
            if (stageValue === 'complete' || stageValue === 'failed' || stageValue === 'auth_required') {
              handedBack = true;
              setObservingInFlight(false);
              finalizeObserved.current?.();
            } else if (stageValue === 'pending') {
              consecutivePending += 1;
              if (consecutivePending >= 5) {
                handedBack = true;
                setObservingInFlight(false);
                finalizeObserved.current?.();
              }
            } else {
              consecutivePending = 0;
            }
          }
        }
      } catch { /* Progress reads are optional; the download request owns success and failure. */ }
      finally { if (current() && !handedBack) timer = setTimeout(poll,1000); }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  },[bridge,active,ready]);

  const exportEdits = () => {
    const url = URL.createObjectURL(new Blob([exportQueueDiagnostics()],{type:'application/json'}));
    const revoke = URL.revokeObjectURL.bind(URL);
    const link = document.createElement('a');
    link.href = url; link.download = `nowen-pending-edits-${Date.now()}.json`;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(()=>revoke(url),1000);
  };

  if (ready) return children;

  const stage = error && !active ? 'failed' : progress?.stage === 'complete' ? 'switching' : progress?.stage || 'preparing';
  const attachmentsDone = Math.max(0,progress?.attachmentsDone || 0);
  const attachmentsTotal = attachmentsDone + Math.max(0,progress?.attachmentsPending || 0);
  const percent = stage === 'attachments' && attachmentsTotal > 0
    ? Math.floor(attachmentsDone / attachmentsTotal * 100) : undefined;
  const isFailureVisual = Boolean(error) && !active;
  const quipStage = KNOWN_QUIP_STAGES.has(stage) ? stage : 'preparing';
  const stepIndex = resolveStepIndex(stage);
  const steps = [
    { key: 'connect', label: t('offlineAvailability.stepLabels.connect') },
    { key: 'notes', label: t('offlineAvailability.stepLabels.notes') },
    { key: 'attachments', label: t('offlineAvailability.stepLabels.attachments') },
    { key: 'verify', label: t('offlineAvailability.stepLabels.verify') },
  ];

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-app-bg px-4 py-8 text-tx-primary sm:px-6">
      {/* NOWEN 氛围极光球（浅色柔光 / 深色能量微光） */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="nowen-gate-orb absolute -top-24 -left-20 h-80 w-80 rounded-full blur-3xl"
          style={{
            background: 'radial-gradient(circle, color-mix(in srgb, var(--color-accent-primary, #3b82f6) 24%, transparent), transparent 70%)',
          }}
        />
        <div
          className="nowen-gate-orb-delayed absolute -right-24 -bottom-24 h-96 w-96 rounded-full blur-3xl"
          style={{
            background: 'radial-gradient(circle, color-mix(in srgb, var(--color-accent-secondary, #22c55e) 20%, transparent), transparent 70%)',
          }}
        />
      </div>

      {/* 主玻璃卡片 */}
      <div
        role="status"
        className="relative z-10 w-full max-w-lg rounded-3xl border border-app-border/80 bg-app-elevated/90 p-6 shadow-xl backdrop-blur-xl transition-all duration-300 sm:p-8"
      >
        {/* 顶部灵动状态徽标 */}
        <div className="mb-3 flex items-center justify-center">
          <span className="inline-flex items-center gap-2 rounded-full border border-app-border/80 bg-app-surface/90 px-3 py-1 text-xs font-medium text-tx-secondary shadow-sm">
            <span className="relative flex h-2 w-2">
              {active && !isFailureVisual && (
                <span
                  className="nowen-gate-ring absolute inline-flex h-full w-full rounded-full"
                  style={{ backgroundColor: 'var(--color-accent-primary, #3b82f6)' }}
                />
              )}
              <span
                className="relative inline-flex h-2 w-2 rounded-full"
                style={{
                  backgroundColor: isFailureVisual
                    ? 'var(--color-accent-warning, #f59e0b)'
                    : stage === 'switching'
                      ? 'var(--color-accent-secondary, #22c55e)'
                      : 'var(--color-accent-primary, #3b82f6)',
                }}
              />
            </span>
            <span>
              {active && !isFailureVisual
                ? t('offlineAvailability.backgroundSyncBadge')
                : t(`offlineAvailability.downloadStages.${stage}`)}
            </span>
          </span>
        </div>

        {/* 灵动插画场景 */}
        <CloudToDeskScene stage={stage} active={active} hasError={isFailureVisual} />

        {/* 标题与俏皮气泡文案 */}
        <div className="mt-2 space-y-2 text-center">
          <h1 className="text-xl font-semibold tracking-tight text-tx-primary">
            {t('offlineAvailability.automaticDownload')}
          </h1>
          <p className="min-h-[1.5rem] text-sm font-medium text-accent-primary">
            {t(`offlineAvailability.playfulQuips.${quipStage}`)}
          </p>
          <p className="text-xs leading-relaxed text-tx-tertiary">
            {t('offlineAvailability.automaticHint')}
          </p>
        </div>

        {/* 四步小旅程进度条 */}
        <div className="mt-5 grid grid-cols-4 gap-1.5" aria-hidden="true">
          {steps.map((step, index) => {
            const completed = stepIndex > index;
            const current = stepIndex === index && !isFailureVisual;
            return (
              <div
                key={step.key}
                className={`flex items-center justify-center gap-1 rounded-xl border px-2 py-1.5 text-[11px] font-medium transition-all duration-300 ${
                  current
                    ? 'border-accent-primary/40 bg-accent-primary/10 text-accent-primary shadow-sm'
                    : completed
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-app-border/60 bg-app-surface/60 text-tx-tertiary'
                }`}
              >
                <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full text-[10px]">
                  {completed ? '✓' : current ? '●' : index + 1}
                </span>
                <span className="truncate">{step.label}</span>
              </div>
            );
          })}
        </div>

        {/* 实时进度条与计数 Bento 卡片 */}
        <div className="mt-5 space-y-3 rounded-2xl border border-app-border/70 bg-app-surface/75 p-4 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium text-tx-secondary">
              {t(`offlineAvailability.downloadStages.${stage}`)}
            </span>
            {percent !== undefined && (
              <span className="rounded-full bg-accent-primary/12 px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-accent-primary">
                {percent}%
              </span>
            )}
          </div>

          <div
            role="progressbar"
            aria-label={t('offlineAvailability.downloadProgress')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={t(`offlineAvailability.downloadStages.${stage}`)}
            className="relative h-2.5 w-full overflow-hidden rounded-full bg-app-hover"
          >
            <div
              aria-hidden="true"
              className={`relative h-full overflow-hidden rounded-full transition-[width] duration-500 ease-out ${
                percent === undefined && active
                  ? 'motion-safe:animate-[nowen-note-progress_1.35s_ease-in-out_infinite]'
                  : ''
              }`}
              style={{
                width: percent !== undefined ? `${percent}%` : active ? '42%' : '0%',
                background: isFailureVisual
                  ? 'var(--color-accent-warning, #f59e0b)'
                  : 'linear-gradient(90deg, var(--color-accent-primary, #3b82f6), color-mix(in srgb, var(--color-accent-primary, #3b82f6) 55%, var(--color-accent-secondary, #22c55e)))',
              }}
            >
              {active && percent !== undefined && percent > 0 && percent < 100 && (
                <span
                  className="nowen-gate-sheen absolute inset-y-0 left-0 w-1/2 rounded-full"
                  style={{
                    background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.45), transparent)',
                  }}
                />
              )}
            </div>
          </div>

          {(progress || attachmentsTotal > 0) && (
            <div className={`grid gap-2 pt-0.5 ${progress && attachmentsTotal > 0 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
              {progress && (
                <div className="rounded-xl border border-app-border/60 bg-app-elevated/80 px-3 py-2 text-center text-xs text-tx-secondary tabular-nums">
                  {t('offlineAvailability.downloadedEntries', {
                    downloaded: progress.downloaded || 0,
                    applied: progress.applied || 0,
                  })}
                </div>
              )}
              {attachmentsTotal > 0 && (
                <div className="rounded-xl border border-app-border/60 bg-app-elevated/80 px-3 py-2 text-center text-xs text-tx-secondary tabular-nums">
                  {t('offlineAvailability.downloadedAttachments', {
                    done: attachmentsDone,
                    total: attachmentsTotal,
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 真实异常 / 恢复操作区（绝不在 409 MIGRATION_BUSY 正常后台下载时闪现） */}
        {error && (
          <div className="mt-4 space-y-3 rounded-2xl border border-amber-500/30 bg-amber-500/8 p-4 text-center text-sm">
            <p className="font-medium text-amber-700 dark:text-amber-300">
              {error === 'LOCAL_ACCOUNT_NOT_FOUND' ? t('auth.localEntry.notFound')
                : needsLocalAccountRecovery(error)
                ? t('offlineAvailability.localAccountRecoveryHint')
                : isLocalAccountBootstrapFailure(error)
                  ? t('offlineAvailability.localAccountUnavailableHint', { code: error })
                  : error}
            </p>
            <p className="text-xs leading-relaxed text-tx-tertiary">
              {t(blocked && error !== 'LOCAL_ACCOUNT_NOT_FOUND' ? 'offlineAvailability.structureHint' : 'offlineAvailability.onlineOnlyHint')}
            </p>
            {detail && (
              <p className="select-text break-words rounded-lg bg-app-surface/80 px-2.5 py-1.5 font-mono text-[11px] text-tx-tertiary">
                {t('offlineAvailability.diagnostic', { detail })}
              </p>
            )}
            <div className="flex flex-wrap justify-center gap-2.5 pt-1">
              {needsLocalAccountRecovery(error) && bridge?.resetLocalAuth && (
                <button
                  type="button"
                  disabled={active}
                  onClick={() => recoverLocalAccount.current?.()}
                  className="rounded-xl bg-accent-primary px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:opacity-95 active:scale-[0.98] disabled:opacity-50"
                >
                  {t('offlineAvailability.recoverLocalAccount')}
                </button>
              )}
              <button
                type="button"
                disabled={active}
                onClick={() => retry.current?.()}
                className="rounded-xl bg-accent-primary px-4 py-2 text-xs font-medium text-white shadow-sm transition hover:opacity-95 active:scale-[0.98] disabled:opacity-50"
              >
                {t('offlineAvailability.retryLegacyEdits')}
              </button>
              <button
                type="button"
                disabled={active}
                onClick={() => continueOnline.current?.()}
                className="rounded-xl border border-app-border bg-app-elevated px-4 py-2 text-xs font-medium text-tx-secondary transition hover:bg-app-hover active:scale-[0.98] disabled:opacity-50"
              >
                {t('offlineAvailability.continueOnline')}
              </button>
            </div>
          </div>
        )}

        {failedEdits > 0 && (
          <div className="mt-4 space-y-2.5 rounded-2xl border border-app-border/70 bg-app-surface/80 p-4 text-center text-xs text-tx-secondary">
            <p>{t('offlineAvailability.legacyEditsRetained', { count: failedEdits })}</p>
            <div className="flex justify-center">
              <button
                type="button"
                onClick={exportEdits}
                className="rounded-xl border border-app-border bg-app-elevated px-3.5 py-2 text-xs font-medium text-tx-primary transition hover:bg-app-hover active:scale-[0.98]"
              >
                {t('offlineAvailability.exportLegacyEdits')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
