import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import zhCNMessages from "@/i18n/locales/zh-CN.json";
import {
  buildMarkdownDiagnosticSummary,
  clientErrorToUnified,
  deduplicateClientAgainstServer,
  describeAnomaly,
  describeOperation,
  formatRelativeLogTime,
  groupAnomalies,
  resolveLogsHealth,
  serverErrorToUnified,
} from "../logsPresentation";

const t = ((key: string, opts?: Record<string, unknown>) => {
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
}) as unknown as TFunction;

describe("logsPresentation helpers", () => {
  it("groups identical anomalies with accurate count and timestamps", () => {
    const a = serverErrorToUnified({
      id: "1",
      userId: "u1",
      level: "warn",
      source: "http",
      module: "http",
      requestId: "r1",
      method: "PUT",
      route: "/api/notes/:id",
      httpStatus: 409,
      errorCode: "VERSION_CONFLICT",
      message: "Version conflict",
      details: "",
      createdAt: "2026-12-28T08:00:00.000Z",
    });
    const b = {
      ...a,
      id: "srv-2",
      requestId: "r2",
      createdAt: "2026-12-28T08:05:00.000Z",
      lastSeenAt: "2026-12-28T08:05:00.000Z",
    };
    const c = { ...a, id: "srv-3", route: "/api/other", createdAt: "2026-12-28T08:02:00.000Z" };

    const grouped = groupAnomalies([a, b, c]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].count).toBe(2);
    expect(grouped[0].latestAt).toBe("2026-12-28T08:05:00.000Z");
    expect(grouped[0].earliestAt).toBe("2026-12-28T08:00:00.000Z");
    expect(grouped[1].count).toBe(1);
  });

  it("deduplicates client api errors against server records by requestId", () => {
    const deduped = deduplicateClientAgainstServer(
      [
        {
          id: "s1",
          userId: "u1",
          level: "error",
          source: "http",
          module: "http",
          requestId: "req-shared",
          method: "POST",
          route: "/api/notes",
          httpStatus: 500,
          errorCode: "",
          message: "Boom",
          details: "",
          createdAt: "2026-12-28T08:00:00.000Z",
        },
      ],
      [
        {
          id: "c1",
          level: "error",
          source: "api_error",
          module: "api",
          message: "Boom",
          details: "",
          requestId: "req-shared",
          httpStatus: 500,
          route: "/api/notes",
          errorCode: "",
          createdAt: "2026-12-28T08:00:00.000Z",
        },
        {
          id: "c2",
          level: "error",
          source: "window_error",
          module: "window",
          message: "Window error",
          details: "",
          requestId: "",
          httpStatus: 0,
          route: "",
          errorCode: "",
          createdAt: "2026-12-28T08:01:00.000Z",
        },
      ],
    );
    expect(deduped.map((e) => e.id)).toEqual(["c2"]);
  });

  it("translates known error codes and audit actions into plain human copy", () => {
    const conflict = describeAnomaly(
      serverErrorToUnified({
        id: "1",
        userId: "u1",
        level: "warn",
        source: "http",
        module: "http",
        requestId: "",
        method: "PUT",
        route: "/api/notes/:id",
        httpStatus: 409,
        errorCode: "VERSION_CONFLICT",
        message: "Version conflict",
        details: "",
        createdAt: "2026-12-28T08:00:00.000Z",
      }),
      t,
    );
    expect(conflict.headline).toBe("多端保存发生冲突，已保护最新内容");
    expect(conflict.secondary).toBeUndefined();

    const uiCrash = describeAnomaly(
      clientErrorToUnified({
        id: "c1",
        level: "error",
        source: "react_boundary",
        module: "editor",
        message: "Cannot read properties of undefined",
        details: "",
        requestId: "",
        httpStatus: 0,
        route: "",
        errorCode: "",
        createdAt: "2026-12-28T08:00:00.000Z",
      }),
      t,
    );
    expect(uiCrash.headline).toBe("界面某个小模块渲染出了点意外");
    expect(uiCrash.secondary).toBe("Cannot read properties of undefined");

    const op = describeOperation(
      {
        id: "op1",
        userId: "u1",
        category: "system",
        action: "logs_cleanup",
        level: "info",
        targetType: "",
        targetId: "",
        details: "",
        ip: "",
        userAgent: "",
        createdAt: "2026-12-28 08:00:00",
      },
      t,
    );
    expect(op.headline).toBe("清理了历史运行日志");
    expect(op.rawAction).toBe("logs_cleanup");
  });

  it("formats relative log times and resolves calm/gentle/alert/offline health states", () => {
    const now = new Date("2026-12-28T10:00:00.000Z");
    expect(formatRelativeLogTime("2026-12-28T09:59:45.000Z", t, now)).toBe("刚刚");
    expect(formatRelativeLogTime("2026-12-28T09:48:00.000Z", t, now)).toBe("12 分钟前");
    expect(formatRelativeLogTime("2026-12-28T07:00:00.000Z", t, now)).toBe("3 小时前");

    const baseStats = {
      scope: "mine" as const,
      canViewAll: false,
      operations: { total: 0, todayCount: 0, byCategory: [], byLevel: [] },
      errors: { total: 0, todayCount: 0, todaySevereCount: 0, byLevel: [], bySource: [] },
    };

    expect(resolveLogsHealth({ localOnly: false, stats: baseStats, clientLogs: [] }).tone).toBe("calm");
    expect(
      resolveLogsHealth({
        localOnly: false,
        stats: { ...baseStats, errors: { ...baseStats.errors, todayCount: 2, todaySevereCount: 0 } },
        clientLogs: [],
      }).tone,
    ).toBe("gentle");
    expect(
      resolveLogsHealth({
        localOnly: false,
        stats: { ...baseStats, errors: { ...baseStats.errors, todayCount: 2, todaySevereCount: 1 } },
        clientLogs: [],
      }).tone,
    ).toBe("alert");
    expect(resolveLogsHealth({ localOnly: true, stats: null, clientLogs: [] }).tone).toBe("offline");
  });

  it("accumulates server occurrenceCount and builds structured Markdown summary with breadcrumbs", () => {
    const serverMerged = serverErrorToUnified({
      id: "s-burst",
      userId: "u1",
      level: "error",
      source: "http",
      module: "http",
      requestId: "req-burst-9",
      method: "POST",
      route: "/api/notes",
      httpStatus: 500,
      errorCode: "DB_BUSY",
      message: "Database busy",
      details: "",
      fingerprint: "a1b2c3d4e5f60708",
      occurrenceCount: 7,
      lastSeenAt: "2026-12-28T09:10:00.000Z",
      createdAt: "2026-12-28T09:06:00.000Z",
    });

    const grouped = groupAnomalies([serverMerged]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].count).toBe(7);
    expect(grouped[0].latestAt).toBe("2026-12-28T09:10:00.000Z");

    const markdown = buildMarkdownDiagnosticSummary({
      clientMeta: { runtime: "desktop", version: "1.7.0", commit: "abc1234", online: true },
      viewLabel: "anomalies",
      scope: "mine",
      anomalies: grouped,
      breadcrumbs: [
        { at: "2026-12-28T09:09:50.000Z", type: "nav", message: "route /settings" },
        { at: "2026-12-28T09:09:59.000Z", type: "api", message: "HTTP 500 /api/notes" },
      ],
    });
    expect(markdown).toContain("### Nowen Note Diagnostic Summary");
    expect(markdown).toContain("`desktop` · `v1.7.0 (abc1234)`");
    expect(markdown).toContain("req=req-burst-9");
    expect(markdown).toContain("fp=a1b2c3d4e5f60708");
    expect(markdown).toContain("(x7)");
    expect(markdown).toContain("#### Recent Breadcrumbs");
  });
});
