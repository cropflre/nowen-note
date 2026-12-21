import { getEffectiveTimeZone } from "../dateTime";
import { TASK_REMINDER_SYNC_EVENT, type TaskReminderScheduleItem } from "@/lib/taskNotificationSchedule";
import type { Task, TaskFilter, Note, TaskStats } from "@/types";
import { request } from "./client";
import { getCurrentWorkspace } from "./connection";

export type TaskMutationResponse = { task: Task; generatedTask: Task | null };

function dispatchTaskReminderScheduleChanged(): void {
  if (typeof window === "undefined") return;
  queueMicrotask(() => window.dispatchEvent(new Event(TASK_REMINDER_SYNC_EVENT)));
}

async function requireTaskSeriesSupport(): Promise<void> {
  let capabilities: {taskRecurrenceLifecycle?:string};
  try { capabilities = await request("/tasks/recurrence/capabilities"); }
  catch (error) {
    if ((error as {status?:number})?.status !== 404) throw error;
    throw Object.assign(new Error("TASK_RECURRENCE_UNSUPPORTED"),{code:"TASK_RECURRENCE_UNSUPPORTED"});
  }
  if (capabilities.taskRecurrenceLifecycle !== "v1") throw Object.assign(new Error("TASK_RECURRENCE_UNSUPPORTED"),{code:"TASK_RECURRENCE_UNSUPPORTED"});
}

