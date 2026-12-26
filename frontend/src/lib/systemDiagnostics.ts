import { getBaseUrl, getServerUrl } from "./api";
import { fetchWithAuthRefresh, getAccessToken } from "./authSession";
import { isDesktop } from "./desktopBridge";
import { getFailedUploads } from "./failedUploads";
import { createHttpRequestError } from "./httpError";
import { getOfflineStorageStats, isReady as isLocalStoreReady } from "./localStore";
import { isAndroidNativeRuntime, isMobileLocalMode } from "./mobileLocalMode";
import { getFailedQueueItems, getQueue, getQueueLength } from "./offlineQueue";
import { waitingCollabNotes } from "./yjsUnsentNotes";
import { getResolvedApiBaseUrl, isLoopbackServerHostname } from "./serverUrl";
import { getLastSyncAt, getSyncSummary } from "./syncEngine";
import { fetchSyncDiagnostics, fetchSyncSettings, type PersonalAttachmentDiagnostics } from "./syncLocalApi";
import { sanitizeAttachmentDiagnostics } from "./syncDiagnosticReport";
import { unsentEditReasonCode } from "./unsentEdits";

/** 设置 → 诊断：只读采集。这里的任何函数都不写业务数据，也不触发同步。 */

const HEALTH_TIMEOUT_MS = 8_000;
const LOCAL_TIMEOUT_MS = 8_000;

export type DiagnosticRuntime = "web" | "desktop" | "mobile";
export type ServerState = "ok" | "timeout" | "unreachable" | "bad_response" | "not_configured";
export type LoginState = "ok" | "expired" | "local" | "unknown";

export interface AdminServerDiagnostics {
  dataDir: { freeBytes: number | null; totalBytes: number | null };
  attachmentStorage: { ok: boolean; driver: string; code: string | null };
  backup: {
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastResult: "never" | "ok" | "failed";
    degraded: boolean;
    autoBackupRunning: boolean;
  };
  /** 旧版在服务器上留下的客户端同步配置，已停用；没有或服务器版本较旧时为空。 */
  legacyDesktopSync?: { profiles: number; pendingMutations: number; unresolvedConflicts: number; workspaces: number } | null;
}

export interface DatabaseCheckResponse {
  result: "ok" | "corrupt" | "failed" | "timeout";
  durationMs: number;
  checkedAt: string;
}

/** 一种失败原因有几处。`code` 只取程序里写死的代号，不含标题、文件名和地址。 */
export interface FailureCount {
  code: string;
  count: number;
}

export interface DiagnosticSnapshot {
  collectedAt: string;
  runtime: DiagnosticRuntime;
  online: boolean;
  clientVersion: string | null;
  serverVersion: string | null;
  server: { state: ServerState; latencyMs: number | null; httpStatus: number | null };
  login: LoginState;
  localDatabase: { state: "ok" | "error"; usedBytes: number | null };
  sync: {
    /** web：浏览器直接读写服务器，只有断网时才有待发队列。 */
    mode: "server" | "off" | "web" | "unknown";
    pendingChanges: number | null;
    conflicts: number | null;
    lastSyncAt: string | null;
    lastErrorCode: string | null;
    failures?: FailureCount[];
  };
  attachments: {
    pendingUpload: number | null;
    pendingDownload: number | null;
    failed: number | null;
    failures?: FailureCount[];
    diagnostics?: PersonalAttachmentDiagnostics;
  } | null;
}

const KNOWN_ERROR_CODES = new Set([
  "NOTE_NOT_TRASHED", "NOTE_LOCKED", "ATTACHMENT_TRASH_RETAINED", "NOTE_DELETION_UPGRADE_REQUIRED", "VERSION_CONFLICT",
  "SYNC_RESET_REQUIRED", "AUTH_EXPIRED", "ACCESS_REVOKED", "SCOPE_FORBIDDEN", "INVALID_PAYLOAD", "MISSING_DEPENDENCY",
  "NETWORK_UNAVAILABLE", "SERVER_ERROR", "VALIDATION_FAILED", "BLOB_NOT_READY", "DATA_STRUCTURE", "PUSH_FAILED",
  "ATTACHMENT_STORAGE_CONFIG_INVALID", "ATTACHMENT_STORAGE_NOT_WRITABLE", "ATTACHMENT_STORAGE_PERMISSION_DENIED",
  "ATTACHMENT_STORAGE_NO_SPACE",
]);

