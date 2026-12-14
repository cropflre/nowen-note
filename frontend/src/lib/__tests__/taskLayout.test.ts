import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TASK_CENTER_ROOT_CLASS,
  TASK_CENTER_MAIN_CLASS,
  TASK_MOBILE_FILTER_BAR_CLASS,
  TASK_VIEW_SHELL_CLASS,
} from "@/lib/taskLayout";

describe("taskLayout", () => {
  it("lets the mobile task page shrink to the viewport instead of the filter buttons", () => {
    expect(TASK_VIEW_SHELL_CLASS).toContain("min-w-0");
    expect(TASK_VIEW_SHELL_CLASS).toContain("overflow-hidden");
    expect(TASK_CENTER_ROOT_CLASS).toContain("min-w-0");
    expect(TASK_CENTER_MAIN_CLASS).toContain("min-w-0");
    expect(TASK_MOBILE_FILTER_BAR_CLASS).toContain("overflow-x-auto");
    expect(TASK_MOBILE_FILTER_BAR_CLASS).toContain("shrink-0");
  });

  it("keeps board, calendar, and timeline views flex-1 min-h-0 so switching views never squashes the top mobile filter bar", () => {
    const views = [
      resolve(__dirname, "../../components/tasks/TaskBoardView.tsx"),
      resolve(__dirname, "../../components/tasks/TaskCalendarView.tsx"),
      resolve(__dirname, "../../components/tasks/TaskGanttView.tsx"),
    ];
    for (const file of views) {
      const source = readFileSync(file, "utf8");
      expect(source).toContain("min-h-0 flex-1");
      expect(source).not.toMatch(/return\s*\(\s*<div[^>]*\bh-full\b/);
    }
  });
});
