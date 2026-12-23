import { isLoopbackServerHostname } from "./serverUrl";
import { safeErrorCode } from "./systemDiagnostics";
import type {
  PersonalAttachmentDiagnostics,
  SyncDiagnostics,
  SyncErrorDiagnostic,
  SyncSettingsResponse,
} from "./syncLocalApi";

const ATTACHMENT_KNOWN_ERROR_CODES = new Set(["LOCAL_FILE_MISSING", "LOCAL_BLOB_MISSING"]);
const MAX_PENDING_SAMPLE = 10;

export type ServerHostKind = "loopback" | "lan" | "remote" | "invalid";

function safeSyncErrorCode(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" && ATTACHMENT_KNOWN_ERROR_CODES.has(value)) return value;
  return safeErrorCode(value);
}

function safeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function safeTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isPrivateLanHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".internal")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** 仅提取协议和网络类型，绝不暴露用户的内网 IP、域名、路径或查询参数。 */
export function classifyServerUrl(rawUrl: string | null | undefined): {
  serverProtocol: string | null;
  serverHostKind: ServerHostKind | null;
} {
  if (!rawUrl || !rawUrl.trim()) return { serverProtocol: null, serverHostKind: null };
  try {
    const parsed = new URL(rawUrl);
    const protocol = parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.protocol : "other";
    const hostKind: ServerHostKind = isLoopbackServerHostname(parsed.hostname)
      ? "loopback"
      : isPrivateLanHost(parsed.hostname)
        ? "lan"
        : "remote";
    return { serverProtocol: protocol, serverHostKind: hostKind };
  } catch {
    return { serverProtocol: null, serverHostKind: "invalid" };
  }
}

function sanitizeErrorDiagnostic(raw: SyncErrorDiagnostic | null | undefined): SyncErrorDiagnostic | null {
  if (!raw || typeof raw !== "object") return null;
  const out: SyncErrorDiagnostic = {};
  if (typeof raw.stage === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(raw.stage)) out.stage = raw.stage;
  if (typeof raw.step === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(raw.step)) out.step = raw.step;
  const reason = safeSyncErrorCode(raw.reason);
  if (reason) out.reason = reason;
  if (typeof raw.sqliteCode === "string" && /^[A-Z0-9_]{1,48}$/.test(raw.sqliteCode)) out.sqliteCode = raw.sqliteCode;
  if (typeof raw.entityType === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(raw.entityType)) out.entityType = raw.entityType;
  if (typeof raw.entityId === "string" && /^[a-zA-Z0-9:_-]{1,80}$/.test(raw.entityId)) out.entityId = raw.entityId;
  if (typeof raw.parentState === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(raw.parentState)) out.parentState = raw.parentState;
  return Object.keys(out).length > 0 ? out : null;
}

export function sanitizeAttachmentDiagnostics(
  raw: PersonalAttachmentDiagnostics | undefined,
): PersonalAttachmentDiagnostics | undefined {
  if (!raw) return undefined;
  const driver = raw.storageDriver === "local" || raw.storageDriver === "s3" || raw.storageDriver === "do-sqlite"
    ? raw.storageDriver
    : "other";
  const errorBreakdown: Record<string, number> = {};
  for (const [key, count] of Object.entries(raw.errorBreakdown ?? {}).slice(0, 10)) {
    const safeKey = safeSyncErrorCode(key) ?? "UNKNOWN";
    const safeVal = safeCount(count);
    if (safeVal !== null && safeVal > 0) {
      errorBreakdown[safeKey] = (errorBreakdown[safeKey] ?? 0) + safeVal;
    }
  }
  return {
    totalNotes: safeCount(raw.totalNotes) ?? 0,
    totalAttachments: safeCount(raw.totalAttachments) ?? 0,
    untracked: safeCount(raw.untracked) ?? 0,
    otherProfile: safeCount(raw.otherProfile) ?? 0,
    placeholderPaths: safeCount(raw.placeholderPaths) ?? 0,
    storageDriver: driver,
    byState: {
      localOnly: safeCount(raw.byState?.localOnly) ?? 0,
      localPending: safeCount(raw.byState?.localPending) ?? 0,
      localUploading: safeCount(raw.byState?.localUploading) ?? 0,
      localFailed: safeCount(raw.byState?.localFailed) ?? 0,
      localUnconfirmed: safeCount(raw.byState?.localUnconfirmed) ?? 0,
      localConfirmed: safeCount(raw.byState?.localConfirmed) ?? 0,
      remotePending: safeCount(raw.byState?.remotePending) ?? 0,
      remoteDeferred: safeCount(raw.byState?.remoteDeferred) ?? 0,
      remoteFailed: safeCount(raw.byState?.remoteFailed) ?? 0,
      remoteLocalMissing: safeCount(raw.byState?.remoteLocalMissing) ?? 0,
      remoteSynced: safeCount(raw.byState?.remoteSynced) ?? 0,
    },
    errorBreakdown,
  };
}

export interface BuildSyncDiagnosticReportInput {
  diagnostics: SyncDiagnostics;
  settings?: SyncSettingsResponse | null;
  appVersion?: string | null;
  runtime?: "desktop" | "mobile" | "web";
  online?: boolean;
  timezone?: string | null;
  collectedAt?: string;
}

/**
 * 面向开发者排障的一键同步诊断报告。
 * 保留既有顶层字段向后兼容，同时补齐版本、引擎状态、附件全分布、错误码汇总与脱敏样本，
 * 所有字段均经白名单清洗，绝不含正文、标题、文件名、路径、凭据、域名或 IP。
 */
