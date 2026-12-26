import React from "react";
import i18n from "@/i18n";
import { buildReactBoundaryErrorDetails, recordClientError } from "@/lib/clientErrorLog";
import { reloadApp } from "@/lib/nativeRuntimeReload";

type BootWindow = Window & {
  __NOWEN_BOOT_READY__?: boolean;
  __NOWEN_REPORT_BOOT_ERROR__?: (source: string, error: unknown, fatal: boolean) => void;
};

function reportBootError(source: string, error: unknown, fatal: boolean): void {
  try {
    const reporter = (window as BootWindow).__NOWEN_REPORT_BOOT_ERROR__;
    if (typeof reporter === "function") reporter(source, error, fatal);
  } catch {
    /* diagnostics must never become another startup failure */
  }
}

function isBootSplashStillOwningErrors(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  return !(window as BootWindow).__NOWEN_BOOT_READY__ && Boolean(document.getElementById("app-boot-splash"));
}

/**
 * 最外层渲染错误兜底。
 * 启动卡片还在时把错误交给 HTML 启动卡片展示；进入主界面后若发生未捕获异常（含按需脚本加载失败），
 * 必须给出可见提示与刷新入口，不能返回 null 留下整页白屏。
 */
export class ApplicationBootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info?: React.ErrorInfo) {
    reportBootError("react-render", error, true);
    recordClientError({
      level: "error",
      source: "react_boundary",
      module: "app-root",
      message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      details: buildReactBoundaryErrorDetails(error, info?.componentStack),
    });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (isBootSplashStillOwningErrors()) return null;

    const title = i18n.isInitialized
      ? i18n.t("builtinModules.failed", { name: "Nowen Note" })
      : "Nowen Note 没能正常显示";
    const hint = i18n.isInitialized
      ? i18n.t("builtinModules.failedHint")
      : "没有同步的修改仍在本地，请刷新页面或重新打开应用。";
    const reloadLabel = i18n.isInitialized
      ? i18n.t("builtinModules.reload")
      : "刷新页面";

    return (
      <div
        role="alert"
        className="flex h-full min-h-[240px] w-full flex-col items-center justify-center gap-3 bg-app-bg p-6 text-center text-tx-primary"
      >
        <p className="text-base font-medium">{title}</p>
        <p className="max-w-md text-xs text-tx-secondary">{hint}</p>
        <button
          type="button"
          onClick={() => { void reloadApp(); }}
          className="rounded-lg border border-app-border bg-app-surface px-4 py-2 text-sm text-tx-primary hover:bg-app-hover"
        >
          {reloadLabel}
        </button>
      </div>
    );
  }
}

export default ApplicationBootErrorBoundary;
