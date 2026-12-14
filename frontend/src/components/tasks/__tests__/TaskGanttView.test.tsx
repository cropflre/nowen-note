// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { Task, TaskDependency } from "@/types";
import TaskGanttView from "../TaskGanttView";

const exported = vi.hoisted(() => ({ svg: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/diagram/exportImage", () => ({
  svgToPngBlob: exported.svg,
  saveExportFile: exported.save,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const task = (id: string, extra: Partial<Task> = {}) => ({
  id, title: id, userId: "u", workspaceId: null, isCompleted: 0, parentId: null, projectId: null, priority: 2, startDate: "2026-12-07", dueDate: "2026-12-07", ...extra,
}) as Task;
/** jsdom 里量不到宽度，名称列按最窄算，一天固定是周视图的最小宽度。 */
const DAY = 36;

let host: HTMLDivElement;
let root: Root;
const onSelect = vi.fn();
const onUpdate = vi.fn();

async function render(tasks: Task[], props: Partial<React.ComponentProps<typeof TaskGanttView>> = {}) {
  await act(async () => {
    root.render(<TaskGanttView tasks={tasks} projects={[]} onSelect={onSelect} onUpdateTaskDateRange={onUpdate} {...props} />);
  });
}
const row = (id: string) => host.querySelector<HTMLElement>(`[data-task-context-id="${id}"]`)!;
const bar = (id: string) => host.querySelector<HTMLElement>(`[data-gantt-bar="${id}"]`);
const button = (name: string) => Array.from(host.querySelectorAll("button")).find((item) => (item.getAttribute("aria-label") || item.textContent) === name)!;
const mouse = (type: string, clientX: number) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX });

async function drag(target: Element, days: number) {
  await act(async () => { target.dispatchEvent(mouse("mousedown", 100)); });
  await act(async () => { target.dispatchEvent(mouse("mousemove", 100 + days * DAY)); });
  await act(async () => { target.dispatchEvent(mouse("mouseup", 100 + days * DAY)); });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 9, 12));
  vi.stubGlobal("innerWidth", 1280);
  await i18n.changeLanguage("zh-CN");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  exported.svg.mockResolvedValue(new Blob(["png"]));
  exported.save.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("任务中心甘特图", () => {
  it("每个任务一行：名称、日期列和时间条在同一行里，窗口外的任务也占一行", async () => {
    await render([
      task("设计", { dueDate: "2026-12-11" }),
      task("远期", { startDate: "2027-03-01", dueDate: "2027-03-02" }),
      task("评审", { parentId: "设计", isCompleted: 1 }),
      task("出图", { parentId: "设计" }),
    ]);
    const rows = Array.from(host.querySelectorAll<HTMLElement>("[data-task-context-id]"));
    expect(rows.map((item) => item.dataset.taskContextId)).toEqual(["设计", "评审", "出图", "远期"]);
    expect(rows.every((item) => item.style.height === "32px")).toBe(true);
    expect(Array.from(row("设计").querySelectorAll("[data-gantt-cell]")).map((cell) => cell.textContent)).toEqual(["2026-12-07", "2026-12-11", "5", "50%"]);
    expect(row("设计").contains(bar("设计"))).toBe(true);
    expect(bar("远期")).toBeNull();
  });

  it("时间条里按进度画出完成部分", async () => {
    await render([task("设计", { dueDate: "2026-12-10" }), task("评审", { parentId: "设计", isCompleted: 1 }), task("出图", { parentId: "设计" })]);
    expect(bar("设计")!.style.width).toBe(`${DAY * 4}px`);
    expect(bar("设计")!.querySelector<HTMLElement>("[data-gantt-progress]")!.style.width).toBe("50%");
    expect(bar("出图")!.querySelector("[data-gantt-progress]")).toBeNull();
  });

  it("进度按未筛选的全部任务算", async () => {
    const parent = task("设计");
    const done = task("评审", { parentId: "设计", isCompleted: 1 });
    await render([parent, done], { allTasks: [parent, done, task("别人的子任务", { parentId: "设计" })] });
    expect(row("设计").querySelector('[data-gantt-cell="progress"]')!.textContent).toBe("50%");
    expect(row("别人的子任务")).toBeNull();
  });

  it("日期列可以收起，手机上默认收起", async () => {
    await render([task("设计")]);
    expect(host.querySelectorAll("[data-gantt-cell]")).toHaveLength(4);
    await act(async () => button("收起日期和进度列").click());
    expect(host.querySelectorAll("[data-gantt-cell]")).toHaveLength(0);
    expect(row("设计").textContent).toContain("设计");

    await act(async () => root.unmount());
    root = createRoot(host);
    vi.stubGlobal("innerWidth", 390);
    await render([task("设计")]);
    expect(host.querySelectorAll("[data-gantt-cell]")).toHaveLength(0);
    await act(async () => button("展开日期和进度列").click());
    expect(host.querySelectorAll("[data-gantt-cell]")).toHaveLength(4);
  });

  it("拖动整条时平移，拖动左右边时只改那一端", async () => {
    await render([task("设计", { startDate: "2026-12-07", dueDate: "2026-12-10" })]);
    const [start, end] = Array.from(bar("设计")!.querySelectorAll(".cursor-ew-resize"));
    await drag(bar("设计")!, 2);
    expect(onUpdate).toHaveBeenLastCalledWith("设计", { startDate: "2026-12-09", dueDate: "2026-12-12" });
    await drag(start, 1);
    expect(onUpdate).toHaveBeenLastCalledWith("设计", { startDate: "2026-12-08", dueDate: "2026-12-10" });
    await drag(end, 1);
    expect(onUpdate).toHaveBeenLastCalledWith("设计", { startDate: "2026-12-07", dueDate: "2026-12-11" });
    await drag(end, -2);
    expect(onUpdate).toHaveBeenLastCalledWith("设计", { startDate: "2026-12-07", dueDate: "2026-12-08" });
    onUpdate.mockClear();
    await drag(end, -5);
    await drag(bar("设计")!, 0);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("依赖线画在时间条那一侧，两端坐标落在时间条上", async () => {
    await render(
      [task("设计"), task("开发", { startDate: "2026-12-10", dueDate: "2026-12-11" })],
      { dependencies: [{ id: "d", predecessorTaskId: "设计", successorTaskId: "开发" } as TaskDependency] },
    );
    const svg = host.querySelector<SVGSVGElement>("svg[height='64']")!;
    expect(svg.style.left).toBe(`${120 + 286}px`);
    expect(svg.querySelector("polyline")!.getAttribute("points")).toBe("72,16 80,16 80,48 144,48");
  });

  it("导出当前窗口的 PNG，失败时提示", async () => {
    await render([task("设计")]);
    await act(async () => button("导出 PNG").click());
    expect(exported.svg.mock.calls[0][0].svgContent).toContain("设计");
    expect(exported.save).toHaveBeenCalledWith(expect.any(Blob), "nowen-gantt-20261206-20261212.png");

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    exported.svg.mockRejectedValueOnce(new Error("canvas"));
    await act(async () => button("导出 PNG").click());
    expect(exported.save).toHaveBeenCalledTimes(1);
    expect(button("导出 PNG").disabled).toBe(false);
  });

  it("没有排期任务时不能导出", async () => {
    await render([task("没有日期", { startDate: null, dueDate: null })]);
    expect(button("导出 PNG").disabled).toBe(true);
    await act(async () => button("设为今天").click());
    expect(onUpdate).toHaveBeenCalledWith("没有日期", { startDate: "2026-12-09", dueDate: "2026-12-09" });
  });
});
