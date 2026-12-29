import { getBaseUrl } from "./api.impl";
import { fetchWithAuthRefresh, getAccessToken } from "./authSession";
import { formatDateKeyInTimeZone, localDateTimeInputToUtcIso } from "./dateTime";
import { createHttpRequestError } from "./httpError";

export type LogScope = "mine" | "all" | "system";
export type OperationLogLevel = "info" | "warn" | "error";
export type ErrorLogLevel = "warn" | "error" | "fatal";
export type ErrorLogSource = "http" | "server_console" | "client" | "system";

export interface OperationLogEntry {
  id: string;
  userId: string;
  username?: string | null;
  displayName?: string | null;
  category: string;
  action: string;
  level: OperationLogLevel;
  targetType: string;
  targetId: string;
  details: string;
  ip: string;
  userAgent: string;
  createdAt: string;
}

export interface ServerErrorLogEntry {
  id: string;
  userId: string;
  username?: string | null;
  displayName?: string | null;
  level: ErrorLogLevel;
  source: ErrorLogSource;
  module: string;
  requestId: string;
  method: string;
  route: string;
  httpStatus: number;
  errorCode: string;
  message: string;
  details: string;
  fingerprint?: string;
  occurrenceCount?: number;
  lastSeenAt?: string;
  createdAt: string;
}

export interface OperationLogsResponse {
  logs: OperationLogEntry[];
  total: number;
  scope: "mine" | "all";
  canViewAll: boolean;
}

export interface ServerErrorLogsResponse {
  logs: ServerErrorLogEntry[];
  total: number;
  scope: LogScope;
  canViewAll: boolean;
}

export interface LogsStatsResponse {
  scope: "mine" | "all";
  canViewAll: boolean;
  operations: {
    total: number;
    todayCount: number;
    byCategory: Array<{ category: string; count: number }>;
    byLevel: Array<{ level: string; count: number }>;
  };
  errors: {
    total: number;
    todayCount: number;
    todaySevereCount?: number;
    byLevel: Array<{ level: string; count: number }>;
    bySource: Array<{ source: string; count: number }>;
  };
}

export interface LogsCleanupResponse {
  success: boolean;
  target: "errors" | "operations" | "all";
  retentionDays: number;
  deletedErrors: number;
  deletedOperations: number;
}

export interface LogsExportBundle {
  exportedAt: string;
  appVersion: string;
  serverVersion?: string;
  nodeVersion?: string;
  platform?: string;
  scope: "mine" | "all";
  errorsTotal: number;
  operationsTotal: number;
  errors: ServerErrorLogEntry[];
  operations: OperationLogEntry[];
  runtimeObservability?: {
    uptimeSeconds?: number;
    memory?: { rssMB: number; heapUsedMB: number; heapTotalMB: number };
    eventLoopDelayMs?: { p50: number; p95: number; max: number };
    slowRequests?: {
      thresholdMs: number;
      totalCount: number;
      recent: Array<{ method: string; route: string; status: number; durationMs: number; requestId: string; at: string }>;
    };
    [key: string]: unknown;
  };
}

async function logsRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAccessToken();
  const baseUrl = getBaseUrl();
  const response = await fetchWithAuthRefresh(
    `${baseUrl}/logs${path}`,
    {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init?.headers || {}),
      },
    },
    baseUrl,
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw createHttpRequestError(response, payload, `日志接口请求失败 (${response.status})`);
  }
  return payload as T;
}

function toQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  const str = search.toString();
  return str ? `?${str}` : "";
}

/** Compute the caller's configured local start-of-day as a UTC ISO timestamp. */
export function getLocalTodayStartIso(now = new Date()): string {
  const dateKey = formatDateKeyInTimeZone(now);
  const utcIso = localDateTimeInputToUtcIso(`${dateKey}T00:00:00`);
  if (utcIso) return utcIso;
  const fallback = new Date(now);
  fallback.setHours(0, 0, 0, 0);
  return fallback.toISOString();
}

export const logsApi = {
  getOperations(params: {
    scope?: "mine" | "all";
    category?: string;
    level?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<OperationLogsResponse> {
    return logsRequest<OperationLogsResponse>(`/operations${toQueryString(params)}`);
  },

  getErrors(params: {
    scope?: LogScope;
    level?: string;
    source?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<ServerErrorLogsResponse> {
    return logsRequest<ServerErrorLogsResponse>(`/errors${toQueryString(params)}`);
  },

  getStats(
    scope: "mine" | "all" = "mine",
    options?: { todaySince?: string },
  ): Promise<LogsStatsResponse> {
    return logsRequest<LogsStatsResponse>(
      `/stats${toQueryString({ scope, todaySince: options?.todaySince })}`,
    );
  },

  cleanup(params: { target: "errors" | "operations" | "all"; retentionDays: number }): Promise<LogsCleanupResponse> {
    return logsRequest<LogsCleanupResponse>("/cleanup", {
      method: "POST",
      body: JSON.stringify(params),
    });
  },

  exportBundle(params: { scope?: "mine" | "all"; limit?: number } = {}): Promise<LogsExportBundle> {
    return logsRequest<LogsExportBundle>(`/export${toQueryString(params)}`);
  },

  reportClientError(payload: {
    level?: "warn" | "error";
    module?: string;
    message: string;
    details?: unknown;
    requestId?: string;
    route?: string;
    httpStatus?: number;
    errorCode?: string;
    clientMeta?: Record<string, unknown>;
    breadcrumbs?: unknown[];
  }): Promise<{ success: boolean; id: string | null }> {
    return logsRequest<{ success: boolean; id: string | null }>("/client-error", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
};
