import type { Context, MiddlewareHandler } from "hono";
import { recordErrorLog } from "../services/error-logs";

export type HttpRequestLogMode = "errors" | "all" | "off";

/**
 * Expected capability-probe responses (e.g. Web probing desktop-only local sync)
 * are normal feature negotiation rather than operational errors.
 */
const SUPPRESSED_PROBE_ERROR_CODES = new Set([
  "SYNC_LOCAL_DESKTOP_ONLY",
  "SYNC_V2_DISABLED",
]);

const SAFE_CLIENT_HEADER_PATTERN = /^[a-z0-9._-]{2,20}\/[a-z0-9._+-]{1,28}$/i;

/**
 * Extract a concise, non-sensitive client tag (e.g. "desktop/1.7.0" or "android")
 * so developers can immediately tell which platform/version triggered a failure.
 */
export function extractSafeClientTag(c: Context): string | undefined {
  const explicit = (c.req.header("X-Nowen-Client") || "").trim();
  if (explicit && SAFE_CLIENT_HEADER_PATTERN.test(explicit)) {
    return explicit;
  }
  const ua = c.req.header("User-Agent") || "";
  if (!ua) return undefined;
  if (/Electron\//i.test(ua)) return "desktop";
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Mozilla\/|Chrome\/|Safari\/|Firefox\/|Edg\//i.test(ua)) return "web";
  return undefined;
}

export function resolveHttpRequestLogMode(value: string | undefined): HttpRequestLogMode {
  return value === "all" || value === "off" ? value : "errors";
}

/**
 * Route templates provide useful diagnostics without logging query strings,
 * signed attachment URLs, shared tokens, or untrusted path segments.
 */
export function safeRequestRoute(routePath: string): string {
  const pathname = routePath.split("?")[0]
    .replace(/\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?=\/|$)/gi, "/:id")
    .replace(/\/[A-Za-z0-9_-]{24,}(?=\/|$)/g, "/:id");
  return pathname.length > 0 && pathname.length <= 200 && /^\/[A-Za-z0-9_/:.*-]*$/.test(pathname)
    ? pathname
    : "/[redacted]";
}

/**
 * By default, suppress 2xx and 3xx access logs. Keep 4xx/5xx with requestId
 * and duration. Uncaught exceptions already emit a redacted record in
 * handleUnhandledRequestError; never duplicate those records.
 */
export const requestLogMiddleware: MiddlewareHandler = async (c, next) => {
  const start = performance.now();
  await next();

  const durationMs = Math.round(performance.now() - start);
  const status = c.res.status;
  const route = safeRequestRoute(c.req.routePath || c.req.path);
  const requestId = c.get("requestId") || "";

  let isSuppressedProbe = false;

  if (status >= 400 && !c.get("requestExceptionLogged")) {
    let errorMessage = `HTTP ${status}`;
    let errorCode = "";
    try {
      const contentType = c.res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const text = await c.res.clone().text();
        if (text && text.length <= 8192) {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (typeof parsed.error === "string" && parsed.error.trim()) {
            errorMessage = parsed.error.trim();
          }
          if (typeof parsed.code === "string" && parsed.code.trim()) {
            errorCode = parsed.code.trim();
          }
        }
      }
    } catch {
      /* never interfere with response streaming */
    }
    isSuppressedProbe = status < 500 && Boolean(errorCode) && SUPPRESSED_PROBE_ERROR_CODES.has(errorCode);
    if (!isSuppressedProbe) {
      const client = extractSafeClientTag(c);
      recordErrorLog({
        userId: c.req.header("X-User-Id") || "",
        level: status >= 500 ? "error" : "warn",
        source: "http",
        module: "http",
        requestId,
        method: c.req.method,
        route,
        httpStatus: status,
        errorCode,
        message: errorMessage,
        details: {
          durationMs,
          ...(client ? { client } : {}),
        },
      });
    }
  }

  const mode = resolveHttpRequestLogMode(process.env.HTTP_REQUEST_LOG);
  if (mode === "off" || c.get("requestExceptionLogged")) return;
  if (mode !== "all" && (status < 400 || isSuppressedProbe)) return;

  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    level: status >= 500 ? "ERROR" : status >= 400 ? "WARN" : "INFO",
    event: status >= 400 ? "http.request.failed" : "http.request.completed",
    module: "http",
    requestId,
    method: c.req.method,
    route,
    httpStatus: status,
    durationMs,
  });
  if (status >= 500) console.error(record);
  else if (status >= 400) console.warn(record);
  else console.info(record);
};
