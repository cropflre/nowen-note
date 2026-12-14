import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Check, ListTodo, Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatLocalDateKey } from "@/components/tasks/taskTimePlanning";
import { markAiMarkdown } from "@/lib/aiContentProvenance";
import { api } from "@/lib/api";
import {
  BRANCH_TASK_LIMIT,
  BRANCH_TASK_MAX_DAYS,
  planBranchTasks,
  runBranchTasks,
  type BranchTaskDraft,
  type BranchTaskOutcomes,
} from "@/lib/diagram/branchTasks";
import { newLocalId } from "@/lib/localRepository";
import { cn } from "@/lib/utils";
import type { MindMap, MindMapData, Task } from "@/types";
import { isolatePointerEvents } from "./isolateEvents";
import { useDismissLayer, useLayerFocus } from "./useDiagramLayer";

interface Run {
  phase: "saving" | "creating" | "done";
  drafts: BranchTaskDraft[];
  /** 节点 → 任务编号，创建前就写进图里。 */
  ids: Map<string, string>;
  outcomes: BranchTaskOutcomes;
  created: number;
  remaining: number;
  nextStartDate: string | null;
}

function clampDays(value: string): number {
  return Math.max(1, Math.min(BRANCH_TASK_MAX_DAYS, Math.floor(Number(value)) || 1));
}

/**
 * 将脑图分支转为任务：先预览，确认后逐个创建。
 * 任务编号先存进图里再创建，中途断网或关掉页面，再次转换也认得出哪些已经建过。
 */
