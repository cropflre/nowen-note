import { beforeEach, describe, expect, it } from "vitest";
import { getEditorErrorPresentation } from "../EditorErrorBoundary";
import {
  _resetClientErrorLogsForTests,
  buildReactBoundaryErrorDetails,
  getClientErrorLogs,
  recordClientError,
} from "@/lib/clientErrorLog";

describe("getEditorErrorPresentation", () => {
  it("does not mislabel findLast runtime failures as note corruption", () => {
    const presentation = getEditorErrorPresentation(
      new TypeError("n.findLast is not a function"),
    );

    expect(presentation.description).toContain("Android WebView");
    expect(presentation.description).toContain("升级 APP");
    expect(presentation.hint).toContain("不代表笔记正文损坏");
  });

  it("keeps the structural-content guidance for genuine editor document failures", () => {
    const presentation = getEditorErrorPresentation(
      new Error("Called contentMatchAt on a node with invalid content"),
    );

    expect(presentation.description).toContain("内容结构异常");
    expect(presentation.description).not.toContain("Android WebView");
  });
});

describe("buildReactBoundaryErrorDetails", () => {
  beforeEach(() => {
    _resetClientErrorLogsForTests();
  });

  it("captures both JS stack and React componentStack while keeping serialized details valid JSON and redacted", () => {
    const err = new Error("Failed to execute 'removeChild' on 'Node'");
    err.stack = [
      "NotFoundError: Failed to execute 'removeChild' on 'Node' token=super_secret_token",
      "    at removeChildFromContainer (chunk.js:1:1)",
      "    at commitDeletionEffectsOnFiber (chunk.js:2:2)",
    ].join("\n");

    const details = buildReactBoundaryErrorDetails(
      err,
      "\n    at AIProfileSwitcherBridge\n\n    at SettingsModal\n    at AppLayout\n",
    );

    expect(details).toBeDefined();
    expect(details?.stack).toContain("removeChildFromContainer");
    expect(details?.componentStack).toBe(
      "    at AIProfileSwitcherBridge\n    at SettingsModal\n    at AppLayout",
    );

    recordClientError({
      level: "error",
      source: "react_boundary",
      module: "app-root",
      message: `${err.name}: ${err.message}`,
      details,
    });

    const [entry] = getClientErrorLogs();
    expect(entry).toBeDefined();
    expect(entry.details).not.toContain("super_secret_token");
    const parsed = JSON.parse(entry.details) as { stack?: string; componentStack?: string };
    expect(parsed.componentStack).toContain("AIProfileSwitcherBridge");
  });

  it("returns undefined when neither stack nor componentStack is available", () => {
    expect(buildReactBoundaryErrorDetails("plain error", "   \n  ")).toBeUndefined();
  });
});
