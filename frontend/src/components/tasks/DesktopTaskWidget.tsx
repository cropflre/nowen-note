import { CalendarDays, Check, CircleAlert, ListTodo, LoaderCircle, Pin, Plus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { confirmedTaskApi, getCurrentWorkspace, getServerUrl } from "@/lib/api.impl";
import { getAccessToken, isSameAuthSession } from "@/lib/authSession";
import { formatDateKeyInTimeZone, subscribeAppTimeZone } from "@/lib/dateTime";
import { onOtherDesktopTasksChanged } from "@/lib/desktopTaskEvents";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { realtime } from "@/lib/realtime";
import { cn } from "@/lib/utils";
import type { Task } from "@/types";
import { getDueTimeValue, getTaskDateKey } from "./taskDateUtils";

type WidgetFilter = "pending" | "today";

const windowButtonClass = "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tx-secondary outline-offset-2 hover:bg-app-hover hover:text-tx-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary disabled:opacity-50 [-webkit-app-region:no-drag]";

interface DesktopTaskWidgetProps {
  initialPinned: boolean;
  onPinChange: (pinned: boolean) => Promise<boolean>;
  onClose: () => void;
}

export default function DesktopTaskWidget({ initialPinned, onPinChange, onClose }: DesktopTaskWidgetProps) {
  const { t } = useTranslation();
  const [scope] = useState(() => ({
    account: getOfflineQueueStorageKey(),
    token: getAccessToken(),
    server: getServerUrl(),
    workspace: getCurrentWorkspace(),
  }));
  const [filter, setFilter] = useState<WidgetFilter>("pending");
  const [day, setDay] = useState(() => formatDateKeyInTimeZone(new Date()));
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [creating, setCreating] = useState(false);
  const [pinned, setPinned] = useState(initialPinned);
  const [pinning, setPinning] = useState(false);
  const [completing, setCompleting] = useState<string | null>(null);
  const active = useRef(false);
  const readGeneration = useRef(0);
  const creatingRef = useRef(false);
  const completingRef = useRef<string | null>(null);

  const isCurrent = useCallback(() => {
    const token = getAccessToken();
    return active.current && Boolean(scope.token && token && isSameAuthSession(scope.token, token))
      && scope.account === getOfflineQueueStorageKey()
      && scope.server === getServerUrl()
      && scope.workspace === getCurrentWorkspace();
  }, [scope]);

  const loadTasks = useCallback(async () => {
    if (!isCurrent()) return;
    const generation = ++readGeneration.current;
    try {
      const next = await confirmedTaskApi.getTasks();
      if (!isCurrent() || readGeneration.current !== generation) return;
      setTasks(next);
      setLoadFailed(false);
    } catch (error) {
      if (!isCurrent() || readGeneration.current !== generation) return;
      if ([401, 403].includes((error as { status: number })?.status)) setTasks(null);
      setLoadFailed(true);
    }
  }, [isCurrent]);

  useEffect(() => {
    active.current = true;
    const refresh = () => { void loadTasks(); };
    const offWindowChange = onOtherDesktopTasksChanged(refresh);
    const offRealtime = realtime.on("tasks:changed", (message) => {
      if (message?.workspaceId === (scope.workspace === "personal" ? null : scope.workspace)) refresh();
    });
    const offOpen = realtime.on("open", refresh);
    const updateDay = () => { setDay(formatDateKeyInTimeZone(new Date())); };
    const offTimeZone = subscribeAppTimeZone(updateDay);
    const dayInterval = window.setInterval(updateDay, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    refresh();
    return () => {
      active.current = false;
      readGeneration.current += 1;
      offWindowChange();
      offRealtime();
      offOpen();
      offTimeZone();
      window.clearInterval(dayInterval);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [loadTasks, scope.workspace]);

  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draft.trim();
    if (!title || creatingRef.current || !isCurrent()) return;
    creatingRef.current = true;
    setCreating(true);
    setActionError(null);
    try {
      const created = await confirmedTaskApi.createTask({
        title,
        ...(filter === "today" ? { dueDate: formatDateKeyInTimeZone(new Date()) } : {}),
      });
      if (!isCurrent()) return;
      setDraft("");
      setTasks((previous) => [created, ...(previous ?? []).filter((task) => task.id !== created.id)]);
      void loadTasks();
    } catch {
      if (isCurrent()) setActionError("tasks.toast.createFailed");
    } finally {
      creatingRef.current = false;
      if (isCurrent()) setCreating(false);
    }
  }

  async function completeTask(task: Task) {
    if (completingRef.current || !isCurrent()) return;
    completingRef.current = task.id;
    setCompleting(task.id);
    setActionError(null);
    try {
      // 提交明确的完成状态，避免主窗先完成同一项时再次切换回待办。
      const result = await confirmedTaskApi.updateTask(task.id, { isCompleted: 1 });
      if (!isCurrent()) return;
      setTasks((previous) => {
        const remaining = (previous ?? []).filter((item) => item.id !== result.task.id && item.id !== result.generatedTask?.id);
        return result.generatedTask ? [result.generatedTask, ...remaining] : remaining;
      });
      void loadTasks();
    } catch {
      if (isCurrent()) setActionError("tasks.toast.updateFailed");
    } finally {
      completingRef.current = null;
      if (isCurrent()) setCompleting(null);
    }
  }

  async function changePin() {
    setPinning(true);
    setActionError(null);
    try {
      setPinned(await onPinChange(!pinned));
    } catch {
      setActionError("tasks.desktopWidget.pinFailed");
    } finally {
      setPinning(false);
    }
  }

  const pending = (tasks ?? []).filter((task) => !task.archivedAt && !task.isCompleted && task.status !== "done");
  const visible = filter === "today" ? pending.filter((task) => getTaskDateKey(task) === day) : pending;
  const title = t("tasks.desktopWidget.title");
  const addLabel = t("tasks.desktopWidget.add");
  const pinLabel = t("tasks.desktopWidget.pin");
  const closeLabel = t("common.close");

  return (
    <main className="flex h-dvh min-h-0 select-none flex-col overflow-hidden bg-app-bg text-tx-primary" aria-labelledby="desktop-task-widget-heading" data-testid="desktop-task-widget">
      <header className="flex min-h-14 shrink-0 items-center gap-2.5 border-b border-app-border bg-app-elevated px-3.5 [-webkit-app-region:drag]">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-accent-primary/12 text-accent-primary">
          <ListTodo size={17} aria-hidden="true" />
        </span>
        <h1 id="desktop-task-widget-heading" className="grow truncate text-sm font-semibold">{title}</h1>
        <div className="flex items-center gap-0.5">
          <button type="button" aria-label={pinLabel} aria-pressed={pinned} title={pinLabel} disabled={pinning} data-testid="desktop-task-widget-pin"
            className={cn(windowButtonClass, pinned && "bg-accent-primary/12 text-accent-primary")} onClick={() => void changePin()}>
            <Pin size={15} className={pinned ? "fill-current" : undefined} aria-hidden="true" />
          </button>
          <button type="button" aria-label={closeLabel} title={closeLabel} className={windowButtonClass} data-testid="desktop-task-widget-close" onClick={onClose}>
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="inline-flex min-w-0 gap-0.5 rounded-xl border border-app-border bg-app-surface p-0.5">
          {(["pending", "today"] as const).map((option) => (
            <button type="button" aria-pressed={filter === option} key={option} onClick={() => setFilter(option)}
              className={cn("flex min-h-8 items-center gap-1.5 rounded-[9px] px-3 text-xs font-medium outline-offset-2 hover:text-tx-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary",
                filter === option ? "bg-app-elevated text-tx-primary shadow-xs" : "text-tx-secondary")}>
              {option === "today" && <CalendarDays size={13} aria-hidden="true" />}
              {t(option === "today" ? "tasks.today" : "tasks.desktopWidget.pending")}
            </button>
          ))}
        </div>
        {tasks && <span className="shrink-0 text-xs tabular-nums text-tx-secondary" aria-live="polite">{t("tasks.visibleTaskCount", { count: visible.length })}</span>}
      </div>

      {loadFailed && (
        <div role="alert" className="mx-3.5 mb-1.5 flex items-center gap-2 rounded-xl border border-app-border bg-app-surface px-2.5 py-2 text-xs text-tx-secondary">
          <CircleAlert size={15} className="shrink-0" aria-hidden="true" />
          <span className="grow">{t("tasks.desktopWidget.loadFailed")}</span>
          <button type="button" onClick={() => void loadTasks()} className="shrink-0 rounded px-1 text-accent-primary underline underline-offset-2">{t("auth.retryConnection")}</button>
        </div>
      )}

      <section className="min-h-0 grow overflow-y-auto px-3.5 pb-2" aria-busy={tasks === null && !loadFailed}>
        {tasks === null && !loadFailed && (
          <p role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-tx-secondary">
            <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {t("common.loading")}
          </p>
        )}
        {tasks && !visible.length && (
          <p className="flex flex-col items-center gap-2.5 px-3 py-12 text-center text-sm text-tx-secondary">
            <ListTodo size={24} strokeWidth={1.5} className="text-tx-tertiary" aria-hidden="true" />
            {t(filter === "today" ? "tasks.desktopWidget.emptyToday" : "tasks.noTasks")}
          </p>
        )}
        {visible.length > 0 && (
          <ul className="space-y-1.5" aria-label={t(filter === "today" ? "tasks.today" : "tasks.desktopWidget.pending")}>
            {visible.map((task) => {
              const dueDay = getTaskDateKey(task);
              const completingTask = completing === task.id;
              return (
                <li key={task.id} className="flex min-h-12 items-center rounded-xl border border-app-border bg-app-elevated pr-2.5">
                  <button type="button" role="checkbox" aria-checked="false" aria-label={task.title} title={t("tasks.contextMenu.complete")}
                    aria-busy={completingTask} aria-disabled={completing !== null}
                    onClick={() => void completeTask(task)}
                    className="group grid h-11 w-10 shrink-0 place-items-center rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-primary aria-disabled:opacity-60">
                    <span className="grid h-[17px] w-[17px] place-items-center rounded-[5px] border border-tx-secondary text-accent-primary group-hover:border-accent-primary">
                      {completingTask ? <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check size={11} className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />}
                    </span>
                  </button>
                  <div className="min-w-0 grow py-1.5">
                    <div className="truncate text-sm" title={task.title}>{task.title}</div>
                    {dueDay && <time dateTime={task.dueAt || dueDay} className="block truncate text-[11px] tabular-nums text-tx-secondary">
                      {dueDay === day ? t("tasks.today") : dueDay} {getDueTimeValue(task.dueAt)}
                    </time>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <footer className="shrink-0 border-t border-app-border bg-app-elevated px-3.5 py-2.5">
        {actionError && <p role="alert" className="mb-2 text-xs text-rose-600 dark:text-rose-400">{t(actionError)}</p>}
        <form onSubmit={(event) => void createTask(event)} className="flex items-center gap-1.5 rounded-xl border border-app-border bg-app-bg p-1 focus-within:border-accent-primary/60">
          <input aria-label={addLabel} placeholder={addLabel} data-testid="desktop-task-widget-add" value={draft} readOnly={creating}
            onChange={(event) => setDraft(event.target.value)}
            className="min-h-8 min-w-0 grow rounded-md bg-transparent px-2.5 text-sm text-tx-primary placeholder:text-tx-secondary focus:outline-none" />
          <button type="submit" aria-label={addLabel} title={addLabel} disabled={creating || !draft.trim()}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-accent-primary/12 text-accent-primary outline-offset-2 hover:bg-accent-primary/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary disabled:opacity-40">
            {creating ? <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Plus size={17} aria-hidden="true" />}
          </button>
        </form>
      </footer>
    </main>
  );
}
