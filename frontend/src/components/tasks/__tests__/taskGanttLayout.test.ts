import { describe, expect, it } from "vitest";
import type { Task, TaskDependency } from "@/types";
import { buildTimelineDays } from "../taskGanttUtils";
import { buildGanttRows, ganttBar, ganttDayLabels, ganttDependencyLines } from "../taskGanttLayout";

const task = (id: string, extra: Partial<Task> = {}) => ({
  id, title: id, userId: "u", workspaceId: null, isCompleted: 0, parentId: null, startDate: "2026-12-07", dueDate: "2026-12-07", ...extra,
}) as Task;
const link = (predecessorTaskId: string, successorTaskId: string) => ({ id: `${predecessorTaskId}-${successorTaskId}`, predecessorTaskId, successorTaskId }) as TaskDependency;
// 2026-12-06（周日）到 12-12（周六）
const week = buildTimelineDays(new Date(2026, 11, 6), 7);

describe("甘特图行", () => {
  it("子任务排在父任务下面并缩进，同级保持原顺序", () => {
    const rows = buildGanttRows([
      task("b"), task("a-2", { parentId: "a" }), task("a"), task("a-1", { parentId: "a" }), task("a-2-1", { parentId: "a-2" }),
    ]);
    expect(rows.map((row) => [row.task.id, row.depth])).toEqual([["b", 0], ["a", 0], ["a-2", 1], ["a-2-1", 2], ["a-1", 1]]);
  });

  it("没有日期的任务不进表格，它的子任务仍然显示", () => {
    const rows = buildGanttRows([task("a", { startDate: null, dueDate: null }), task("a-1", { parentId: "a" })]);
    expect(rows.map((row) => [row.task.id, row.depth])).toEqual([["a-1", 0]]);
  });

  it("给出开始、结束和含首尾的天数，只有一个日期时按当天算", () => {
    const rows = buildGanttRows([
      task("range", { startDate: "2026-12-07T09:30", dueDate: "2026-12-11" }),
      task("due-only", { startDate: null, dueDate: "2026-12-09" }),
    ]);
    expect(rows.map(({ startDate, endDate, days }) => [startDate, endDate, days])).toEqual([
      ["2026-12-07", "2026-12-11", 5],
      ["2026-12-09", "2026-12-09", 1],
    ]);
  });

  it("进度：已完成 100%，有子任务按已完成子任务占比，否则 0%", () => {
    const rows = buildGanttRows([
      task("done", { isCompleted: 1 }),
      task("parent"), task("c1", { parentId: "parent", isCompleted: 1 }), task("c2", { parentId: "parent" }), task("c3", { parentId: "parent" }),
      task("plain"),
    ]);
    const progress = Object.fromEntries(rows.map((row) => [row.task.id, row.progress]));
    expect(progress).toEqual({ done: 100, parent: 33, c1: 100, c2: 0, c3: 0, plain: 0 });
  });

  it("已完成的父任务是 100%，不看子任务；还有子任务没完成时不显示 100%", () => {
    const children = Array.from({ length: 300 }, (_, index) => task(`c${index}`, { parentId: "many", isCompleted: index === 0 ? 0 : 1 }));
    const rows = buildGanttRows([task("closed", { isCompleted: 1 }), task("open", { parentId: "closed" }), task("many"), ...children]);
    const progress = new Map(rows.map((row) => [row.task.id, row.progress]));
    expect(progress.get("closed")).toBe(100);
    expect(progress.get("many")).toBe(99);
  });

  it("筛选后看不到的子任务、没有日期的子任务也计入进度", () => {
    const parent = task("parent");
    const visibleChild = task("c1", { parentId: "parent", isCompleted: 1 });
    const hiddenChild = task("c2", { parentId: "parent", startDate: null, dueDate: null });
    const rows = buildGanttRows([parent, visibleChild], [parent, visibleChild, hiddenChild]);
    expect(rows.map((row) => row.task.id)).toEqual(["parent", "c1"]);
    expect(rows[0].progress).toBe(50);
  });
});