/** 只放行已知错误码；其他文本可能带有标题、路径或地址，一律归为 UNKNOWN。 */
export function safeErrorCode(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return typeof value === "string" && KNOWN_ERROR_CODES.has(value) ? value : "UNKNOWN";
}

function safeVersion(value: unknown): string | null {
  return typeof value === "string" && /^v?\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)(?:\.\d+)?)?$/.test(value) ? value : null;
}

function safeTime(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const normalized = typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function safeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function countFailures(codes: Array<string | null>): FailureCount[] {
  const counts = new Map<string, number>();
  for (const code of codes) if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts].map(([code, count]) => ({ code, count }));
}

const safeFailures = (failures: FailureCount[] | undefined) => failures?.map(({ code, count }) => ({
  code: /^[A-Za-z_]{1,40}$/.test(code) ? code : "UNKNOWN",
  count: safeCount(count),
}));

/** 网页和直连服务器的桌面端没有附件同步，只有这个页面里还没传上去的文件。 */
function webAttachments(): DiagnosticSnapshot["attachments"] {
  const uploads = getFailedUploads();
  const waiting = uploads.filter((upload) => upload.uploading || upload.automatic);
  return {
    pendingUpload: waiting.length,
    pendingDownload: 0,
    failed: uploads.length - waiting.length,
    failures: countFailures(uploads.map((upload) => upload.reason)),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("TIMEOUT")), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function checkServer(apiBaseUrl: string): Promise<{ server: DiagnosticSnapshot["server"]; version: string | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  const startedAt = performance.now();
  try {
    const response = await fetch(`${apiBaseUrl}/health`, { cache: "no-store", signal: controller.signal });
    const latencyMs = Math.round(performance.now() - startedAt);
    const body = await response.json().catch(() => null) as { status?: unknown; version?: unknown } | null;
    const ok = response.ok && body?.status === "ok";
    return {
      server: { state: ok ? "ok" : "bad_response", latencyMs, httpStatus: response.status },
      version: ok ? safeVersion(body?.version) : null,
    };
  } catch {
    return {
      server: { state: controller.signal.aborted ? "timeout" : "unreachable", latencyMs: null, httpStatus: null },
      version: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkWebLogin(): Promise<LoginState> {
  const token = getAccessToken();
  if (!token) return "expired";
  try {
    // 直接看状态码，不经过通用请求层：诊断不应顺带触发退出登录。
    const response = await withTimeout(fetchWithAuthRefresh(`${getBaseUrl()}/me`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    }, getBaseUrl()), HEALTH_TIMEOUT_MS);
    if (response.ok) return "ok";
    return response.status === 401 ? "expired" : "unknown";
  } catch {
    return "unknown";
  }
}

function isLocalDesktopBackend(): boolean {
  if (!isDesktop()) return false;
  const url = getServerUrl();
  if (!url) return true;
  try { return isLoopbackServerHostname(new URL(url).hostname); } catch { return false; }
}

export async function collectDiagnostics(): Promise<DiagnosticSnapshot> {
  const runtime: DiagnosticRuntime = isAndroidNativeRuntime() ? "mobile" : isLocalDesktopBackend() ? "desktop" : "web";
  const snapshot: DiagnosticSnapshot = {
    collectedAt: new Date().toISOString(),
    runtime,
    online: typeof navigator === "undefined" || navigator.onLine !== false,
    clientVersion: safeVersion(__APP_VERSION__),
    serverVersion: null,
    server: { state: "not_configured", latencyMs: null, httpStatus: null },
    login: "unknown",
    localDatabase: { state: "ok", usedBytes: null },
    sync: { mode: "unknown", pendingChanges: null, conflicts: null, lastSyncAt: null, lastErrorCode: null },
    attachments: null,
  };

  if (runtime === "web") {
    const [health, login, storage, lastSyncAt] = await Promise.all([
      checkServer(getBaseUrl()),
      checkWebLogin(),
      isLocalStoreReady()
        ? withTimeout(getOfflineStorageStats(), LOCAL_TIMEOUT_MS).then((stats) => ({ state: "ok" as const, usedBytes: safeCount(stats.totalBytes) }), () => null)
        : null,
      withTimeout(getLastSyncAt(), LOCAL_TIMEOUT_MS).catch(() => null),
    ]);
    const summary = getSyncSummary();
    return {
      ...snapshot,
      server: health.server,
      serverVersion: health.version,
      login: health.server.state === "ok" ? login : "unknown",
      localDatabase: storage ?? { state: "error", usedBytes: null },
      sync: {
        mode: "web",
        pendingChanges: getQueueLength() + waitingCollabNotes().length,
        conflicts: summary.versionConflicts,
        lastSyncAt: safeTime(lastSyncAt),
        lastErrorCode: getFailedQueueItems().length > 0 ? "PUSH_FAILED" : null,
        failures: countFailures(getQueue().map(unsentEditReasonCode)),
      },
      attachments: webAttachments(),
    };
  }

  const [settings, diagnostics] = await Promise.allSettled([
    withTimeout(fetchSyncSettings(), LOCAL_TIMEOUT_MS),
    withTimeout(fetchSyncDiagnostics(), LOCAL_TIMEOUT_MS),
  ]);
  if (diagnostics.status === "fulfilled") {
    const value = diagnostics.value;
    snapshot.localDatabase = { state: "ok", usedBytes: safeCount(value.localDatabase?.sizeBytes) };
    snapshot.sync.pendingChanges = safeCount(value.pendingMutations);
    snapshot.sync.conflicts = safeCount(value.conflictCount);
    snapshot.sync.lastSyncAt = safeTime(value.lastSyncAt);
    snapshot.sync.lastErrorCode = safeErrorCode(value.lastError);
    const files = value.offline?.attachments;
    // 手机的诊断不再附带离线校验，下载数量单独给出。
    const failedDownloads = safeCount(files?.failedDownloads ?? value.attachmentDownloads?.failed);
    const failedUploads = safeCount(value.attachmentUploads?.failed);
    snapshot.attachments = {
      pendingUpload: safeCount(value.attachmentUploads?.pending),
      pendingDownload: safeCount(files?.pendingDownloads ?? value.attachmentDownloads?.pending),
      failed: failedDownloads === null && failedUploads === null ? null : (failedDownloads ?? 0) + (failedUploads ?? 0),
      ...(value.attachmentDiagnostics ? { diagnostics: value.attachmentDiagnostics } : {}),
    };
  } else {
    snapshot.localDatabase = { state: "error", usedBytes: null };
  }
  if (settings.status === "fulfilled") {
    const { mode, authorizationState, activeProfile } = settings.value;
    snapshot.sync.mode = mode === "server" ? "server" : "off";
    snapshot.login = isMobileLocalMode() || (mode !== "server" && authorizationState === "missing")
      ? "local"
      : authorizationState === "expired" || (mode === "server" && authorizationState === "missing") ? "expired" : "ok";
    if (snapshot.sync.lastErrorCode === "AUTH_EXPIRED") snapshot.login = "expired";
    if (activeProfile?.serverUrl) {
      const health = await checkServer(getResolvedApiBaseUrl(activeProfile.serverUrl));
      snapshot.server = health.server;
      snapshot.serverVersion = health.version;
    }
  }
  return snapshot;
}

export type DiagnosticStatus = "ok" | "attention" | "error" | "unknown";
export type DiagnosticAction = "syncNow" | "retryAttachments" | "relogin" | "openConflicts" | "runDatabaseCheck";

export interface DiagnosticItem {
  id: "version" | "login" | "server" | "localDatabase" | "pending" | "attachments" | "conflicts" | "lastSync"
    | "databaseCheck" | "dataDir" | "attachmentStorage" | "backup" | "legacyDesktopSync";
  status: DiagnosticStatus;
  /** diagnostics.messages.<message> */
  message: string;
  values?: Record<string, number | string | null>;
  action?: DiagnosticAction;
}

function sameRelease(left: string, right: string): boolean {
  const release = (version: string) => version.replace(/^v/, "").split(".").slice(0, 2).join(".");
  return release(left) === release(right);
}

export function buildDiagnosticItems(snapshot: DiagnosticSnapshot): DiagnosticItem[] {
  const { server, sync, attachments, online } = snapshot;
  const reachable = server.state === "ok";
  const canSync = reachable && snapshot.login === "ok" && sync.mode === "server";
  const items: DiagnosticItem[] = [];

  const versions = { client: snapshot.clientVersion, server: snapshot.serverVersion };
  if (!snapshot.serverVersion) items.push({ id: "version", status: "ok", message: "versionClientOnly", values: versions });
  else if (snapshot.clientVersion && !sameRelease(snapshot.clientVersion, snapshot.serverVersion)) {
    items.push({ id: "version", status: "attention", message: "versionMismatch", values: versions });
  } else items.push({ id: "version", status: "ok", message: "versionOk", values: versions });

  items.push(
    snapshot.login === "ok" ? { id: "login", status: "ok", message: "loginOk" }
      : snapshot.login === "expired" ? { id: "login", status: "error", message: "loginExpired", action: "relogin" }
        : snapshot.login === "local" ? { id: "login", status: "ok", message: "loginLocal" }
          : { id: "login", status: "unknown", message: "loginUnknown" },
  );

  // 设备没网时，服务器连不上只是结果，不能说成服务器故障。
  if (server.state === "not_configured") items.push({ id: "server", status: "ok", message: "serverNotConfigured" });
  else if (reachable) {
    const slow = (server.latencyMs ?? 0) >= 2_000;
    items.push({ id: "server", status: slow ? "attention" : "ok", message: slow ? "serverSlow" : "serverOk", values: { ms: server.latencyMs } });
  } else if (!online) items.push({ id: "server", status: "attention", message: "deviceOffline" });
  else if (server.state === "bad_response") {
    items.push({ id: "server", status: "error", message: "serverBadResponse", values: { status: server.httpStatus } });
  } else items.push({ id: "server", status: "error", message: server.state === "timeout" ? "serverTimeout" : "serverUnreachable" });

  const localBytes = { bytes: snapshot.localDatabase.usedBytes };
  if (snapshot.localDatabase.state === "ok") items.push({ id: "localDatabase", status: "ok", message: snapshot.localDatabase.usedBytes === null ? "localDatabaseOkNoSize" : "localDatabaseOk", values: localBytes });
  else items.push({
    id: "localDatabase",
    status: snapshot.runtime === "web" ? "attention" : "error",
    message: snapshot.runtime === "web" ? "browserCacheUnavailable" : "localDatabaseError",
  });

  if (sync.pendingChanges === null) items.push({ id: "pending", status: "unknown", message: "notAvailable" });
  else if (sync.pendingChanges === 0) items.push({ id: "pending", status: "ok", message: "pendingNone" });
  else items.push({
    id: "pending",
    status: "attention",
    message: sync.mode === "off" ? "pendingPaused" : "pendingSome",
    values: { count: sync.pendingChanges },
    ...(canSync ? { action: "syncNow" as const } : {}),
  });

  if (attachments) {
    const waiting = (attachments.pendingUpload ?? 0) + (attachments.pendingDownload ?? 0);
    const values = { upload: attachments.pendingUpload ?? 0, download: attachments.pendingDownload ?? 0, failed: attachments.failed ?? 0 };
    if (attachments.pendingUpload === null && attachments.pendingDownload === null && attachments.failed === null) items.push({ id: "attachments", status: "unknown", message: "notAvailable" });
    else if (values.failed > 0) items.push({
      id: "attachments", status: "error", message: "attachmentsFailed", values,
      ...(canSync ? { action: "retryAttachments" as const } : {}),
    });
    else if (waiting > 0) items.push({ id: "attachments", status: "attention", message: "attachmentsWaiting", values, ...(canSync ? { action: "syncNow" as const } : {}) });
    else items.push({ id: "attachments", status: "ok", message: "attachmentsNone" });
  }

  if (sync.conflicts === null) items.push({ id: "conflicts", status: "unknown", message: "notAvailable" });
  else if (sync.conflicts === 0) items.push({ id: "conflicts", status: "ok", message: "conflictsNone" });
  else items.push({
    id: "conflicts", status: "attention", message: "conflictsSome", values: { count: sync.conflicts },
    ...(snapshot.runtime === "web" ? {} : { action: "openConflicts" as const }),
  });

  if (sync.mode === "off") items.push({ id: "lastSync", status: "ok", message: "syncOff" });
  else {
    const values = { time: sync.lastSyncAt, code: sync.lastErrorCode };
    // 断网和登录过期已有各自的说明，不再把它们算成另一个故障。
    if (sync.lastErrorCode && snapshot.login !== "expired" && online && reachable) {
      items.push({
        id: "lastSync", status: "error", message: sync.lastSyncAt ? "syncFailed" : "syncFailedNever", values,
        ...(canSync ? { action: "syncNow" as const } : {}),
      });
    } else if (sync.lastSyncAt) items.push({ id: "lastSync", status: "ok", message: "lastSyncAt", values });
    else items.push({ id: "lastSync", status: sync.mode === "web" ? "ok" : "attention", message: sync.mode === "web" ? "webLive" : "neverSynced" });
  }
  return items;
}

const LOW_DISK_BYTES = 1024 ** 3;

export function buildAdminDiagnosticItems(admin: AdminServerDiagnostics | null, check: DatabaseCheckResponse | null): DiagnosticItem[] {
  const items: DiagnosticItem[] = [
    check === null
      ? { id: "databaseCheck", status: "unknown", message: "databaseCheckIdle", action: "runDatabaseCheck" }
      : check.result === "ok" ? { id: "databaseCheck", status: "ok", message: "databaseCheckOk", values: { ms: check.durationMs }, action: "runDatabaseCheck" }
        : check.result === "corrupt" ? { id: "databaseCheck", status: "error", message: "databaseCheckCorrupt", action: "runDatabaseCheck" }
          : { id: "databaseCheck", status: "attention", message: "databaseCheckIncomplete", action: "runDatabaseCheck" },
  ];
  if (!admin) {
    return [...items, ...(["dataDir", "attachmentStorage", "backup"] as const).map((id) => ({ id, status: "unknown" as const, message: "notAvailable" }))];
  }
  const { freeBytes } = admin.dataDir;
  items.push(freeBytes === null
    ? { id: "dataDir", status: "unknown", message: "notAvailable" }
    : { id: "dataDir", status: freeBytes < LOW_DISK_BYTES ? "error" : "ok", message: freeBytes < LOW_DISK_BYTES ? "dataDirLow" : "dataDirOk", values: { bytes: freeBytes } });
  items.push(admin.attachmentStorage.ok
    ? { id: "attachmentStorage", status: "ok", message: "attachmentStorageOk" }
    : { id: "attachmentStorage", status: "error", message: "attachmentStorageError" });
  const { backup } = admin;
  if (backup.lastResult === "never") items.push({ id: "backup", status: "attention", message: "backupNever" });
  else if (backup.lastResult === "failed") items.push({ id: "backup", status: "error", message: "backupFailed", values: { time: backup.lastFailureAt } });
  else items.push({ id: "backup", status: backup.degraded ? "attention" : "ok", message: backup.degraded ? "backupStale" : "backupOk", values: { time: backup.lastSuccessAt } });
  const legacy = admin.legacyDesktopSync;
  if (legacy) items.push({
    id: "legacyDesktopSync", status: "attention", message: "legacyDesktopSync",
    values: { profiles: legacy.profiles, pending: legacy.pendingMutations, conflicts: legacy.unresolvedConflicts, workspaces: legacy.workspaces },
  });
  return items;
}

async function adminRequest<T>(path: string, method = "GET"): Promise<T> {
  const base = getBaseUrl();
  const token = getAccessToken();
  const response = await fetchWithAuthRefresh(`${base}/diagnostics${path}`, {
    method,
    cache: "no-store",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  }, base);
  if (!response.ok) throw createHttpRequestError(response, await response.json().catch(() => null), `HTTP ${response.status}`);
  return await response.json() as T;
}

export const fetchAdminDiagnostics = () => withTimeout(adminRequest<AdminServerDiagnostics>("/server"), 30_000);
export const runDatabaseCheck = () => adminRequest<DatabaseCheckResponse>("/database-check", "POST");

/**
 * 可外发的报告。每个字段都由上面的校验函数或固定枚举产生，逐项列出而不是展开对象，
 * 这样以后新增字段也不会被自动带出去。
 */
export function buildDiagnosticReport(
  snapshot: DiagnosticSnapshot,
  items: DiagnosticItem[],
  admin: AdminServerDiagnostics | null,
  check: DatabaseCheckResponse | null,
) {
  const driver = admin?.attachmentStorage.driver;
  return {
    format: "nowen-diagnostics",
    formatVersion: 1,
    collectedAt: safeTime(snapshot.collectedAt),
    runtime: snapshot.runtime,
    clientVersion: safeVersion(snapshot.clientVersion),
    serverVersion: safeVersion(snapshot.serverVersion),
    online: snapshot.online,
    server: {
      state: snapshot.server.state,
      latencyMs: safeCount(snapshot.server.latencyMs),
      httpStatus: safeCount(snapshot.server.httpStatus),
    },
    login: snapshot.login,
    localDatabase: { state: snapshot.localDatabase.state, usedBytes: safeCount(snapshot.localDatabase.usedBytes) },
    sync: {
      mode: snapshot.sync.mode,
      pendingChanges: safeCount(snapshot.sync.pendingChanges),
      conflicts: safeCount(snapshot.sync.conflicts),
      lastSyncAt: safeTime(snapshot.sync.lastSyncAt),
      lastErrorCode: safeErrorCode(snapshot.sync.lastErrorCode),
      failures: safeFailures(snapshot.sync.failures),
    },
    attachments: snapshot.attachments && {
      pendingUpload: safeCount(snapshot.attachments.pendingUpload),
      pendingDownload: safeCount(snapshot.attachments.pendingDownload),
      failed: safeCount(snapshot.attachments.failed),
      failures: safeFailures(snapshot.attachments.failures),
      ...(snapshot.attachments.diagnostics
        ? { breakdown: sanitizeAttachmentDiagnostics(snapshot.attachments.diagnostics) }
        : {}),
    },
    results: items.map(({ id, status, message }) => ({ id, status, message })),
    ...(admin ? {
      admin: {
        dataDirFreeBytes: safeCount(admin.dataDir.freeBytes),
        dataDirTotalBytes: safeCount(admin.dataDir.totalBytes),
        attachmentStorage: {
          ok: admin.attachmentStorage.ok === true,
          driver: driver === "local" || driver === "s3" || driver === "do-sqlite" ? driver : "other",
          code: safeErrorCode(admin.attachmentStorage.code),
        },
        backup: {
          lastSuccessAt: safeTime(admin.backup.lastSuccessAt),
          lastFailureAt: safeTime(admin.backup.lastFailureAt),
          autoBackupRunning: admin.backup.autoBackupRunning === true,
        },
        ...(admin.legacyDesktopSync ? {
          legacyDesktopSync: {
            profiles: safeCount(admin.legacyDesktopSync.profiles),
            pendingMutations: safeCount(admin.legacyDesktopSync.pendingMutations),
            unresolvedConflicts: safeCount(admin.legacyDesktopSync.unresolvedConflicts),
            workspaces: safeCount(admin.legacyDesktopSync.workspaces),
          },
        } : {}),
      },
    } : {}),
    ...(check ? { databaseCheck: { result: check.result, durationMs: safeCount(check.durationMs), checkedAt: safeTime(check.checkedAt) } } : {}),
  };
}
