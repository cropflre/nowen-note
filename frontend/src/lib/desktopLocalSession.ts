import type { User } from '@/types';
import type { LiteMigrationDiagnostic } from './desktopBridge';

/** 后端迁移进度中与首次下载失败处理有关的部分；stage 保持宽松，兼容旧版后端与既有的测试桩。 */
interface DownloadProgress {
  stage: string;
  error?: string | null;
  code?: string | null;
  errorCode?: string | null;
  retryable?: boolean | null;
  diagnostic?: LiteMigrationDiagnostic | null;
}

interface DesktopStartupBridge {
  getAppInfo?: () => Promise<{ runtime?: string; directRemote?: boolean; localRuntimeAvailable?: boolean; localMigrationComplete?: boolean; localServerUrl?: string | null } | null>;
  getLocalAuth: () => Promise<{ token: string; refreshToken?: string; user: User } | null>;
  startLiteMigration?: (serverUrl: string, token: string, refreshToken?: string | null) => Promise<{ok:boolean;error?:string;progress?:DownloadProgress} >;
}

const DESKTOP_DIRECT_REMOTE_KEY = 'nowen-desktop-direct-remote-url';

function normalizeRemoteUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

/** Remember that the user explicitly chose to stay directly connected to this remote server on desktop. */
export function rememberDesktopDirectRemote(serverUrl: string): void {
  const normalized = normalizeRemoteUrl(serverUrl);
  if (!normalized || !/^https?:\/\//.test(normalized)) return;
  try {
    localStorage.setItem(DESKTOP_DIRECT_REMOTE_KEY, normalized);
    localStorage.setItem('nowen-prefer-cloud', '1');
  } catch { /* ignore */ }
}

/** Clear the remembered direct-remote override (e.g. when returning to local mode, retrying download, or logging out). */
export function clearDesktopDirectRemote(): void {
  try {
    localStorage.removeItem(DESKTOP_DIRECT_REMOTE_KEY);
  } catch { /* ignore */ }
}

/** Whether the user explicitly chose direct-remote access for this exact server URL. */
export function isDesktopDirectRemoteRemembered(serverUrl: string): boolean {
  const normalized = normalizeRemoteUrl(serverUrl);
  if (!normalized) return false;
  try {
    return normalizeRemoteUrl(localStorage.getItem(DESKTOP_DIRECT_REMOTE_KEY) || '') === normalized;
  } catch {
    return false;
  }
}

/**
 * 首次下载失败。retryable=false 表示同一份数据再试必然得到同样的结果（例如目录结构无法自动合并），
 * 调用方应停止自动重试，只保留「继续在线使用」和手动重试。
 */
export class DesktopDownloadError extends Error {
  readonly retryable: boolean;
  readonly code: string | null;
  /** 可直接展示给用户转交支持人员的脱敏诊断；后端保证不含任何笔记内容或凭据。 */
  readonly diagnostic: string | null;
  constructor(message: string, options: { retryable?: boolean; code?: string | null; diagnostic?: string | null } = {}) {
    super(message);
    this.name = 'DesktopDownloadError';
    this.retryable = options.retryable !== false;
    this.code = options.code ?? null;
    this.diagnostic = options.diagnostic ?? null;
  }
}

function formatDiagnostic(progress: DownloadProgress | undefined): string | null {
  const d = progress?.diagnostic;
  const parts = [progress?.errorCode, d?.stage, d?.step, d?.reason, d?.sqliteCode,
    d?.entityType && d?.entityId ? `${d.entityType}:${d.entityId}` : null,
    d?.parentState ? `parent=${d.parentState}` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

type DesktopDownloadBridge = Pick<DesktopStartupBridge,'getAppInfo'|'startLiteMigration'>;
const downloads = new WeakMap<DesktopDownloadBridge, {serverUrl:string;token:string;work:Promise<boolean>}>();

/** Reasons the confirmed reset (/auth/desktop/reset-local) repairs: it re-enables, unlocks and re-promotes the account, and keeps its identity. */
export function needsLocalAccountRecovery(error: string) {
  return [
    'LOCAL_ACCOUNT_REQUIRES_MANUAL_LOGIN','LOCAL_ACCOUNT_DISABLED','ACCOUNT_LOCKED',
    'local-account-unavailable',
  ].includes(error);
}

/** 后端已有同一轮首次下载正在执行中（409 MIGRATION_BUSY），不是失败，前端应平滑续接进度观察。 */
export function isMigrationBusyError(reason: unknown): boolean {
  if (reason instanceof DesktopDownloadError) {
    return reason.code === 'MIGRATION_BUSY' || /正在下载到本机，请等待当前操作完成/.test(reason.message);
  }
  const message = reason instanceof Error ? reason.message : String(reason || '');
  return /MIGRATION_BUSY|正在下载到本机，请等待当前操作完成/.test(message);
}

/** The local backend or its desktop secret failed. A reset needs the same secret and backend, so it cannot help. */
export function isLocalAccountBootstrapFailure(error: string) {
  return error === 'BACKEND_UNAVAILABLE' || /^HTTP_\d{3}$/.test(error);
}

/** Every remote desktop login establishes the local copy before opening editors, unless direct remote access was explicitly chosen. */
export async function automaticallyDownloadDesktopCopy(bridge: DesktopDownloadBridge, serverUrl: string, token: string, pendingWrites: () => number, refreshToken?: string | null): Promise<boolean> {
  const info = await bridge.getAppInfo?.();
  if (!info || info.localRuntimeAvailable === false || info.directRemote === true || !bridge.startLiteMigration || !serverUrl || !token) return false;
  if (isDesktopDirectRemoteRemembered(serverUrl)) return false;
  if (info.runtime === 'local' && info.localServerUrl?.replace(/\/$/,'') === serverUrl.replace(/\/$/,'')) return false;
  if (pendingWrites() > 0) throw new Error('请保持连接，正在等待旧版客户端的待同步修改上传。本机修改仍保留。');
  const existing = downloads.get(bridge);
  if (existing?.serverUrl === serverUrl && existing.token === token) return existing.work;
  const work = (async () => {
    const result = refreshToken
      ? await bridge.startLiteMigration!(serverUrl, token, refreshToken)
      : await bridge.startLiteMigration!(serverUrl, token);
    if (!result.ok || result.progress?.stage !== 'complete') {
      throw new DesktopDownloadError(result.progress?.error || result.error || '首次自动下载尚未完成，恢复连接后将自动重试。', {
        retryable: result.progress?.retryable !== false,
        code: result.progress?.errorCode || result.progress?.code,
        diagnostic: formatDiagnostic(result.progress),
      });
    }
    return true;
  })();
  const entry = {serverUrl,token,work}; downloads.set(bridge,entry);
  try { return await work; } finally { if (downloads.get(bridge) === entry) downloads.delete(bridge); }
}

/** Replace a remote session only after a completed, persisted migration. */
export async function getDesktopStartupSession(bridge: DesktopStartupBridge, existingToken: string | null, preferCloud: boolean) {
  if (preferCloud) return null;
  const info = await bridge.getAppInfo?.();
  if (info?.directRemote === true) return null;
  const migrated = info?.runtime === 'local' && info.localMigrationComplete === true;
  // 迁移完成标记长期保留。只在远端交接时替换令牌，不能在每次重启时覆盖手动选中的本机账号。
  if (existingToken) {
    if (!migrated) return null;
    const stored = localStorage.getItem('nowen-server-url') || '';
    if (/^http:\/\/127\.0\.0\.1:\d+\/?$/i.test(stored)) return null;
  }
  const auth = await bridge.getLocalAuth();
  if (!auth) return null;
  const serverUrl = migrated ? info?.localServerUrl : null;
  if (migrated && (!serverUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(serverUrl))) return null;
  return { ...auth, serverUrl };
}

/** Complete the address/credential handoff before providers can issue requests. */
export async function initializeDesktopLocalSession(): Promise<void> {
  const bridge = (window as Window & {nowenDesktop?: DesktopStartupBridge & {isDesktop?: boolean}}).nowenDesktop;
  if (!bridge?.isDesktop || !bridge.getLocalAuth) return;
  const { getAccessToken, storeAuthTokens } = await import('./authSession');
  const auth = await getDesktopStartupSession(bridge,getAccessToken(),localStorage.getItem('nowen-prefer-cloud') === '1');
  if (!auth) return;
  if (auth.serverUrl) {
    const { setServerUrl } = await import('./api');
    setServerUrl(auth.serverUrl);
    localStorage.removeItem('nowen-prefer-cloud');
    clearDesktopDirectRemote();
  }
  storeAuthTokens({token:auth.token,refreshToken:auth.refreshToken ?? null});
}
