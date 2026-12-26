import React, { Suspense, type ComponentType, type ReactNode } from "react";
import { buildReactBoundaryErrorDetails, recordClientError } from "@/lib/clientErrorLog";

/**
 * 静默隔离后台/平台常驻按需组件的渲染与分块加载异常，记录诊断日志但不影响主工作区。
 * 刻意不依赖 BuiltinModuleView，避免把模块注册表和弹窗依赖带入 GlobalBridges 启动图。
 */
export class SilentErrorBoundary extends React.Component<{ module: string; fallback?: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    recordClientError({
      level: "error",
      source: "react_boundary",
      module: this.props.module,
      message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      details: buildReactBoundaryErrorDetails(error, info.componentStack),
    });
  }
  render() { return this.state.failed ? this.props.fallback ?? null : this.props.children; }
}

export function SilentLazyMount({ module, Component }: { module: string; Component: ComponentType }) {
  return (
    <SilentErrorBoundary module={module}>
      <Suspense fallback={null}>
        <Component />
      </Suspense>
    </SilentErrorBoundary>
  );
}
