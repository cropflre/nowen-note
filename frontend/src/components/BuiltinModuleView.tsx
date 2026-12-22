import React, { lazy, Suspense, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import LazyWorkspaceFallback from "@/components/LazyWorkspaceFallback";
import { BUILTIN_MODULES, type BuiltinModuleId } from "@/lib/builtinModules";
import { buildReactBoundaryErrorDetails, recordClientError } from "@/lib/clientErrorLog";

// Kept across mounts, so returning to a module does not show the placeholder again.
const loaded = new Map<BuiltinModuleId, LazyExoticComponent<ComponentType<any>>>();

function moduleComponent(id: BuiltinModuleId) {
  let component = loaded.get(id);
  if (!component) loaded.set(id, component = lazy(BUILTIN_MODULES[id].load!));
  return component;
}

class ModuleErrorBoundary extends React.Component<{ id: BuiltinModuleId; fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    recordClientError({
      level: "error",
      source: "react_boundary",
      module: `builtin-${this.props.id}`,
      message: `${error.name || "Error"}: ${error.message || "Module failed"}`,
      details: buildReactBoundaryErrorDetails(error, info.componentStack),
    });
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** Opens a built-in module: downloads it on first use, and keeps a failure inside its own page with a retry. */
export default function BuiltinModuleView<Props extends object = object>({ id, ...props }: { id: BuiltinModuleId } & Props) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const name = t(BUILTIN_MODULES[id].labelKey);
  const Module = moduleComponent(id);
  // React keeps a failed lazy component failed, so a retry has to start from a new one.
  const retry = () => { loaded.delete(id); setAttempt((value) => value + 1); };
  return (
    <ModuleErrorBoundary key={`${id}:${attempt}`} id={id} fallback={(
      <div role="alert" className="flex h-full min-h-[160px] w-full flex-1 flex-col items-center justify-center gap-3 bg-app-bg p-6 text-center">
        <p className="text-sm font-medium text-tx-primary">{t("builtinModules.failed", { name })}</p>
        <p className="max-w-sm text-xs text-tx-secondary">{t("builtinModules.failedHint")}</p>
        <button type="button" onClick={retry} className="rounded-lg border border-app-border bg-app-surface px-3 py-1.5 text-sm text-tx-primary hover:bg-app-hover">
          {t("builtinModules.retry")}
        </button>
      </div>
    )}>
      <Suspense fallback={<LazyWorkspaceFallback label={t("builtinModules.loading", { name })} />}>
        <Module {...props} />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
