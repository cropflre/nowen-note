/**
 * 前端客户端报错日志收集与本地环形缓存。
 *
 * 用于在用户遇到接口报错、页面渲染异常或未捕获 Promise 拒绝时，
 * 无需打开开发者工具或翻找 Docker 日志，即可在「设置 → 运行日志」中查看和导出脱敏诊断信息。
 */

import { getClientBreadcrumbs, installGlobalBreadcrumbCapture } from "./clientBreadcrumbs";

export type ClientErrorLevel = "warn" | "error";
export type ClientErrorSource = "api_error" | "window_error" | "unhandled_rejection" | "react_boundary";
export type ClientRuntimePlatform = "desktop" | "android" | "ios" | "web";

export interface ClientRuntimeMeta {
  runtime: ClientRuntimePlatform;
  version: string;
  commit: string;
  online: boolean;
}

export interface ClientErrorLogEntry {
  id: string;
  level: ClientErrorLevel;
  source: ClientErrorSource;
  module: string;
  message: string;
  details: string;
  requestId: string;
  httpStatus: number;
  route: string;
  errorCode: string;
  createdAt: string;
}

export interface RecordClientErrorInput {
  level?: ClientErrorLevel;
  source: ClientErrorSource;
  module?: string;
  message: string;
  details?: unknown;
  requestId?: string;
  httpStatus?: number;
  route?: string;
  errorCode?: string;
}

const STORAGE_KEY = "nowen-client-error-logs";
const MAX_ENTRIES = 150;

/**
 * Expected capability probes (e.g. Web checking desktop-only local sync)
 * are normal feature detection and must not inflate user-facing error counts.
 */
export const SILENT_PROBE_ERROR_CODES = new Set([
  "SYNC_LOCAL_DESKTOP_ONLY",
  "SYNC_V2_DISABLED",
]);

export function isSuppressedProbeError(errorCode?: string, httpStatus?: number): boolean {
  if (!errorCode) return false;
  if (typeof httpStatus === "number" && httpStatus >= 500) return false;
  return SILENT_PROBE_ERROR_CODES.has(errorCode);
}

export function detectClientRuntimePlatform(): ClientRuntimePlatform {
  if (typeof window === "undefined") return "web";
  const win = window as Window & {
    electronAPI?: unknown;
    Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean };
  };
  if (win.electronAPI) return "desktop";
  try {
    const capPlatform = win.Capacitor?.getPlatform?.();
    if (capPlatform === "android") return "android";
    if (capPlatform === "ios") return "ios";
  } catch {
    /* ignore */
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Electron\//i.test(ua)) return "desktop";
  return "web";
}

export function getClientRuntimeMeta(): ClientRuntimeMeta {
  return {
    runtime: detectClientRuntimePlatform(),
    version: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0",
    commit: typeof __APP_COMMIT__ === "string" ? __APP_COMMIT__ : "",
    online: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
  };
}

export function getClientRuntimeHeader(): string {
  const meta = getClientRuntimeMeta();
  const safeVersion = meta.version.replace(/[^a-z0-9._+-]/gi, "").slice(0, 24) || "0.0.0";
  return `${meta.runtime}/${safeVersion}`;
}

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const API_TOKEN_PATTERN = /\bnkn_[A-Za-z0-9_-]{12,}\b/g;
const BEARER_PATTERN = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;
const KV_SECRET_PATTERN =
  /\b(authorization|cookie|jwt|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|secret|password|passwd|passphrase)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi;
const QUERY_SECRET_PATTERN =
  /([?&](?:sig|signature|token|access_token|refresh_token|key|api_key|apikey|secret|password|ticket|code|auth)=)[^&#\s]+/gi;

type Listener = () => void;

const listeners = new Set<Listener>();
let memoryEntries: ClientErrorLogEntry[] | null = null;
let globalCaptureInstalled = false;

export function redactClientLogText(input: unknown, maxLength = 1200): string {
  if (input === null || input === undefined) return "";
  let raw: string;
  if (typeof input === "string") {
    raw = input;
  } else if (input instanceof Error) {
    raw = `${input.name}: ${input.message}`;
  } else {
    try {
      raw = JSON.stringify(input);
    } catch {
      raw = String(input);
    }
  }
  const clean = raw
    .replace(JWT_PATTERN, "[REDACTED_JWT]")
    .replace(API_TOKEN_PATTERN, "nkn_[REDACTED]")
    .replace(BEARER_PATTERN, "$1 [REDACTED]")
    .replace(QUERY_SECRET_PATTERN, "$1[REDACTED]")
    .replace(KV_SECRET_PATTERN, "$1$2[REDACTED]");
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, Math.max(0, maxLength - 3))}...`;
}

function loadFromStorage(): ClientErrorLogEntry[] {
  if (memoryEntries) return memoryEntries;
  try {
    if (typeof localStorage === "undefined") {
      memoryEntries = [];
      return memoryEntries;
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      memoryEntries = [];
      return memoryEntries;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      memoryEntries = [];
      return memoryEntries;
    }
    const validEntries = parsed.filter(
      (item): item is ClientErrorLogEntry => item && typeof item === "object" && typeof item.id === "string",
    );
    const cleanedEntries = validEntries
      .filter((item) => !isSuppressedProbeError(item.errorCode, item.httpStatus))
      .slice(0, MAX_ENTRIES);
    memoryEntries = cleanedEntries;
    if (cleanedEntries.length !== validEntries.length) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(cleanedEntries));
      } catch {
        /* ignore storage quota or privacy mode errors */
      }
    }
    return memoryEntries;
  } catch {
    memoryEntries = [];
    return memoryEntries;
  }
}

function saveToStorage(entries: ClientErrorLogEntry[]): void {
  memoryEntries = entries.slice(0, MAX_ENTRIES);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryEntries));
    }
  } catch {
    /* ignore storage quota or privacy mode errors */
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore */
    }
  }
}

function createId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `cerr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildReactBoundaryErrorDetails(
  error: unknown,
  componentStack?: string | null,
): Record<string, string> | undefined {
  const details: Record<string, string> = {};
  if (error instanceof Error && error.stack) {
    const stack = error.stack
      .split(/\r?\n/)
      .slice(0, 8)
      .join("\n")
      .trim()
      .slice(0, 900);
    if (stack) details.stack = stack;
  }
  if (typeof componentStack === "string" && componentStack.trim()) {
    const formatted = componentStack
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0)
      .slice(0, 12)
      .join("\n")
      .slice(0, 800);
    if (formatted) details.componentStack = formatted;
  }
  return Object.keys(details).length > 0 ? details : undefined;
}

