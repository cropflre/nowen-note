import { recordBreadcrumb } from "./clientBreadcrumbs";
import { isSuppressedProbeError, recordClientError } from "./clientErrorLog";

/**
 * Backwards-compatible interpretation of error responses from the backend.
 * Never discard the server's stable code or cross-platform request ID.
 */
export type HttpRequestError = Error & {
  code?: string;
  status: number;
  requestId?: string;
  retryable: boolean;
  currentVersion?: number;
  manifest?: Record<string, unknown>;
  /** 服务端返回的原始内容，例如需要先解锁的目录。 */
  payload?: unknown;
};

export function createHttpRequestError(response: Response, payload: unknown, fallback: string): HttpRequestError {
  const record = payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : null;
  const error = new Error(typeof record?.error === "string" && record.error ? record.error : fallback) as HttpRequestError;
  error.name = "HttpRequestError";
  error.status = response.status;
  error.payload = payload;
  if (typeof record?.code === "string") error.code = record.code;
  // Server header wins over JSON: it remains accessible on older error payloads.
  const headerId = response.headers.get("X-Request-Id");
  const bodyId = typeof record?.requestId === "string" ? record.requestId : null;
  const requestId = headerId || bodyId;
  if (requestId) error.requestId = requestId;
  error.retryable = typeof record?.retryable === "boolean"
    ? record.retryable
    : (response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500);
  if (typeof record?.currentVersion === "number") error.currentVersion = record.currentVersion;
  if (record?.manifest && typeof record.manifest === "object" && !Array.isArray(record.manifest)) {
    error.manifest = record.manifest as Record<string, unknown>;
  }
  const route = response.url ? safeDiagnosticRequestTarget(response.url) : "";
  if (!isSuppressedProbeError(error.code, response.status)) {
    recordBreadcrumb({
      type: "api",
      message: `HTTP ${response.status} ${route || "(unknown)"}`,
      data: {
        status: response.status,
        ...(error.code ? { code: error.code } : {}),
        ...(error.requestId ? { requestId: error.requestId } : {}),
      },
    });
    recordClientError({
      level: response.status >= 500 ? "error" : "warn",
      source: "api_error",
      module: "api",
      message: error.message,
      requestId: error.requestId,
      httpStatus: response.status,
      route,
      errorCode: error.code,
      details: {
        retryable: error.retryable,
        ...(record?.details && typeof record.details === "object" ? { details: record.details } : {}),
      },
    });
  }
  return error;
}

/**
 * Avoid leaking signed URLs, query tokens, URL credentials or share capabilities
 * in exception messages and in diagnostic bundles.
 */
export function safeDiagnosticRequestTarget(rawUrl: string): string {
  try {
    const url = new URL(rawUrl, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    const safePath = url.pathname.replace(
      /\/(share|public|notebook-share|plugin-inbound|invite)\/[^/]+/gi,
      "/$1/[redacted]",
    );
    return url.origin + safePath;
  } catch {
    return "(invalid request URL)";
  }
}
