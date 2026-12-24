import { useTranslation } from "react-i18next";
/**
 * Renders what API V4 plugins register (see lib/unrestrictedPluginHost). Every plugin view sits in its own error
 * boundary: a plugin that throws shows a small notice in its slot, and the rest of Nowen keeps working.
 */
import React, { Component, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Puzzle, X } from "lucide-react";
import type { ContextMenuItem } from "@/components/ContextMenu";
import { useApp } from "@/store/AppContext";
import { pushAppPathState } from "@/lib/appPathNavigation";
import { PLUGIN_CONTRIBUTIONS_CHANGED_EVENT } from "@/lib/pluginApi";
import {
  installNowenGlobalHost, matchesShortcut, pluginMenuEntries, PLUGIN_MENU_ACTION_PREFIX, readHostContextFromPage, runPluginCallback,
  syncUnrestrictedPlugins, updateHostContext, usePluginSlots,
  type PluginContextMenuTarget, type PluginIconValue, type PluginViewRenderer,
} from "@/lib/unrestrictedPluginHost";
import { cn } from "@/lib/utils";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

function PluginErrorNotice({ pluginId, error, retry }: { pluginId: string; error: Error; retry: () => void }) {
  const { t } = useTranslation();
  return <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs text-tx-secondary"><p>{t("remainingAiUi.pluginError", { id: pluginId, message: error.message })}</p><button type="button" className="mt-2 rounded border border-app-border px-2 py-1 hover:bg-app-hover" onClick={retry}>{t("remainingAiUi.retry")}</button></div>;
}

class PluginErrorBoundary extends Component<{ pluginId: string; resetKey?: unknown; children: ReactNode }, { error: Error | null; resetKey?: unknown }> {
  state: { error: Error | null; resetKey?: unknown } = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: { resetKey?: unknown }, state: { resetKey?: unknown }) {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: Error) {
    console.error(`[plugin:${this.props.pluginId}] 界面出错:`, error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <PluginErrorNotice pluginId={this.props.pluginId} error={this.state.error} retry={() => this.setState({ error: null })} />;
  }
}

function DomView<P>({ mount, props }: { mount: (container: HTMLElement, props: P) => void | (() => void); props: P }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = element.current!;
    // Thrown here, an error reaches the boundary around this view.
    const cleanup = mount(container, props);
    return () => {
      try { if (typeof cleanup === "function") cleanup(); } catch (error) { console.error("[plugins] 卸载界面出错:", error); }
      container.replaceChildren();
    };
  }, [mount, props]);
  return <div ref={element} className="contents" />;
}

/** One plugin view. `props` should be stable (memoized): a DOM view is mounted again whenever it changes. */
export function PluginView<P extends Record<string, unknown>>({ pluginId, renderer, props, resetKey }: { pluginId: string; renderer: PluginViewRenderer<P>; props: P; resetKey?: unknown }) {
  const { t } = useTranslation();
  return <PluginErrorBoundary pluginId={pluginId} resetKey={resetKey}>
    {renderer?.type === "dom" ? <DomView mount={renderer.mount} props={props} />
      : renderer?.type === "react" ? <renderer.Component {...props} />
        : <p role="alert" className="text-xs text-tx-tertiary">{t("remainingAiUi.invalidPluginUI", { id: pluginId })}</p>}
  </PluginErrorBoundary>;
}

/** An emoji or short text, an SVG string, or a React node. */
export function PluginIcon({ icon, size = 16 }: { icon?: PluginIconValue; size?: number }) {
  if (icon === undefined || icon === null || icon === "") return <Puzzle size={size} />;
  if (typeof icon !== "string") return <>{icon}</>;
  if (icon.trimStart().startsWith("<svg")) return <span aria-hidden className="inline-flex items-center justify-center [&>svg]:h-full [&>svg]:w-full" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: icon }} />;
  return <span aria-hidden className="inline-flex items-center justify-center leading-none" style={{ fontSize: size * 0.9, width: size, height: size }}>{icon}</span>;
}

// ---------- navigation and pages ----------

