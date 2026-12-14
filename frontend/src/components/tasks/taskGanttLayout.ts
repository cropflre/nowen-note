import type { Task, TaskDependency } from "@/types";
import { buildTaskRowIndex, getDependencyLinePoints } from "./taskDependencyUtils";
import { getTaskDurationDays, getTaskEndDate, getTaskStartDate, getVisibleTaskBar, isTaskScheduled } from "./taskGanttUtils";
import { buildTaskTree, type TaskTreeNode } from "./taskProgress";

/** 与 getDependencyLinePoints 里的行高一致；左边表格和右边时间条共用，保证对齐。 */
export const GANTT_ROW_HEIGHT = 32;

export type GanttZoom = "week" | "month";

export interface GanttRow {
  task: Task;
  depth: number;
  startDate: string;
  endDate: string;
  /** 含首尾两天。 */
  days: number;
  /** 0–100，只计算不保存。 */
  progress: number;
}

/** 已完成 100%；有子任务时是已完成子任务的占比；否则 0%。 */
function taskProgress(task: Task, children: Task[]): number {
  if (task.isCompleted) return 100;
  if (children.length === 0) return 0;
  const completed = children.filter((child) => child.isCompleted).length;
  return completed === children.length ? 100 : Math.min(99, Math.round((completed / children.length) * 100));
}

/** 有日期的任务按父子顺序排成行。allTasks 用来算进度：筛选后看不到的子任务也要算进去。 */
export function buildGanttRows(tasks: Task[], allTasks: Task[] = tasks): GanttRow[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const childrenOf = new Map<string, Task[]>();
  for (const task of allTasks) {
    if (!task.parentId) continue;
    const siblings = childrenOf.get(task.parentId);
    if (siblings) siblings.push(task);
    else childrenOf.set(task.parentId, [task]);
  }
  const rows: GanttRow[] = [];
  const visit = (nodes: TaskTreeNode[], depth: number) => {
    for (const node of nodes) {
      const task = byId.get(node.id)!;
      rows.push({
        task,
        depth,
        startDate: getTaskStartDate(task)!,
        endDate: getTaskEndDate(task)!,
        days: getTaskDurationDays(task),
        progress: taskProgress(task, childrenOf.get(task.id) || []),
      });
      visit(node.children, depth + 1);
    }
  };
  visit(buildTaskTree(tasks.filter(isTaskScheduled)), 0);
  return rows;
}

export interface GanttBar {
  x: number;
  width: number;
  /** 从可见部分的左边算起。 */
  progressWidth: number;
  clippedStart: boolean;
  clippedEnd: boolean;
}

export function ganttBar(row: GanttRow, days: Date[], dayWidth: number): GanttBar | null {
  const bar = getVisibleTaskBar(row.task, days);
  if (!bar) return null;
  // 完成的长度按整条时间条算，再减去窗口左边看不到的天数。
  const hiddenDays = bar.clippedStart
    ? Math.round((days[0].getTime() - new Date(`${row.startDate}T00:00:00`).getTime()) / 86400000)
    : 0;
  const doneDays = (row.days * row.progress) / 100 - hiddenDays;
  return {
    x: bar.left * dayWidth,
    width: bar.width * dayWidth,
    progressWidth: Math.max(0, Math.min(bar.width, doneDays)) * dayWidth,
    clippedStart: bar.clippedStart,
    clippedEnd: bar.clippedEnd,
  };
}

export interface GanttDependencyLine {
  id: string;
  points: { x: number; y: number }[];
  /** 两端都已完成。 */
  done: boolean;
}

const LINE_GAP = 8;
/** 箭头的长度，加上一点直线段。 */
const ARROW_ROOM = 10;

export function ganttDependencyLines(rows: GanttRow[], days: Date[], dayWidth: number, dependencies: TaskDependency[]): GanttDependencyLine[] {
  const rowIndex = buildTaskRowIndex(rows.map((row) => row.task));
  const lines: GanttDependencyLine[] = [];
  for (const dependency of dependencies) {
    const from = rowIndex.get(dependency.predecessorTaskId);
    const to = rowIndex.get(dependency.successorTaskId);
    if (from === undefined || to === undefined) continue;
    const fromBar = ganttBar(rows[from], days, dayWidth);
    const toBar = ganttBar(rows[to], days, dayWidth);
    if (!fromBar || !toBar) continue;
    let points = getDependencyLinePoints(
      { left: fromBar.x, width: fromBar.width, row: from },
      { left: toBar.x, width: toBar.width, row: to },
    );
    const start = points[0];
    const end = points[points.length - 1];
    if (end.x - start.x < LINE_GAP * 2) {
      // 后续任务紧接着或更早开始：直接拐弯会从时间条里面倒着进去，改为从两行之间绕到它的左边。
      const turnX = Math.min(start.x + LINE_GAP, days.length * dayWidth);
      const endX = Math.max(end.x, ARROW_ROOM);
      const enterX = Math.max(0, end.x - LINE_GAP);
      const betweenY = start.y + (to > from ? GANTT_ROW_HEIGHT / 2 : -GANTT_ROW_HEIGHT / 2);
      points = [
        start,
        { x: turnX, y: start.y },
        { x: turnX, y: betweenY },
        { x: enterX, y: betweenY },
        { x: enterX, y: end.y },
        { x: endX, y: end.y },
      ];
    }
    lines.push({ id: dependency.id, points, done: Boolean(rows[from].task.isCompleted && rows[to].task.isCompleted) });
  }
  return lines;
}

export interface GanttDayLabel {
  top: string;
  bottom: string;
}

/** 周视图：星期 + 月/日；月视图：几号，月份只在开头和每月 1 号显示。 */
export function ganttDayLabels(days: Date[], zoom: GanttZoom, locale: string): GanttDayLabel[] {
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const monthDay = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" });
  const month = new Intl.DateTimeFormat(locale, { month: "short" });
  return days.map((day, index) => zoom === "week"
    ? { top: weekday.format(day), bottom: monthDay.format(day) }
    : { top: String(day.getDate()), bottom: index === 0 || day.getDate() === 1 ? month.format(day) : "" });
}
