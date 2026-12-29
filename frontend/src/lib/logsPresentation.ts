import type { TFunction } from "i18next";
import type { ClientBreadcrumb } from "./clientBreadcrumbs";
import type { ClientErrorLogEntry, ClientRuntimeMeta } from "./clientErrorLog";
import { formatAppDateTime, getAppTimeZoneParts, parseServerTime } from "./dateTime";
import type { LogsStatsResponse, OperationLogEntry, ServerErrorLogEntry } from "./logsApi";

export type AnomalyOrigin = "server" | "client";

export interface UnifiedAnomalyItem {
  id: string;
  origin: AnomalyOrigin;
  level: "fatal" | "error" | "warn";
  source: string;
  module: string;
  message: string;
  details: string;
  requestId: string;
  method: string;
  route: string;
  httpStatus: number;
  errorCode: string;
  fingerprint?: string;
  occurrenceCount: number;
  lastSeenAt?: string;
  createdAt: string;
  userId?: string;
  username?: string | null;
  displayName?: string | null;
  /** Original client entry when origin === "client" (used for syncing to server). */
  clientEntry?: ClientErrorLogEntry;
  /** Original server entry when origin === "server". */
  serverEntry?: ServerErrorLogEntry;
}

export interface GroupedAnomalyItem {
  key: string;
  primary: UnifiedAnomalyItem;
  count: number;
  latestAt: string;
  earliestAt: string;
  items: UnifiedAnomalyItem[];
}

export type LogsHealthTone = "calm" | "gentle" | "alert" | "offline";

export interface LogsHealthSummary {
  tone: LogsHealthTone;
  todaySevere: number;
  todayWarn: number;
  todayTotal: number;
  clientCount: number;
  clientTodaySevere: number;
  clientTodayTotal: number;
}

export function parseLogTimestamp(raw: string): Date | null {
  return parseServerTime(raw);
}

