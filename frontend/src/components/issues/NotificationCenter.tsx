import { useEffect, useRef, useState } from "react";
import { pushAppPathState } from "@/lib/appPathNavigation";
import { createPortal } from "react-dom";
import { BellRing, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, getCurrentWorkspace, setCurrentWorkspace, SERVER_URL_CHANGED_EVENT } from "@/lib/api";
import { formatAppDateTime } from "@/lib/dateTime";
import { openCommentCenter } from "@/lib/noteCommentNavigation";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { useVisibleViewport } from "@/hooks/useVisibleViewport";
import { realtime } from "@/lib/realtime";
import { NOTIFICATIONS_CHANGED_EVENT, OPEN_NOTIFICATIONS_EVENT } from "@/lib/workspaceIssueNavigation";
import type { NotificationListResponse, WorkspaceNotification } from "@/types/workspaceIssues";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

import { readableError } from "@/lib/toast";
const buttonClass = "rounded-xl border border-app-border/85 bg-app-surface/80 px-3 py-1.5 text-xs font-medium text-tx-primary shadow-xs transition-all hover:border-indigo-400/40 hover:bg-app-hover active:scale-[0.98] disabled:opacity-50 aria-pressed:border-indigo-500/45 aria-pressed:bg-indigo-500/12 aria-pressed:text-indigo-600 dark:aria-pressed:text-indigo-300";

export interface NotificationCenterProps {
  onUnreadChange: (count: number) => void;
  onOpenIssue: (issueId: string, workspaceId: string) => void;
  onOpenComment?: (noteId: string, commentId: string) => Promise<void>;
  defaultOpen?: boolean;
}