export const tasksApi = {
  // Tasks
  // Y3: 自动注入当前工作区——personal 不带，workspace 带 ?workspaceId=<uuid>。
  //   - getTasks / getTaskStats / createTask 三个"集合"接口注入 workspaceId；
  //   - getTask / updateTask / toggleTask / deleteTask 按 id 操作，后端按行自带的
  //     workspaceId 做 ACL，不需注入。
  getTasks: (filter?: TaskFilter, noteId?: string, projectId?: string, assigneeId?: string) => {
    const params = new URLSearchParams();
    if (filter && filter !== "all") params.set("filter", filter);
    params.set("timezone", getEffectiveTimeZone());
    if (noteId) params.set("noteId", noteId);
    if (projectId) params.set("projectId", projectId);
    if (assigneeId) params.set("assigneeId", assigneeId);
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return request<Task[]>(`/tasks${qs}`);
  },
  archiveTask: (id: string, archived = true) => request<{ success: boolean; affected: number }>(`/tasks/${id}/archive`, { method: "PATCH", body: JSON.stringify({ archived }) }),
  saveTaskAsNote: (id: string, data: { requestId: string; notebookId: string; title: string; description: string }) => request<Note>(`/tasks/${id}/note`, { method: "POST", body: JSON.stringify(data) }),
  getTask: (id: string) => request<Task>(`/tasks/${id}`),
  createTask: (data: Partial<Task>) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<Task>(`/tasks${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateTask: async (id: string, data: Partial<Task>) => {
    const result = await request<TaskMutationResponse>(`/tasks/${id}`, { method: "PUT", body: JSON.stringify(data) });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  reorderTasks: (items: { id: string; sortOrder: number }[]) =>
    request<{ success: boolean; affected: number }>("/tasks/reorder/batch", { method: "PUT", body: JSON.stringify({ items }) }),
  toggleTask: async (id: string) => {
    const result = await request<TaskMutationResponse>(`/tasks/${id}/toggle`, { method: "PATCH" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  aiBreakdownTask: (id: string, lang?: string) => request<{ subtasks: { title: string; priority: number; dueDate: string | null; reason: string }[] }>(`/tasks/${id}/ai-breakdown`, { method: "POST", body: JSON.stringify({ lang }) }),
  stopTaskRecurrence: async (id: string) => {
    const result = await request<{ success: boolean; affected: number }>(`/tasks/${id}/recurrence/stop`, { method: "PATCH" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  deleteTask: async (id: string, mode: "single" | "series" = "single") => {
    if (mode === "series") {
      await requireTaskSeriesSupport();
    }
    const result = await request(`/tasks/${id}${mode === "series" ? "?mode=series" : ""}`, { method: "DELETE" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  batchTasks: async (ids: string[], action: "complete" | "delete") => {
    const result = await request<{ success: boolean; affected: number; generatedCount?: number }>(
      "/tasks/batch",
      { method: "POST", body: JSON.stringify({ ids, action }) },
    );
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  // Task projects
  getTaskProjects: () => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskProject[]>(`/task-projects${qs}`);
  },
  createTaskProject: (data: { name: string; icon?: string; color?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskProject>(`/task-projects${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateTaskProject: (id: string, data: Partial<import("@/types").TaskProject>) =>
    request<import("@/types").TaskProject>(`/task-projects/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteTaskProject: (id: string) =>
    request(`/task-projects/${id}`, { method: "DELETE" }),
  // Task templates
  getTaskTemplates: () => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskTemplate[]>(`/task-templates${qs}`);
  },
  createTaskTemplate: (data: { name: string; description?: string; icon?: string; color?: string; items: import("@/types").TaskTemplateItem[] }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskTemplate>(`/task-templates${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateTaskTemplate: (id: string, data: Partial<import("@/types").TaskTemplate>) =>
    request<import("@/types").TaskTemplate>(`/task-templates/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteTaskTemplate: (id: string) =>
    request(`/task-templates/${id}`, { method: "DELETE" }),
  applyTaskTemplate: (id: string, options: { projectId?: string | null; parentId?: string | null; baseDate?: string | null }) =>
    request<{ createdTasks: any[]; count: number }>(`/task-templates/${id}/apply`, { method: "POST", body: JSON.stringify(options) }),

  // Task dependencies
  getTaskDependencies: (taskId?: string) => {
    const ws = getCurrentWorkspace();
    const params: string[] = [];
    if (ws && ws !== "personal") params.push("workspaceId=" + encodeURIComponent(ws));
    if (taskId) params.push("taskId=" + encodeURIComponent(taskId));
    const qs = params.length > 0 ? "?" + params.join("&") : "";
    return request<import("@/types").TaskDependency[]>(`/task-dependencies${qs}`);
  },
  createTaskDependency: (data: { predecessorTaskId: string; successorTaskId: string; type?: string }) => {
    return request<import("@/types").TaskDependency>("/task-dependencies", { method: "POST", body: JSON.stringify(data) });
  },
  deleteTaskDependency: (id: string) => {
    return request<{ success: boolean }>(`/task-dependencies/${id}`, { method: "DELETE" });
  },
  // Task reminders
  getTaskReminderSchedule: () =>
    request<{ reminders: TaskReminderScheduleItem[] }>("/task-reminders/schedule"),
  ackRecentReminders: (reminderIds: string[]) =>
    request<{ success: boolean; acked: number }>("/task-reminders/recent/ack", {
      method: "POST",
      body: JSON.stringify({ reminderIds }),
    }),
  getRecentReminders: (since: number) =>
    request<{ reminders: Array<{ reminderId: string; taskId: string; taskTitle: string; triggeredAt: number; type?: string }> }>(
      `/task-reminders/recent?since=${since}`
    ),
  getTaskReminders: (taskId: string) =>
    request<import("@/types").TaskReminder[]>(`/task-reminders/${taskId}`),
  createTaskReminder: async (taskId: string, offsetMinutes: number) => {
    const result = await request<import("@/types").TaskReminder>(`/task-reminders/${taskId}`, {
      method: "POST",
      body: JSON.stringify({ offsetMinutes }),
    });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  updateTaskReminder: async (reminderId: string, data: { offsetMinutes?: number; enabled?: boolean; snoozedUntil?: string | null }) => {
    const result = await request<import("@/types").TaskReminder>(`/task-reminders/${reminderId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  deleteTaskReminder: async (reminderId: string) => {
    const result = await request(`/task-reminders/${reminderId}`, { method: "DELETE" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  getReminderOverview: (days?: number) => {
    const ws = getCurrentWorkspace();
    const params: string[] = [];
    if (ws && ws !== "personal") params.push(`workspaceId=${encodeURIComponent(ws)}`);
    if (days) params.push(`days=${days}`);
    const qs = params.length > 0 ? "?" + params.join("&") : "";
    return request<import("@/types").ReminderOverview>(`/task-reminders/overview${qs}`);
  },
  getTaskStats: () => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const timezone = encodeURIComponent(getEffectiveTimeZone());
    return request<TaskStats>(`/tasks/stats/summary${qs}${qs ? "&" : "?"}timezone=${timezone}`);
  },

  // Habits
  getHabits: (includeArchived = false, checkinDate?: string) => {
    const params = new URLSearchParams();
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    if (includeArchived) params.set("includeArchived", "1");
    if (checkinDate) params.set("checkinDate", checkinDate);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return request<import("@/types").Habit[]>(`/habits${qs}`);
  },
  createHabit: (data: { title: string; icon?: string; color?: string; sortOrder?: number }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").Habit>(`/habits${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateHabit: (id: string, data: Partial<import("@/types").Habit>) =>
    request<import("@/types").Habit>(`/habits/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  archiveHabit: (id: string, archived = true) =>
    request<import("@/types").Habit>(`/habits/${id}/archive`, { method: "PATCH", body: JSON.stringify({ archived }) }),
  deleteHabit: (id: string) =>
    request<{ success: boolean }>(`/habits/${id}`, { method: "DELETE" }),
  getHabitCheckins: (id: string, params?: { from?: string; to?: string }) => {
    const search = new URLSearchParams();
    if (params?.from) search.set("from", params.from);
    if (params?.to) search.set("to", params.to);
    const qs = search.toString() ? `?${search.toString()}` : "";
    return request<import("@/types").HabitCheckin[]>(`/habits/${id}/checkins${qs}`);
  },
  getHabitCheckinLog: (params?: { from?: string; to?: string; includeArchived?: boolean }) => {
    const search = new URLSearchParams();
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") search.set("workspaceId", ws);
    if (params?.from) search.set("from", params.from);
    if (params?.to) search.set("to", params.to);
    if (params?.includeArchived === false) search.set("includeArchived", "0");
    const qs = search.toString() ? `?${search.toString()}` : "";
    return request<import("@/types").HabitCheckinListItem[]>(`/habits/checkins${qs}`);
  },
  checkInHabit: (id: string, data: { status: import("@/types").HabitCheckinStatus; note?: string; checkinDate?: string }) =>
    request<import("@/types").HabitCheckin>(`/habits/${id}/checkins`, { method: "POST", body: JSON.stringify(data) }),
  getHabitStats: (includeArchived = false, checkinDate?: string) => {
    const params = new URLSearchParams();
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    if (includeArchived) params.set("includeArchived", "1");
    if (checkinDate) params.set("checkinDate", checkinDate);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return request<import("@/types").HabitStats>(`/habits/stats${qs}`);
  },


  // Task calendar subscription (ICS feed)
  taskCalendarFeed: {
    get: () => request<{ feed: any }>(`/task-calendar/feed`),
    create: () => request<{ feed: any }>(`/task-calendar/feed`, { method: "POST" }),
    update: (data: { enabled?: boolean; includeCompleted?: boolean; includeDescription?: boolean; defaultAlarmMinutes?: number }) =>
      request<{ feed: any }>(`/task-calendar/feed`, { method: "PATCH", body: JSON.stringify(data) }),
    rotateToken: () => request<{ success: boolean }>(`/task-calendar/feed/rotate-token`, { method: "POST" }),
  },

  // Calendar ICS mirror export to S3
  calendarExportTargets: {
    list: () => request<{ targets: any[] }>(`/task-calendar/export-targets`),
    create: (data: {
      feedId: string;
      name?: string;
      enabled?: boolean;
      endpoint: string;
      region?: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      pathPrefix?: string;
      publicBaseUrl: string;
      forcePathStyle?: boolean;
    }) => request<{ target: any }>(`/task-calendar/export-targets`, { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: {
      name?: string;
      enabled?: boolean;
      endpoint?: string;
      region?: string;
      bucket?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      pathPrefix?: string;
      publicBaseUrl?: string;
      forcePathStyle?: boolean;
    }) => request<{ target: any }>(`/task-calendar/export-targets/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    delete: (id: string) => request<{ success: boolean }>(`/task-calendar/export-targets/${id}`, { method: "DELETE" }),
    test: (id: string) => request<{ ok: boolean; error?: string }>(`/task-calendar/export-targets/${id}/test`, { method: "POST" }),
    exportNow: (id: string) => request<{ success: boolean; publicUrl?: string; error?: string }>(`/task-calendar/export-targets/${id}/export-now`, { method: "POST" }),
  },
};
