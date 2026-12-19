import React, { useState, useMemo, useCallback, useRef, useEffect } from "react";
import {
  startOfMonth, endOfMonth, startOfWeek, endOfWeek, addDays,
  format, isSameMonth, isSameDay, isToday, addMonths, subMonths,
} from "date-fns";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { Task } from "@/types";
import { isTaskDateOverdue } from "./DateBadge";
import { getTaskDateKey, moveTaskToDate } from "./taskDateUtils";
import { TitleView } from "./taskTitleTokens";
import { TaskEmptyState } from "./TaskEmptyState";
import { groupCalendarDaysByWeek } from "./taskCalendarLayout";
import { useHolidayCalendar } from "@/hooks/useHolidayCalendar";
import { useElementWidth } from "@/hooks/useElementWidth";
import { HolidayCalendarSettings } from "@/components/calendar/HolidayCalendarSettings";
import { HolidayDayLabel } from "@/components/calendar/HolidayDayLabel";

// Re-export for backward compat
export { getTaskDateKey, moveTaskToDate } from "./taskDateUtils";

/**
 * Layout follows the width the calendar really gets (sidebars and the task detail
 * panel change it), not the device. A day keeps its full task list beside the month
 * only when the seven columns stay readable; otherwise it opens below the month.
 */
export const CALENDAR_SIDE_PANEL_MIN_WIDTH = 920;
/** Narrower calendars show a task count per day instead of task cards. */
export const CALENDAR_TASK_CARDS_MIN_WIDTH = 480;

/** Unified overdue check: supports dueAt-only tasks */
function isCalendarTaskOverdue(task: Task): boolean {
  const dateKey = getTaskDateKey(task);
  return !task.isCompleted && !!dateKey && isTaskDateOverdue(dateKey, task.dueAt);
}

/** Group tasks by date key (YYYY-MM-DD) */
function groupTasksByDate(tasks: Task[]): Map<string, Task[]> {
  const map = new Map<string, Task[]>();
  for (const task of tasks) {
    const key = getTaskDateKey(task);
    if (!key) continue;
    const arr = map.get(key) || [];
    arr.push(task);
    map.set(key, arr);
  }
  return map;
}