export function recordClientError(input: RecordClientErrorInput): ClientErrorLogEntry | null {
  try {
    if (isSuppressedProbeError(input.errorCode, input.httpStatus)) return null;
    const message = redactClientLogText(input.message, 600).trim();
    if (!message) return null;

    const resolvedLevel: ClientErrorLevel = input.level === "warn" ? "warn" : "error";
    let enrichedDetails: unknown = input.details;
    if (resolvedLevel === "error" || input.source !== "api_error") {
      const recentBreadcrumbs = getClientBreadcrumbs(12);
      const clientMeta = getClientRuntimeMeta();
      const base: Record<string, unknown> =
        input.details && typeof input.details === "object" && !Array.isArray(input.details)
          ? { ...(input.details as Record<string, unknown>) }
          : input.details
            ? { info: input.details }
            : {};
      base.clientMeta = clientMeta;
      if (recentBreadcrumbs.length > 0) {
        base.breadcrumbs = recentBreadcrumbs;
      }
      enrichedDetails = base;
    }

    const entry: ClientErrorLogEntry = {
      id: createId(),
      level: resolvedLevel,
      source: input.source,
      module: redactClientLogText(input.module || "frontend", 64),
      message,
      details: enrichedDetails ? redactClientLogText(enrichedDetails, 3200) : "",
      requestId: redactClientLogText(input.requestId || "", 64),
      httpStatus: Number.isFinite(input.httpStatus) ? Math.trunc(input.httpStatus!) : 0,
      route: redactClientLogText(input.route || "", 200),
      errorCode: redactClientLogText(input.errorCode || "", 80),
      createdAt: new Date().toISOString(),
    };

    const current = loadFromStorage();
    saveToStorage([entry, ...current]);
    notifyListeners();
    return entry;
  } catch {
    return null;
  }
}

export function getClientErrorLogs(): ClientErrorLogEntry[] {
  return [...loadFromStorage()];
}

export function clearClientErrorLogs(): void {
  saveToStorage([]);
  notifyListeners();
}

export function subscribeClientErrorLogs(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function installGlobalClientErrorCapture(): void {
  if (globalCaptureInstalled || typeof window === "undefined") return;
  globalCaptureInstalled = true;
  installGlobalBreadcrumbCapture();

  window.addEventListener("error", (event) => {
    const err = event.error instanceof Error ? event.error : null;
    const message = err ? `${err.name}: ${err.message}` : (event.message || "Script error");
    const stack = err?.stack ? err.stack.split(/\r?\n/).slice(0, 6).join("\n") : undefined;
    recordClientError({
      level: "error",
      source: "window_error",
      module: "window",
      message,
      details: {
        ...(event.filename ? { filename: redactClientLogText(event.filename, 200) } : {}),
        ...(event.lineno ? { line: event.lineno, col: event.colno } : {}),
        ...(stack ? { stack: redactClientLogText(stack, 1200) } : {}),
      },
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const err = reason instanceof Error ? reason : null;
    const message = err ? `${err.name}: ${err.message}` : redactClientLogText(reason, 400);
    const stack = err?.stack ? err.stack.split(/\r?\n/).slice(0, 6).join("\n") : undefined;
    recordClientError({
      level: "error",
      source: "unhandled_rejection",
      module: "promise",
      message: message || "Unhandled promise rejection",
      details: stack ? { stack: redactClientLogText(stack, 1200) } : undefined,
      requestId: typeof (reason as { requestId?: unknown })?.requestId === "string"
        ? (reason as { requestId: string }).requestId
        : undefined,
      httpStatus: typeof (reason as { status?: unknown })?.status === "number"
        ? (reason as { status: number }).status
        : undefined,
      errorCode: typeof (reason as { code?: unknown })?.code === "string"
        ? (reason as { code: string }).code
        : undefined,
    });
  });
}

/** 仅用于单元测试重置内存缓存。 */
export function _resetClientErrorLogsForTests(): void {
  memoryEntries = null;
}
