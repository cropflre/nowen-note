import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, getCurrentWorkspace, setCurrentWorkspace } from "@/lib/api";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import { MOBILE_LITE_OPEN_DIRECTORY_EVENT } from "@/lib/mobileLiteMode";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { MOBILE_SYNC_STATUS_CHANGED_EVENT } from "@/lib/mobileSyncStatus";
import { realtime } from "@/lib/realtime";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types";

function switchWorkspace(id: string) {
  if (id === getCurrentWorkspace()) return;
  setCurrentWorkspace(id);
  window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: id } }));
}

export default function MobileLiteWorkspaceSwitcher({ viewTitle }: { viewTitle: string }) {
  const { t } = useTranslation();
  const local = isMobileLocalMode();
  const [current, setCurrent] = useState(getCurrentWorkspace);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const requestId = useRef(0);

  const fallback = useCallback(() => {
    switchWorkspace("personal");
    toast.info(t("mobileLite.header.workspaceUnavailable"));
  }, [t]);

  const reload = useCallback(async () => {
    const request = ++requestId.current;
    const id = getCurrentWorkspace();
    try {
      const list = await api.getWorkspaces();
      if (request !== requestId.current) return;
      setWorkspaces(list);
      setFailed(false);
      if (!list.length) setOpen(false);
      if (id !== "personal" && id === getCurrentWorkspace() && !list.some(item => item.id === id)) {
        fallback();
      }
    } catch {
      // 请求失败不能视为权限被撤销，保留当前空间和已加载的候选项。
      if (request === requestId.current) setFailed(true);
    }
  }, [fallback]);

  useEffect(() => {
    if (local) return;
    const refresh = () => void reload();
    const syncCurrent = () => {
      setCurrent(getCurrentWorkspace());
      setOpen(false);
    };
    const offUpdated = realtime.on("workspace:updated", refresh);
    const offMembership = realtime.on("workspace:membership-changed", (event: { workspaceId?: string; action?: string }) => {
      if (event.workspaceId === getCurrentWorkspace() && (event.action === "removed" || event.action === "deleted")) {
        fallback();
      }
      refresh();
    });
    window.addEventListener("nowen:workspace-changed", syncCurrent);
    window.addEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, refresh);
    window.addEventListener("online", refresh);
    refresh();
    return () => {
      requestId.current++;
      offUpdated();
      offMembership();
      window.removeEventListener("nowen:workspace-changed", syncCurrent);
      window.removeEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, refresh);
      window.removeEventListener("online", refresh);
    };
  }, [local, fallback, reload]);

  useEffect(() => {
    if (!open) return;
    const sheet = dialog.current;
    sheet?.showModal();
    const unregister = registerMobileBackHandler("sheet", () => {
      setOpen(false);
      return true;
    });
    return () => {
      unregister();
      sheet?.close();
    };
  }, [open]);

  const directory = local || (current === "personal" && !workspaces.length && !failed);
  const title = t("mobileLite.header.switchWorkspace");
  const options = [{ id: "personal", name: t("mobileLite.header.personalSpace"), icon: "🏠" }, ...workspaces];
  const selected = options.find(item => item.id === current);
  const label = selected?.name || (failed ? title : t("common.loading"));

  return (
    <>
      <button
        type="button"
        data-mobile-lite-directory-trigger={directory ? "" : undefined}
        data-mobile-lite-workspace-trigger={directory ? undefined : ""}
        aria-label={directory ? t("mobileLite.header.switchDirectory") : [title, label, viewTitle].join(" · ")}
        aria-haspopup={directory ? undefined : "dialog"}
        aria-expanded={directory ? undefined : open}
        onClick={() => {
          if (directory) window.dispatchEvent(new Event(MOBILE_LITE_OPEN_DIRECTORY_EVENT));
          else setOpen(true);
        }}
        className="flex min-h-[44px] min-w-0 flex-1 flex-col items-start justify-center rounded-xl px-2 -ml-1 text-left active:bg-app-hover"
      >
        <span className="flex max-w-full items-center gap-1.5">
          <span className="truncate text-base font-semibold text-tx-primary">{directory ? viewTitle : label}</span>
          <ChevronDown size={16} className="shrink-0 text-tx-tertiary" />
        </span>
        {!directory && <span className="max-w-full truncate text-xs text-tx-secondary">{viewTitle}</span>}
      </button>
      {open && (
        <dialog
          ref={dialog}
          aria-label={title}
          data-swipe-blocker="mobile-lite-workspaces"
          onCancel={() => setOpen(false)}
          onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}
          className="fixed inset-x-0 bottom-0 top-auto m-0 w-full max-w-none rounded-t-2xl border-t border-app-border bg-app-surface p-0 text-tx-primary shadow-xl backdrop:bg-zinc-900/55"
        >
          <div className="flex max-h-[78dvh] flex-col" style={{ paddingBottom: "var(--safe-area-bottom)" }}>
            <div className="flex shrink-0 items-center justify-between border-b border-app-border px-4 py-1">
              <h2 className="font-semibold">{title}</h2>
              <button type="button" className="flex size-11 items-center justify-center rounded-xl text-tx-secondary active:bg-app-hover"
                aria-label={t("common.close")} onClick={() => setOpen(false)}><X size={20} /></button>
            </div>
            <div className="overflow-y-auto overscroll-contain p-2">
              {options.map(item => (
                <button key={item.id} type="button" aria-pressed={current === item.id}
                  onClick={() => { setOpen(false); switchWorkspace(item.id); }}
                  className={cn("flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-left active:bg-app-hover",
                    current === item.id && "bg-accent-primary/10 font-medium text-accent-primary")}>
                  <span aria-hidden="true">{item.icon || "🏢"}</span>
                  <span className="min-w-0 flex-1 break-words">{item.name}</span>
                  {current === item.id && <Check size={18} className="shrink-0" />}
                </button>
              ))}
              {failed && <button type="button" className="min-h-11 w-full text-sm text-accent-primary" onClick={reload}>
                {t("mobileLite.header.retryWorkspaces")}
              </button>}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
