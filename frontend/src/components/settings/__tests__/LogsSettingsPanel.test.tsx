// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MotionGlobalConfig } from "framer-motion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCNMessages from "@/i18n/locales/zh-CN.json";
import { clearClientBreadcrumbs, getClientBreadcrumbs, recordBreadcrumb } from "@/lib/clientBreadcrumbs";
import {
  _resetClientErrorLogsForTests,
  clearClientErrorLogs,
  getClientErrorLogs,
  recordClientError,
  redactClientLogText,
} from "@/lib/clientErrorLog";
import { logsApi } from "@/lib/logsApi";
import { toast } from "@/lib/toast";
import { AndroidSaveError } from "@/lib/androidFileActions";
import LogsSettingsPanel from "../LogsSettingsPanel";

const exportMocks = vi.hoisted(() => ({
  androidRuntime: false,
  canUseAndroidFiles: false,
  saveGeneratedFile: vi.fn(),
  fsWriteFile: vi.fn(),
}));

vi.mock("@/lib/generatedFileDownload", () => ({
  saveGeneratedFile: exportMocks.saveGeneratedFile,
}));

vi.mock("@/lib/androidFileActions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/androidFileActions")>(),
  canUseAndroidFiles: () => exportMocks.canUseAndroidFiles,
}));

vi.mock("@capacitor/filesystem", () => ({
  Directory: { Documents: "DOCUMENTS", Cache: "CACHE" },
  Encoding: { UTF8: "utf8" },
  Filesystem: { writeFile: exportMocks.fsWriteFile },
}));

