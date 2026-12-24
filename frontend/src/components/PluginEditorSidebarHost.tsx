import { useTranslation } from "react-i18next";
/**
 * Editor panels of API V4 plugins (ui.registerEditorSidebar). Like NovelStudioHost, the open panel lives above the editor
 * and only places its DOM into a slot inside it: the editor is rebuilt on every note switch, the panel is not, so its
 * state survives.
 */
import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePluginSlots, type EditorPanelContext } from "@/lib/unrestrictedPluginHost";
import { cn } from "@/lib/utils";
import { PluginIcon, PluginView } from "./PluginSlotRenderer";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

type PanelNote = EditorPanelContext["note"];

interface HostValue {
  openKey: string | null;
  setOpenKey: (key: string | null) => void;
  container: HTMLElement;
  setAttached: (attached: boolean) => void;
  setPanelState: (state: { note: PanelNote; canWrite: boolean }) => void;
}

const HostContext = createContext<HostValue | null>(null);

export function PluginEditorSidebarHost({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const [container] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const { editorPanels } = usePluginSlots();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [attached, setAttached] = useState(false);
  const [panelState, setPanelState] = useState<{ note: PanelNote; canWrite: boolean } | null>(null);
  const panel = editorPanels.find((item) => item.key === openKey);
  const close = useCallback(() => setOpenKey(null), []);
  const props = useMemo<EditorPanelContext | null>(
    () => panelState && { note: panelState.note, canWrite: panelState.canWrite, close },
    [close, panelState],
  );
  const host = useMemo(() => ({ openKey: panel ? openKey : null, setOpenKey, container, setAttached, setPanelState }), [container, openKey, panel]);
  return <HostContext.Provider value={host}>
    {children}
    {panel && attached && props && createPortal(
      <aside
        data-plugin-editor-panel={panel.key}
        aria-label={panel.title}
        className={panel.position === "bottom"
          ? "fixed inset-x-0 bottom-0 z-40 flex h-[40vh] flex-col overflow-hidden border-t border-app-border bg-app-surface text-tx-primary shadow-xl md:left-auto md:w-[min(900px,70vw)] md:border-l"
          : "fixed inset-0 z-50 flex flex-col overflow-hidden bg-app-surface text-tx-primary md:relative md:inset-auto md:z-auto md:w-[380px] md:max-w-[50%] md:shrink-0 md:border-l md:border-app-border"}
      >
        <MobileBackClose onBack={close} />
        <header className="flex shrink-0 items-center gap-2 px-4 pb-1 pt-3">
          <PluginIcon icon={panel.icon} />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{panel.title}</h2>
          <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("remainingAiUi.close")} onClick={close}><X size={14} /></Button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          <PluginView pluginId={panel.pluginId} renderer={panel.render} props={props} resetKey={panel.key} />
        </div>
      </aside>,
      container,
    )}
  </HostContext.Provider>;
}

/** Toolbar buttons that open and close the panels plugins registered. */
export function PluginEditorPanelButtons() {
  const host = useContext(HostContext);
  const { editorPanels } = usePluginSlots();
  if (!host) return null;
  return <>{editorPanels.map((panel) => {
    const open = host.openKey === panel.key;
    return <Button key={panel.key} variant="ghost" size="icon" className={cn("h-7 w-7 shrink-0", open && "bg-accent-primary/10")}
      onMouseDown={(event) => event.preventDefault()} onClick={() => host.setOpenKey(open ? null : panel.key)}
      title={panel.title} aria-label={panel.title} aria-expanded={open} data-plugin-editor-panel-button={panel.key}>
      <PluginIcon icon={panel.icon} size={14} />
    </Button>;
  })}</>;
}

/** Where the open panel appears inside the editor. */
export function PluginEditorPanelSlot({ note, canWrite }: { note: PanelNote; canWrite: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const host = useContext(HostContext);
  const container = host?.container;
  const setAttached = host?.setAttached;
  const setPanelState = host?.setPanelState;
  useLayoutEffect(() => {
    if (!container || !setAttached) return;
    slot.current?.appendChild(container);
    setAttached(true);
    return () => {
      container.remove();
      setAttached(false);
    };
  }, [container, setAttached]);
  const { id, title, notebookId, contentFormat } = note;
  useLayoutEffect(() => {
    setPanelState?.({ note: { id, title, notebookId, contentFormat }, canWrite });
  }, [canWrite, contentFormat, id, notebookId, setPanelState, title]);
  return <div ref={slot} className="contents" />;
}