export function buildSyncDiagnosticReport({
  diagnostics,
  settings,
  appVersion,
  runtime = "desktop",
  online = true,
  timezone,
  collectedAt,
}: BuildSyncDiagnosticReportInput) {
  const { serverProtocol, serverHostKind } = classifyServerUrl(
    diagnostics.serverUrl ?? settings?.activeProfile?.serverUrl,
  );
  const uploadSummary = diagnostics.attachmentUploads
    ? {
      pending: safeCount(diagnostics.attachmentUploads.pending) ?? 0,
      failed: safeCount(diagnostics.attachmentUploads.failed) ?? 0,
      unconfirmed: safeCount(diagnostics.attachmentUploads.unconfirmed) ?? 0,
      ...(diagnostics.attachmentUploads.lastError
        ? { lastError: safeSyncErrorCode(diagnostics.attachmentUploads.lastError) ?? "UNKNOWN" }
        : {}),
    }
    : undefined;

  const offlineAttachments = diagnostics.offline?.attachments
    ? {
      total: safeCount(diagnostics.offline.attachments.total),
      available: safeCount(diagnostics.offline.attachments.available),
      pendingDownloads: safeCount(diagnostics.offline.attachments.pendingDownloads),
      deferredDownloads: safeCount(diagnostics.offline.attachments.deferredDownloads),
      failedDownloads: safeCount(diagnostics.offline.attachments.failedDownloads),
      deferredFailedDownloads: safeCount(diagnostics.offline.attachments.deferredFailedDownloads),
      missingFiles: safeCount(diagnostics.offline.attachments.missingFiles),
    }
    : undefined;

  return {
    format: "nowen-sync-diagnostics" as const,
    formatVersion: 2 as const,
    collectedAt: safeTimestamp(collectedAt) ?? new Date().toISOString(),
    timezone: typeof timezone === "string" && timezone.trim() ? timezone.trim().slice(0, 64) : null,
    client: {
      appVersion: typeof appVersion === "string" && /^v?\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(appVersion)
        ? appVersion
        : null,
      runtime,
      online: Boolean(online),
    },
    sync: {
      mode: settings?.mode ?? (diagnostics.profileId ? "server" : "device-only"),
      authorized: typeof diagnostics.authorized === "boolean"
        ? diagnostics.authorized
        : Boolean(settings?.authorized),
      authorizationState: settings?.authorizationState ?? null,
      profileCount: settings ? settings.profiles.length : null,
      localNoteCount: safeCount(settings?.localNoteCount),
      serverProtocol,
      serverHostKind,
    },
    engine: {
      running: typeof diagnostics.engineRunning === "boolean"
        ? diagnostics.engineRunning
        : Boolean(settings?.engineRunning),
      state: typeof diagnostics.engineStatus?.state === "string" ? diagnostics.engineStatus.state : null,
      phase: typeof diagnostics.engineStatus?.phase === "string" ? diagnostics.engineStatus.phase : null,
      remoteSequence: safeCount(diagnostics.engineStatus?.remoteSequence),
      retryCount: safeCount(diagnostics.engineStatus?.retryCount),
      lastPushAt: safeTimestamp(diagnostics.engineStatus?.lastPushAt),
      lastPullAt: safeTimestamp(diagnostics.engineStatus?.lastPullAt),
    },
    offline: {
      supported: diagnostics.offline ? Boolean(diagnostics.offline.supported) : null,
      contentState: diagnostics.offline?.contentState ?? null,
      fullyAvailable: diagnostics.offline ? Boolean(diagnostics.offline.fullyAvailable) : null,
      verificationPending: diagnostics.offline ? Boolean(diagnostics.offline.verificationPending) : null,
      verifiedSequence: safeCount(diagnostics.offline?.verifiedSequence),
      verifiedAt: safeTimestamp(diagnostics.offline?.verifiedAt),
      localDatabaseBytes: safeCount(diagnostics.localDatabase?.sizeBytes),
    },
    // 保留旧版顶层核心字段，兼容已有排查脚本与 DCC 契约断言
    deviceId: diagnostics.deviceId ?? null,
    localCursor: safeCount(diagnostics.localCursor) ?? 0,
    pendingMutations: safeCount(diagnostics.pendingMutations) ?? 0,
    pendingAttachments: safeCount(diagnostics.pendingAttachments),
    attachmentUploads: uploadSummary,
    offlineAttachments,
    attachmentDiagnostics: sanitizeAttachmentDiagnostics(diagnostics.attachmentDiagnostics),
    conflictCount: safeCount(diagnostics.conflictCount) ?? 0,
    lastSyncAt: safeTimestamp(diagnostics.lastSyncAt),
    lastSeenAt: safeTimestamp(diagnostics.lastSeenAt),
    lastError: safeSyncErrorCode(diagnostics.lastError),
    diagnostic: sanitizeErrorDiagnostic(diagnostics.lastErrorDiagnostic),
    scopes: (diagnostics.scopes ?? []).map((scope) => ({
      scopeKey: scope.scopeKey,
      role: scope.role,
      canWrite: scope.canWrite === 1,
      accessStatus: scope.accessStatus,
      pendingMutations: safeCount(scope.pendingMutations) ?? 0,
      conflictCount: safeCount(scope.conflictCount) ?? 0,
      updatedAt: safeTimestamp(scope.updatedAt),
    })),
    pendingSample: (diagnostics.pendingSample ?? []).slice(0, MAX_PENDING_SAMPLE).map((item) => ({
      scopeKey: item.scopeKey ?? "personal",
      entityType: item.entityType,
      entityId: item.entityId,
      operation: item.operation,
      status: item.status,
      retryCount: safeCount(item.retryCount) ?? 0,
      lastError: safeSyncErrorCode(item.lastError),
      createdAt: safeTimestamp(item.createdAt),
    })),
  };
}
