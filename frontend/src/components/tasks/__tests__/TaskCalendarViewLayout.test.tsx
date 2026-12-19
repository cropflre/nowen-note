import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { TaskCalendarView } from "../TaskCalendarView";
import type { Task } from "@/types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// November 2026 starts on a Sunday, so a Monday-first grid needs six weeks.
const BUSY_DAY = "2026-11-18";
const busyTasks = Array.from({ length: 5 }, (_, index) => ({
  id: `busy-${index + 1}`,
  title: `会议 ${index + 1}`,
  dueDate: BUSY_DAY,
  dueAt: null,
  isCompleted: 0,
}) as unknown as Task);
const lastWeekTask = { id: "last-week", title: "月末复盘", dueDate: "2026-12-05", dueAt: null, isCompleted: 0 } as unknown as Task;

let host: HTMLDivElement;
let root: Root;

/** Pretend every element is `width` pixels wide; jsdom has no layout. */
function stubWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
}

async function renderCalendar() {
  await act(async () => {
    root.render(<TaskCalendarView tasks={[...busyTasks, lastWeekTask]} onSelect={vi.fn()} />);
  });
}

const cell = (dateKey: string) => host.querySelector<HTMLElement>(`[data-calendar-date='${dateKey}']`)!;

describe("TaskCalendarView layout by available width", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  it("keeps month navigation outside the one scrolling area, which holds all six weeks", async () => {
    await renderCalendar();
    const header = host.querySelector<HTMLElement>("[data-task-calendar-header]")!;
    const scroller = host.querySelector<HTMLElement>("[data-task-calendar-scroll]")!;
    expect(header.contains(scroller)).toBe(false);
    expect(scroller.contains(header)).toBe(false);
    expect(scroller.firstElementChild!.children).toHaveLength(6);
    expect(scroller.contains(cell("2026-12-06"))).toBe(true);

    const title = header.querySelector("h2")!;
    expect(title.textContent).toBe("2026年11月");
    await act(async () => header.querySelector<HTMLButtonElement>("button[aria-label='下个月']")!.click());
    expect(title.textContent).toBe("2026年12月");
    await act(async () => header.querySelector<HTMLButtonElement>("button[aria-label='上个月']")!.click());
    await act(async () => header.querySelector<HTMLButtonElement>("button[aria-label='上个月']")!.click());
    expect(title.textContent).toBe("2026年10月");
    const backToToday = Array.from(header.querySelectorAll("button")).find((button) => button.textContent === "回到今天")!;
    await act(async () => backToToday.click());
    expect(title.textContent).toBe("2026年11月");
  });

  it("shows the day beside the month when the calendar is wide", async () => {
    stubWidth(1200);
    await renderCalendar();
    expect(host.querySelector("[data-task-calendar-day-panel='side']")).not.toBeNull();

    await act(async () => cell(BUSY_DAY).querySelector<HTMLButtonElement>("button[aria-label='查看这天全部 5 个任务']")!.click());
    const side = host.querySelector<HTMLElement>("[data-task-calendar-day-panel='side']")!;
    expect(side.querySelectorAll("[data-task-context-id]")).toHaveLength(5);
    expect(host.querySelector("[data-task-calendar-day-panel='sheet']")).toBeNull();
  });

  it("opens a day's full list below the month when there is no room beside it", async () => {
    stubWidth(700);
    await renderCalendar();
    expect(host.querySelector("[data-task-calendar-day-panel='side']")).toBeNull();
    expect(host.querySelector("[data-task-calendar-day-panel='sheet']")).toBeNull();

    // Three cards fit in the cell; the rest are behind 「+2」, never dropped.
    expect(cell(BUSY_DAY).querySelectorAll("[data-task-context-id]")).toHaveLength(3);
    const more = cell(BUSY_DAY).querySelector<HTMLButtonElement>("button[aria-label='查看这天全部 5 个任务']")!;
    expect(more.textContent).toBe("+2");
    await act(async () => more.click());

    const sheet = host.querySelector<HTMLElement>("[data-task-calendar-day-panel='sheet']")!;
    expect(sheet).not.toBeNull();
    expect(sheet.getAttribute("aria-label")).toContain("11月18日");
    expect(Array.from(sheet.querySelectorAll("[data-task-context-id]"), (item) => item.textContent)).toEqual(
      ["会议 1", "会议 2", "会议 3", "会议 4", "会议 5"],
    );
    // The sheet sits below the scrolling month instead of covering it.
    expect(host.querySelector("[data-task-calendar-scroll]")!.contains(sheet)).toBe(false);

    await act(async () => {
      sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector("[data-task-calendar-day-panel='sheet']")).toBeNull();
    expect(document.activeElement).toBe(cell(BUSY_DAY).querySelector("[data-calendar-day-button]"));
  });

  it("shows a task count per day when cards would not be readable", async () => {
    stubWidth(400);
    await renderCalendar();
    expect(cell(BUSY_DAY).querySelectorAll("[data-task-context-id]")).toHaveLength(0);
    expect(cell(BUSY_DAY).querySelector("[aria-label='5 个任务']")?.textContent).toBe("5");

    await act(async () => cell(BUSY_DAY).querySelector<HTMLButtonElement>("[data-calendar-day-button]")!.click());
    const sheet = host.querySelector<HTMLElement>("[data-task-calendar-day-panel='sheet']")!;
    expect(sheet.querySelectorAll("[data-task-context-id]")).toHaveLength(5);
  });

  it("gives each date a full spoken label and marks today", async () => {
    await renderCalendar();
    const todayButton = cell("2026-11-10").querySelector("[data-calendar-day-button]")!;
    expect(todayButton.getAttribute("aria-current")).toBe("date");
    expect(todayButton.getAttribute("aria-label")).toBe("2026年11月10日星期二");
    expect(todayButton.getAttribute("aria-pressed")).toBe("true");
  });
});