export default function NotificationCenter({ onUnreadChange, onOpenIssue, onOpenComment, defaultOpen = false }: NotificationCenterProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [directOnly, setDirectOnly] = useState(false);
  const [workspace, setWorkspace] = useState("");
  const [preferenceWorkspace, setPreferenceWorkspace] = useState("");
  const filters = workspace || directOnly ? { workspace: workspace || undefined, direct: directOnly || undefined } : undefined;
  const [data, setData] = useState<NotificationListResponse>({ items: [], total: 0, unreadCount: 0 });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const epoch = useRef(0);
  const paging = useRef(false);
  const dataRef = useRef(data);
  dataRef.current = data;
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const viewport = useVisibleViewport(open);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_NOTIFICATIONS_EVENT, show);
    return () => window.removeEventListener(OPEN_NOTIFICATIONS_EVENT, show);
  }, []);

  useEffect(() => {
    const current = ++epoch.current;
    let inFlight = false;
    const load = async (refreshList: boolean | Event = true) => {
      if (isMobileLocalMode() || inFlight || paging.current) return;
      inFlight = true;
      const countOnly = !open || (refreshList === false && dataRef.current.items.length > 30);
      if (!countOnly) setLoading(true);
      try {
        const result = filters
          ? await api.notifications.list(unreadOnly, 0, countOnly ? 1 : 30, filters)
          : await api.notifications.list(unreadOnly, 0, countOnly ? 1 : 30);
        if (epoch.current !== current) return;
        onUnreadChange(result.attentionUnreadCount ?? result.unreadCount);
        if (filters && !result.workspaceOptions) {
          setData({ items: [], total: 0, unreadCount: result.unreadCount });
          setError(t("notificationCenter.filterUpgradeRequired"));
          return;
        }
        if (countOnly && open) setData((previous) => ({ ...previous, unreadCount: result.unreadCount, total: result.total, filteredUnreadCount: result.filteredUnreadCount, workspaceOptions: result.workspaceOptions, attentionUnreadCount: result.attentionUnreadCount, workspacePreferences: result.workspacePreferences, workspacePreferencesOnlineRequired: result.workspacePreferencesOnlineRequired }));
        else setData(result);
        if (workspace && result.workspaceOptions && !result.workspaceOptions.some((option) => option.id === workspace)) setWorkspace("");
        setError("");
      } catch (err) {
        if (epoch.current === current) setError(readableError(err instanceof Error ? err.message : String(err)));
      } finally { inFlight = false; if (epoch.current === current && !countOnly) setLoading(false); }
    };
    const serverChanged = () => {
      epoch.current += 1;
      setData({ items: [], total: 0, unreadCount: 0 });
      setWorkspace("");
      setPreferenceWorkspace("");
      setDirectOnly(false);
      setUnreadOnly(false);
      setLoading(false); paging.current = false;
      onUnreadChange(0);
      setRevision((value) => value + 1);
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(false); }, 45000);
    const unsubscribeRealtime = realtime.on("notification:created", () => { void load(true); });
    window.addEventListener("focus", load);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
    window.addEventListener(SERVER_URL_CHANGED_EVENT, serverChanged);
    window.addEventListener("nowen:token-changed", serverChanged);
    window.addEventListener("nowen:workspace-changed", load);
    return () => {
      epoch.current += 1;
      clearInterval(timer);
      unsubscribeRealtime();
      window.removeEventListener("focus", load);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
      window.removeEventListener(SERVER_URL_CHANGED_EVENT, serverChanged);
      window.removeEventListener("nowen:token-changed", serverChanged);
      window.removeEventListener("nowen:workspace-changed", load);
    };
  }, [open, unreadOnly, workspace, directOnly, revision, onUnreadChange]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
      if (event.key !== "Tab") return;
      const elements = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not(:disabled), select:not(:disabled), summary") ?? [])].filter((element) => element.tagName === "SUMMARY" || !element.closest("details:not([open])"));
      if (!elements.length) return;
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keydown);
    return () => { document.removeEventListener("keydown", keydown); previous?.focus(); };
  }, [open]);

  const run = async (operation: () => Promise<unknown>, after?: () => void | Promise<void>) => {
    const current = epoch.current;
    setLoading(true);
    setError("");
    try {
      await operation();
      if (current !== epoch.current) return;
      await after?.();
      if (current !== epoch.current) return;
      setRevision((value) => value + 1);
    } catch (err) { if (current === epoch.current) setError(readableError(err instanceof Error ? err.message : String(err))); }
    finally { if (current === epoch.current) setLoading(false); }
  };
  const openNotification = (notification: WorkspaceNotification) => void run(() => api.notifications.read(notification.id), async () => {
    if (notification.resourceType === "note_comment") {
      if (!notification.noteId || !onOpenComment) throw new Error(t("commentCenter.unavailable"));
      await onOpenComment(notification.noteId, notification.commentId || notification.resourceId);
    } else if (notification.resourceType === "workspace_task") {
      if (notification.workspaceId && getCurrentWorkspace() !== notification.workspaceId) {
        setCurrentWorkspace(notification.workspaceId);
        window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: notification.workspaceId } }));
      }
      window.dispatchEvent(new CustomEvent("nowen:open-task-center", { detail: { taskId: notification.resourceId } }));
    } else if (notification.resourceType === "plugin_install_request") {
      pushAppPathState("/apps/discover");
    } else onOpenIssue(notification.resourceId, notification.workspaceId!);
    setOpen(false);
  });

  const visibleItems = data.items;
  const preference = data.workspacePreferences?.find((item) => item.workspaceId === preferenceWorkspace) ?? data.workspacePreferences?.[0];
  const muted = !!preference?.mutedUntil && Date.parse(preference.mutedUntil) > Date.now();
  const updatePreference = (changes: { subscription?: "all" | "direct"; muteForMinutes?: 0 | 60 | 1440 }) => {
    if (!preference || isMobileLocalMode()) return;
    void run(() => api.notifications.updatePreference(preference.workspaceId, changes));
  };
  const canMarkFiltered = !filters || data.workspaceOptions !== undefined;
  const resetPage = () => setData((previous) => ({ ...previous, items: [], total: 0, filteredUnreadCount: 0 }));

  if (!open) return null;
  return createPortal(<div className="fixed inset-0 z-[100] bg-black/40 backdrop-blur-xs" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
    <MobileBackClose onBack={() => setOpen(false)} />
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={t("notificationCenter.title")} className="absolute right-0 flex w-full max-w-md flex-col overflow-hidden border-l border-app-border/80 bg-app-bg/95 text-tx-primary shadow-2xl backdrop-blur-2xl" style={{ top: viewport.top, height: viewport.height }}>
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-indigo-500/70 via-violet-500/70 to-sky-400/70" />
      <header className="flex shrink-0 items-center gap-2 border-b border-app-border/75 bg-app-surface/80 p-4 pt-[max(16px,env(safe-area-inset-top))] backdrop-blur-md">
        <h2 className="mr-auto flex items-center gap-2 text-base font-semibold tracking-tight">{t("notificationCenter.title")} {data.unreadCount > 0 && <span className="rounded-full bg-indigo-500/12 px-2 py-0.5 text-xs font-semibold tabular-nums text-indigo-600 ring-1 ring-indigo-500/20 dark:text-indigo-300">{data.unreadCount}</span>}</h2>
        <button ref={close} className={buttonClass} aria-label={t("notificationCenter.close")} onClick={() => setOpen(false)}><X size={16} /></button>
      </header>
      <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-app-border/75 bg-app-surface/55 p-3 backdrop-blur-sm">
        <button className={buttonClass} disabled={loading} aria-pressed={!unreadOnly && !directOnly && !workspace} onClick={() => { if (unreadOnly || directOnly || workspace) resetPage(); setUnreadOnly(false); setDirectOnly(false); setWorkspace(""); }}>{t("notificationCenter.all")}</button>
        <button className={buttonClass} disabled={loading} aria-pressed={unreadOnly} onClick={() => { resetPage(); setUnreadOnly((v) => !v); }}>{t("notificationCenter.unread")}</button>
        <button className={buttonClass} disabled={loading} aria-pressed={directOnly} onClick={() => { resetPage(); setDirectOnly((v) => !v); }}>{t("editorTaskAudit.notificationCenter1")}</button>
        <button className={buttonClass} disabled={loading} onClick={() => setRevision((value) => value + 1)}>{t("issues.refresh")}</button>
        <button className={buttonClass} onClick={() => { setOpen(false); openCommentCenter(); }}>{t("commentCenter.title")}</button>
        {data.workspaceOptions && <select className="min-w-0 max-w-full rounded-xl border border-app-border/85 bg-app-surface px-3 py-1.5 text-xs text-tx-primary" aria-label={t("notificationCenter.workspaceFilter")} value={workspace} disabled={loading} onChange={(event) => { resetPage(); setWorkspace(event.target.value); }}>
          <option value="">{t("notificationCenter.allWorkspaces")}</option>
          {data.workspaceOptions.map((option) => <option key={option.id} value={option.id}>{option.name || t("commentCenter.personal")}</option>)}
        </select>}
        <button className={buttonClass} disabled={loading || !canMarkFiltered || (data.filteredUnreadCount ?? data.unreadCount) === 0} onClick={() => void run(() => filters ? api.notifications.readAll(filters) : api.notifications.readAll())}>{t(filters ? "notificationCenter.readFiltered" : "notificationCenter.readAll")}</button>
      </div>
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain p-3.5 pb-[calc(16px+env(safe-area-inset-bottom))]">
        {(isMobileLocalMode() || data.workspacePreferencesOnlineRequired) && <p role="status" className="rounded-xl border border-app-border p-3 text-xs text-tx-secondary">{t("notificationCenter.preferencesOnline")}</p>}
        {data.attentionUnreadCount !== undefined && data.attentionUnreadCount !== data.unreadCount && <p role="status" className="rounded-xl bg-app-surface p-3 text-xs text-tx-secondary">{t("notificationCenter.attentionSummary", { attention: data.attentionUnreadCount, total: data.unreadCount })}</p>}
        {!isMobileLocalMode() && !!data.workspacePreferences?.length && preference && <details className="rounded-2xl border border-app-border bg-app-surface/70 p-3.5 shadow-xs">
          <summary className="cursor-pointer text-sm font-medium text-tx-primary"><BellRing size={15} className="mr-1.5 inline-block text-indigo-500" aria-hidden="true" />{t("notificationCenter.preferences")}</summary>
          <div className="mt-3 space-y-2.5 text-xs">
            <p className="leading-relaxed text-tx-secondary">{t("notificationCenter.preferencesHelp")}</p>
            <label className="flex flex-col gap-1 text-tx-secondary">{t("notificationCenter.preferenceWorkspace")}<select disabled={loading} value={preference.workspaceId} onChange={(event) => setPreferenceWorkspace(event.target.value)} className="w-full rounded-xl border border-app-border bg-app-surface p-2 text-tx-primary">
              {data.workspacePreferences.map((item) => <option key={item.workspaceId} value={item.workspaceId}>{item.name}</option>)}
            </select></label>
            <label className="flex flex-col gap-1 text-tx-secondary">{t("notificationCenter.subscription")}<select disabled={loading} value={preference.subscription} onChange={(event) => updatePreference({ subscription: event.target.value === "direct" ? "direct" : "all" })} className="w-full rounded-xl border border-app-border bg-app-surface p-2 text-tx-primary">
              <option value="all">{t("notificationCenter.subscriptionAll")}</option>
              <option value="direct">{t("notificationCenter.subscriptionDirect")}</option>
            </select></label>
            <p className="font-medium text-tx-primary">{t("notificationCenter.mute")}</p>
            {muted && <p className="text-tx-secondary">{t("notificationCenter.mutedUntil", { time: formatAppDateTime(preference.mutedUntil!) })}</p>}
            <div className="flex flex-wrap gap-1.5">
              <button className={buttonClass} disabled={loading} aria-pressed={!muted} onClick={() => updatePreference({ muteForMinutes: 0 })}>{t("notificationCenter.muteOff")}</button>
              <button className={buttonClass} disabled={loading} onClick={() => updatePreference({ muteForMinutes: 60 })}>{t("notificationCenter.muteHour")}</button>
              <button className={buttonClass} disabled={loading} onClick={() => updatePreference({ muteForMinutes: 1440 })}>{t("notificationCenter.muteDay")}</button>
            </div>
          </div>
        </details>}
        {error && <div role="alert" className="flex items-center justify-between gap-2 rounded-2xl border border-red-500/25 bg-red-500/8 p-3 text-sm text-accent-danger">{error} <button className={buttonClass} onClick={() => setRevision((value) => value + 1)}>{t("issues.retry")}</button></div>}
        {visibleItems.length === 0 && !error && <p className="rounded-2xl border border-dashed border-app-border/80 bg-app-surface/55 py-10 text-center text-sm text-tx-tertiary">{t("notificationCenter.empty")}</p>}
        {visibleItems.map((notification) => <button key={notification.id} className={`w-full rounded-2xl border p-3.5 text-left shadow-xs backdrop-blur-sm transition-all hover:border-indigo-400/40 hover:shadow-sm ${notification.readAt ? "border-app-border/75 bg-app-surface/75 text-tx-secondary" : "border-indigo-500/35 bg-indigo-500/[0.06] ring-1 ring-indigo-500/10"}`} disabled={loading} onClick={() => openNotification(notification)}>
          <p className="flex items-center gap-1.5 text-xs tabular-nums text-tx-tertiary">
            <span>{notification.workspaceName || t("commentCenter.personal")} · {formatAppDateTime(notification.createdAt)}</span>
            {(notification.type === "issue_mentioned" || notification.type === "note_comment_mentioned") && (
              <span className="rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">{t("editorTaskAudit.notificationCenter2")}</span>
            )}
            {new Set<string>(["task_assigned", "issue_assigned"]).has(notification.type) && (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">{t("editorTaskAudit.notificationCenter3")}</span>
            )}
            {!notification.readAt && <span className="ml-auto text-indigo-500">●</span>}
          </p>
          <p className="mt-1.5 text-xs text-tx-secondary">{notification.actorName || t("issues.unknown")} {t(`notificationCenter.${notification.type}`, { defaultValue: notification.type })}</p>
          <p className="mt-0.5 break-words text-sm font-medium text-tx-primary">{notification.title}</p>
          {notification.body && <p className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-tx-tertiary">{notification.body}</p>}
        </button>)}
        {data.items.length < data.total && <button className={`${buttonClass} w-full py-2`} disabled={loading} onClick={async () => {
          const current = epoch.current;
          setLoading(true);
          paging.current = true;
          try {
            const result = filters
              ? await api.notifications.list(unreadOnly, data.items.length, 30, filters)
              : await api.notifications.list(unreadOnly, data.items.length);
            if (epoch.current === current) {
              if (filters && !result.workspaceOptions) throw new Error(t("notificationCenter.filterUpgradeRequired"));
              setData((previous) => ({ ...result, items: [...previous.items, ...result.items] }));
            }
          } catch (err) { if (current === epoch.current) setError(readableError(err instanceof Error ? err.message : String(err))); }
          finally { paging.current = false; setLoading(false); }
        }}>{t("issues.more")}</button>}
      </div>
    </div>
  </div>, document.body);
}
