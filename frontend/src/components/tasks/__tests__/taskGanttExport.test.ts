import { describe, expect, it } from "vitest";
import type { Task, TaskDependency } from "@/types";
import { createAiProvenance, markAiMarkdown } from "@/lib/aiContentProvenance";
import { buildTimelineDays } from "../taskGanttUtils";
import { buildGanttRows, ganttDayLabels } from "../taskGanttLayout";
import { buildGanttExportSvg } from "../taskGanttExport";

const task = (id: string, extra: Partial<Task> = {}) => ({
  id, title: id, userId: "u", workspaceId: null, isCompleted: 0, parentId: null, startDate: "2026-12-07", dueDate: "2026-12-07", ...extra,
}) as Task;
const days = buildTimelineDays(new Date(2026, 11, 6), 7);
const columns = { name: "任务名称", start: "开始", end: "结束", days: "时长（天）", progress: "进度" };

function render(tasks: Task[], options: { dependencies?: TaskDependency[]; color?: string; todayIndex?: number } = {}) {
  const result = buildGanttExportSvg({
    title: "甘特图", columns, days, zoom: "week",
    rows: buildGanttRows(tasks),
    labels: ganttDayLabels(days, "week", "zh-CN"),
    dependencies: options.dependencies || [],
    colorOf: () => options.color || "#6366f1",
    todayIndex: options.todayIndex ?? -1,
  });
  const xml = new DOMParser().parseFromString(result.svgContent, "image/svg+xml");
  expect(xml.querySelector("parsererror")).toBeNull();
  return { ...result, xml, texts: Array.from(xml.querySelectorAll("text")).map((node) => node.textContent) };
}

describe("甘特图导出图片", () => {
  it("包含时间范围、表头和每一行的开始、结束、天数、进度", () => {
    const { texts } = render([
      task("设计", { startDate: "2026-12-07", dueDate: "2026-12-11" }),
      task("出图 <1>", { parentId: "设计", isCompleted: 1 }),
      task("评审", { parentId: "设计" }),
    ]);
    expect(texts).toEqual(expect.arrayContaining(["甘特图", "2026-12-06 – 2026-12-12", ...Object.values(columns), "12/7"]));
    expect(texts).toEqual(expect.arrayContaining(["设计", "2026-12-07", "2026-12-11", "5", "50%", "出图 <1>", "100%", "评审", "0%"]));
  });

  it("窗口外的任务也列在表格里，只是没有时间条", () => {
    const { xml, texts } = render([task("近"), task("远", { startDate: "2027-02-01", dueDate: "2027-02-03" })]);
    expect(texts).toEqual(expect.arrayContaining(["近", "远", "2027-02-01"]));
    expect(xml.querySelectorAll("[data-gantt-bar]")).toHaveLength(1);
  });

  it("时间条里画出完成部分，并画依赖线", () => {
    const { xml } = render(
      [task("a", { dueDate: "2026-12-08" }), task("a1", { parentId: "a", isCompleted: 1 }), task("a2", { parentId: "a" }), task("b", { startDate: "2026-12-10", dueDate: "2026-12-10" })],
      { dependencies: [{ id: "d", predecessorTaskId: "a", successorTaskId: "b" } as TaskDependency] },
    );
    const bar = xml.querySelector('[data-gantt-bar="a"]')!;
    const width = Number(bar.querySelector("rect")!.getAttribute("width"));
    expect(Number(bar.querySelector("[data-gantt-progress]")!.getAttribute("width"))).toBeCloseTo(width / 2);
    expect(xml.querySelector('[data-gantt-bar="b"] [data-gantt-progress]')).toBeNull();
    expect(xml.querySelectorAll("polyline")).toHaveLength(1);
  });

  it("很长的名称不会压到日期列，图片宽高随内容变化", () => {
    const long = "一个特别长的任务名称".repeat(20);
    const { texts, width, height } = render([task("a", { title: long }), task("b")]);
    const shown = texts.find((text) => text?.startsWith("一个特别长"))!;
    expect(shown.endsWith("…")).toBe(true);
    expect(shown.length).toBeLessThan(long.length);
    const small = render([task("b")]);
    expect(width).toBeGreaterThan(small.width);
    expect(height).toBe(small.height + 32);
  });

  it("任务颜色来自用户数据，不合法的写法不会进入图片", () => {
    const { svgContent } = render([task("a")], { color: '"><script>alert(1)</script>' });
    expect(svgContent).not.toContain("script");
  });

  it("有 AI 生成的任务时带上标识和元数据", () => {
    const provenance = createAiProvenance("gantt-ai");
    const { texts, xml } = render([task("a", { description: markAiMarkdown("", provenance) })]);
    expect(texts).toContain("AI 生成内容");
    expect(xml.querySelector("metadata")?.textContent).toContain("gantt-ai");
    expect(render([task("a")]).svgContent).not.toContain("AIGC");
  });
});
