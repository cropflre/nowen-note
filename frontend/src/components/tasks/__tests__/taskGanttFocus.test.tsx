// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { getCurrentWorkspace, setCurrentWorkspace } from "@/lib/api";
import type { Task } from "@/types";
import TaskGanttView from "../TaskGanttView";
import { openTaskGantt } from "../taskGanttFocus";
import { loadTaskViewMode } from "../taskViewMode";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const MAP_PATH = "/mindmaps/11111111-1111-4111-8111-111111111111";
const events: string[] = [];
const onWorkspace = (event: Event) => events.push(`workspace ${(event as CustomEvent<{ workspaceId: string }>).detail.workspaceId}`);
const onTaskCenter = () => events.push(`tasks at ${window.location.pathname}`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 9, 12) });
  await i18n.changeLanguage("zh-CN");
  localStorage.clear();
  events.length = 0;
  window.addEventListener("nowen:workspace-changed", onWorkspace);
  window.addEventListener("nowen:open-task-center", onTaskCenter);
});

afterEach(() => {
  window.removeEventListener("nowen:workspace-changed", onWorkspace);
  window.removeEventListener("nowen:open-task-center", onTaskCenter);
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
});

/** 甘特图窗口的第一天和最后一天。 */
async function ganttWindow(): Promise<string> {
  const host = document.createElement("div");
  const root = createRoot(host);
  const task = { id: "a", title: "a", isCompleted: 0, priority: 2, startDate: "2026-12-09", dueDate: "2026-12-09" } as Task;
  await act(async () => root.render(
    <React.StrictMode><TaskGanttView tasks={[task]} projects={[]} onSelect={vi.fn()} onUpdateTaskDateRange={vi.fn()} /></React.StrictMode>,
  ));
  const text = host.textContent!;
  await act(async () => root.unmount());
  return `${/12\/6/.test(text) ? "12/6" : ""}${/1\/3/.test(text) ? "1/3" : ""}`;
}

it("opens the map's space in the timeline, at the week of the new tasks", async () => {
  window.history.replaceState(null, "", MAP_PATH);
  openTaskGantt("team", "2027-01-05");
  // 切换空间会回到笔记列表，任务中心必须在它之后打开，并切到 /tasks 路由。
  expect(events).toEqual(["workspace team", "tasks at /tasks"]);
  expect(getCurrentWorkspace()).toBe("team");
  expect(loadTaskViewMode()).toBe("timeline");
  expect(await ganttWindow()).toBe("1/3");
  // 只对这一次打开生效。
  expect(await ganttWindow()).toBe("12/6");
});

it("stays in the current space, flushes active note edits and routes to /tasks", async () => {
  setCurrentWorkspace("team");
  window.history.replaceState(null, "", "/notes/22222222-2222-4222-8222-222222222222");
  const flushed = vi.fn();
  window.addEventListener("nowen:before-note-switch", flushed);
  try {
    openTaskGantt("team");
    expect(flushed).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["tasks at /tasks"]);
    expect(await ganttWindow()).toBe("12/6");
    openTaskGantt(null);
    expect(events[1]).toBe("workspace personal");
  } finally {
    window.removeEventListener("nowen:before-note-switch", flushed);
  }
});
