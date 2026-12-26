import crypto from "node:crypto";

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

export const APPLY_MODES = ["replace", "merge"] as const;
export type ScheduleApplyMode = (typeof APPLY_MODES)[number];

export const MONTHLY_WEEK_OCCURRENCES = [1, 2, 3, 4, -1] as const;
export type MonthlyWeekOccurrence = (typeof MONTHLY_WEEK_OCCURRENCES)[number];

export interface MonthlyNthWeekdayRule {
  /** 1..4 for 1st..4th occurrence in month, -1 for last occurrence in month */
  nth: MonthlyWeekOccurrence;
  /** 0=Sun, 1=Mon, ..., 6=Sat */
  weekday: number;
}

export interface SchedulePlanRule {
  /** Optional 1..12 month filter (empty/omitted means every month) */
  months?: number[];
  /** For custom_weekly: 0=Sun..6=Sat */
  weekdays?: number[];
  /** For custom_weekly: repeat every N weeks (>=1, default 1) */
  weekInterval?: number;
  /** For custom_weekly when weekInterval > 1: reference anchor YYYY-MM-DD */
  anchorDate?: string | null;
  /** For monthly_weekends / monthly_weekdays: optional subset of week occurrences in the month (empty = all) */
  weekOccurrences?: MonthlyWeekOccurrence[];
  /** For custom_monthly: 1..31 day numbers */
  monthDays?: number[];
  /** For custom_monthly: also match the last day of the month */
  includeLastDay?: boolean;
  /** For custom_monthly: e.g., 1st Monday, last Sunday */
  nthWeekdays?: MonthlyNthWeekdayRule[];
  /** For custom_dates: explicit YYYY-MM-DD list */
  dates?: string[];
}

export interface SchedulePlanSlot {
  id: string;
  startTime: string; // HH:mm
  endTime: string | null; // HH:mm | null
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

export interface ResolvedSchedulePlanSummary {
  id: string;
  name: string;
  color: string;
  scheduleType: SchedulePlanType;
  applyMode: ScheduleApplyMode;
  priority: number;
  slotCount: number;
}

export interface ResolvedDaySchedule {
  date: string;
  workspaceId: string;
  activePlans: ResolvedSchedulePlanSummary[];
  overriddenPlans: ResolvedSchedulePlanSummary[];
  slots: ResolvedScheduleSlot[];
}

export const DEFAULT_PRIORITY_BY_TYPE: Record<SchedulePlanType, number> = {
  daily: 10,
  weekdays: 20,
  weekends: 20,
  custom_weekly: 30,
  monthly_weekdays: 40,
  monthly_weekends: 40,
  custom_monthly: 40,
  custom_dates: 50,
};

const MAX_SLOTS_PER_PLAN = 80;
const MAX_CUSTOM_DATES = 366;
const MAX_NTH_WEEKDAYS = 24;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isValidMonthKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) return false;
  const [year, month] = value.split("-").map(Number);
  return year >= 1970 && year <= 9999 && month >= 1 && month <= 12;
}

export function isValidTimeText(value: unknown): value is string {
  return typeof value === "string" && TIME_RE.test(value.trim());
}

export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

function uniqueSortedInts(
  value: unknown,
  min: number,
  max: number,
): number[] {
  if (!Array.isArray(value)) return [];
  const set = new Set<number>();
  for (const item of value) {
    const n = Number(item);
    if (Number.isInteger(n) && n >= min && n <= max) {
      set.add(n);
    }
  }
  return [...set].sort((a, b) => a - b);
}

function normalizeWeekOccurrences(value: unknown): MonthlyWeekOccurrence[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<number>(MONTHLY_WEEK_OCCURRENCES);
  const set = new Set<MonthlyWeekOccurrence>();
  for (const item of value) {
    const n = Number(item);
    if (Number.isInteger(n) && allowed.has(n)) {
      set.add(n as MonthlyWeekOccurrence);
    }
  }
  const order = (v: number) => (v === -1 ? 99 : v);
  return [...set].sort((a, b) => order(a) - order(b));
}

