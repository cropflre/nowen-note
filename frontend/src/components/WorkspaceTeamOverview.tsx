import React, { useEffect, useState } from "react";
import { Bell, BookOpen, CheckSquare, ChevronDown, CircleDot, RefreshCw, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NoteListItem, Task, Workspace, WorkspaceFeatures } from "@/types";
import type { IssueListResponse, NotificationListResponse, WorkspaceIssue, WorkspaceNotification } from "@/types/workspaceIssues";
import { request } from "@/lib/api/client";
import { getCurrentWorkspace, setCurrentWorkspace } from "@/lib/api";
import { getEffectiveTimeZone } from "@/lib/dateTime";
import { openNoteAppPath } from "@/lib/noteDeepLink";
import { pushAppPathState } from "@/lib/appPathNavigation";
import { OPEN_NOTIFICATIONS_EVENT, openWorkspaceIssue } from "@/lib/workspaceIssueNavigation";
import { Button } from "@/components/ui/button";

const keyPrefix = "workspaceMembers.panel.teamOverview";
const SUMMARY_LIMIT = 5;
type SummaryItem = Pick<NoteListItem, "id" | "title"> | Pick<Task, "id" | "title"> | WorkspaceIssue | WorkspaceNotification;

type Result<T> =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; data: T };

function useSummary<T>(enabled: boolean, revision: string, read: () => Promise<T>): Result<T> {
  const [snapshot, setSnapshot] = useState<{ revision: string; result: Result<T> }>({ revision, result: { state: "loading" } });
  useEffect(() => {
    let active = true;
    setSnapshot({ revision, result: { state: "loading" } });
    if (!enabled) return;
    // Discard replies after permission/scope change or closing the dialog.
    Promise.resolve().then(read).then(
      (data) => { if (active) setSnapshot({ revision, result: { state: "ready", data } }); },
      () => { if (active) setSnapshot({ revision, result: { state: "error" } }); },
    );
    return () => { active = false; };
    // The caller supplies a revision including workspace, user and refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, revision]);
  return enabled && snapshot.revision === revision ? snapshot.result : { state: "loading" };
}

const readItems = {
  notes: async (id: string) => {
    const params = new URLSearchParams({ workspaceId: id, sortBy: "recent", limit: String(SUMMARY_LIMIT), projection: "metadata" });
    // Online authoritative reads here, never a cached historical team note after loss of access.
    const items = await request<NoteListItem[]>(`/notes?${params}`, { cache: "no-store" });
    return items.filter((item) => item.workspaceId === id && !item.isTrashed && !item.isArchived).slice(0, SUMMARY_LIMIT);
  },
  tasks: async (id: string, userId: string) => {
    const params = new URLSearchParams({ workspaceId: id, assigneeId: "me", timezone: getEffectiveTimeZone() });
    const items = await request<Task[]>(`/tasks?${params}`, { cache: "no-store" });
    return items.filter((item) => item.workspaceId === id && item.assigneeId === userId && !item.isCompleted && !item.archivedAt).slice(0, SUMMARY_LIMIT);
  },
  issues: async (id: string) => {
    const params = new URLSearchParams({ workspaceId: id, status: "open", offset: "0", limit: String(SUMMARY_LIMIT) });
    const response = await request<IssueListResponse>(`/workspace-issues?${params}`, { cache: "no-store" });
    return response.items.filter((item) => item.workspaceId === id && item.status === "open").slice(0, SUMMARY_LIMIT);
  },
  notifications: async (id: string) => {
    // Filter on server before pagination. Also defensively filter records returned by older servers.
    const params = new URLSearchParams({ unread: "true", workspace: id, offset: "0", limit: String(SUMMARY_LIMIT) });
    const response = await request<NotificationListResponse>(`/notifications?${params}`, { cache: "no-store" });
    return response.items.filter((item) => item.workspaceId === id && !item.readAt).slice(0, SUMMARY_LIMIT);
  },
};

function SummaryCard<T extends SummaryItem>({ title, children, icon, result, onOpen, actionLabel }: {
  title: string;
  children?: (item: T) => React.ReactNode;
  icon: React.ReactNode;
  result: Result<T[]>;
  onOpen?: () => void;
  actionLabel?: string;
}) {
  const { t } = useTranslation();
  return (
    <details open className="rounded-xl border border-border bg-muted/20">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-xl">
        <span className="text-primary">{icon}</span><span className="flex-1 min-w-0">{title}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      </summary>
      <div className="px-3 pb-3 space-y-2">
        {result.state === "loading" ? <p role="status" className="text-xs text-muted-foreground">{t(`${keyPrefix}.loading`)}</p>
          : result.state === "error" ? <p role="alert" className="text-xs text-destructive">{t(`${keyPrefix}.unavailable`)}</p>
            : result.data.length === 0 ? <p className="text-xs text-muted-foreground">{t(`${keyPrefix}.empty`)}</p>
              : <ul className="space-y-1">{result.data.map((item) => <li key={item.id} className="min-w-0 text-sm">
                {children ? children(item) : <span className="block truncate">{item.title}</span>}
              </li>)}</ul>}
        {onOpen && <Button type="button" variant="outline" size="sm" className="w-full min-h-10 text-xs" onClick={onOpen}>{actionLabel}</Button>}
      </div>
    </details>
  );
}

export default function WorkspaceTeamOverview({ workspace, features, currentUserId, memberCount, groupCount, onClose }: {
  workspace: Workspace;
  features: WorkspaceFeatures | null;
  currentUserId: string;
  memberCount: number;
  groupCount?: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const replica = workspace.ownerId?.startsWith("sync-remote-");
  const revision = `${workspace.id}:${currentUserId}:${attempt}`;
  const notes = useSummary(!replica && Boolean(features?.notes), revision, () => readItems.notes(workspace.id));
  const tasks = useSummary(!replica && Boolean(features?.tasks && currentUserId), revision, () => readItems.tasks(workspace.id, currentUserId));
  const issues = useSummary(!replica, revision, () => readItems.issues(workspace.id));
  const notifications = useSummary(!replica, revision, () => readItems.notifications(workspace.id));

  const navigate = (open: () => void) => {
    onClose();
    if (getCurrentWorkspace() !== workspace.id) {
      setCurrentWorkspace(workspace.id);
      window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: workspace.id } }));
    }
    open();
  };
  const openNotifications = () => navigate(() => window.dispatchEvent(new CustomEvent(OPEN_NOTIFICATIONS_EVENT)));
  const rowButton = (title: string, onClick: () => void) => (
    <button type="button" title={title} className="w-full truncate rounded-md px-2 py-2 min-h-10 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" onClick={onClick}>{title || t(`${keyPrefix}.untitled`)}</button>
  );

  return <div className="flex-1 min-h-0 overflow-y-auto space-y-3 overscroll-contain" data-testid="workspace-team-overview">
    <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 min-w-0 break-words text-base font-semibold">{workspace.icon} {workspace.name}</h3>
        <Button type="button" variant="outline" size="sm" className="min-h-10 shrink-0" onClick={() => setAttempt((value) => value + 1)}><RefreshCw className="mr-1 h-3.5 w-3.5" />{t(`${keyPrefix}.refresh`)}</Button>
      </div>
      {workspace.description && <p className="mt-1 text-xs text-muted-foreground break-words">{workspace.description}</p>}
      <div className="mt-3 flex flex-wrap gap-2 text-xs">
        {!replica && <span className="inline-flex gap-1.5 items-center rounded-lg bg-background border border-border px-2 py-1"><Users className="h-3.5 w-3.5" aria-hidden />{t(`${keyPrefix}.members`, { count: memberCount })}</span>}
        {!replica && groupCount !== undefined && <span className="rounded-lg bg-background border border-border px-2 py-1">{t(`${keyPrefix}.groups`, { count: groupCount })}</span>}
        {workspace.role && <span className="rounded-lg bg-background border border-border px-2 py-1">{t(`workspaceMembers.roles.${workspace.role}`)}</span>}
      </div>
    </div>
    {replica ? <p className="text-sm text-muted-foreground" role="status">{t(`${keyPrefix}.replica`)}</p> : <>
    {!features && <p className="text-xs text-muted-foreground">{t(`${keyPrefix}.featuresUnavailable`)}</p>}
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {features?.notes && <SummaryCard title={t(`${keyPrefix}.recentNotes`)} icon={<BookOpen className="h-4 w-4" />} result={notes}>
        {(note) => rowButton(note.title, () => navigate(() => openNoteAppPath(note.id)))}
      </SummaryCard>}
      {features?.tasks && currentUserId && <SummaryCard title={t(`${keyPrefix}.myTasks`)} icon={<CheckSquare className="h-4 w-4" />} result={tasks}
        onOpen={() => navigate(() => pushAppPathState("/tasks"))} actionLabel={t(`${keyPrefix}.openTasks`)} />}
      <SummaryCard title={t(`${keyPrefix}.issues`)} icon={<CircleDot className="h-4 w-4" />} result={issues}
        onOpen={() => navigate(() => openWorkspaceIssue(null, workspace.id))} actionLabel={t(`${keyPrefix}.openIssues`)}>
        {(issue) => rowButton(issue.title, () => navigate(() => openWorkspaceIssue(issue.id, workspace.id)))}
      </SummaryCard>
      <SummaryCard title={t(`${keyPrefix}.recentUnread`)} icon={<Bell className="h-4 w-4" />} result={notifications}
        onOpen={openNotifications} actionLabel={t(`${keyPrefix}.openNotifications`)} />
    </div>
    </>}
  </div>;
}
