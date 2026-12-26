import React, { lazy, Suspense, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import LazyWorkspaceFallback from "@/components/LazyWorkspaceFallback";
import { BUILTIN_MODULES, type BuiltinModuleId } from "@/lib/builtinModules";
import { buildReactBoundaryErrorDetails, recordClientError } from "@/lib/clientErrorLog";
import { reloadApp } from "@/lib/nativeRuntimeReload";
import { useOverlayEscape } from "@/hooks/useOverlayEscape";

// Kept across mounts, so returning to a module does not show the placeholder again.
type Load = () => Promise<{ default: ComponentType<never> }>;
const loaded = new Map<Load, LazyExoticComponent<ComponentType<object>>>();

function lazyComponent(load: Load) {
  let component = loaded.get(load);
  if (!component) loaded.set(load, component = lazy(load as () => Promise<{ default: ComponentType<object> }>));
  return component;
}

class ModuleErrorBoundary extends React.Component<{ id: string; fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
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

/** Holds the placeholder and the failure notice of a module that is a dialog, until the dialog brings its own frame. */
function DialogFrame({ label, onClose, children }: { label: string; onClose?: () => void; children: ReactNode }) {
  const panelRef = useOverlayEscape<HTMLDivElement>(!!onClose, () => onClose?.());
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" data-swipe-blocker="builtin-module">
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} className="w-full max-w-md overflow-hidden rounded-2xl border border-app-border bg-app-bg shadow-2xl">{children}</div>
    </div>
  );
}

interface LoadOptions {
  /** "background" loads a dialog nobody has opened yet, so it stays silent. */
  dialog?: boolean | "background";
  /** 可选自定义加载文案，未传时使用 builtinModules.loading。 */
  loadingLabel?: string;
  /** 仅用于失败卡片的“关闭”出口，不会透传给目标模块。 */
  onDismiss?: () => void;
}

/** Downloads a page or dialog on first use, and keeps a failure inside its own place with a retry. */
export function LoadOnDemand<Props extends object = object>({ id, name, load, dialog = false, loadingLabel, onDismiss, ...props }: {
  id: string;
  name: string;
  load: Load;
} & LoadOptions & Props) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const Module = lazyComponent(load);
  // React keeps a failed lazy component failed, so a retry has to start from a new one.
  const retry = () => { loaded.delete(load); setAttempt((value) => value + 1); };
  const closeHandler = onDismiss ?? (props as { onClose?: () => void }).onClose;
  const framed = (content: ReactNode) => dialog === "background" ? null : dialog ? <DialogFrame label={name} onClose={closeHandler}>{content}</DialogFrame> : content;
  return (
    <ModuleErrorBoundary key={`${id}:${attempt}`} id={id} fallback={framed(
      <div role="alert" className="flex h-full min-h-[160px] w-full flex-1 flex-col items-center justify-center gap-3 bg-app-bg p-6 text-center">
        <p className="text-sm font-medium text-tx-primary">{t("builtinModules.failed", { name })}</p>
        <p className="max-w-sm text-xs text-tx-secondary">{t("builtinModules.failedHint")}</p>
        <div className="flex gap-2">
          <button type="button" onClick={retry} className="rounded-lg border border-app-border bg-app-surface px-3 py-1.5 text-sm text-tx-primary hover:bg-app-hover">
            {t("builtinModules.retry")}
          </button>
          {/* Some browsers remember a failed module download until the page is reloaded. */}
          {attempt > 0 && <button type="button" onClick={() => { void reloadApp(); }} className="rounded-lg border border-app-border bg-app-surface px-3 py-1.5 text-sm text-tx-primary hover:bg-app-hover">
            {t("builtinModules.reload")}
          </button>}
          {closeHandler && <button type="button" onClick={closeHandler} className="rounded-lg px-3 py-1.5 text-sm text-tx-secondary hover:bg-app-hover">{t("common.close")}</button>}
        </div>
      </div>,
    )}>
      <Suspense fallback={framed(<LazyWorkspaceFallback label={loadingLabel ?? t("builtinModules.loading", { name })} />)}>
        <Module {...props} />
      </Suspense>
    </ModuleErrorBoundary>
  );
}

/** Opens a built-in module from the registry. */
export default function BuiltinModuleView<Props extends object = object>({ id, ...props }: { id: BuiltinModuleId } & LoadOptions & Props) {
  const { t } = useTranslation();
  const { labelKey, load } = BUILTIN_MODULES[id];
  return <LoadOnDemand key={id} id={id} name={t(labelKey)} load={load!} {...props} />;
}