export function pluginPagePath(pluginId: string, route: string): string {
  return `/ext/${pluginId}${route ? `/${route}` : ""}`;
}

export function PluginNavRailItems({ showLabel, onNavigate }: { showLabel: boolean; onNavigate?: () => void }) {
  const { navItems } = usePluginSlots();
  return <>{navItems.map((item) => (
    <button key={item.key} data-mobile-drawer-rail-item="" type="button" title={item.label} aria-label={item.label}
      onClick={() => { pushAppPathState(pluginPagePath(item.pluginId, item.route)); onNavigate?.(); }}
      className="flex w-10 min-h-10 flex-col items-center justify-center rounded-lg text-tx-secondary hover:bg-app-hover">
      <PluginIcon icon={item.icon} size={17} />{showLabel && <span className="max-w-full truncate text-[10px]">{item.label}</span>}
    </button>
  ))}</>;
}

/** /ext/:pluginId/* — the page of the nav item whose route is the longest prefix of the path. */
export function PluginExtPage({ pluginId, path }: { pluginId: string; path: string }) {
  const { t } = useTranslation();
  const { navItems, ready } = usePluginSlots();
  const item = navItems
    .filter((entry) => entry.pluginId === pluginId && (path === entry.route || path.startsWith(`${entry.route}/`) || (!path && entry === navItems.find((other) => other.pluginId === pluginId))))
    .sort((a, b) => b.route.length - a.route.length)[0];
  const props = useMemo(() => ({ path }), [path]);
  if (!item) return <div className="p-6 text-sm text-tx-secondary" role={ready ? "alert" : "status"}>
    {ready ? t("remainingAiUi.missingPlugin") : t("remainingAiUi.loadingPlugin")}
    {ready && <button type="button" className="ml-3 rounded border border-app-border px-2 py-1 hover:bg-app-hover" onClick={() => pushAppPathState("/apps")}>{t("remainingAiUi.backExtensions")}</button>}
  </div>;
  return <div className="flex min-h-0 flex-1 flex-col">
    <header className="flex items-center gap-2 border-b border-app-border p-3">
      <PluginIcon icon={item.icon} /><h1 className="font-medium">{item.label}</h1>
    </header>
    <div className="min-h-0 flex-1 overflow-auto">
      <PluginView pluginId={item.pluginId} renderer={item.render} props={props} resetKey={item.key} />
    </div>
  </div>;
}

// ---------- context menus ----------

/** Plugin entries for a context menu, preceded by a separator when there are any. */
export function pluginContextMenuItems(target: PluginContextMenuTarget, ctx: Record<string, unknown>, items: ReturnType<typeof usePluginSlots>["contextMenuItems"]): ContextMenuItem[] {
  const entries = pluginMenuEntries(items, target, ctx);
  if (!entries.length) return [];
  return [
    { id: "nowen-plugin-menu-separator", label: "", separator: true },
    ...entries.map((entry) => ({ id: `${PLUGIN_MENU_ACTION_PREFIX}${entry.key}`, label: entry.label, icon: <PluginIcon icon={entry.icon} size={14} /> })),
  ];
}

// ---------- dashboard ----------

const WIDGET_SIZE_CLASS = { small: "", medium: "md:col-span-2", large: "md:col-span-2 lg:col-span-3" } as const;
const NO_PROPS = {};

export function PluginDashboardWidgets() {
  const { dashboardWidgets } = usePluginSlots();
  if (!dashboardWidgets.length) return null;
  return <div className="grid grid-cols-1 items-start gap-3.5 md:grid-cols-2 lg:grid-cols-3 grid-flow-dense" data-plugin-dashboard-widgets="">
    {dashboardWidgets.map((widget) => (
      <article key={widget.key} data-plugin-widget-id={widget.key} className={cn("min-w-0 overflow-hidden rounded-2xl border border-app-border/80 bg-app-surface p-3.5 shadow-sm", WIDGET_SIZE_CLASS[widget.defaultSize])}>
        <header className="mb-2.5 flex items-center gap-2"><Puzzle size={15} className="text-tx-tertiary" /><h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{widget.title}</h2></header>
        <PluginView pluginId={widget.pluginId} renderer={widget.render} props={NO_PROPS} resetKey={widget.key} />
      </article>
    ))}
  </div>;
}