export function formatExactLogTime(raw: string, locale?: string): string {
  const date = parseLogTimestamp(raw);
  if (!date) return raw || "-";
  const parts = getAppTimeZoneParts(date);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (locale && !locale.startsWith("zh")) {
    return formatAppDateTime(
      date,
      {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      },
      raw,
      locale,
    );
  }
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`;
}

export function formatRelativeLogTime(raw: string, t: TFunction, now = new Date()): string {
  const date = parseLogTimestamp(raw);
  if (!date) return raw || "-";
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffSec < 60 && diffSec >= -30) {
    return t("logs.time.justNow", { defaultValue: "刚刚" });
  }
  if (diffSec >= 60 && diffSec < 3600) {
    return t("logs.time.minutesAgo", {
      count: Math.floor(diffSec / 60),
      defaultValue: `${Math.floor(diffSec / 60)} 分钟前`,
    });
  }
  if (diffSec >= 3600 && diffSec < 86_400) {
    return t("logs.time.hoursAgo", {
      count: Math.floor(diffSec / 3600),
      defaultValue: `${Math.floor(diffSec / 3600)} 小时前`,
    });
  }
  if (diffSec >= 86_400 && diffSec < 7 * 86_400) {
    return t("logs.time.daysAgo", {
      count: Math.floor(diffSec / 86_400),
      defaultValue: `${Math.floor(diffSec / 86_400)} 天前`,
    });
  }

  const parts = getAppTimeZoneParts(date);
  const nowParts = getAppTimeZoneParts(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (parts.year === nowParts.year) {
    return `${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
  }
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

export function formatDetailsPretty(raw: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function serverErrorToUnified(entry: ServerErrorLogEntry): UnifiedAnomalyItem {
  const count =
    typeof entry.occurrenceCount === "number" && entry.occurrenceCount >= 1
      ? Math.trunc(entry.occurrenceCount)
      : 1;
  return {
    id: `srv-${entry.id}`,
    origin: "server",
    level: entry.level,
    source: entry.source,
    module: entry.module,
    message: entry.message,
    details: entry.details,
    requestId: entry.requestId,
    method: entry.method,
    route: entry.route,
    httpStatus: entry.httpStatus,
    errorCode: entry.errorCode,
    fingerprint: entry.fingerprint || undefined,
    occurrenceCount: count,
    lastSeenAt: entry.lastSeenAt || entry.createdAt,
    createdAt: entry.createdAt,
    userId: entry.userId,
    username: entry.username,
    displayName: entry.displayName,
    serverEntry: entry,
  };
}

export function clientErrorToUnified(entry: ClientErrorLogEntry): UnifiedAnomalyItem {
  return {
    id: `cli-${entry.id}`,
    origin: "client",
    level: entry.level,
    source: entry.source,
    module: entry.module,
    message: entry.message,
    details: entry.details,
    requestId: entry.requestId,
    method: "",
    route: entry.route,
    httpStatus: entry.httpStatus,
    errorCode: entry.errorCode,
    occurrenceCount: 1,
    lastSeenAt: entry.createdAt,
    createdAt: entry.createdAt,
    clientEntry: entry,
  };
}

/**
 * Filter out client API error entries that already have a matching server-side record
 * with the same requestId so users do not see duplicate entries for the same failed request.
 */
export function deduplicateClientAgainstServer(
  serverItems: ReadonlyArray<ServerErrorLogEntry>,
  clientItems: ReadonlyArray<ClientErrorLogEntry>,
): ClientErrorLogEntry[] {
  const serverRequestIds = new Set<string>();
  for (const item of serverItems) {
    if (item.requestId) serverRequestIds.add(item.requestId);
  }
  if (serverRequestIds.size === 0) return [...clientItems];
  return clientItems.filter((entry) => !entry.requestId || !serverRequestIds.has(entry.requestId));
}

function buildAnomalyGroupKey(item: UnifiedAnomalyItem): string {
  const normalizedRoute = (item.route || "").trim().toLowerCase();
  const normalizedMessage = (item.message || "").trim().slice(0, 140).toLowerCase();
  return [
    item.origin,
    item.level,
    item.source,
    item.httpStatus || 0,
    item.errorCode || "",
    normalizedRoute,
    normalizedMessage,
  ].join("|");
}

/**
 * Collapse identical anomalies within the current list page into a single card with a ×N badge,
 * ordered by the most recent occurrence.
 */
export function groupAnomalies(items: ReadonlyArray<UnifiedAnomalyItem>): GroupedAnomalyItem[] {
  const byKey = new Map<string, GroupedAnomalyItem>();
  const ordered: GroupedAnomalyItem[] = [];

  for (const item of items) {
    const key = buildAnomalyGroupKey(item);
    const createdMs = parseLogTimestamp(item.createdAt)?.getTime() ?? 0;
    const lastSeenMs = item.lastSeenAt ? (parseLogTimestamp(item.lastSeenAt)?.getTime() ?? 0) : 0;
    const itemLatest = lastSeenMs >= createdMs && item.lastSeenAt ? item.lastSeenAt : item.createdAt;
    const itemCount = Math.max(1, item.occurrenceCount || 1);
    const existing = byKey.get(key);
    if (!existing) {
      const group: GroupedAnomalyItem = {
        key,
        primary: item,
        count: itemCount,
        latestAt: itemLatest,
        earliestAt: item.createdAt,
        items: [item],
      };
      byKey.set(key, group);
      ordered.push(group);
    } else {
      existing.count += itemCount;
      existing.items.push(item);
      const itemLatestTime = parseLogTimestamp(itemLatest)?.getTime() ?? 0;
      const itemEarliestTime = parseLogTimestamp(item.createdAt)?.getTime() ?? 0;
      const latestTime = parseLogTimestamp(existing.latestAt)?.getTime() ?? 0;
      const earliestTime = parseLogTimestamp(existing.earliestAt)?.getTime() ?? 0;
      if (itemLatestTime > latestTime) {
        existing.latestAt = itemLatest;
        existing.primary = item;
      }
      if (itemEarliestTime > 0 && (earliestTime === 0 || itemEarliestTime < earliestTime)) {
        existing.earliestAt = item.createdAt;
      }
    }
  }

  return ordered;
}

const ERROR_CODE_FRIENDLY_KEY: Record<string, string> = {
  VERSION_CONFLICT: "versionConflict",
  BLOCK_VERSION_CONFLICT: "versionConflict",
  NOT_FOUND: "notFound",
  ATTACHMENT_NOT_FOUND: "notFound",
  BLOCK_NOT_FOUND: "notFound",
  UNAUTHENTICATED: "authExpired",
  UNAUTHORIZED: "authExpired",
  AUTH_EXPIRED: "authExpired",
  API_TOKEN_INVALID: "authExpired",
  FORBIDDEN: "forbidden",
  API_TOKEN_RESOURCE_DENIED: "forbidden",
  RATE_LIMITED: "rateLimited",
  DATABASE_CHECK_RATE_LIMITED: "rateLimited",
  REQUEST_TOO_LARGE: "tooLarge",
  CONTENT_TOO_LARGE: "tooLarge",
  ATTACHMENT_TOO_LARGE: "tooLarge",
  STORAGE_FULL: "storageFull",
  STORAGE_NO_SPACE: "storageFull",
  ATTACHMENT_STORAGE_NO_SPACE: "storageFull",
  BACKUP_STORAGE_NO_SPACE: "storageFull",
  AI_NOT_CONFIGURED: "aiIssue",
  AI_API_KEY_REQUIRED: "aiIssue",
  AI_UPSTREAM_ERROR: "aiIssue",
  AI_UPSTREAM_UNREACHABLE: "aiIssue",
  AI_REQUEST_FAILED: "aiIssue",
  DECRYPTION_FAILED: "decryptionFailed",
};

const GENERIC_RAW_MESSAGES = new Set([
  "not found",
  "version conflict",
  "unauthorized",
  "forbidden",
  "bad request",
  "internal server error",
  "too many requests",
  "资源不存在",
  "未授权",
]);

export interface FriendlyAnomalyDescription {
  headline: string;
  secondary?: string;
}

export function describeAnomaly(item: UnifiedAnomalyItem, t: TFunction): FriendlyAnomalyDescription {
  const raw = (item.message || "").trim();
  const rawLower = raw.toLowerCase();
  const isGenericRaw = !raw || GENERIC_RAW_MESSAGES.has(rawLower) || /^http \d{3}$/i.test(raw);

  const codeKey = item.errorCode ? ERROR_CODE_FRIENDLY_KEY[item.errorCode] : undefined;
  let friendlyKey = codeKey;

  if (!friendlyKey) {
    if (item.httpStatus === 409) friendlyKey = "versionConflict";
    else if (item.httpStatus === 404) friendlyKey = "notFound";
    else if (item.httpStatus === 401) friendlyKey = "authExpired";
    else if (item.httpStatus === 403) friendlyKey = "forbidden";
    else if (item.httpStatus === 429) friendlyKey = "rateLimited";
    else if (item.httpStatus === 413) friendlyKey = "tooLarge";
    else if (item.source === "react_boundary") friendlyKey = "uiRender";
  }

  if (friendlyKey) {
    const friendly = t(`logs.friendlyErrors.${friendlyKey}`, { defaultValue: "" }).trim();
    if (friendly) {
      return {
        headline: friendly,
        secondary: !isGenericRaw && raw !== friendly ? raw : undefined,
      };
    }
  }

  if (raw) {
    if (item.httpStatus >= 500) {
      const hint = t("logs.friendlyErrors.serverErrorHint", { defaultValue: "" }).trim();
      return { headline: raw, secondary: hint || undefined };
    }
    return { headline: raw };
  }

  return {
    headline: t("logs.friendlyErrors.unknown", { defaultValue: "发生了一条未命名异常" }),
  };
}

const ACTION_FRIENDLY_KEYS: Record<string, string> = {
  "auth:login_success": "loginSuccess",
  "auth:login_failed": "loginFailed",
  "auth:logout": "logout",
  "auth:2fa_enabled": "twoFaEnabled",
  "auth:2fa_disabled": "twoFaDisabled",
  "auth:2fa_recovery_regenerated": "twoFaRecoveryRegenerated",
  "auth:2fa_verify_failed": "twoFaVerifyFailed",
  "auth:2fa_verify_ok": "twoFaVerifyOk",
  "auth:session_revoked": "sessionRevoked",
  "auth:session_bulk_revoked": "sessionBulkRevoked",
  "auth:sudo_granted": "sudoGranted",
  "auth:sudo_failed": "sudoFailed",
  "note:create": "noteCreate",
  "note:update": "noteUpdate",
  "note:block_patch": "noteUpdate",
  "note:delete": "noteDelete",
  "note:duplicate": "noteDuplicate",
  "note:split": "noteSplit",
  "note:split_undo": "noteSplitUndo",
  "note:trash_empty": "trashEmpty",
  "notebook:delete_permanent": "notebookDelete",
  "share:create": "shareCreate",
  "share:update": "shareUpdate",
  "share:revoke": "shareRevoke",
  "notebook_publication:revoke": "publicationRevoke",
  "system:logs_cleanup": "logsCleanup",
  "system:settings_updated": "settingsUpdated",
  "system:backup_create": "backupCreate",
  "system:backup_create_start": "backupCreate",
  "system:backup_restore": "backupRestore",
  "system:backup_delete": "backupDelete",
  "system:api_token_created": "tokenCreated",
  "system:api_token_revoked": "tokenRevoked",
  "system:api_token_deleted": "tokenDeleted",
  "system:user_create": "userCreate",
  "system:user_update": "userUpdate",
  "system:user_reset_password": "userResetPassword",
  "system:workflow_create": "workflowCreate",
  "system:workflow_update": "workflowUpdate",
  "system:workflow_delete": "workflowDelete",
  "system:workflow_run": "workflowRun",
  "system:factory_reset": "factoryReset",
};

export function describeOperation(entry: OperationLogEntry, t: TFunction): { headline: string; rawAction: string } {
  const compositeKey = `${entry.category}:${entry.action}`;
  const mappedKey = ACTION_FRIENDLY_KEYS[compositeKey];
  if (mappedKey) {
    const label = t(`logs.friendlyActions.${mappedKey}`, { defaultValue: "" }).trim();
    if (label) {
      return { headline: label, rawAction: entry.action };
    }
  }
  return { headline: entry.action, rawAction: entry.action };
}

export function resolveLogsHealth(params: {
  localOnly: boolean;
  stats: LogsStatsResponse | null;
  clientLogs: ReadonlyArray<ClientErrorLogEntry>;
  todayStartMs?: number;
}): LogsHealthSummary {
  const startMs = params.todayStartMs ?? (() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  })();

  let clientTodayTotal = 0;
  let clientTodaySevere = 0;
  for (const item of params.clientLogs) {
    const ts = parseLogTimestamp(item.createdAt)?.getTime() ?? 0;
    if (ts >= startMs) {
      clientTodayTotal += 1;
      if (item.level === "error") clientTodaySevere += 1;
    }
  }

  if (params.localOnly) {
    return {
      tone: clientTodaySevere > 0 ? "alert" : "offline",
      todaySevere: clientTodaySevere,
      todayWarn: Math.max(0, clientTodayTotal - clientTodaySevere),
      todayTotal: clientTodayTotal,
      clientCount: params.clientLogs.length,
      clientTodaySevere,
      clientTodayTotal,
    };
  }

  const serverTodayTotal = params.stats?.errors.todayCount ?? 0;
  const serverTodaySevere =
    typeof params.stats?.errors.todaySevereCount === "number"
      ? params.stats.errors.todaySevereCount
      : 0;
  const todaySevere = Math.max(serverTodaySevere, clientTodaySevere);
  const todayTotal = Math.max(serverTodayTotal, clientTodayTotal);
  const todayWarn = Math.max(0, todayTotal - todaySevere);

  let tone: LogsHealthTone = "calm";
  if (todaySevere > 0) tone = "alert";
  else if (todayWarn > 0) tone = "gentle";

  return {
    tone,
    todaySevere,
    todayWarn,
    todayTotal,
    clientCount: params.clientLogs.length,
    clientTodaySevere,
    clientTodayTotal,
  };
}

/**
 * Build a concise, structured Markdown diagnostic summary ready to paste into
 * GitHub Issues or share with developers / AI troubleshooting assistants.
 */
export function buildMarkdownDiagnosticSummary(params: {
  clientMeta: ClientRuntimeMeta;
  viewLabel: string;
  scope: string;
  anomalies?: ReadonlyArray<GroupedAnomalyItem>;
  operations?: ReadonlyArray<OperationLogEntry>;
  breadcrumbs?: ReadonlyArray<ClientBreadcrumb>;
  syncSummary?: { mode?: string; pendingChanges?: number; conflicts?: number } | null;
}): string {
  const versionStr = params.clientMeta.commit
    ? `${params.clientMeta.version} (${params.clientMeta.commit})`
    : params.clientMeta.version;

  const lines: string[] = [
    `### Nowen Note Diagnostic Summary`,
    ``,
    `- **Generated**: \`${new Date().toISOString()}\``,
    `- **Client**: \`${params.clientMeta.runtime}\` · \`v${versionStr}\` · ${params.clientMeta.online ? "online" : "offline"}`,
    `- **View / Scope**: \`${params.viewLabel}\` / \`${params.scope}\``,
  ];

  if (params.syncSummary) {
    lines.push(
      `- **Sync**: mode=\`${params.syncSummary.mode ?? "unknown"}\`, pending=\`${params.syncSummary.pendingChanges ?? 0}\`, conflicts=\`${params.syncSummary.conflicts ?? 0}\``,
    );
  }

  if (params.operations && params.operations.length > 0) {
    lines.push(``, `#### Recent Activity (${Math.min(params.operations.length, 20)})`, ``, "```text");
    for (const item of params.operations.slice(0, 20)) {
      lines.push(
        `[${formatExactLogTime(item.createdAt)}] [${item.level.toUpperCase()}] [${item.category}] ${item.action}${item.targetId ? ` target=${item.targetType}:${item.targetId}` : ""}`,
      );
    }
    lines.push("```");
  } else if (params.anomalies && params.anomalies.length > 0) {
    lines.push(``, `#### Top Issues (${Math.min(params.anomalies.length, 20)})`, ``, "```text");
    for (const group of params.anomalies.slice(0, 20)) {
      const item = group.primary;
      const repeat = group.count > 1 ? ` (x${group.count})` : "";
      const routePart = item.route ? ` ${item.method ? `${item.method} ` : ""}${item.route}` : "";
      const statusPart = item.httpStatus ? ` HTTP ${item.httpStatus}` : "";
      const codePart = item.errorCode ? ` code=${item.errorCode}` : "";
      const reqPart = item.requestId ? ` req=${item.requestId}` : "";
      const fpPart = item.fingerprint ? ` fp=${item.fingerprint}` : "";
      lines.push(
        `[${formatExactLogTime(group.latestAt)}] [${item.level.toUpperCase()}] [${item.source}]${statusPart}${routePart}${codePart}${reqPart}${fpPart} ${item.message}${repeat}`,
      );
    }
    lines.push("```");
  } else {
    lines.push(``, `_No issues recorded in the current view._`);
  }

  if (params.breadcrumbs && params.breadcrumbs.length > 0) {
    lines.push(``, `#### Recent Breadcrumbs (${Math.min(params.breadcrumbs.length, 8)})`, ``, "```text");
    for (const crumb of params.breadcrumbs.slice(-8)) {
      lines.push(`[${formatExactLogTime(crumb.at)}] [${crumb.type}] ${crumb.message}`);
    }
    lines.push("```");
  }

  return lines.join("\n");
}