export function TaskCalendarView({
  tasks,
  onSelect,
  onMoveTaskDate,
}: {
  tasks: Task[];
  onSelect: (task: Task) => void;
  onMoveTaskDate?: (taskId: string, targetDateKey: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage || i18n.language;
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<Date | null>(new Date());
  const [dayPanelOpen, setDayPanelOpen] = useState(false);
  const [dragOverDate, setDragOverDate] = useState<string | null>(null);
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const dragTaskRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const isMobile = typeof navigator !== "undefined" && /Mobi|Android/i.test(navigator.userAgent);
  const [layoutRef, measuredWidth] = useElementWidth<HTMLDivElement>();
  // Until a real width exists (first paint in tests), keep the full desktop layout.
  const calendarWidth = measuredWidth ?? Number.POSITIVE_INFINITY;
  const showSidePanel = calendarWidth >= CALENDAR_SIDE_PANEL_MIN_WIDTH;
  const showTaskCards = calendarWidth >= CALENDAR_TASK_CARDS_MIN_WIDTH;

  const taskMap = useMemo(() => groupTasksByDate(tasks), [tasks]);

  // The month may need 4, 5 or 6 weeks. A week is one aligned row,
  // but its height now depends on how many task cards that week contains.
  const calendarDays = useMemo(() => {
    const monthStart = startOfMonth(currentMonth);
    const monthEnd = endOfMonth(currentMonth);
    const calStart = startOfWeek(monthStart, { weekStartsOn: 1 });
    const calEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });

    const days: Date[] = [];
    let day = calStart;
    while (day <= calEnd) {
      days.push(day);
      day = addDays(day, 1);
    }
    return days;
  }, [currentMonth]);

  const calendarWeeks = useMemo(() => groupCalendarDaysByWeek(calendarDays), [calendarDays]);
  const holidays = useHolidayCalendar(calendarDays.map((day) => day.getFullYear()));

  const weekDayLabels = useMemo(() => {
    const labels: string[] = [];
    const weekday = new Intl.DateTimeFormat(lang, { weekday: "short" });
    for (let i = 0; i < 7; i++) {
      const d = addDays(startOfWeek(new Date(), { weekStartsOn: 1 }), i);
      labels.push(weekday.format(d));
    }
    return labels;
  }, [lang]);

  const selectedDateKey = selectedDate ? format(selectedDate, "yyyy-MM-dd") : null;
  const selectedDateTasks = useMemo(() => {
    if (!selectedDateKey) return [];
    return taskMap.get(selectedDateKey) || [];
  }, [selectedDateKey, taskMap]);

  const goToToday = useCallback(() => {
    setCurrentMonth(new Date());
    setSelectedDate(new Date());
  }, []);

  // Selecting a day also opens its full task list when it is not shown beside the month.
  const selectDay = useCallback((day: Date) => {
    setSelectedDate(day);
    setDayPanelOpen(true);
  }, []);

  const dayPanelVisible = !showSidePanel && dayPanelOpen && !!selectedDate;

  const closeDayPanel = useCallback(() => {
    setDayPanelOpen(false);
    if (!selectedDateKey) return;
    scrollRef.current
      ?.querySelector<HTMLButtonElement>(`[data-calendar-date="${selectedDateKey}"] [data-calendar-day-button]`)
      ?.focus();
  }, [selectedDateKey]);

  // The day list takes space below the month, so keep the chosen week in view.
  useEffect(() => {
    if (!dayPanelVisible || !selectedDateKey) return;
    const scroller = scrollRef.current;
    const cell = scroller?.querySelector<HTMLElement>(`[data-calendar-date="${selectedDateKey}"]`);
    if (!scroller || !cell) return;
    const view = scroller.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    if (box.bottom > view.bottom) scroller.scrollTop += box.bottom - view.bottom;
    else if (box.top < view.top) scroller.scrollTop -= view.top - box.top;
  }, [dayPanelVisible, selectedDateKey]);

  const MAX_VISIBLE = 3;

  // --- Drag handlers (desktop only) ---
  const handleDragStart = useCallback((e: React.DragEvent, taskId: string) => {
    dragTaskRef.current = taskId;
    setDraggingTaskId(taskId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", taskId);
  }, []);

  const handleDragEnd = useCallback(() => {
    dragTaskRef.current = null;
    setDraggingTaskId(null);
    setDragOverDate(null);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, dateKey: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverDate(dateKey);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragOverDate(null);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent, targetDateKey: string) => {
    e.preventDefault();
    setDragOverDate(null);
    setDraggingTaskId(null);
    const taskId = e.dataTransfer.getData("text/plain") || dragTaskRef.current;
    if (!taskId || !onMoveTaskDate) return;
    onMoveTaskDate(taskId, targetDateKey);
  }, [onMoveTaskDate]);

  const openTaskWithKeyboard = (event: React.KeyboardEvent, task: Task) => {
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(task);
  };

  const navButtonClass = "rounded-lg p-1.5 text-tx-secondary transition-all hover:bg-app-hover hover:text-tx-primary active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary";

  return (
    <div ref={layoutRef} className="flex min-h-0 flex-1 flex-col overflow-hidden bg-gradient-to-br from-transparent via-transparent to-indigo-500/[0.025] dark:to-indigo-500/[0.05]">
      {/* Header: month navigation, back to today and display settings on one line.
          It stays outside the scrolling grid so it never scrolls away or covers dates. */}
      <div data-task-calendar-header="" className="relative z-20 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-app-border/75 bg-app-surface/75 px-3 py-2 backdrop-blur-xl md:px-4">
        <div className="flex items-center gap-0.5 rounded-xl border border-app-border/75 bg-app-bg/80 p-0.5 shadow-sm">
          <button
            type="button"
            onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
            className={navButtonClass}
            aria-label={t("tasks.calendarPrevMonth")}
            title={t("tasks.calendarPrevMonth")}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <h2 aria-live="polite" className="min-w-[104px] px-1 text-center text-sm font-bold tracking-tight text-tx-primary">
            {currentMonth.toLocaleDateString(lang, { year: "numeric", month: "long" })}
          </h2>
          <button
            type="button"
            onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
            className={navButtonClass}
            aria-label={t("tasks.calendarNextMonth")}
            title={t("tasks.calendarNextMonth")}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          onClick={goToToday}
          className="rounded-xl border border-app-border/80 bg-app-surface/85 px-3 py-1.5 text-xs font-semibold text-tx-secondary shadow-sm transition-colors hover:border-accent-primary/40 hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        >
          {t("tasks.calendarBackToToday")}
        </button>
        <div className="ml-auto">
          <HolidayCalendarSettings year={currentMonth.getFullYear()} variant="popover" />
        </div>
      </div>

      {/* Calendar grid + selected date panel */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Grid */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Weekday labels */}
          <div className="grid grid-cols-7 border-b border-app-border/70 bg-app-surface/50 shrink-0">
            {weekDayLabels.map((label, i) => (
              <div key={i} className="text-center text-xs md:text-sm text-tx-tertiary font-semibold py-2">
                {label}
              </div>
            ))}
          </div>

          {/* The weeks are the page's one scroll area. A week grows with its task cards;
              spare height is shared by all weeks without making an empty week as tall as
              a busy one, and every week of a six-week month stays reachable. */}
          <div ref={scrollRef} data-task-calendar-scroll="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="flex min-h-full flex-col">
              {calendarWeeks.map((week) => (
                <div key={format(week[0], "yyyy-MM-dd")} className="grid grow grid-cols-7">
                  {week.map((day) => {
              const dateKey = format(day, "yyyy-MM-dd");
              const dayTasks = taskMap.get(dateKey) || [];
              const inMonth = isSameMonth(day, currentMonth);
              const today = isToday(day);
              const selected = selectedDate ? isSameDay(day, selectedDate) : false;
              const visibleTasks = dayTasks.slice(0, MAX_VISIBLE);
              const overflow = dayTasks.length - MAX_VISIBLE;
              const isDragTarget = dragOverDate === dateKey;

              return (
                <div
                  key={dateKey}
                  data-calendar-date={dateKey}
                  onClick={() => selectDay(day)}
                  onDragOver={isMobile ? undefined : (e) => handleDragOver(e, dateKey)}
                  onDragLeave={isMobile ? undefined : handleDragLeave}
                  onDrop={isMobile ? undefined : (e) => handleDrop(e, dateKey)}
                  className={cn(
                    "min-w-0 flex flex-col border-b border-r border-app-border/50 p-1.5 md:p-2 min-h-[58px] md:min-h-[72px] cursor-pointer transition-colors [container-type:inline-size]",
                    !inMonth && "opacity-30",
                    today && "bg-indigo-500/[0.05]",
                    selected && "bg-accent-primary/10 ring-1 ring-inset ring-accent-primary/35",
                    !selected && !isDragTarget && "hover:bg-app-hover/55",
                    isDragTarget && "bg-accent-primary/15 ring-2 ring-inset ring-accent-primary/45"
                  )}
                >
                  <div className="flex min-w-0 items-center justify-between gap-1 mb-1">
                    {/* The date is the keyboard entry for the day; a click bubbles to the cell. */}
                    <button
                      type="button"
                      data-calendar-day-button=""
                      aria-label={day.toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric", weekday: "long" })}
                      aria-pressed={selected}
                      aria-current={today ? "date" : undefined}
                      className={cn(
                        "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs md:text-sm font-medium leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-1 focus-visible:ring-offset-app-bg",
                        today ? "bg-gradient-to-br from-indigo-600 to-violet-600 text-white font-bold shadow-sm" : "text-tx-secondary"
                      )}
                    >
                      {format(day, "d")}
                    </button>
                    {!showTaskCards && dayTasks.length > 0 && (
                      <span className="rounded-full bg-accent-primary/12 px-1.5 text-[10px] font-semibold tabular-nums text-accent-primary" aria-label={t("tasks.taskCount", { count: dayTasks.length })}>
                        {dayTasks.length}
                      </span>
                    )}
                  </div>

                  <HolidayDayLabel day={holidays.getDay(dateKey)} />

                  {/* Task mini cards */}
                  {showTaskCards && (
                    <div className="flex min-w-0 flex-col gap-1">
                      {visibleTasks.map((task) => {
                        const overdue = isCalendarTaskOverdue(task);
                        return (
                          <div
                            key={task.id}
                            data-task-context-id={task.id}
                            role="button"
                            tabIndex={0}
                            onClick={(e) => { e.stopPropagation(); onSelect(task); }}
                            onKeyDown={(e) => openTaskWithKeyboard(e, task)}
                            draggable={!isMobile}
                            onDragStart={isMobile ? undefined : (e) => handleDragStart(e, task.id)}
                            onDragEnd={isMobile ? undefined : handleDragEnd}
                            className={cn(
                              "min-w-0 rounded-lg border px-1.5 py-1 text-xs md:text-[clamp(11px,11cqw,13px)] leading-4 xl:leading-[18px] cursor-pointer transition-all break-words line-clamp-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                              draggingTaskId === task.id && "opacity-40",
                              task.isCompleted
                                ? "border-transparent line-through text-tx-tertiary bg-app-elevated/50"
                                : overdue
                                  ? "border-rose-500/25 text-rose-600 bg-rose-500/10 dark:text-rose-300 dark:bg-rose-500/12"
                                  : "border-app-border/60 text-tx-primary bg-app-surface/90 shadow-sm hover:border-accent-primary/40 hover:bg-accent-primary/8"
                            )}
                            title={task.title}
                          >
                            {task.title}
                          </div>
                        );
                      })}
                      {overflow > 0 && (
                        // Opens this day's complete list: the click bubbles to the cell.
                        <button
                          type="button"
                          aria-label={t("tasks.calendarShowAllTasks", { count: dayTasks.length })}
                          title={t("tasks.calendarShowAllTasks", { count: dayTasks.length })}
                          className="self-start rounded px-1 text-[11px] font-medium leading-4 text-tx-tertiary transition-colors hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                        >
                          +{overflow}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
                  })}
                </div>
              ))}
            </div>
          </div>

          {/* Narrow calendars: the chosen day's complete list opens below the month.
              It shrinks the month instead of covering it, so the last week stays reachable. */}
          {dayPanelVisible && selectedDate && (
            <section
              data-task-calendar-day-panel="sheet"
              aria-label={t("tasks.calendarDayTasks", { date: selectedDate.toLocaleDateString(lang, { month: "long", day: "numeric", weekday: "long" }) })}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
                e.stopPropagation();
                closeDayPanel();
              }}
              className="flex max-h-[45%] min-h-0 shrink-0 flex-col border-t border-app-border/75 bg-app-surface/95 shadow-[0_-10px_24px_-20px_rgba(15,23,42,0.5)]"
            >
              <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-app-border/60 px-3 py-2">
                <span className="text-xs font-bold text-tx-primary">
                  {selectedDate.toLocaleDateString(lang, { month: "short", day: "numeric", weekday: "short" })}
                </span>
                <span className="rounded-full bg-app-hover px-1.5 py-0.5 text-[10px] font-semibold text-tx-secondary">{t("tasks.taskCount", { count: selectedDateTasks.length })}</span>
                <HolidayDayLabel day={holidays.getDay(format(selectedDate, "yyyy-MM-dd"))} />
                <button
                  type="button"
                  onClick={closeDayPanel}
                  aria-label={t("tasks.calendarCloseDayTasks")}
                  title={t("tasks.calendarCloseDayTasks")}
                  className="ml-auto rounded-lg p-1 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain p-2.5">
                {selectedDateTasks.length === 0 ? (
                  <TaskEmptyState type="no-scheduled" compact />
                ) : selectedDateTasks.map((task) => {
                  const overdue = isCalendarTaskOverdue(task);
                  return (
                    <div
                      key={task.id}
                      data-task-context-id={task.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelect(task)}
                      onKeyDown={(e) => openTaskWithKeyboard(e, task)}
                      draggable={!isMobile}
                      onDragStart={isMobile ? undefined : (e) => handleDragStart(e, task.id)}
                      onDragEnd={isMobile ? undefined : handleDragEnd}
                      className={cn(
                        "flex items-center gap-2 rounded-xl border px-3 py-2 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                        draggingTaskId === task.id && "opacity-40",
                        task.isCompleted ? "opacity-50" : "",
                        overdue ? "border-rose-400/35 bg-rose-500/[0.06]" : "border-app-border/70 bg-app-bg/85 hover:border-accent-primary/40"
                      )}
                    >
                      <span className={cn(
                        "min-w-0 flex-1 text-sm break-words [overflow-wrap:anywhere]",
                        task.isCompleted ? "line-through text-tx-tertiary" : "text-tx-primary"
                      )}>
                        <TitleView title={task.title} compact isCompleted={task.isCompleted === 1} />
                      </span>
                      {task.dueAt && (
                        <span className="shrink-0 font-mono text-[10px] text-tx-tertiary">{task.dueAt.split("T")[1]?.slice(0, 5)}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* Selected date panel beside the month, only when the month keeps enough width. */}
        {showSidePanel && selectedDate && (
          <div data-task-calendar-day-panel="side" className="flex w-[276px] shrink-0 flex-col border-l border-app-border/75 bg-app-surface/80 backdrop-blur-xl overflow-y-auto">
            <div className="px-4 py-3.5 border-b border-app-border/70">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold tracking-tight text-tx-primary">
                  {selectedDate.toLocaleDateString(lang, { month: "short", day: "numeric", weekday: "long" })}
                </span>
                <span className="rounded-full bg-app-hover/85 px-2 py-0.5 text-[11px] font-semibold text-tx-secondary">{t("tasks.taskCount", { count: selectedDateTasks.length })}</span>
              </div>
              <HolidayDayLabel day={holidays.getDay(format(selectedDate, "yyyy-MM-dd"))} />
            </div>
            <div className="flex-1 p-3 space-y-2">
              {selectedDateTasks.length === 0 ? (
                <TaskEmptyState type="no-scheduled" compact />
              ) : selectedDateTasks.map((task) => {
                const overdue = isCalendarTaskOverdue(task);
                return (
                  <div
                    key={task.id}
                    data-task-context-id={task.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelect(task)}
                    onKeyDown={(e) => openTaskWithKeyboard(e, task)}
                    draggable={!isMobile}
                    onDragStart={isMobile ? undefined : (e) => handleDragStart(e, task.id)}
                    onDragEnd={isMobile ? undefined : handleDragEnd}
                    className={cn(
                      "px-3.5 py-2.5 rounded-2xl border cursor-pointer transition-all hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                      draggingTaskId === task.id && "opacity-40",
                      task.isCompleted
                        ? "border-app-border/50 bg-app-elevated/30 opacity-60"
                        : overdue
                          ? "border-rose-400/40 bg-rose-500/[0.06] dark:border-rose-500/35"
                          : "border-app-border/75 bg-app-bg/85 shadow-sm hover:border-accent-primary/40"
                    )}
                  >
                    <span className={cn(
                      "text-sm leading-relaxed break-words [overflow-wrap:anywhere]",
                      task.isCompleted ? "line-through text-tx-tertiary" : "text-tx-primary"
                    )}>
                      <TitleView title={task.title} compact isCompleted={task.isCompleted === 1} />
                    </span>
                    {task.dueAt && (
                      <span className="block font-mono text-[10px] text-tx-tertiary mt-1">
                        {task.dueAt.split("T")[1]?.slice(0, 5) || ""}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