// ---------- runtime: loading, context, shortcuts, status bar, modals ----------

function PluginModalView({ modal }: { modal: ReturnType<typeof usePluginSlots>["modals"][number] }) {
  const { t } = useTranslation();
  const props = useMemo(() => ({ close: modal.close }), [modal.close]);
  return <div className="fixed inset-0 z-[210] flex items-center justify-center bg-black/40 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) modal.close(); }}>
    <MobileBackClose onBack={modal.close} />
    <div role="dialog" aria-modal="true" aria-label={modal.title} className="flex max-h-[90vh] max-w-full flex-col overflow-hidden rounded-2xl border border-app-border bg-app-elevated shadow-xl" style={{ width: modal.width ?? 520 }}>
      <header className="flex items-center gap-2 border-b border-app-border px-4 py-3">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{modal.title}</h2>
        <button type="button" aria-label={t("remainingAiUi.close")} className="rounded p-1 hover:bg-app-hover" onClick={modal.close}><X size={15} /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-4"><PluginView pluginId={modal.pluginId} renderer={modal.render} props={props} resetKey={modal.key} /></div>
    </div>
  </div>;
}

/**
 * Mounted once in the app: loads V4 plugin frontends, keeps their context current, runs their shortcuts and shows their
 * status bar items and dialogs.
 */
export function UnrestrictedPluginRuntime() {
  const { state } = useApp("activeNote");
  const { commands, statusBarItems, modals } = usePluginSlots();
  const commandsRef = useRef(commands);
  commandsRef.current = commands;

  useEffect(() => {
    installNowenGlobalHost();
    updateHostContext(readHostContextFromPage());
    void syncUnrestrictedPlugins();
    const resync = () => { updateHostContext(readHostContextFromPage()); void syncUnrestrictedPlugins(); };
    const refreshContext = () => updateHostContext(readHostContextFromPage());
    const observer = new MutationObserver(refreshContext);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, resync);
    window.addEventListener("nowen:token-changed", resync);
    window.addEventListener("nowen:workspace-changed", refreshContext);
    return () => {
      observer.disconnect();
      window.removeEventListener(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, resync);
      window.removeEventListener("nowen:token-changed", resync);
      window.removeEventListener("nowen:workspace-changed", refreshContext);
    };
  }, []);

  useEffect(() => { updateHostContext({ activeNoteId: state.activeNote?.id ?? null }); }, [state.activeNote?.id]);

  useEffect(() => {
    const mac = /mac/i.test(navigator.platform || navigator.userAgent);
    const onKeyDown = (event: KeyboardEvent) => {
      // Nowen's own shortcuts come first: they mark the event as handled.
      if (event.defaultPrevented || event.repeat) return;
      const command = commandsRef.current.find((item) => item.shortcut && matchesShortcut(item.shortcut, event, mac));
      if (!command) return;
      event.preventDefault();
      runPluginCallback(command.pluginId, "快捷键命令", command.run);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!modals.length) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") modals[modals.length - 1].close(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modals]);

  const side = (align: "left" | "right") => {
    const items = statusBarItems.filter((item) => item.align === align);
    if (!items.length) return null;
    return <div data-plugin-status-bar={align} className={cn("pointer-events-auto fixed bottom-1 z-40 flex max-w-[45vw] items-center gap-1.5 overflow-hidden rounded-full border border-app-border/70 bg-app-elevated/90 px-2 py-0.5 text-[11px] text-tx-secondary shadow-sm backdrop-blur", align === "left" ? "left-2" : "right-2")}>
      {items.map((item) => <PluginView key={item.key} pluginId={item.pluginId} renderer={item.render} props={NO_PROPS} resetKey={item.key} />)}
    </div>;
  };

  return <>
    {side("left")}
    {side("right")}
    {modals.map((modal) => <PluginModalView key={modal.key} modal={modal} />)}
  </>;
}
