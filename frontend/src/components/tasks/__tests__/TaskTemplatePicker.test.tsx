import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskTemplatePicker } from "../TaskTemplatePicker";
import type { Task, TaskTemplate } from "@/types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  getTaskTemplates: vi.fn(),
  createTaskTemplate: vi.fn(),
  deleteTaskTemplate: vi.fn(),
  applyTaskTemplate: vi.fn(),
  createTask: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts?.count !== undefined ? `${key}:${opts.count}` : key,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));

vi.mock("@/lib/api", () => ({
  api: {
    getTaskTemplates: mocks.getTaskTemplates,
    createTaskTemplate: mocks.createTaskTemplate,
    deleteTaskTemplate: mocks.deleteTaskTemplate,
    applyTaskTemplate: mocks.applyTaskTemplate,
    createTask: mocks.createTask,
  },
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("TaskTemplatePicker built-in fitness & diet templates", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTaskTemplates.mockResolvedValue([]);
    let taskSeq = 0;
    mocks.createTask.mockImplementation(async (data: Partial<Task>) => {
      taskSeq += 1;
      return {
        id: `created-${taskSeq}`,
        userId: "u1",
        workspaceId: null,
        title: data.title || "",
        description: data.description || "",
        isCompleted: 0,
        priority: data.priority ?? 2,
        dueDate: data.dueDate ?? null,
        dueAt: null,
        noteId: null,
        projectId: data.projectId ?? null,
        status: "todo",
        parentId: data.parentId ?? null,
        sortOrder: data.sortOrder ?? 0,
        createdAt: "2026-12-26T00:00:00Z",
        updatedAt: "2026-12-26T00:00:00Z",
      } as Task;
    });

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

  it("shows built-in fitness and diet scene templates and applies them with parent-child dates", async () => {
    const onClose = vi.fn();
    const onApplied = vi.fn();

    await act(async () => {
      root.render(<TaskTemplatePicker projects={[]} onClose={onClose} onApplied={onApplied} />);
      await flush();
    });

    const fitnessCard = host.querySelector<HTMLElement>('[data-template-id="builtin:fitness_weekly"]');
    const dietCard = host.querySelector<HTMLElement>('[data-template-id="builtin:diet_weekly"]');
    expect(fitnessCard).not.toBeNull();
    expect(dietCard).not.toBeNull();

    await act(async () => {
      fitnessCard!.click();
      await flush();
    });

    expect(host.textContent).toContain("Day 1 · 上肢推训练");

    const dateInput = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => {
      setInputValue(dateInput, "2026-12-28");
      await flush();
    });

    const applyBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("tasks.templates.use"),
    )!;
    await act(async () => {
      applyBtn.click();
      await flush();
    });

    expect(mocks.applyTaskTemplate).not.toHaveBeenCalled();
    expect(mocks.createTask).toHaveBeenCalledTimes(8);
    expect(mocks.createTask.mock.calls[0][0]).toMatchObject({
      title: "一周健身训练计划",
      parentId: null,
      dueDate: "2027-01-03",
    });
    expect(mocks.createTask.mock.calls[1][0]).toMatchObject({
      title: "Day 1 · 上肢推训练（胸 / 肩 / 三头）",
      parentId: "created-1",
      dueDate: "2026-12-28",
    });
    expect(mocks.createTask.mock.calls[7][0]).toMatchObject({
      parentId: "created-1",
      dueDate: "2027-01-03",
    });
    expect(onApplied).toHaveBeenCalledOnce();
  });

  it("saves a built-in diet template to user templates and preserves custom template apply flow", async () => {
    const savedCustom: TaskTemplate = {
      id: "custom-1",
      userId: "u1",
      workspaceId: null,
      name: "一周健康饮食与备餐计划",
      description: "saved",
      icon: "utensils",
      color: "#06b6d4",
      items: [
        { title: "一周健康饮食与备餐计划", description: "", priority: 3, relativeDueDays: 6, parentIndex: null, sortOrder: 0 },
      ],
      createdAt: "2026-12-26T00:00:00Z",
      updatedAt: "2026-12-26T00:00:00Z",
    };
    mocks.createTaskTemplate.mockResolvedValue(savedCustom);
    mocks.applyTaskTemplate.mockResolvedValue({ createdTasks: [], count: 1 });
    const onApplied = vi.fn();

    await act(async () => {
      root.render(<TaskTemplatePicker projects={[]} onClose={vi.fn()} onApplied={onApplied} />);
      await flush();
    });

    await act(async () => {
      host.querySelector<HTMLElement>('[data-template-id="builtin:diet_weekly"]')!.click();
      await flush();
    });

    const saveBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("tasks.templates.saveToMine"),
    )!;
    await act(async () => {
      saveBtn.click();
      await flush();
    });

    expect(mocks.createTaskTemplate).toHaveBeenCalledOnce();
    expect(mocks.createTaskTemplate.mock.calls[0][0].name).toContain("饮食");
    expect(host.querySelector('[data-template-id="custom-1"]')).not.toBeNull();

    const applyBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("tasks.templates.use"),
    )!;
    await act(async () => {
      applyBtn.click();
      await flush();
    });

    expect(mocks.applyTaskTemplate).toHaveBeenCalledWith("custom-1", expect.objectContaining({ projectId: null }));
    expect(onApplied).toHaveBeenCalledOnce();
  });
});