describe("时间条", () => {
  const bar = (extra: Partial<Task>, children: Task[] = []) => {
    const parent = task("p", extra);
    return ganttBar(buildGanttRows([parent], [parent, ...children])[0], week, 40);
  };

  it("按像素给出位置，窗口外的任务没有时间条", () => {
    expect(bar({ startDate: "2026-12-07", dueDate: "2026-12-09" })).toMatchObject({ x: 40, width: 120, progressWidth: 0 });
    expect(bar({ startDate: "2027-02-01", dueDate: "2027-02-03" })).toBeNull();
  });

  it("按整条时间条算完成的长度", () => {
    const children = [task("c1", { parentId: "p", isCompleted: 1 }), task("c2", { parentId: "p" })];
    expect(bar({ startDate: "2026-12-07", dueDate: "2026-12-10" }, children)).toMatchObject({ x: 40, width: 160, progressWidth: 80 });
    expect(bar({ startDate: "2026-12-07", dueDate: "2026-12-10", isCompleted: 1 })).toMatchObject({ width: 160, progressWidth: 160 });
  });

  it("开头被窗口截掉时，只画窗口内看得到的完成部分", () => {
    const half = [task("c1", { parentId: "p", isCompleted: 1 }), task("c2", { parentId: "p" })];
    // 12-02 到 12-09 共 8 天，完成 4 天（到 12-05），都在窗口左边之外。
    expect(bar({ startDate: "2026-12-02", dueDate: "2026-12-09" }, half)).toMatchObject({ x: 0, width: 160, progressWidth: 0, clippedStart: true });
    // 12-04 到 12-11 共 8 天，完成 4 天（到 12-07），窗口内露出 12-06、12-07 两天。
    expect(bar({ startDate: "2026-12-04", dueDate: "2026-12-11" }, half)).toMatchObject({ x: 0, width: 240, progressWidth: 80 });
    // 结尾被截掉：12-10 到 12-17 共 8 天，完成 4 天，窗口内只剩 3 天，全部算完成。
    expect(bar({ startDate: "2026-12-10", dueDate: "2026-12-17" }, half)).toMatchObject({ x: 160, width: 120, progressWidth: 120, clippedEnd: true });
  });
});

describe("依赖线", () => {
  const lines = (tasks: Task[], dependencies: TaskDependency[], dayWidth = 40) =>
    ganttDependencyLines(buildGanttRows(tasks), week, dayWidth, dependencies);

  it("中间有空档时沿用原来的折线：从前置右边中点到后续左边中点", () => {
    const [line] = lines([task("a"), task("b", { startDate: "2026-12-10", dueDate: "2026-12-11" })], [link("a", "b")]);
    expect(line.points).toEqual([{ x: 80, y: 16 }, { x: 88, y: 16 }, { x: 88, y: 48 }, { x: 160, y: 48 }]);
  });

  it("后续紧接着或早于前置时绕到两行之间，从左边进入后续任务", () => {
    for (const startDate of ["2026-12-08", "2026-12-07"]) {
      const [line] = lines([task("a"), task("b", { startDate, dueDate: "2026-12-11" })], [link("a", "b")]);
      const startX = startDate === "2026-12-08" ? 80 : 40;
      expect(line.points[0]).toEqual({ x: 80, y: 16 });
      expect(line.points.slice(-2)).toEqual([{ x: startX - 8, y: 48 }, { x: startX, y: 48 }]);
      expect(line.points[2].y).toBe(32);
    }
  });

  it("后续任务排在上面时从下往上画", () => {
    const [line] = lines([task("b", { startDate: "2026-12-08", dueDate: "2026-12-11" }), task("a")], [link("a", "b")]);
    expect(line.points[0]).toEqual({ x: 80, y: 48 });
    expect(line.points[2].y).toBe(32);
    expect(line.points[line.points.length - 1]).toEqual({ x: 80, y: 16 });
  });

  it("后续任务贴着窗口左边时箭头仍在窗口内", () => {
    const tasks = [task("a", { startDate: "2026-12-06", dueDate: "2026-12-06" }), task("b", { startDate: "2026-12-06", dueDate: "2026-12-08" })];
    const [line] = lines(tasks, [link("a", "b")]);
    expect(Math.min(...line.points.map((point) => point.x))).toBeGreaterThanOrEqual(0);
    const [before, end] = line.points.slice(-2);
    expect(end.x - before.x).toBeGreaterThanOrEqual(8);
  });

  it("有一端不在窗口内或没有日期时不画", () => {
    const tasks = [task("a"), task("far", { startDate: "2027-02-01", dueDate: "2027-02-01" }), task("none", { startDate: null, dueDate: null })];
    expect(lines(tasks, [link("a", "far"), link("a", "none"), link("missing", "a")])).toEqual([]);
  });

  it("两端都完成时标出来，好让线变淡", () => {
    const tasks = [task("a", { isCompleted: 1 }), task("b", { startDate: "2026-12-10", dueDate: "2026-12-10", isCompleted: 1 }), task("c", { startDate: "2026-12-11", dueDate: "2026-12-11" })];
    expect(lines(tasks, [link("a", "b"), link("b", "c")]).map((line) => line.done)).toEqual([true, false]);
  });
});

describe("日期表头", () => {
  it("周视图显示当前语言的星期和日期", () => {
    const zh = ganttDayLabels(week, "week", "zh-CN");
    expect(zh[1].top).toMatch(/一$/);
    expect(zh[1].bottom).toBe("12/7");
    expect(ganttDayLabels(week, "week", "en")[1].top).toBe("Mon");
  });

  it("月视图每天只显示几号，月份只在开头和每月 1 号出现", () => {
    const days = buildTimelineDays(new Date(2026, 11, 20), 30);
    const labels = ganttDayLabels(days, "month", "en");
    expect(labels.slice(0, 2)).toEqual([{ top: "20", bottom: "Dec" }, { top: "21", bottom: "" }]);
    expect(labels.filter((label) => label.bottom).map((label) => [label.top, label.bottom])).toEqual([["20", "Dec"], ["1", "Jan"]]);
  });
});
