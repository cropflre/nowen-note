import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { addDays, addMonths, addWeeks, format, isBefore, isToday, startOfWeek } from "date-fns";
import { ImageDown, Loader2, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { Task, TaskProject, TaskDependency } from "../../types";
import { saveExportFile, svgToPngBlob } from "@/lib/diagram/exportImage";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { getTaskStartDate, getTaskEndDate, moveTaskDateRange, isTaskScheduled, buildTimelineDays, resizeTaskDateRange } from "./taskGanttUtils";
import { isTaskBlockedByDependency, getDependencyScheduleWarnings } from "./taskDependencyUtils";
import { clearGanttFocusDate, getGanttFocusDate } from "./taskGanttFocus";
import { buildGanttExportSvg, ganttProvenance } from "./taskGanttExport";
import { GANTT_ROW_HEIGHT, buildGanttRows, ganttBar, ganttDayLabels, ganttDependencyLines, type GanttRow, type GanttZoom } from "./taskGanttLayout";
import { TaskEmptyState } from "./TaskEmptyState";

interface Props {
  tasks: Task[];
  /** 未筛选的全部任务，只用来算进度；不传时按 tasks 算。 */
  allTasks?: Task[];
  projects: TaskProject[];
  onSelect: (task: Task) => void;
  onUpdateTaskDateRange: (taskId: string, patch: { startDate?: string | null; dueDate?: string | null }) => void;
  dependencies?: TaskDependency[];
}

/** 名称列随可用宽度变化：1280 宽的窗口里，展开全部列后仍放得下一整周。 */
const getNameWidth = (width: number) => (width < 640 ? 120 : width < 900 ? 168 : 220);
const COLUMNS = [
  { key: "start", width: 78 },
  { key: "end", width: 78 },
  { key: "days", width: 70 },
  { key: "progress", width: 60 },
] as const;
const COLUMNS_WIDTH = COLUMNS.reduce((sum, column) => sum + column.width, 0);
/** 再窄日期就看不清了，改为横向滚动。 */
const MIN_DAY_WIDTH: Record<GanttZoom, number> = { week: 36, month: 24 };

type DragMode = "move" | "resize-start" | "resize-end";

export default function TaskGanttView({ tasks, allTasks, projects, onSelect, onUpdateTaskDateRange, dependencies = [] }: Props) {
  const { t, i18n } = useTranslation();
  const [zoom, setZoom] = useState<GanttZoom>("week");
  const [cursor, setCursor] = useState(() => {
    const focusDate = getGanttFocusDate();
    return startOfWeek(focusDate ? new Date(`${focusDate}T00:00:00`) : new Date());
  });
  const [showColumns, setShowColumns] = useState(() => window.innerWidth >= 768);
  const [exporting, setExporting] = useState(false);
  const [width, setWidth] = useState(0);
  const [dragState, setDragState] = useState<{
    taskId: string;
    startX: number;
    /** 被拖动的那一端现在的日期。 */
    date: string;
    diffDays: number;
    mode: DragMode;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(clearGanttFocusDate, []);

  const rows = useMemo(() => buildGanttRows(tasks, allTasks), [tasks, allTasks]);
  const unscheduledTasks = useMemo(() => tasks.filter((task) => !isTaskScheduled(task)), [tasks]);
  const isEmpty = rows.length === 0 && unscheduledTasks.length === 0;

  const days = useMemo(() => buildTimelineDays(cursor, zoom === "week" ? 7 : 30), [cursor, zoom]);
  const locale = i18n.resolvedLanguage || i18n.language || "zh-CN";
  const labels = useMemo(() => ganttDayLabels(days, zoom, locale), [days, zoom, locale]);
  const todayIndex = days.findIndex((day) => isToday(day));

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isEmpty]);

  const nameWidth = getNameWidth(width);
  const tableWidth = nameWidth + (showColumns ? COLUMNS_WIDTH : 0);
  const dayWidth = Math.max(MIN_DAY_WIDTH[zoom], (width - tableWidth) / days.length);
  const chartWidth = dayWidth * days.length;
  const lines = useMemo(() => ganttDependencyLines(rows, days, dayWidth, dependencies), [rows, days, dayWidth, dependencies]);

  const handlePrev = useCallback(() => {
    setCursor((prev) => (zoom === "week" ? addWeeks(prev, -1) : addMonths(prev, -1)));
  }, [zoom]);

  const handleNext = useCallback(() => {
    setCursor((prev) => (zoom === "week" ? addWeeks(prev, 1) : addMonths(prev, 1)));
  }, [zoom]);

  const handleToday = useCallback(() => {
    setCursor(startOfWeek(new Date()));
  }, []);

  const handleDragStart = useCallback((taskId: string, e: React.MouseEvent, mode: DragMode = "move") => {
    if (e.button !== 0) return;
    const task = tasks.find((item) => item.id === taskId);
    const date = task && (mode === "resize-end" ? getTaskEndDate(task) : getTaskStartDate(task));
    if (!date) return;
    setDragState({ taskId, startX: e.clientX, date, diffDays: 0, mode });
    e.preventDefault();
  }, [tasks]);

  const handleDragMove = useCallback((e: React.MouseEvent) => {
    if (!dragState) return;
    const diffDays = Math.round((e.clientX - dragState.startX) / dayWidth);
    if (diffDays === dragState.diffDays) return;
    setDragState((prev) => prev ? { ...prev, diffDays } : null);
  }, [dragState, dayWidth]);

  const handleDragEnd = useCallback(() => {
    if (!dragState) return;
    const { taskId, date, diffDays, mode } = dragState;
    const task = diffDays !== 0 && tasks.find((item) => item.id === taskId);
    if (task) {
      const targetDate = format(addDays(new Date(`${date}T00:00:00`), diffDays), "yyyy-MM-dd");
      const result = mode === "move"
        ? moveTaskDateRange(task, targetDate)
        : resizeTaskDateRange(task, mode === "resize-start" ? "start" : "end", targetDate);
      if (result) onUpdateTaskDateRange(taskId, result);
    }
    setDragState(null);
  }, [dragState, tasks, onUpdateTaskDateRange]);

  const getProjectColor = useCallback((projectId: string | null) => {
    if (!projectId) return "#6b7280";
    const project = projects.find((p) => p.id === projectId);
    return project?.color || "#6b7280";
  }, [projects]);

  const getBarColor = useCallback((task: Task) => {
    const isOverdue = !task.isCompleted && task.dueDate && isBefore(new Date(task.dueDate + "T23:59:59"), new Date());
    return isOverdue ? "#ef4444" : getProjectColor(task.projectId);
  }, [getProjectColor]);

  const handleExport = async () => {
    setExporting(true);
    try {
      const svg = buildGanttExportSvg({
        title: t("tasks.gantt.exportTitle"),
        columns: {
          name: t("tasks.gantt.columns.name"), start: t("tasks.gantt.columns.start"), end: t("tasks.gantt.columns.end"),
          days: t("tasks.gantt.columns.days"), progress: t("tasks.gantt.columns.progress"),
        },
        rows, days, zoom, labels, dependencies, todayIndex,
        colorOf: (row) => getBarColor(row.task),
      });
      const blob = await svgToPngBlob(svg, "gantt-png", ganttProvenance(rows));
      await saveExportFile(blob, `nowen-gantt-${format(days[0], "yyyyMMdd")}-${format(days[days.length - 1], "yyyyMMdd")}.png`);
    } catch (error) {
      console.error("Failed to export the gantt chart:", error);
      toast.error(t("tasks.gantt.exportFailed"));
    } finally {
      setExporting(false);
    }
  };

  const cells = (row: GanttRow) => ({ start: row.startDate, end: row.endDate, days: String(row.days), progress: `${row.progress}%` });
  const columnsLabel = t(showColumns ? "tasks.gantt.hideColumns" : "tasks.gantt.showColumns");
  const toolButtonClass = "inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-tx-secondary transition-all hover:bg-app-hover hover:text-tx-primary disabled:opacity-40";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-gradient-to-br from-app-surface/90 via-app-surface to-indigo-500/[0.03]">
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between px-4 md:px-6 py-2 border-b border-app-border/75 bg-app-surface/80 backdrop-blur-xl">
        <div className="my-1 mr-2 inline-flex items-center gap-1 rounded-xl border border-app-border/75 bg-app-bg/80 p-1 shadow-sm">
          <button onClick={handlePrev} className="px-2.5 py-1 text-xs font-medium rounded-lg text-tx-secondary hover:bg-app-hover hover:text-tx-primary transition-all">{t("tasks.gantt.prev")}</button>
          <button onClick={handleToday} className="px-2.5 py-1 text-xs font-semibold rounded-lg text-accent-primary hover:bg-accent-primary/10 transition-all">{t("tasks.gantt.today")}</button>
          <button onClick={handleNext} className="px-2.5 py-1 text-xs font-medium rounded-lg text-tx-secondary hover:bg-app-hover hover:text-tx-primary transition-all">{t("tasks.gantt.next")}</button>
        </div>
        <div className="my-1 inline-flex items-center gap-1 rounded-xl border border-app-border/75 bg-app-bg/80 p-1 shadow-sm">
          <button onClick={() => setZoom("week")} className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all ${zoom === "week" ? "bg-app-surface text-accent-primary shadow-sm ring-1 ring-accent-primary/20" : "text-tx-tertiary hover:text-tx-primary"}`}>{t("tasks.gantt.week")}</button>
          <button onClick={() => setZoom("month")} className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all ${zoom === "month" ? "bg-app-surface text-accent-primary shadow-sm ring-1 ring-accent-primary/20" : "text-tx-tertiary hover:text-tx-primary"}`}>{t("tasks.gantt.month")}</button>
          <button type="button" onClick={() => setShowColumns((value) => !value)} aria-label={columnsLabel} title={columnsLabel} className={toolButtonClass}>
            {showColumns ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
          </button>
          <button type="button" onClick={() => void handleExport()} disabled={rows.length === 0 || exporting} aria-label={t("tasks.gantt.exportPng")} title={t("tasks.gantt.exportPng")} className={toolButtonClass}>
            {exporting ? <Loader2 size={15} className="animate-spin" /> : <ImageDown size={15} />}
          </button>
        </div>
      </div>

      {/* Main content */}
      {isEmpty ? (
        <TaskEmptyState type="no-scheduled" />
      ) : (
        <div
          ref={scrollRef}
          className="relative min-h-0 flex-1 overflow-auto"
          onMouseMove={handleDragMove}
          onMouseUp={handleDragEnd}
          onMouseLeave={handleDragEnd}
        >
          <div className="relative" style={{ width: tableWidth + chartWidth }}>
            {/* 表头 */}
            <div className="sticky top-0 z-20 flex h-11 border-b border-app-border bg-app-surface text-xs">
              <div className="sticky left-0 z-10 flex shrink-0 items-center truncate border-r border-app-border bg-app-surface px-3 font-semibold text-tx-secondary" style={{ width: nameWidth }}>
                {t("tasks.gantt.columns.name")}
              </div>
              {showColumns && COLUMNS.map(({ key, width: columnWidth }) => (
                <div key={key} className="flex shrink-0 items-center justify-center border-r border-app-border/50 font-semibold text-tx-secondary" style={{ width: columnWidth }}>
                  {t(`tasks.gantt.columns.${key}`)}
                </div>
              ))}
              {labels.map((label, index) => (
                <div
                  key={index}
                  className={cn("shrink-0 whitespace-nowrap border-r border-app-border/50 py-1.5 text-center leading-4", index === todayIndex && "bg-indigo-500/[0.08]")}
                  style={{ width: dayWidth }}
                >
                  <div className={index === todayIndex ? "font-bold text-accent-primary" : "text-tx-secondary"}>{label.top}</div>
                  <div className="text-[10px] text-tx-tertiary">{label.bottom}</div>
                </div>
              ))}
            </div>

            <div className="relative">
              {rows.map((row) => {
                const { task } = row;
                const bar = ganttBar(row, days, dayWidth);
                const isBlocked = bar && isTaskBlockedByDependency(task.id, dependencies, tasks);
                const scheduleWarning = bar && getDependencyScheduleWarnings(task.id, dependencies, tasks);
                const drag = dragState?.taskId === task.id ? dragState : null;
                const offset = drag ? drag.diffDays * dayWidth : 0;
                const left = bar ? bar.x + (drag?.mode === "resize-end" ? 0 : offset) : 0;
                const barWidth = bar ? Math.max(dayWidth, bar.width + (drag?.mode === "resize-end" ? offset : drag?.mode === "resize-start" ? -offset : 0)) : 0;
                const roundedClass = bar ? `${bar.clippedStart ? "rounded-l-none" : "rounded-l-lg"} ${bar.clippedEnd ? "rounded-r-none" : "rounded-r-lg"}` : "";
                const values = cells(row);
                return (
                  <div
                    key={task.id}
                    data-task-context-id={task.id}
                    tabIndex={0}
                    className="group flex border-b border-app-border/55"
                    style={{ height: GANTT_ROW_HEIGHT }}
                  >
                    <div className="sticky left-0 z-10 shrink-0 border-r border-app-border bg-app-surface" style={{ width: nameWidth }}>
                      <div
                        className="flex h-full cursor-pointer items-center pr-2 transition-colors group-hover:bg-app-hover"
                        style={{ paddingLeft: 12 + Math.min(row.depth, 6) * 12, opacity: task.isCompleted ? 0.5 : 1 }}
                        onClick={() => onSelect(task)}
                        title={task.title}
                      >
                        <div className="mr-2 h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white/40 dark:ring-black/20" style={{ backgroundColor: getProjectColor(task.projectId) }} />
                        <span className="min-w-0 truncate text-sm font-medium text-tx-primary">{task.title}</span>
                        {task.priority === 3 && <span className="ml-auto pl-1 text-xs text-rose-500">&#x25cf;</span>}
                      </div>
                    </div>
                    {showColumns && COLUMNS.map(({ key, width: columnWidth }) => (
                      <div
                        key={key}
                        data-gantt-cell={key}
                        className="flex shrink-0 cursor-pointer items-center justify-center border-r border-app-border/50 text-xs tabular-nums text-tx-secondary transition-colors group-hover:bg-app-hover"
                        style={{ width: columnWidth, opacity: task.isCompleted ? 0.5 : 1 }}
                        onClick={() => onSelect(task)}
                      >
                        {values[key]}
                      </div>
                    ))}
                    <div className="relative shrink-0 overflow-hidden" style={{ width: chartWidth }}>
                      {bar && (
                        <div
                          data-gantt-bar={task.id}
                          className={`absolute top-1 h-6 cursor-grab active:cursor-grabbing shadow-sm transition-shadow hover:shadow-md ${roundedClass}`}
                          style={{ left, width: barWidth, backgroundColor: getBarColor(task), opacity: task.isCompleted ? 0.4 : 0.88 }}
                          onMouseDown={(e) => handleDragStart(task.id, e, "move")}
                          onClick={() => onSelect(task)}
                          title={`${task.title} · ${values.progress}` + (isBlocked ? " (" + t("tasks.dependencies.blocked") + ")" : "") + (scheduleWarning ? " (" + t("tasks.dependencies.suggestReschedule") + ")" : "")}
                        >
                          {bar.progressWidth > 0 && (
                            <div
                              data-gantt-progress
                              className={cn("pointer-events-none absolute inset-y-0 left-0 bg-black/30", roundedClass, bar.progressWidth < bar.width && "!rounded-r-none border-r-2 border-white/80")}
                              style={{ width: `${(bar.progressWidth / bar.width) * 100}%` }}
                            />
                          )}
                          {isBlocked && !task.isCompleted && (
                            <div className="absolute -top-1 -left-1 w-3.5 h-3.5 rounded-full bg-amber-500 flex items-center justify-center shadow-sm" title={t("tasks.dependencies.blockedByIncomplete")}>
                              <svg viewBox="0 0 12 12" className="w-2 h-2 fill-white"><path d="M8.5 5V3.5a2.5 2.5 0 0 0-5 0V5H2.5A1.5 1.5 0 0 0 1 6.5v4A1.5 1.5 0 0 0 2.5 12h7a1.5 1.5 0 0 0 1.5-1.5v-4A1.5 1.5 0 0 0 9.5 5H8.5zM4 3.5a1.5 1.5 0 1 1 3 0V5H4V3.5z"/></svg>
                            </div>
                          )}
                          {/* Left resize handle */}
                          <div
                            className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize opacity-0 hover:opacity-100 bg-white/35 rounded-l-lg"
                            onMouseDown={(e) => { e.stopPropagation(); handleDragStart(task.id, e, "resize-start"); }}
                          />
                          {/* Right resize handle */}
                          <div
                            className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize opacity-0 hover:opacity-100 bg-white/35 rounded-r-lg"
                            onMouseDown={(e) => { e.stopPropagation(); handleDragStart(task.id, e, "resize-end"); }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Today column indicator */}
              {todayIndex >= 0 && (
                <div className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-indigo-500/40" style={{ left: tableWidth + todayIndex * dayWidth }} />
              )}

              {/* Dependency lines */}
              {lines.length > 0 && (
                <svg className="pointer-events-none absolute top-0" style={{ left: tableWidth }} width={chartWidth} height={rows.length * GANTT_ROW_HEIGHT}>
                  <defs>
                    <marker id="task-gantt-arrow" markerWidth="6" markerHeight="4" refX="6" refY="2" orient="auto">
                      <polygon points="0 0, 6 2, 0 4" className="fill-accent-primary" />
                    </marker>
                  </defs>
                  {lines.map(({ id, points, done }) => (
                    <polyline
                      key={id}
                      points={points.map((point) => `${point.x},${point.y}`).join(" ")}
                      fill="none"
                      className="stroke-accent-primary"
                      strokeWidth="1.5"
                      opacity={done ? 0.35 : 0.8}
                      markerEnd="url(#task-gantt-arrow)"
                    />
                  ))}
                </svg>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Unscheduled tasks */}
      {unscheduledTasks.length > 0 && (
        <div className="max-h-[35%] shrink-0 overflow-y-auto border-t border-app-border/75 bg-app-surface/75 backdrop-blur-md p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-tx-secondary mb-2.5">{t("tasks.gantt.unscheduled")}</h3>
          <div className="flex flex-wrap gap-2">
            {unscheduledTasks.map((task) => (
              <div key={task.id} data-task-context-id={task.id} tabIndex={0} className="inline-flex items-center gap-1 rounded-xl border border-app-border/75 bg-app-bg/85 p-1 shadow-sm">
                <button onClick={() => onSelect(task)} className="px-2 py-1 text-xs font-medium rounded-lg hover:bg-app-hover text-tx-primary transition-colors">
                  {task.title}
                </button>
                <button
                  onClick={() => {
                    const today = format(new Date(), "yyyy-MM-dd");
                    onUpdateTaskDateRange(task.id, { startDate: today, dueDate: today });
                  }}
                  className="px-2 py-1 text-[10px] font-semibold rounded-lg bg-indigo-500/12 text-accent-primary hover:bg-indigo-500/20 transition-colors"
                  title={t("tasks.gantt.scheduleToday")}
                >
                  {t("tasks.gantt.scheduleToday")}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
