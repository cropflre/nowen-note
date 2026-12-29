import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Context, MiddlewareHandler } from "hono";
import { safeErrorLog, toPublicApiError } from "../lib/app-error";
import { extractSafeClientTag, safeRequestRoute } from "./request-logging";
import { recordErrorLog } from "../services/error-logs";
import { recordSlowRequest } from "../services/runtime-observability";
import { redactLogStack, redactLogText } from "../lib/log-redaction";

declare module "hono" {
  interface ContextVariableMap {
    requestId: string;
    requestExceptionLogged?: boolean;
  }
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Accept well-formed upstream correlation IDs (e.g. reverse proxies and
 * internal app.fetch rewrites). Never treat these IDs as authentication.
 */
export const requestErrorTracing: MiddlewareHandler = async (c, next) => {
  const incomingId = c.req.header("X-Request-Id");
  const requestId = incomingId && REQUEST_ID_PATTERN.test(incomingId)
    ? incomingId
    : randomUUID();
  c.set("requestId", requestId);
  // Set before downstream execution so all normal and error responses have it.
  c.header("X-Request-Id", requestId);
  const startedAt = performance.now();
  await next();
  c.header("X-Request-Id", requestId);
  recordSlowRequest({
    method: c.req.method,
    route: c.req.routePath || c.req.path,
    status: c.res?.status ?? 200,
    durationMs: performance.now() - startedAt,
    requestId,
  });
};

export function handleUnhandledRequestError(error: Error, c: Context): Response {
  const requestId = c.get("requestId") || randomUUID();
  const { payload, status } = toPublicApiError(error, requestId);
  // This exception already has a structured error log; avoid logging it twice.
  c.set("requestExceptionLogged", true);
  console.error(safeErrorLog(error, requestId, status, payload.code));
  const userId = c.req.header("X-User-Id") || "";
  const client = extractSafeClientTag(c);
  const rawCode = (error as Error & { code?: unknown }).code;
  const nativeCode = typeof rawCode === "string" || typeof rawCode === "number" ? String(rawCode).slice(0, 64) : undefined;
  recordErrorLog({
    userId,
    level: status >= 500 ? "error" : "warn",
    source: "http",
    module: "http",
    requestId,
    method: c.req.method,
    route: safeRequestRoute(c.req.routePath || c.req.path),
    httpStatus: status,
    errorCode: payload.code,
    message: `${error.name || "Error"}: ${redactLogText(error.message || payload.error, 500)}`,
    details: {
      errorName: error.name || "Error",
      ...(nativeCode ? { nativeCode } : {}),
      ...(client ? { client } : {}),
      publicError: payload.error,
      retryable: payload.retryable,
      ...(error.stack ? { stack: redactLogStack(error.stack) } : {}),
    },
  });
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}
