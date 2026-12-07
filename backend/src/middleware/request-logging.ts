import type { MiddlewareHandler } from "hono";
import { recordErrorLog } from "../services/error-logs";

export type HttpRequestLogMode = "errors" | "all" | "off";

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
      details: { durationMs },
    });
  }

  const mode = resolveHttpRequestLogMode(process.env.HTTP_REQUEST_LOG);
  if (mode === "off" || c.get("requestExceptionLogged")) return;
  if (mode !== "all" && status < 400) return;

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
