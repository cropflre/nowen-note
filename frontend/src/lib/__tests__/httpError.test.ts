import { beforeEach, describe, expect, it } from "vitest";
import { _resetClientErrorLogsForTests, clearClientErrorLogs, getClientErrorLogs } from "../clientErrorLog";
import { createHttpRequestError, safeDiagnosticRequestTarget } from "../httpError";

describe("unified HTTP error adapter", () => {
  beforeEach(() => {
    clearClientErrorLogs();
    _resetClientErrorLogsForTests();
  });
  it("preserves machine-readable errors and the response correlation ID", () => {
    const response = new Response(null, {
      status: 409,
      headers: { "X-Request-Id": "req_12345678" },
    });
    const error = createHttpRequestError(response, {
      error: "版本冲突", code: "VERSION_CONFLICT",
      requestId: "ignored-body-id", retryable: false,
      currentVersion: 4, manifest: { rootGuid: "root" },
    }, "Request failed");
    expect(error).toMatchObject({
      message: "版本冲突",
      status: 409,
      code: "VERSION_CONFLICT",
      requestId: "req_12345678",
      retryable: false,
      currentVersion: 4,
      manifest: { rootGuid: "root" },
      payload: expect.objectContaining({ error: "版本冲突" }),
    });
  });

  it("keeps legacy error-only responses compatible", () => {
    const error = createHttpRequestError(new Response(null, { status: 503 }), {
      error: "服务暂不可用",
    }, "Fallback");
    expect(error.message).toBe("服务暂不可用");
    expect(error.status).toBe(503);
    expect(error.retryable).toBe(true);
    expect(error.code).toBeUndefined();
  });

  it("never includes URL credentials, signed query params or share tokens", () => {
    expect(safeDiagnosticRequestTarget(
      "https://user:password@example.com/share/secret-capability?token=private&sig=abc#section",
    )).toBe("https://example.com/share/[redacted]");
    expect(safeDiagnosticRequestTarget("http://%zz")).toBe("(invalid request URL)");
  });

  it("skips client error logging for expected capability probes while recording real failures", () => {
    createHttpRequestError(
      new Response(null, { status: 404 }),
      { error: "本机同步设置只在桌面客户端提供", code: "SYNC_LOCAL_DESKTOP_ONLY" },
      "Not found",
    );
    createHttpRequestError(
      new Response(null, { status: 404 }),
      { error: "Sync disabled", code: "SYNC_V2_DISABLED" },
      "Not found",
    );
    expect(getClientErrorLogs()).toHaveLength(0);

    createHttpRequestError(
      new Response(null, { status: 500, headers: { "X-Request-Id": "req-500-abc" } }),
      { error: "Database busy", code: "SYSTEM_INTERNAL_ERROR" },
      "Server error",
    );
    expect(getClientErrorLogs()).toHaveLength(1);
    expect(getClientErrorLogs()[0].requestId).toBe("req-500-abc");
  });
});