export default function BranchTasksDialog({ map, data, nodeId, isMobile, onSaveTaskIds, onOpenGantt, onClose }: {
  map: Pick<MindMap, "workspaceId">;
  data: MindMapData;
  nodeId: string;
  isMobile: boolean;
  /** 把编号写到节点上并存好图，值为 null 时清掉；返回是否已经存好，没存好时编号不保留。 */
  onSaveTaskIds: (ids: ReadonlyMap<string, string | null>) => Promise<boolean>;
  onOpenGantt: (startDate?: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  const stopRef = useRef(false);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [startDate, setStartDate] = useState(() => formatLocalDateKey());
  const [daysText, setDaysText] = useState("1");
  const [recreateMissing, setRecreateMissing] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const busy = run !== null && run.phase !== "done";

  useDismissLayer(() => { if (!busy) onClose(); });
  useLayerFocus(panelRef);

  // 关掉图时停在当前这个任务，不再往下创建。
  useEffect(() => {
    stopRef.current = false;
    return () => { stopRef.current = true; };
  }, []);

  useEffect(() => {
    if (tasks || loadFailed) return;
    let current = true;
    api.mindMapTasks.list(map).then(
      (list) => { if (current) setTasks(list); },
      () => { if (current) setLoadFailed(true); },
    );
    return () => { current = false; };
  }, [loadFailed, map, tasks]);

  // 按钮随步骤换掉后焦点会掉到页面上，这时按删除键会删掉画布上选中的节点。
  useEffect(() => {
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
  }, [loadFailed, run?.phase, tasks]);

  const plan = useMemo(() => planBranchTasks(data.root, nodeId, tasks ?? [], {
    startDate: startDate || formatLocalDateKey(),
    daysPerTask: clampDays(daysText),
    recreateMissing,
    untitled: t("diagram.tasks.untitled"),
    describe: (note) => (data.aiProvenance ? markAiMarkdown(note, data.aiProvenance, t("ai.generatedLabel")) : note),
  }), [data, daysText, nodeId, recreateMissing, startDate, t, tasks]);

  const start = async ({ drafts, remaining, nextStartDate }: Pick<Run, "drafts" | "remaining" | "nextStartDate">, previous?: Run) => {
    const ids = new Map(drafts.map((draft) => {
      const state = previous?.outcomes.get(draft.nodeId)?.state;
      // 没收到结果的可能已经建成，必须沿用原来的编号；明确没建成的换新编号。
      const kept = state === "created" || state === "unknown" ? previous?.ids.get(draft.nodeId) : undefined;
      return [draft.nodeId, kept ?? newLocalId()] as const;
    }));
    const base: Run = { phase: "saving", drafts, ids, outcomes: previous?.outcomes ?? new Map(), created: 0, remaining, nextStartDate };
    stopRef.current = false;
    setStopping(false);
    setSaveFailed(false);
    setRun(base);
    if (!(await onSaveTaskIds(ids))) {
      setSaveFailed(true);
      setRun(previous ?? null);
      return;
    }
    setRun({ ...base, phase: "creating" });
    const created: Task[] = [];
    const saved = new Map(ids);
    const outcomes = await runBranchTasks(
      drafts,
      ids,
      async (request) => {
        const task = await api.mindMapTasks.create(map, request);
        created.push(task);
        return task.id;
      },
      {
        previous: previous?.outcomes,
        isStopped: () => stopRef.current,
        onProgress: (count) => setRun((current) => current && { ...current, created: count }),
      },
    );
    const corrections = new Map<string, string | null>();
    for (const { nodeId: id } of drafts) {
      if (["rejected", "skipped"].includes(outcomes.get(id)!.state)) corrections.set(id, null);
      else if (ids.get(id) !== saved.get(id)) corrections.set(id, ids.get(id)!);
    }
    if (corrections.size > 0) await onSaveTaskIds(corrections);
    setTasks((current) => [...(current ?? []), ...created]);
    setRun({ ...base, phase: "done", outcomes });
  };

  const canOpenGantt = api.mindMapTasks.canOpen(map);
  const failed = run?.phase === "done" ? run.drafts.filter((draft) => run.outcomes.get(draft.nodeId)?.state !== "created") : [];
  const createdCount = run ? run.drafts.length - failed.length : 0;

  const fieldClass = cn(
    "w-full rounded-md border border-app-border bg-app-bg px-2 text-tx-primary outline-none focus:border-accent-primary",
    isMobile ? "h-11 text-base" : "h-9 text-sm",
  );
  const buttonClass = cn("ml-2 flex shrink-0 items-center justify-center rounded-md px-3.5 text-sm font-medium disabled:opacity-50", isMobile ? "h-11" : "h-9");
  const primaryClass = cn(buttonClass, "bg-accent-primary text-tx-inverse hover:opacity-90");
  const secondaryClass = cn(buttonClass, "border border-app-border text-tx-secondary hover:bg-app-hover");
  const noteClass = "mt-2 text-xs leading-5 text-tx-secondary";

  const closeButton = <button type="button" className={secondaryClass} onClick={onClose}>{t("diagram.close")}</button>;
  const ganttButton = (date?: string, className = primaryClass) => canOpenGantt && (
    <button type="button" className={className} onClick={() => onOpenGantt(date)}>{t("diagram.tasks.openGantt")}</button>
  );

  let body;
  let footer;
  if (!run && loadFailed) {
    body = <p role="alert" className="py-8 text-center text-sm text-tx-secondary">{t("diagram.tasks.loadFailed")}</p>;
    footer = (
      <>
        {closeButton}
        <button type="button" className={primaryClass} onClick={() => setLoadFailed(false)}>{t("diagram.tasks.retry")}</button>
      </>
    );
  } else if (!run && !tasks) {
    body = (
      <p role="status" className="flex items-center justify-center py-10 text-sm text-tx-tertiary">
        <Loader2 size={16} className="mr-2 animate-spin" />{t("diagram.tasks.loading")}
      </p>
    );
    footer = closeButton;
  } else if (!run) {
    const { drafts } = plan;
    const last = drafts.reduce((latest, draft) => (draft.dueDate > latest ? draft.dueDate : latest), "");
    body = (
      <>
        {saveFailed && <p role="alert" className="mb-3 text-sm text-red-500">{t("diagram.tasks.saveFailed")}</p>}
        {drafts.length > 0 ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className="min-w-0 text-xs text-tx-secondary">
                <span className="mb-1 block">{t("diagram.tasks.startDate")}</span>
                <input type="date" className={fieldClass} value={startDate} onChange={(event) => setStartDate(event.target.value)} />
              </label>
              <label className="min-w-0 text-xs text-tx-secondary">
                <span className="mb-1 block">{t("diagram.tasks.daysPerTask")}</span>
                <input
                  type="number" inputMode="numeric" min={1} max={BRANCH_TASK_MAX_DAYS} className={fieldClass} value={daysText}
                  onChange={(event) => setDaysText(event.target.value)}
                  onBlur={() => setDaysText(String(clampDays(daysText)))}
                />
              </label>
            </div>
            <p className="mt-2 text-xs leading-5 text-tx-tertiary">{t("diagram.tasks.scheduleHint")}</p>
            <p data-branch-tasks-summary="true" className="mt-3 text-sm font-medium text-tx-primary">
              {t("diagram.tasks.summary", { count: drafts.length, levels: new Set(drafts.map((draft) => draft.depth)).size })}
              <span className="ml-2 whitespace-nowrap font-normal tabular-nums text-tx-secondary">
                {t("diagram.tasks.range", { start: drafts[0].startDate, end: last })}
              </span>
            </p>
          </>
        ) : (
          <p className="text-sm text-tx-primary">{t("diagram.tasks.nothingToCreate")}</p>
        )}
        {plan.converted > 0 && <p className={noteClass}>{t("diagram.tasks.converted", { count: plan.converted })}</p>}
        {plan.missing > 0 && (
          <div className={noteClass}>
            <p>{t("diagram.tasks.missing", { count: plan.missing })}</p>
            <label className={cn("flex items-center text-tx-primary", isMobile && "min-h-11")}>
              <input type="checkbox" className="mr-2 accent-accent-primary" checked={recreateMissing} onChange={(event) => setRecreateMissing(event.target.checked)} />
              {t("diagram.tasks.recreate")}
            </label>
          </div>
        )}
        {plan.remaining > 0 && <p className={noteClass}>{t("diagram.tasks.limit", { max: BRANCH_TASK_LIMIT, count: plan.remaining })}</p>}
        {drafts.length > 0 && (
          <ul className="mt-3 rounded-md border border-app-border">
            {drafts.map((draft) => (
              <li key={draft.nodeId} data-branch-task={draft.nodeId} className="flex items-center border-b border-app-border/60 px-2.5 py-1.5 text-xs last:border-b-0">
                <span className="min-w-0 flex-1 truncate text-tx-primary" style={{ paddingLeft: Math.min(draft.depth, 6) * 14 }} title={draft.title}>{draft.title}</span>
                <span className="ml-3 shrink-0 tabular-nums text-tx-tertiary">
                  {draft.startDate.slice(5)}{draft.dueDate !== draft.startDate && ` → ${draft.dueDate.slice(5)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </>
    );
    footer = (
      <>
        {closeButton}
        {drafts.length > 0 ? (
          <button type="button" className={primaryClass} disabled={!startDate} onClick={() => void start(plan)}>
            {t("diagram.tasks.create", { count: drafts.length })}
          </button>
        ) : plan.converted > 0 && ganttButton(plan.convertedFrom ?? undefined)}
      </>
    );
  } else if (run.phase !== "done") {
    const creating = run.phase === "creating";
    body = (
      <div className="py-6">
        <p role="status" className="flex items-center text-sm text-tx-primary">
          <Loader2 size={16} className="mr-2 shrink-0 animate-spin text-accent-primary" />
          {stopping ? t("diagram.tasks.stopping") : creating ? t("diagram.tasks.creating", { done: run.created, total: run.drafts.length }) : t("diagram.tasks.saving")}
        </p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-app-hover">
          <div className="h-full rounded-full bg-accent-primary transition-all" style={{ width: `${(run.created / run.drafts.length) * 100}%` }} />
        </div>
      </div>
    );
    footer = (
      <button type="button" className={secondaryClass} disabled={!creating || stopping} onClick={() => { stopRef.current = true; setStopping(true); }}>
        {t("diagram.tasks.stop")}
      </button>
    );
  } else {
    body = (
      <>
        {saveFailed && <p role="alert" className="mb-3 text-sm text-red-500">{t("diagram.tasks.saveFailed")}</p>}
        {createdCount > 0 && (
          <p role="status" className="flex items-center text-sm font-medium text-tx-primary">
            <Check size={16} className="mr-2 shrink-0 text-emerald-500" />{t("diagram.tasks.created", { count: createdCount })}
          </p>
        )}
        {failed.length > 0 && (
          <>
            <p role="alert" className="mt-3 flex items-center text-sm font-medium text-tx-primary first:mt-0">
              <AlertCircle size={16} className="mr-2 shrink-0 text-amber-500" />{t("diagram.tasks.notCreated", { count: failed.length })}
            </p>
            <ul className="mt-2 rounded-md border border-app-border">
              {failed.map((draft) => {
                const outcome = run.outcomes.get(draft.nodeId)!;
                return (
                  <li key={draft.nodeId} data-branch-task-failed={draft.nodeId} className="border-b border-app-border/60 px-2.5 py-1.5 text-xs last:border-b-0">
                    <span className="block truncate text-tx-primary" title={draft.title}>{draft.title}</span>
                    <span className="block leading-5 text-tx-tertiary">
                      {outcome.state === "rejected" ? outcome.message : t(outcome.state === "unknown" ? "diagram.tasks.unknown" : "diagram.tasks.notStarted")}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {failed.length === 0 && run.remaining > 0 && <p className={noteClass}>{t("diagram.tasks.remaining", { count: run.remaining })}</p>}
        {createdCount > 0 && !canOpenGantt && <p className={noteClass}>{t("diagram.tasks.openElsewhere")}</p>}
      </>
    );
    const unfinished = failed.length > 0 || run.remaining > 0;
    footer = (
      <>
        {closeButton}
        {createdCount > 0 && ganttButton(run.drafts[0].startDate, unfinished ? secondaryClass : primaryClass)}
        {failed.length > 0 && (
          <button type="button" className={primaryClass} onClick={() => void start(run, run)}>
            {t("diagram.tasks.retryFailed", { count: failed.length })}
          </button>
        )}
        {failed.length === 0 && run.remaining > 0 && (
          <button type="button" className={primaryClass} onClick={() => { if (run.nextStartDate) setStartDate(run.nextStartDate); setRun(null); }}>
            {t("diagram.tasks.continue")}
          </button>
        )}
      </>
    );
  }

  return createPortal(
    <div
      {...isolatePointerEvents}
      className={cn("fixed inset-0 z-[10050] flex justify-center bg-zinc-950/45", isMobile ? "items-end" : "items-center p-4")}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("diagram.tasks.menu")}
        tabIndex={-1}
        data-branch-tasks-dialog="true"
        className={cn(
          "flex w-full flex-col overflow-hidden border border-app-border bg-app-elevated shadow-2xl outline-none",
          isMobile ? "max-h-[88dvh] rounded-t-2xl" : "max-h-[80vh] max-w-lg rounded-2xl",
        )}
      >
        <div className="flex shrink-0 items-center border-b border-app-border px-4 py-2.5">
          <ListTodo size={16} className="mr-2 shrink-0 text-accent-primary" />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{t("diagram.tasks.menu")}</h2>
          {!busy && (
            <button
              type="button"
              aria-label={t("diagram.close")}
              title={t("diagram.close")}
              className={cn("ml-2 flex shrink-0 items-center justify-center rounded-md text-tx-secondary hover:bg-app-hover", isMobile ? "h-10 w-10" : "h-8 w-8")}
              onClick={onClose}
            >
              <X size={18} />
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">{body}</div>
        <div
          className="flex shrink-0 flex-wrap items-center justify-end border-t border-app-border px-4 pt-2.5"
          style={{ paddingBottom: isMobile ? "calc(var(--safe-area-bottom, 0px) + 10px)" : 10 }}
        >
          {footer}
        </div>
      </div>
    </div>,
    document.body,
  );
}
