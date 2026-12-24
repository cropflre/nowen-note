import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskTimePlanner } from "../TaskTimePlanner";
import type { ResolvedDaySchedule, TaskSchedulePlan } from "@/lib/taskSchedulePlansApi";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  getTasks: vi.fn(),
  getTaskTimeBlocks: vi.fn(),
  listTaskSchedulePlans: vi.fn(),
  resolveTaskScheduleForDate: vi.fn(),
  updateTaskSchedulePlan: vi.fn(),
  deleteTaskSchedulePlan: vi.fn(),
  setTaskScheduleSlotCompletion: vi.fn(),
  materializeTaskScheduleSlots: vi.fn(),
  confirm: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));

vi.mock("@/lib/api", () => ({
  api: { getTasks: mocks.getTasks },
}));

vi.mock("@/hooks/useAppTimeZone", () => ({
  useAppTimeZone: () => "Asia/Shanghai",
}));

vi.mock("@/lib/dateTime", () => ({
  getEffectiveTimeZone: () => "Asia/Shanghai",
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: mocks.toastInfo,
  },
}));

vi.mock("@/components/ui/confirm", () => ({
  confirm: mocks.confirm,
}));

vi.mock("@/lib/taskTimePlanningApi", () => ({
  getTaskTimeBlocks: mocks.getTaskTimeBlocks,
  createTaskTimeBlock: vi.fn(),
  updateTaskTimeBlock: vi.fn(),
  deleteTaskTimeBlock: vi.fn(),
  updateTaskEstimate: vi.fn(),
}));

vi.mock("@/lib/taskSchedulePlansApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/taskSchedulePlansApi")>();
  return {
    ...actual,
    listTaskSchedulePlans: mocks.listTaskSchedulePlans,
    resolveTaskScheduleForDate: mocks.resolveTaskScheduleForDate,
    updateTaskSchedulePlan: mocks.updateTaskSchedulePlan,
    deleteTaskSchedulePlan: mocks.deleteTaskSchedulePlan,
    setTaskScheduleSlotCompletion: mocks.setTaskScheduleSlotCompletion,
    materializeTaskScheduleSlots: mocks.materializeTaskScheduleSlots,
    createTaskSchedulePlan: vi.fn(),
    getTaskScheduleMonthPreview: vi.fn(),
  };
});

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

const samplePlan: TaskSchedulePlan = {
  id: "plan-1",
  userId: "u1",
  workspaceId: "personal",
  name: "周一到周五 · 高效工作日",
  description: "",
  color: "#6366f1",
  enabled: true,
  scheduleType: "weekdays",
  rule: {},
  applyMode: "replace",
  priority: 20,
  slots: [
    { id: "slot-1", startTime: "08:30", endTime: "09:00", title: "晨间梳理", note: "确认优先级", priority: 2, taskId: null },
    { id: "slot-2", startTime: "09:00", endTime: "11:30", title: "深度专注", note: "", priority: 3, taskId: null },
  ],
  createdAt: "2026-12-23T00:00:00.000Z",
  updatedAt: "2026-12-23T00:00:00.000Z",
};

const sampleResolved: ResolvedDaySchedule = {
  date: "2026-12-23",
  workspaceId: "personal",
  activePlans: [
    { id: "plan-1", name: samplePlan.name, color: samplePlan.color, scheduleType: "weekdays", applyMode: "replace", priority: 20, slotCount: 2 },
  ],
  overriddenPlans: [],
  slots: samplePlan.slots.map((slot) => ({
    ...slot,
    planId: samplePlan.id,
    planName: samplePlan.name,
    planColor: samplePlan.color,
    planScheduleType: samplePlan.scheduleType,
    planApplyMode: samplePlan.applyMode,
    planPriority: samplePlan.priority,
    completed: false,
    completedAt: null,
  })),
};

describe("TaskTimePlanner schedule slot inline edit & context menu", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTasks.mockResolvedValue([]);
    mocks.getTaskTimeBlocks.mockResolvedValue({ workspaceId: "personal", from: "", to: "", blocks: [] });
    mocks.listTaskSchedulePlans.mockResolvedValue([samplePlan]);
    mocks.resolveTaskScheduleForDate.mockResolvedValue(sampleResolved);
    mocks.updateTaskSchedulePlan.mockResolvedValue(samplePlan);
    mocks.deleteTaskSchedulePlan.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("edits a schedule slot inline and updates its parent plan", async () => {
    await act(async () => {
      root.render(<TaskTimePlanner standalone initiallyExpanded />);
      await flush();
    });

    const row = host.querySelector<HTMLElement>("[data-schedule-slot-key='plan-1:slot-1']")!;
    expect(row).toBeTruthy();

    const editBtn = row.querySelector<HTMLButtonElement>("button[aria-label='tasks.schedulePlans.editSlot']")!;
    await act(async () => {
      editBtn.click();
    });

    const titleInput = row.querySelector<HTMLInputElement>("input[aria-label='tasks.schedulePlans.fields.slotTitle']")!;
    await act(async () => {
      setInputValue(titleInput, "晨间站会与三件大事");
    });

    const saveBtn = Array.from(row.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("common.save"),
    )!;
    await act(async () => {
      saveBtn.click();
      await flush();
    });

    expect(mocks.updateTaskSchedulePlan).toHaveBeenCalledTimes(1);
    const [planId, patch] = mocks.updateTaskSchedulePlan.mock.calls[0];
    expect(planId).toBe("plan-1");
    expect(patch.slots[0].title).toBe("晨间站会与三件大事");
    expect(patch.slots[1].id).toBe("slot-2");
  });

  it("opens right-click context menu and supports duplicating and deleting a slot", async () => {
    await act(async () => {
      root.render(<TaskTimePlanner standalone initiallyExpanded />);
      await flush();
    });

    const row = host.querySelector<HTMLElement>("[data-schedule-slot-key='plan-1:slot-1']")!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    });

    const menu = document.body.querySelector<HTMLElement>("[data-schedule-slot-context-menu]")!;
    expect(menu).toBeTruthy();
    expect(menu.textContent).toContain("tasks.schedulePlans.editSlot");
    expect(menu.textContent).toContain("tasks.schedulePlans.editParentPlan");
    expect(menu.textContent).toContain("tasks.schedulePlans.duplicateSlot");
    expect(menu.textContent).toContain("tasks.schedulePlans.deleteSlot");

    // Duplicate via context menu
    const duplicateBtn = Array.from(menu.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("tasks.schedulePlans.duplicateSlot"),
    )!;
    await act(async () => {
      duplicateBtn.click();
      await flush();
    });

    expect(mocks.updateTaskSchedulePlan).toHaveBeenCalledTimes(1);
    expect(mocks.updateTaskSchedulePlan.mock.calls[0][1].slots).toHaveLength(3);

    // Delete via inline button -> removes slot-1 and keeps slot-2
    const deleteBtn = row.querySelector<HTMLButtonElement>("button[aria-label='tasks.schedulePlans.deleteSlot']")!;
    await act(async () => {
      deleteBtn.click();
      await flush();
    });

    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.updateTaskSchedulePlan).toHaveBeenCalledTimes(2);
    expect(mocks.updateTaskSchedulePlan.mock.calls[1][1].slots.map((s: { id: string }) => s.id)).toEqual(["slot-2"]);
  });
});
