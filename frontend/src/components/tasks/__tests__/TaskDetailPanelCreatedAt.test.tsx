import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { format } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import type { Task } from "@/types";
import { api } from "@/lib/api";
import { TaskDetailPanel } from "../TaskDetailPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
      i18n: { resolvedLanguage: "zh-CN", language: "zh-CN" },
    }),
  };
});

const task: Task = {
  id: "task-753",
  userId: "user-1",
  workspaceId: null,
  title: "Issue 753",
  description: "",
  isCompleted: 0,
  priority: 2,
  dueDate: null,
  dueAt: null,
  noteId: null,
  parentId: null,
  sortOrder: 0,
  projectId: null,
  status: "todo",
  createdAt: "2026-08-28 02:54:00",
  updatedAt: "2026-08-28 02:54:00",
};

describe("TaskDetailPanel", () => {
  it("renders a timezone-less SQLite UTC timestamp in the browser timezone", () => {
    const html = renderToStaticMarkup(
      <TaskDetailPanel
        task={task}
        onClose={() => {}}
        onUpdate={() => {}}
        onDelete={() => {}}
      />,
    );

    const localCreatedAt = format(new Date("2026-08-28T02:54:00Z"), "yyyy-MM-dd HH:mm");
    expect(html).toContain(localCreatedAt);
  });

  it("updates open task text after sync while preserving a local draft", async () => {
    const reminders = vi.spyOn(api, "getTaskReminders").mockResolvedValue([]);
    const host = document.createElement("div");
    const root = createRoot(host);
    const render = (title: string, description: string) => act(async () => {
      root.render(<TaskDetailPanel task={{ ...task, title, description }} onClose={() => {}} onUpdate={() => {}} onDelete={() => {}} />);
    });
    document.body.append(host);
    try {
      await render("Initial title", "Initial description");
      await render("Synced title", "Synced description");
      const title = host.querySelector<HTMLTextAreaElement>("textarea")!;
      const description = host.querySelector<HTMLTextAreaElement>('textarea[placeholder="tasks.fields.descriptionPlaceholder"]')!;
      expect(title.value).toBe("Synced title");
      expect(description.value).toBe("Synced description");

      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(description, "Unsubmitted draft");
        description.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await render("Newer title", "Newer description");
      expect(title.value).toBe("Newer title");
      expect(description.value).toBe("Unsubmitted draft");
    } finally {
      act(() => root.unmount());
      host.remove();
      reminders.mockRestore();
    }
  });

  it("switching to lunar recurrence prefills the leap month from a timed due date", async () => {
    const onUpdate = vi.fn();
    const reminders = vi.spyOn(api, "getTaskReminders").mockResolvedValue([]);
    const host = document.createElement("div");
    const root = createRoot(host);
    document.body.append(host);
    try {
      await act(async () => {
        root.render(<TaskDetailPanel task={{ ...task, dueAt: "2025-08-22T09:30", repeatRule: "custom" }} onClose={() => {}} onUpdate={onUpdate} onDelete={() => {}} />);
      });
      const calendar = host.querySelector<HTMLSelectElement>('select[aria-label="tasks.repeat.calendar"]')!;
      act(() => {
        calendar.value = "lunar";
        calendar.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(JSON.parse(onUpdate.mock.lastCall?.[1].repeatRuleJson)).toMatchObject({ calendar: "lunar", frequency: "year", lunarMonth: 6, lunarDay: 29, leap: true });

      const leapMonth = Array.from(host.querySelectorAll("label")).find(label => label.textContent === "tasks.repeat.lunarLeapMonth")!.querySelector("input")!;
      expect(leapMonth).toHaveProperty("checked", true);
      act(() => leapMonth.click());
      expect(JSON.parse(onUpdate.mock.lastCall?.[1].repeatRuleJson)).not.toHaveProperty("leap");
    } finally {
      act(() => root.unmount());
      host.remove();
      reminders.mockRestore();
    }
  });
});