function lookupLogKey(key: string, opts?: Record<string, unknown>): string {
  const value = key
    .split(".")
    .reduce<unknown>(
      (acc, seg) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[seg] : undefined),
      zhCNMessages,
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
  isAndroidNativeRuntime: () => exportMocks.androidRuntime,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
MotionGlobalConfig.skipAnimations = true;

describe("clientErrorLog redaction, probe filtering, and ring buffer", () => {
  beforeEach(() => {
    localStorage.clear();
    clearClientBreadcrumbs();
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

  it("ignores expected capability probes and cleans legacy probe noise on load", () => {
    const skipped = recordClientError({
      source: "api_error",
      httpStatus: 404,
      errorCode: "SYNC_LOCAL_DESKTOP_ONLY",
      message: "本机同步设置只在桌面客户端提供",
    });
    expect(skipped).toBeNull();
    expect(getClientErrorLogs()).toEqual([]);

    // Simulate legacy stored noise from an older build
    localStorage.setItem(
      "nowen-client-error-logs",
      JSON.stringify([
        {
          id: "legacy-probe",
          level: "warn",
          source: "api_error",
          module: "api",
          message: "本机同步设置只在桌面客户端提供",
          details: "",
          requestId: "",
          httpStatus: 404,
          route: "/api/sync/local/settings",
          errorCode: "SYNC_LOCAL_DESKTOP_ONLY",
          createdAt: "2026-12-28T07:37:26.000Z",
        },
        {
          id: "real-crash",
          level: "error",
          source: "window_error",
          module: "window",
          message: "Real client crash",
          details: "",
          requestId: "",
          httpStatus: 0,
          route: "",
          errorCode: "",
          createdAt: "2026-12-28T08:00:00.000Z",
        },
      ]),
    );
    _resetClientErrorLogsForTests();

    const loaded = getClientErrorLogs();
    expect(loaded.map((e) => e.id)).toEqual(["real-crash"]);
  });

  it("sanitizes breadcrumbs and attaches them automatically to severe client errors", () => {
    recordBreadcrumb({
      type: "nav",
      message: "route /share/super-secret-cap?token=abc123",
    });
    recordBreadcrumb({
      type: "api",
      message: "HTTP 500 /api/notes/12345678-1234-1234-1234-123456789abc",
    });

    const crumbs = getClientBreadcrumbs();
    expect(crumbs).toHaveLength(2);
    expect(crumbs[0].message).not.toContain("super-secret-cap");
    expect(crumbs[0].message).not.toContain("abc123");
    expect(crumbs[1].message).toContain("/api/notes/:id");

    const recorded = recordClientError({
      level: "error",
      source: "react_boundary",
      message: "Editor crashed",
    });
    expect(recorded).not.toBeNull();
    expect(recorded!.details).toContain("breadcrumbs");
    expect(recorded!.details).toContain("clientMeta");
    expect(recorded!.details).not.toContain("super-secret-cap");
  });
});

describe("LogsSettingsPanel playful UI, grouping, friendly copy, and role controls", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("__APP_VERSION__", "1.7.0");
    localStorage.clear();
    _resetClientErrorLogsForTests();
    exportMocks.androidRuntime = false;
    exportMocks.canUseAndroidFiles = false;
    exportMocks.saveGeneratedFile.mockReset().mockResolvedValue(true);
    exportMocks.fsWriteFile.mockReset().mockResolvedValue({ uri: "" });

    vi.spyOn(logsApi, "getStats").mockResolvedValue({
      scope: "mine",
      canViewAll: false,
      operations: { total: 4, todayCount: 2, byCategory: [], byLevel: [] },
      errors: { total: 3, todayCount: 2, todaySevereCount: 1, byLevel: [], bySource: [] },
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
          createdAt: "2026-12-28T10:00:00.000Z",
        },
        {
          id: "err-conflict-1",
          userId: "u1",
          username: "alice",
          displayName: "Alice",
          level: "warn",
          source: "http",
          module: "http",
          requestId: "req-conflict-1",
          method: "PUT",
          route: "/api/notes/:id",
          httpStatus: 409,
          errorCode: "VERSION_CONFLICT",
          message: "Version conflict",
          details: '{"durationMs":15}',
          createdAt: "2026-12-28T09:50:00.000Z",
        },
        {
          id: "err-conflict-2",
          userId: "u1",
          username: "alice",
          displayName: "Alice",
          level: "warn",
          source: "http",
          module: "http",
          requestId: "req-conflict-2",
          method: "PUT",
          route: "/api/notes/:id",
          httpStatus: 409,
          errorCode: "VERSION_CONFLICT",
          message: "Version conflict",
          details: '{"durationMs":12}',
          createdAt: "2026-12-28T09:40:00.000Z",
        },
      ],
      total: 3,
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
          createdAt: "2026-12-28 10:05:00",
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

  it("renders friendly grouped anomalies, blends local client errors, and keeps admin controls hidden for regular users", async () => {
    // One duplicate api_error matching server requestId (deduped) + one unique window crash (shown)
    recordClientError({
      source: "api_error",
      message: "Database busy",
      httpStatus: 500,
      requestId: "req-abc-123",
    });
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

    // Friendly health summary (1 server severe + 1 unique local crash = 2) + personal scope badge + deduplicated merged badge ×2
    expect(host.textContent).toContain("今天抓到 2 条需要留意的异常");
    expect(host.textContent).toContain("仅看个人");
    expect(host.textContent).toContain("多端保存发生冲突，已保护最新内容");
    expect(host.textContent).toContain("×2");
    expect(host.textContent).toContain("Uncaught ReferenceError: foo");
    expect(host.textContent).not.toContain("全站日志");
    expect(host.textContent).not.toContain("清理日志");

    // Local start-of-day cutoff was passed to getStats
    expect(logsApi.getStats).toHaveBeenCalledWith(
      "mine",
      expect.objectContaining({ todaySince: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) }),
    );

    // Expand error details to reveal Request ID
    const entryBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Database busy"),
    )!;
    await act(async () => entryBtn.click());
    expect(host.textContent).toContain("req-abc-123");

    // Switch to Operations ("操作足迹") and verify friendly copy + raw action on expand
    const opsTab = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "操作足迹",
    )!;
    await act(async () => opsTab.click());
    await vi.waitFor(() => {
      expect(host.textContent).toContain("登录了账号");
    });

    const opBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("登录了账号"),
    )!;
    await act(async () => opBtn.click());
    expect(host.textContent).toContain("login_success");

    // Jump directly to device-only channel via compact header pill
    const devicePill = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("本机") && b.textContent?.includes("2"),
    )!;
    await act(async () => devicePill.click());
    expect(host.textContent).toContain("Uncaught ReferenceError: foo");
  });

  it("shows calm playful empty scene when there are zero errors", async () => {
    vi.spyOn(logsApi, "getStats").mockResolvedValue({
      scope: "mine",
      canViewAll: false,
      operations: { total: 0, todayCount: 0, byCategory: [], byLevel: [] },
      errors: { total: 0, todayCount: 0, todaySevereCount: 0, byLevel: [], bySource: [] },
    });
    vi.spyOn(logsApi, "getErrors").mockResolvedValue({
      logs: [],
      total: 0,
      scope: "mine",
      canViewAll: false,
    });

    await act(async () => {
      root.render(<LogsSettingsPanel isAdmin={false} />);
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("今天风平浪静，一切顺滑");
      expect(host.textContent).toContain("安静得像深夜书房，一条报错都没有");
    });
  });

  it("allows admins to switch to site-wide scope via filter drawer and clean up via more menu", async () => {
    await act(async () => {
      root.render(<LogsSettingsPanel isAdmin={true} />);
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("Database busy");
    });

    // Open collapsible filter drawer to switch admin scope
    const filterToggle = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("筛选"),
    )!;
    await act(async () => filterToggle.click());

    const allScopeBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.trim() === "全站日志",
    )!;
    await act(async () => allScopeBtn.click());
    await vi.waitFor(() => {
      expect(logsApi.getErrors).toHaveBeenCalledWith(expect.objectContaining({ scope: "all" }));
    });

    // Open more actions menu -> Clean Up -> Confirm
    const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]')!;
    await act(async () => moreBtn.click());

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

  it("supports developer trace by Request ID and ±30s timeline window from expanded details", async () => {
    await act(async () => {
      root.render(<LogsSettingsPanel isAdmin={false} />);
    });

    await vi.waitFor(() => {
      expect(host.textContent).toContain("Database busy");
    });

    // Expand entry -> click "追踪此请求"
    const entryBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Database busy"),
    )!;
    await act(async () => entryBtn.click());

    const traceReqBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("追踪此请求"),
    )!;
    await act(async () => traceReqBtn.click());

    await vi.waitFor(() => {
      expect(logsApi.getErrors).toHaveBeenCalledWith(expect.objectContaining({ search: "req-abc-123" }));
    });

    // Expand again -> click "前后 30 秒"
    const entryBtnAgain = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Database busy"),
    )!;
    await act(async () => entryBtnAgain.click());

    const aroundBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("前后 30 秒"),
    )!;
    await act(async () => aroundBtn.click());

    await vi.waitFor(() => {
      expect(logsApi.getErrors).toHaveBeenCalledWith(
        expect.objectContaining({
          dateFrom: "2026-12-28T09:59:30.000Z",
          dateTo: "2026-12-28T10:00:30.000Z",
        }),
      );
    });
  });

  it("exports diagnostic bundle via saveGeneratedFile instead of Directory.Documents, and never reports success on Android failure or cancel", async () => {
    exportMocks.androidRuntime = true;
    exportMocks.canUseAndroidFiles = true;
    vi.spyOn(logsApi, "exportBundle").mockResolvedValue({
      exportedAt: "2026-12-29T00:00:00.000Z",
      scope: "mine",
      stats: {
        scope: "mine",
        canViewAll: false,
        operations: { total: 1, todayCount: 1, byCategory: [], byLevel: [] },
        errors: { total: 1, todayCount: 1, todaySevereCount: 1, byLevel: [], bySource: [] },
      },
      errors: [],
      operations: [],
    });
    const successToast = vi.spyOn(toast, "success");
    const errorToast = vi.spyOn(toast, "error");

    await act(async () => {
      root.render(<LogsSettingsPanel isAdmin={false} />);
    });
    await vi.waitFor(() => {
      expect(host.textContent).toContain("Database busy");
    });

    const clickExport = async () => {
      const btn = Array.from(host.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("导出诊断包"),
      )!;
      await act(async () => {
        btn.click();
      });
    };

    // 1. 安卓正常导出：走统一的 saveGeneratedFile（MediaStore/SAF），不直写受限的 Directory.Documents，也不重复弹成功提示
    await clickExport();
    await vi.waitFor(() => {
      expect(exportMocks.saveGeneratedFile).toHaveBeenCalledTimes(1);
    });
    expect(exportMocks.fsWriteFile).not.toHaveBeenCalled();
    const [blob, filename] = exportMocks.saveGeneratedFile.mock.calls[0] as [Blob, string];
    expect(blob).toBeInstanceOf(Blob);
    expect(filename).toMatch(/^nowen-logs-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/);
    expect(successToast).not.toHaveBeenCalled();
    expect(errorToast).not.toHaveBeenCalled();

    // 2. 用户取消保存面板：不提示导出成功，也不报失败
    exportMocks.saveGeneratedFile.mockResolvedValueOnce("canceled");
    await clickExport();
    await vi.waitFor(() => {
      expect(exportMocks.saveGeneratedFile).toHaveBeenCalledTimes(2);
    });
    expect(successToast).not.toHaveBeenCalled();
    expect(errorToast).not.toHaveBeenCalled();

    // 3. 安卓保存失败：只提示失败原因，绝不误报“脱敏诊断日志包已导出”
    exportMocks.saveGeneratedFile.mockRejectedValueOnce(
      new AndroidSaveError("文件处理失败，请重试", "FAILED"),
    );
    await clickExport();
    await vi.waitFor(() => {
      expect(errorToast).toHaveBeenCalledTimes(1);
    });
    expect(errorToast.mock.calls[0][0]).toContain("文件处理失败，请重试");
    expect(successToast).not.toHaveBeenCalled();

    // 4. Web/桌面导出：保留成功提示
    exportMocks.androidRuntime = false;
    exportMocks.canUseAndroidFiles = false;
    exportMocks.saveGeneratedFile.mockResolvedValueOnce(true);
    await clickExport();
    await vi.waitFor(() => {
      expect(successToast).toHaveBeenCalledWith("脱敏诊断日志包已导出");
    });
  });
});
