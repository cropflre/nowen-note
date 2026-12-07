// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MotionGlobalConfig } from "framer-motion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCNLogsTranslations } from "@/i18n/logsTranslations";
import {
  _resetClientErrorLogsForTests,
  clearClientErrorLogs,
  getClientErrorLogs,
  recordClientError,
  redactClientLogText,
} from "@/lib/clientErrorLog";
import { logsApi } from "@/lib/logsApi";
import LogsSettingsPanel from "../LogsSettingsPanel";

function lookupLogKey(key: string, opts?: Record<string, unknown>): string {
  const value = key
    .split(".")
    .reduce<unknown>(
      (acc, seg) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[seg] : undefined),
      zhCNLogsTranslations,
    );
  if (typeof value === "string") {
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(opts?.[name] ?? ""));
  }
  return typeof opts?.defaultValue === "string" ? opts.defaultValue : key;
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => lookupLogKey(key, opts),
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));

vi.mock("@/lib/mobileLocalMode", () => ({
  isMobileLocalMode: () => false,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
MotionGlobalConfig.skipAnimations = true;

describe("clientErrorLog redaction and ring buffer", () => {
  beforeEach(() => {
    localStorage.clear();
    _resetClientErrorLogsForTests();
  });

  it("redacts tokens, passwords, and query signatures before storing", () => {
    const cleaned = redactClientLogText("Bearer abcdef123456 nkn_secret_token_9999 password=hunter2 https://x.test/a?sig=s3cr3t");
    expect(cleaned).not.toContain("abcdef123456");
    expect(cleaned).not.toContain("nkn_secret_token_9999");
    expect(cleaned).not.toContain("hunter2");
    expect(cleaned).not.toContain("s3cr3t");

    recordClientError({
      source: "api_error",
      message: "Request failed password=mysecret",
      httpStatus: 500,
      requestId: "req-1",
    });
    const list = getClientErrorLogs();
    expect(list.length).toBe(1);
    expect(list[0].message).not.toContain("mysecret");
    expect(list[0].requestId).toBe("req-1");

    clearClientErrorLogs();
    expect(getClientErrorLogs()).toEqual([]);
  });
});

describe("LogsSettingsPanel UI and role-based controls", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("__APP_VERSION__", "1.6.3");
    localStorage.clear();
    _resetClientErrorLogsForTests();

    vi.spyOn(logsApi, "getStats").mockResolvedValue({
      scope: "mine",
      canViewAll: false,
      operations: { total: 4, todayCount: 2, byCategory: [], byLevel: [] },
      errors: { total: 2, todayCount: 1, byLevel: [], bySource: [] },
    });
    vi.spyOn(logsApi, "getErrors").mockResolvedValue({
      logs: [
        {
          id: "err-1",
          userId: "u1",
          username: "alice",
          displayName: "Alice",
          level: "error",
          source: "http",
          module: "http",
          requestId: "req-abc-123",
          method: "POST",
          route: "/api/notes",
          httpStatus: 500,
          errorCode: "SYSTEM_INTERNAL_ERROR",
          message: "Database busy",
          details: '{"durationMs":42}',
          createdAt: "2026-12-02T10:00:00.000Z",
        },
      ],
      total: 1,
      scope: "mine",
      canViewAll: false,
    });
    vi.spyOn(logsApi, "getOperations").mockResolvedValue({
      logs: [
        {
          id: "op-1",
          userId: "u1",
          username: "alice",
          displayName: "Alice",
          category: "auth",
          action: "login_success",
          level: "info",
          targetType: "session",
          targetId: "s1",
          details: '{"method":"password"}',
          ip: "127.0.0.1",
          userAgent: "TestAgent",
          createdAt: "2026-12-02 10:05:00",
        },
      ],
      total: 1,
      scope: "mine",
      canViewAll: false,
    });
    vi.spyOn(logsApi, "cleanup").mockResolvedValue({
      success: true,
      target: "all",
      retentionDays: 30,
      deletedErrors: 5,
      deletedOperations: 3,
    });

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders error, operation, and client logs for regular users without admin controls", async () => {
    recordClientError({
      source: "window_error",
      message: "Uncaught ReferenceError: foo",
      module: "window",
    });

    await act(async () => {
      root.render(<LogsSettingsPanel isAdmin={false} />);
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("Database busy");
    });
    expect(host.textContent).toContain("当前仅展示你的个人日志记录");
    expect(host.textContent).not.toContain("全站日志");
    expect(host.textContent).not.toContain("清理日志");

    // Expand error details to see Request ID
    const entryBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Database busy"),
    )!;
    await act(async () => entryBtn.click());
    expect(host.textContent).toContain("req-abc-123");

    // Switch to Operation Logs tab
    const opsTab = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "操作日志",
    )!;
    await act(async () => opsTab.click());
    await vi.waitFor(() => {
      expect(host.textContent).toContain("login_success");
    });

    // Switch to Client Errors tab
    const clientTab = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("客户端报错"),
    )!;
    await act(async () => clientTab.click());
    expect(host.textContent).toContain("Uncaught ReferenceError: foo");
  });

  it("allows admins to switch to site-wide scope and clean up historical logs", async () => {
    await act(async () => {
      root.render(<LogsSettingsPanel isAdmin={true} />);
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("全站日志");
      expect(host.textContent).toContain("清理日志");
    });

    const allScopeBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "全站日志",
    )!;
    await act(async () => allScopeBtn.click());
    await vi.waitFor(() => {
      expect(logsApi.getErrors).toHaveBeenCalledWith(expect.objectContaining({ scope: "all" }));
    });

    // Open cleanup panel and confirm
    const cleanupBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("清理日志"),
    )!;
    await act(async () => cleanupBtn.click());

    const confirmBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "确认清理",
    )!;
    await act(async () => confirmBtn.click());
    await vi.waitFor(() => {
      expect(logsApi.cleanup).toHaveBeenCalledWith({ target: "all", retentionDays: 30 });
    });
  });
});