function normalizeNthWeekdays(value: unknown): MonthlyNthWeekdayRule[] {
  if (!Array.isArray(value)) return [];
  const allowedNth = new Set<number>(MONTHLY_WEEK_OCCURRENCES);
  const seen = new Set<string>();
  const result: MonthlyNthWeekdayRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const nth = Number(raw.nth);
    const weekday = Number(raw.weekday);
    if (
      !Number.isInteger(nth) ||
      !allowedNth.has(nth) ||
      !Number.isInteger(weekday) ||
      weekday < 0 ||
      weekday > 6
    ) {
      continue;
    }
    const key = `${nth}:${weekday}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ nth: nth as MonthlyWeekOccurrence, weekday });
    if (result.length >= MAX_NTH_WEEKDAYS) break;
  }
  return result;
}

export function normalizeScheduleColor(value: unknown): string {
  if (typeof value === "string" && COLOR_RE.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return "#6366f1";
}

export function normalizeScheduleRule(
  scheduleType: SchedulePlanType,
  rawRule: unknown,
): { rule: SchedulePlanRule } | { error: string; code: string } {
  const input = (rawRule && typeof rawRule === "object" ? rawRule : {}) as Record<string, unknown>;

  if (scheduleType === "daily" || scheduleType === "weekdays" || scheduleType === "weekends") {
    return { rule: {} };
  }

  if (scheduleType === "monthly_weekends" || scheduleType === "monthly_weekdays") {
    const months = uniqueSortedInts(input.months, 1, 12);
    const weekOccurrences = normalizeWeekOccurrences(input.weekOccurrences);
    const rule: SchedulePlanRule = {};
    if (months.length > 0) rule.months = months;
    if (weekOccurrences.length > 0) rule.weekOccurrences = weekOccurrences;
    return { rule };
  }

  if (scheduleType === "custom_weekly") {
    const weekdays = uniqueSortedInts(input.weekdays, 0, 6);
    if (weekdays.length === 0) {
      return { error: "每周自定义计划至少需要选择一天（周日至周六）", code: "INVALID_SCHEDULE_RULE" };
    }
    const rawInterval = input.weekInterval === undefined || input.weekInterval === null ? 1 : Number(input.weekInterval);
    if (!Number.isInteger(rawInterval) || rawInterval < 1 || rawInterval > 52) {
      return { error: "周间隔必须为 1 到 52 之间的整数", code: "INVALID_SCHEDULE_RULE" };
    }
    let anchorDate: string | null = null;
    if (input.anchorDate !== undefined && input.anchorDate !== null && input.anchorDate !== "") {
      if (!isValidDateKey(input.anchorDate)) {
        return { error: "起始参考日期格式必须为 YYYY-MM-DD", code: "INVALID_SCHEDULE_RULE" };
      }
      anchorDate = input.anchorDate;
    }
    return {
      rule: {
        weekdays,
        weekInterval: rawInterval,
        ...(anchorDate ? { anchorDate } : {}),
      },
    };
  }

  if (scheduleType === "custom_monthly") {
    const months = uniqueSortedInts(input.months, 1, 12);
    const monthDays = uniqueSortedInts(input.monthDays, 1, 31);
    const includeLastDay = input.includeLastDay === true;
    const nthWeekdays = normalizeNthWeekdays(input.nthWeekdays);
    if (monthDays.length === 0 && !includeLastDay && nthWeekdays.length === 0) {
      return {
        error: "每月自定义计划至少需要指定一个日期、月末最后一天或第 N 个周几规则",
        code: "INVALID_SCHEDULE_RULE",
      };
    }
    const rule: SchedulePlanRule = {};
    if (months.length > 0) rule.months = months;
    if (monthDays.length > 0) rule.monthDays = monthDays;
    if (includeLastDay) rule.includeLastDay = true;
    if (nthWeekdays.length > 0) rule.nthWeekdays = nthWeekdays;
    return { rule };
  }

  if (scheduleType === "custom_dates") {
    if (!Array.isArray(input.dates)) {
      return { error: "自定义日期计划至少需要选择一个有效日期", code: "INVALID_SCHEDULE_RULE" };
    }
    const validDates = new Set<string>();
    for (const item of input.dates) {
      if (isValidDateKey(item)) {
        validDates.add(item);
        if (validDates.size >= MAX_CUSTOM_DATES) break;
      } else {
        return { error: `包含无效日期：${String(item)}`, code: "INVALID_SCHEDULE_RULE" };
      }
    }
    if (validDates.size === 0) {
      return { error: "自定义日期计划至少需要选择一个有效日期", code: "INVALID_SCHEDULE_RULE" };
    }
    return { rule: { dates: [...validDates].sort() } };
  }

  return { error: "不支持的计划周期类型", code: "INVALID_SCHEDULE_TYPE" };
}

export function normalizeScheduleSlots(
  rawSlots: unknown,
): { slots: SchedulePlanSlot[] } | { error: string; code: string } {
  if (!Array.isArray(rawSlots) || rawSlots.length === 0) {
    return { error: "计划方案至少需要添加一个时间点事项", code: "INVALID_SCHEDULE_SLOTS" };
  }
  if (rawSlots.length > MAX_SLOTS_PER_PLAN) {
    return { error: `单个计划最多支持 ${MAX_SLOTS_PER_PLAN} 个时间点事项`, code: "INVALID_SCHEDULE_SLOTS" };
  }

  const slots: SchedulePlanSlot[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawSlots.length; i += 1) {
    const item = rawSlots[i];
    if (!item || typeof item !== "object") {
      return { error: `第 ${i + 1} 个时间点格式无效`, code: "INVALID_SCHEDULE_SLOTS" };
    }
    const raw = item as Record<string, unknown>;
    const startTime = typeof raw.startTime === "string" ? raw.startTime.trim() : "";
    if (!isValidTimeText(startTime)) {
      return { error: `第 ${i + 1} 个时间点的开始时间格式必须为 HH:mm`, code: "INVALID_SCHEDULE_SLOTS" };
    }
    let endTime: string | null = null;
    if (raw.endTime !== undefined && raw.endTime !== null && String(raw.endTime).trim() !== "") {
      const candidate = String(raw.endTime).trim();
      if (!isValidTimeText(candidate)) {
        return { error: `第 ${i + 1} 个时间点的结束时间格式必须为 HH:mm`, code: "INVALID_SCHEDULE_SLOTS" };
      }
      if (timeToMinutes(candidate) <= timeToMinutes(startTime)) {
        return { error: `第 ${i + 1} 个时间点的结束时间必须晚于开始时间`, code: "INVALID_SCHEDULE_SLOTS" };
      }
      endTime = candidate;
    }
    const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : "";
    if (!title) {
      return { error: `第 ${i + 1} 个时间点必须填写事项内容`, code: "INVALID_SCHEDULE_SLOTS" };
    }
    const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 1000) : "";
    const priorityNum = Number(raw.priority);
    const priority: 1 | 2 | 3 = priorityNum === 1 || priorityNum === 3 ? priorityNum : 2;
    const rawId = typeof raw.id === "string" ? raw.id.trim().slice(0, 64) : "";
    let id = rawId && !seenIds.has(rawId) ? rawId : crypto.randomUUID();
    while (seenIds.has(id)) {
      id = crypto.randomUUID();
    }
    seenIds.add(id);
    const taskId = typeof raw.taskId === "string" && raw.taskId.trim() ? raw.taskId.trim().slice(0, 128) : null;

    slots.push({
      id,
      startTime,
      endTime,
      title,
      note,
      priority,
      taskId,
    });
  }

  slots.sort((a, b) => {
    const startDiff = timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
    if (startDiff !== 0) return startDiff;
    const aEnd = a.endTime ? timeToMinutes(a.endTime) : timeToMinutes(a.startTime);
    const bEnd = b.endTime ? timeToMinutes(b.endTime) : timeToMinutes(b.startTime);
    if (aEnd !== bEnd) return aEnd - bEnd;
    return a.title.localeCompare(b.title);
  });

  return { slots };
}

function parseDateParts(dateKey: string): {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  weekday: number; // 0=Sun..6=Sat
  daysInMonth: number;
  utcMs: number;
} {
  const [year, month, day] = dateKey.split("-").map(Number);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    year,
    month,
    day,
    weekday: utcDate.getUTCDay(),
    daysInMonth,
    utcMs: utcDate.getTime(),
  };
}

/**
 * Returns the 1-based occurrence index of this weekday within its month (1..5),
 * and whether it is the last occurrence of that weekday in the month.
 */
function getWeekdayOccurrenceInMonth(day: number, daysInMonth: number): {
  nth: number;
  isLast: boolean;
} {
  const nth = Math.floor((day - 1) / 7) + 1;
  const isLast = day + 7 > daysInMonth;
  return { nth, isLast };
}

/**
 * For monthly_weekends: checks which weekend block of the month a Sat/Sun falls into.
 * A "weekend" is anchored by its Saturday (or Sunday when the 1st of the month is Sunday).
 * Specifically, Saturday's 1-based Sat index is nth; Sunday belongs to the same weekend
 * if (day - 1) is in the same month, or weekend #1 if day === 1.
 */
function getWeekendOccurrenceInMonth(
  year: number,
  month: number,
  day: number,
  weekday: number,
  daysInMonth: number,
): { nth: number; isLast: boolean } {
  // Collect all distinct weekend buckets in this month in chronological order.
  // Each Saturday starts a weekend with its following Sunday (if in the same month).
  // A leading Sunday on day 1 forms weekend #1 by itself.
  const buckets: number[][] = [];
  for (let d = 1; d <= daysInMonth; d += 1) {
    const wd = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    if (wd === 6) {
      const bucket = [d];
      if (d + 1 <= daysInMonth) bucket.push(d + 1);
      buckets.push(bucket);
    } else if (wd === 0 && d === 1) {
      buckets.push([1]);
    }
  }
  const index = buckets.findIndex((bucket) => bucket.includes(day));
  if (index < 0 || (weekday !== 0 && weekday !== 6)) {
    return { nth: 0, isLast: false };
  }
  return {
    nth: index + 1,
    isLast: index === buckets.length - 1,
  };
}

/**
 * For monthly_weekdays: groups Mon..Fri calendar weeks (Mon-starting) that contain
 * at least one weekday inside this month.
 */
function getWeekdayWeekOccurrenceInMonth(
  year: number,
  month: number,
  day: number,
  weekday: number,
  daysInMonth: number,
): { nth: number; isLast: boolean } {
  if (weekday < 1 || weekday > 5) return { nth: 0, isLast: false };
  const buckets: number[][] = [];
  let current: number[] = [];
  for (let d = 1; d <= daysInMonth; d += 1) {
    const wd = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    if (wd >= 1 && wd <= 5) {
      if (wd === 1 && current.length > 0) {
        buckets.push(current);
        current = [];
      }
      current.push(d);
    } else if (current.length > 0) {
      buckets.push(current);
      current = [];
    }
  }
  if (current.length > 0) buckets.push(current);
  const index = buckets.findIndex((bucket) => bucket.includes(day));
  if (index < 0) return { nth: 0, isLast: false };
  return {
    nth: index + 1,
    isLast: index === buckets.length - 1,
  };
}

/** Monday-based week start UTC timestamp for interval calculations */
function mondayWeekStartUtcMs(dateKey: string): number {
  const { utcMs, weekday } = parseDateParts(dateKey);
  const offsetFromMonday = weekday === 0 ? 6 : weekday - 1;
  return utcMs - offsetFromMonday * 86_400_000;
}

export function doesSchedulePlanMatchDate(
  plan: Pick<TaskSchedulePlan, "enabled" | "scheduleType" | "rule" | "createdAt">,
  dateKey: string,
): boolean {
  if (!plan.enabled || !isValidDateKey(dateKey)) return false;
  const { year, month, day, weekday, daysInMonth } = parseDateParts(dateKey);
  const rule = plan.rule || {};

  switch (plan.scheduleType) {
    case "daily":
      return true;

    case "weekdays":
      return weekday >= 1 && weekday <= 5;

    case "weekends":
      return weekday === 0 || weekday === 6;

    case "monthly_weekends": {
      if (weekday !== 0 && weekday !== 6) return false;
      if (rule.months && rule.months.length > 0 && !rule.months.includes(month)) return false;
      if (!rule.weekOccurrences || rule.weekOccurrences.length === 0) return true;
      const occ = getWeekendOccurrenceInMonth(year, month, day, weekday, daysInMonth);
      return rule.weekOccurrences.some((target) => (target === -1 ? occ.isLast : occ.nth === target));
    }

    case "monthly_weekdays": {
      if (weekday < 1 || weekday > 5) return false;
      if (rule.months && rule.months.length > 0 && !rule.months.includes(month)) return false;
      if (!rule.weekOccurrences || rule.weekOccurrences.length === 0) return true;
      const occ = getWeekdayWeekOccurrenceInMonth(year, month, day, weekday, daysInMonth);
      return rule.weekOccurrences.some((target) => (target === -1 ? occ.isLast : occ.nth === target));
    }

    case "custom_dates":
      return Array.isArray(rule.dates) && rule.dates.includes(dateKey);

    case "custom_weekly": {
      if (!Array.isArray(rule.weekdays) || !rule.weekdays.includes(weekday)) return false;
      const interval = Math.max(1, Number(rule.weekInterval) || 1);
      if (interval === 1) return true;
      const anchorKey = isValidDateKey(rule.anchorDate)
        ? rule.anchorDate
        : isValidDateKey(plan.createdAt?.slice(0, 10))
          ? plan.createdAt.slice(0, 10)
          : dateKey;
      const diffWeeks = Math.round(
        (mondayWeekStartUtcMs(dateKey) - mondayWeekStartUtcMs(anchorKey)) / (7 * 86_400_000),
      );
      if (diffWeeks < 0) return false;
      return diffWeeks % interval === 0;
    }

    case "custom_monthly": {
      if (rule.months && rule.months.length > 0 && !rule.months.includes(month)) return false;
      if (Array.isArray(rule.monthDays) && rule.monthDays.includes(day)) return true;
      if (rule.includeLastDay && day === daysInMonth) return true;
      if (Array.isArray(rule.nthWeekdays) && rule.nthWeekdays.length > 0) {
        const occ = getWeekdayOccurrenceInMonth(day, daysInMonth);
        if (
          rule.nthWeekdays.some(
            (item) =>
              item.weekday === weekday &&
              (item.nth === -1 ? occ.isLast : occ.nth === item.nth),
          )
        ) {
          return true;
        }
      }
      return false;
    }

    default:
      return false;
  }
}

function toSummary(plan: TaskSchedulePlan): ResolvedSchedulePlanSummary {
  return {
    id: plan.id,
    name: plan.name,
    color: plan.color,
    scheduleType: plan.scheduleType,
    applyMode: plan.applyMode,
    priority: plan.priority,
    slotCount: plan.slots.length,
  };
}

/**
 * Resolves all enabled plans for a specific date:
 * 1. Find all plans matching `dateKey`.
 * 2. Sort by priority DESC, updatedAt DESC.
 * 3. Find the highest priority among matching plans whose applyMode === 'replace'.
 *    - Any plan with priority < highestReplacePriority is overridden (returned in `overriddenPlans`).
 *    - All matching plans with priority >= highestReplacePriority remain active.
 *    (So a higher-priority 'merge' plan always overlays on top, and same-priority plans combine cleanly.)
 */
export function resolveDaySchedule(
  plans: TaskSchedulePlan[],
  dateKey: string,
  workspaceId: string,
  completionMap: Map<string, string>, // key: `${planId}:${slotId}` -> completedAt
): ResolvedDaySchedule {
  const matched = plans
    .filter((plan) => doesSchedulePlanMatchDate(plan, dateKey))
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  let highestReplacePriority = Number.NEGATIVE_INFINITY;
  for (const plan of matched) {
    if (plan.applyMode === "replace" && plan.priority > highestReplacePriority) {
      highestReplacePriority = plan.priority;
    }
  }

  const active: TaskSchedulePlan[] = [];
  const overridden: TaskSchedulePlan[] = [];
  for (const plan of matched) {
    if (plan.priority < highestReplacePriority) {
      overridden.push(plan);
    } else {
      active.push(plan);
    }
  }

  const slots: ResolvedScheduleSlot[] = [];
  for (const plan of active) {
    for (const slot of plan.slots) {
      const completedAt = completionMap.get(`${plan.id}:${slot.id}`) ?? null;
      slots.push({
        ...slot,
        planId: plan.id,
        planName: plan.name,
        planColor: plan.color,
        planScheduleType: plan.scheduleType,
        planApplyMode: plan.applyMode,
        planPriority: plan.priority,
        completed: completedAt !== null,
        completedAt,
      });
    }
  }

  slots.sort((a, b) => {
    const startDiff = timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
    if (startDiff !== 0) return startDiff;
    if (b.planPriority !== a.planPriority) return b.planPriority - a.planPriority;
    return a.title.localeCompare(b.title);
  });

  return {
    date: dateKey,
    workspaceId,
    activePlans: active.map(toSummary),
    overriddenPlans: overridden.map(toSummary),
    slots,
  };
}

export function resolveMonthPreview(
  plans: TaskSchedulePlan[],
  monthKey: string,
  workspaceId: string,
): Array<{
  date: string;
  activePlans: ResolvedSchedulePlanSummary[];
  slotCount: number;
}> {
  const [year, month] = monthKey.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const emptyCompletions = new Map<string, string>();
  const days: Array<{
    date: string;
    activePlans: ResolvedSchedulePlanSummary[];
    slotCount: number;
  }> = [];

  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateKey = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const resolved = resolveDaySchedule(plans, dateKey, workspaceId, emptyCompletions);
    days.push({
      date: dateKey,
      activePlans: resolved.activePlans,
      slotCount: resolved.slots.length,
    });
  }
  return days;
}
