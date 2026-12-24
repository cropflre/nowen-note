import { getBaseUrl, getCurrentWorkspace } from "./api";

export const SCHEDULE_TYPES = [
  "daily",
  "weekdays",
  "weekends",
  "monthly_weekends",
  "monthly_weekdays",
  "custom_dates",
  "custom_weekly",
  "custom_monthly",
] as const;

export type SchedulePlanType = (typeof SCHEDULE_TYPES)[number];

export type ScheduleApplyMode = "replace" | "merge";

export type MonthlyWeekOccurrence = 1 | 2 | 3 | 4 | -1;

export interface MonthlyNthWeekdayRule {
  nth: MonthlyWeekOccurrence;
  weekday: number; // 0=Sun..6=Sat
}

export interface SchedulePlanRule {
  months?: number[];
  weekdays?: number[];
  weekInterval?: number;
  anchorDate?: string | null;
  weekOccurrences?: MonthlyWeekOccurrence[];
  monthDays?: number[];
  includeLastDay?: boolean;
  nthWeekdays?: MonthlyNthWeekdayRule[];
  dates?: string[];
}

export interface SchedulePlanSlot {
  id: string;
  startTime: string;
  endTime: string | null;
  title: string;
  note: string;
  priority: 1 | 2 | 3;
  taskId: string | null;
}

export interface TaskSchedulePlan {
  id: string;
  userId: string;
  workspaceId: string;
  name: string;
  description: string;
  color: string;
  enabled: boolean;
  scheduleType: SchedulePlanType;
  rule: SchedulePlanRule;
  applyMode: ScheduleApplyMode;
  priority: number;
  slots: SchedulePlanSlot[];
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedSchedulePlanSummary {
  id: string;
  name: string;
  color: string;
  scheduleType: SchedulePlanType;
  applyMode: ScheduleApplyMode;
  priority: number;
  slotCount: number;
}

export interface ResolvedScheduleSlot extends SchedulePlanSlot {
  planId: string;
  planName: string;
  planColor: string;
  planScheduleType: SchedulePlanType;
  planApplyMode: ScheduleApplyMode;
  planPriority: number;
  completed: boolean;
  completedAt: string | null;
}

export interface ResolvedDaySchedule {
  date: string;
  workspaceId: string;
  activePlans: ResolvedSchedulePlanSummary[];
  overriddenPlans: ResolvedSchedulePlanSummary[];
  slots: ResolvedScheduleSlot[];
}

export interface MonthSchedulePreviewDay {
  date: string;
  activePlans: ResolvedSchedulePlanSummary[];
  slotCount: number;
}

export interface MonthSchedulePreview {
  month: string;
  workspaceId: string;
  days: MonthSchedulePreviewDay[];
}

export interface SchedulePlanInput {
  name: string;
  description?: string;
  color?: string;
  enabled?: boolean;
  scheduleType: SchedulePlanType;
  rule?: SchedulePlanRule;
  applyMode?: ScheduleApplyMode;
  priority?: number;
  slots: Array<{
    id?: string;
    startTime: string;
    endTime?: string | null;
    title: string;
    note?: string;
    priority?: 1 | 2 | 3;
    taskId?: string | null;
  }>;
}

function currentWorkspaceId(): string {
  const workspaceId = getCurrentWorkspace();
  return workspaceId && workspaceId !== "personal" ? workspaceId : "personal";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem("nowen-token");
  const response = await fetch(`${getBaseUrl()}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(
      typeof payload?.error === "string" ? payload.error : `HTTP ${response.status}`,
    ) as Error & { code?: string; status?: number };
    error.code = payload?.code;
    error.status = response.status;
    throw error;
  }
  return payload as T;
}

export async function listTaskSchedulePlans(): Promise<TaskSchedulePlan[]> {
  const params = new URLSearchParams({ workspaceId: currentWorkspaceId() });
  const response = await request<{ plans: TaskSchedulePlan[] }>(
    `/user-preferences/task-schedule-plans?${params.toString()}`,
  );
  return response.plans;
}

export async function createTaskSchedulePlan(input: SchedulePlanInput): Promise<TaskSchedulePlan> {
  const response = await request<{ plan: TaskSchedulePlan }>(
    "/user-preferences/task-schedule-plans",
    {
      method: "POST",
      body: JSON.stringify({
        ...input,
        workspaceId: currentWorkspaceId(),
      }),
    },
  );
  return response.plan;
}

export async function updateTaskSchedulePlan(
  id: string,
  input: Partial<SchedulePlanInput>,
): Promise<TaskSchedulePlan> {
  const response = await request<{ plan: TaskSchedulePlan }>(
    `/user-preferences/task-schedule-plans/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
  return response.plan;
}

export async function deleteTaskSchedulePlan(id: string): Promise<void> {
  await request<{ success: true }>(
    `/user-preferences/task-schedule-plans/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export async function resolveTaskScheduleForDate(date: string): Promise<ResolvedDaySchedule> {
  const params = new URLSearchParams({
    date,
    workspaceId: currentWorkspaceId(),
  });
  return request<ResolvedDaySchedule>(
    `/user-preferences/task-schedule-plans/resolve?${params.toString()}`,
  );
}

export async function getTaskScheduleMonthPreview(month: string): Promise<MonthSchedulePreview> {
  const params = new URLSearchParams({
    month,
    workspaceId: currentWorkspaceId(),
  });
  return request<MonthSchedulePreview>(
    `/user-preferences/task-schedule-plans/month-preview?${params.toString()}`,
  );
}

export async function setTaskScheduleSlotCompletion(input: {
  planId: string;
  slotId: string;
  date: string;
  completed: boolean;
}): Promise<{
  planId: string;
  slotId: string;
  date: string;
  completed: boolean;
  completedAt: string | null;
}> {
  return request("/user-preferences/task-schedule-plans/completions", {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export async function materializeTaskScheduleSlots(input: {
  date: string;
  planId?: string;
  slotId?: string;
}): Promise<{
  createdTasks: Array<{ id: string; title: string }>;
  skippedCount: number;
  totalSlots: number;
}> {
  return request("/user-preferences/task-schedule-plans/materialize", {
    method: "POST",
    body: JSON.stringify({
      ...input,
      workspaceId: currentWorkspaceId(),
    }),
  });
}
