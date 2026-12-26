import type {
  MonthlyWeekOccurrence,
  ResolvedScheduleSlot,
  SchedulePlanInput,
  SchedulePlanRule,
  SchedulePlanSlot,
  SchedulePlanType,
  TaskSchedulePlan,
} from "@/lib/taskSchedulePlansApi";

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

export const SCHEDULE_PLAN_COLORS = [
  "#6366f1", // indigo
  "#06b6d4", // cyan
  "#10b981", // emerald
  "#f59e0b", // amber
  "#ec4899", // pink
  "#8b5cf6", // violet
  "#ef4444", // rose
  "#3b82f6", // blue
] as const;

export function timeToMinutes(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return (Number.isFinite(hours) ? hours : 0) * 60 + (Number.isFinite(minutes) ? minutes : 0);
}

export function slotDurationMinutes(slot: Pick<SchedulePlanSlot, "startTime" | "endTime">): number {
  if (!slot.endTime) return 0;
  return Math.max(0, timeToMinutes(slot.endTime) - timeToMinutes(slot.startTime));
}

export function findConflictingScheduleSlotKeys(
  slots: Array<Pick<ResolvedScheduleSlot, "planId" | "id" | "startTime" | "endTime">>,
): Set<string> {
  const timed = slots
    .filter((slot) => Boolean(slot.endTime))
    .map((slot) => ({
      key: `${slot.planId}:${slot.id}`,
      start: timeToMinutes(slot.startTime),
      end: timeToMinutes(slot.endTime!),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const conflicts = new Set<string>();
  for (let i = 0; i < timed.length; i += 1) {
    for (let j = i + 1; j < timed.length; j += 1) {
      if (timed[j].start >= timed[i].end) break;
      conflicts.add(timed[i].key);
      conflicts.add(timed[j].key);
    }
  }
  return conflicts;
}

export function totalScheduleMinutes(
  slots: Array<Pick<SchedulePlanSlot, "startTime" | "endTime">>,
): number {
  return slots.reduce((sum, slot) => sum + slotDurationMinutes(slot), 0);
}

export function getMonthKeyFromDate(dateKey: string): string {
  return dateKey.slice(0, 7);
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(year, month - 1 + deltaMonths, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export interface RuleSummaryLabels {
  typeLabels: Record<SchedulePlanType, string>;
  weekdayShort: string[]; // 0=Sun..6=Sat
  monthUnit: string;
  everyMonth: string;
  allOccurrences: string;
  occurrenceLabels: Record<MonthlyWeekOccurrence, string>;
  everyNWeeks: (n: number) => string;
  monthDayUnit: (day: number) => string;
  lastDay: string;
  dateCount: (count: number) => string;
}

export function formatScheduleRuleSummary(
  plan: Pick<TaskSchedulePlan, "scheduleType" | "rule">,
  labels: RuleSummaryLabels,
): string {
  const rule: SchedulePlanRule = plan.rule || {};
  const monthsPart =
    rule.months && rule.months.length > 0 && rule.months.length < 12
      ? `${rule.months.join("、")}${labels.monthUnit}`
      : "";

  switch (plan.scheduleType) {
    case "daily":
    case "weekdays":
    case "weekends":
      return labels.typeLabels[plan.scheduleType];

    case "monthly_weekends":
    case "monthly_weekdays": {
      const scope = monthsPart || labels.everyMonth;
      const occ =
        rule.weekOccurrences && rule.weekOccurrences.length > 0
          ? rule.weekOccurrences.map((v) => labels.occurrenceLabels[v]).join(" / ")
          : labels.allOccurrences;
      return `${scope} · ${occ} · ${labels.typeLabels[plan.scheduleType]}`;
    }

    case "custom_weekly": {
      const days = (rule.weekdays || []).map((d) => labels.weekdayShort[d] ?? String(d)).join("、");
      const interval = (rule.weekInterval || 1) > 1 ? `${labels.everyNWeeks(rule.weekInterval!)} · ` : "";
      return `${interval}${days || labels.typeLabels.custom_weekly}`;
    }

    case "custom_monthly": {
      const scope = monthsPart || labels.everyMonth;
      const parts: string[] = [];
      if (rule.monthDays && rule.monthDays.length > 0) {
        parts.push(rule.monthDays.map((d) => labels.monthDayUnit(d)).join("、"));
      }
      if (rule.includeLastDay) {
        parts.push(labels.lastDay);
      }
      if (rule.nthWeekdays && rule.nthWeekdays.length > 0) {
        parts.push(
          rule.nthWeekdays
            .map((item) => `${labels.occurrenceLabels[item.nth]}${labels.weekdayShort[item.weekday] ?? ""}`)
            .join("、"),
        );
      }
      return `${scope} · ${parts.join(" · ") || labels.typeLabels.custom_monthly}`;
    }

    case "custom_dates": {
      const dates = rule.dates || [];
      if (dates.length <= 3) return dates.join("、") || labels.typeLabels.custom_dates;
      return `${dates.slice(0, 2).join("、")} ${labels.dateCount(dates.length)}`;
    }
  }
}

export type SchedulePlanPresetKey =
  | "workday"
  | "weekend"
  | "monthly_review"
  | "fitness"
  | "diet";

export interface SchedulePlanPreset {
  key: SchedulePlanPresetKey;
  category: "routine" | "fitness" | "diet";
  input: SchedulePlanInput;
}

export function buildPresetPlans(isZh: boolean): SchedulePlanPreset[] {
  if (isZh) {
    return [
      {
        key: "workday",
        category: "routine",
        input: {
          name: "周一到周五 · 高效工作日",
          description: "工作日固定作息与深度工作时间表",
          color: "#6366f1",
          scheduleType: "weekdays",
          applyMode: "replace",
          priority: 20,
          rule: {},
          slots: [
            { startTime: "08:30", endTime: "09:00", title: "晨间梳理与今日三件大事", note: "查看昨日遗留并确认优先级", priority: 2 },
            { startTime: "09:00", endTime: "11:30", title: "核心任务深度专注", note: "关闭无关通知，推进最高优先级任务", priority: 3 },
            { startTime: "14:00", endTime: "16:30", title: "协作沟通与日常推进", note: "处理消息、会议与项目跟进", priority: 2 },
            { startTime: "17:30", endTime: "18:00", title: "日终复盘与明日清单", note: "记录完成情况并整理收尾", priority: 2 },
          ],
        },
      },
      {
        key: "weekend",
        category: "routine",
        input: {
          name: "周末计划 · 充电与生活",
          description: "周六日专属节奏，自动替代工作日计划",
          color: "#10b981",
          scheduleType: "weekends",
          applyMode: "replace",
          priority: 25,
          rule: {},
          slots: [
            { startTime: "09:30", endTime: "10:30", title: "慢节奏早餐与阅读", note: "", priority: 1 },
            { startTime: "10:30", endTime: "12:00", title: "运动锻炼 / 户外散步", note: "", priority: 2 },
            { startTime: "15:00", endTime: "17:00", title: "个人兴趣与深度学习", note: "", priority: 2 },
            { startTime: "20:00", endTime: "20:45", title: "周度复盘与下周计划", note: "", priority: 2 },
          ],
        },
      },
      {
        key: "monthly_review",
        category: "routine",
        input: {
          name: "每月月末 · 复盘与整理",
          description: "叠加在月末最后一天执行，不替换原有日程",
          color: "#f59e0b",
          scheduleType: "custom_monthly",
          applyMode: "merge",
          priority: 40,
          rule: { includeLastDay: true },
          slots: [
            { startTime: "19:30", endTime: "20:30", title: "月度目标复盘与账单核对", note: "总结本月产出并规划下月重点", priority: 3 },
          ],
        },
      },
      {
        key: "fitness",
        category: "fitness",
        input: {
          name: "每周健身计划 · 力量与有氧",
          description: "周一/三/五/日叠加训练安排，不覆盖原有工作日程",
          color: "#ef4444",
          scheduleType: "custom_weekly",
          applyMode: "merge",
          priority: 30,
          rule: { weekdays: [1, 3, 5, 0], weekInterval: 1 },
          slots: [
            { startTime: "19:15", endTime: "19:30", title: "动态热身与关节激活", note: "肩髋活动度 + 轻量激活 2 组，预防受伤", priority: 2 },
            { startTime: "19:30", endTime: "20:15", title: "主训练（推/拉/下肢/有氧轮换）", note: "周一上肢推、周三上肢拉、周五下肢与核心、周日低强度有氧", priority: 3 },
            { startTime: "20:15", endTime: "20:30", title: "静态拉伸与练后补水", note: "重点拉伸目标肌群，补充水分与蛋白质", priority: 1 },
          ],
        },
      },
      {
        key: "diet",
        category: "diet",
        input: {
          name: "每日饮食计划 · 均衡三餐",
          description: "每天叠加三餐与饮水节点，辅助规律饮食与体重管理",
          color: "#06b6d4",
          scheduleType: "daily",
          applyMode: "merge",
          priority: 15,
          rule: {},
          slots: [
            { startTime: "07:45", endTime: "08:15", title: "早餐 · 优质蛋白 + 复合碳水", note: "例如：鸡蛋 2 个 + 全麦吐司/燕麦 + 无糖豆浆或牛奶", priority: 2 },
            { startTime: "12:00", endTime: "12:40", title: "午餐 · 拳头主食 + 掌心蛋白 + 双拳蔬菜", note: "优先清蒸/煎烤做法，控制油脂与精制糖", priority: 2 },
            { startTime: "16:30", endTime: "16:45", title: "下午补水与轻加餐", note: "喝水 500ml；如饥饿可补充无糖酸奶、坚果或低糖水果", priority: 1 },
            { startTime: "18:00", endTime: "18:30", title: "晚餐 · 清淡高纤控碳", note: "鱼虾/鸡胸/豆腐配深色蔬菜，睡前 3 小时尽量不进食", priority: 2 },
          ],
        },
      },
    ];
  }

  return [
    {
      key: "workday",
      category: "routine",
      input: {
        name: "Mon–Fri · Focus Routine",
        description: "Core weekday schedule for deep work and wrap-up",
        color: "#6366f1",
        scheduleType: "weekdays",
        applyMode: "replace",
        priority: 20,
        rule: {},
        slots: [
          { startTime: "08:30", endTime: "09:00", title: "Morning review & top 3 goals", note: "", priority: 2 },
          { startTime: "09:00", endTime: "11:30", title: "Deep focus block", note: "", priority: 3 },
          { startTime: "14:00", endTime: "16:30", title: "Collaboration & follow-ups", note: "", priority: 2 },
          { startTime: "17:30", endTime: "18:00", title: "Daily wrap-up & tomorrow prep", note: "", priority: 2 },
        ],
      },
    },
    {
      key: "weekend",
      category: "routine",
      input: {
        name: "Weekend · Recharge & Life",
        description: "Dedicated Saturday & Sunday rhythm",
        color: "#10b981",
        scheduleType: "weekends",
        applyMode: "replace",
        priority: 25,
        rule: {},
        slots: [
          { startTime: "09:30", endTime: "10:30", title: "Slow morning & reading", note: "", priority: 1 },
          { startTime: "10:30", endTime: "12:00", title: "Workout / outdoor walk", note: "", priority: 2 },
          { startTime: "15:00", endTime: "17:00", title: "Personal project & learning", note: "", priority: 2 },
          { startTime: "20:00", endTime: "20:45", title: "Weekly review & next week plan", note: "", priority: 2 },
        ],
      },
    },
    {
      key: "monthly_review",
      category: "routine",
      input: {
        name: "Month-End · Review Overlay",
        description: "Overlays on the last day of each month",
        color: "#f59e0b",
        scheduleType: "custom_monthly",
        applyMode: "merge",
        priority: 40,
        rule: { includeLastDay: true },
        slots: [
          { startTime: "19:30", endTime: "20:30", title: "Monthly review & goal reset", note: "", priority: 3 },
        ],
      },
    },
    {
      key: "fitness",
      category: "fitness",
      input: {
        name: "Weekly Workout · Strength & Cardio",
        description: "Overlays on Mon/Wed/Fri/Sun without replacing your main routine",
        color: "#ef4444",
        scheduleType: "custom_weekly",
        applyMode: "merge",
        priority: 30,
        rule: { weekdays: [1, 3, 5, 0], weekInterval: 1 },
        slots: [
          { startTime: "19:15", endTime: "19:30", title: "Dynamic warm-up & mobility", note: "Joint mobility and 2 light activation sets", priority: 2 },
          { startTime: "19:30", endTime: "20:15", title: "Main workout (Push / Pull / Legs / Cardio)", note: "Mon push, Wed pull, Fri legs & core, Sun Zone-2 cardio", priority: 3 },
          { startTime: "20:15", endTime: "20:30", title: "Cool-down stretch & hydration", note: "Static stretch target muscles and rehydrate", priority: 1 },
        ],
      },
    },
    {
      key: "diet",
      category: "diet",
      input: {
        name: "Daily Meal Plan · Balanced Nutrition",
        description: "Overlays daily meal and hydration checkpoints on top of your routine",
        color: "#06b6d4",
        scheduleType: "daily",
        applyMode: "merge",
        priority: 15,
        rule: {},
        slots: [
          { startTime: "07:45", endTime: "08:15", title: "Breakfast · High protein + complex carbs", note: "e.g., 2 eggs, oats or whole-grain toast, unsweetened milk/soy milk", priority: 2 },
          { startTime: "12:00", endTime: "12:40", title: "Lunch · Balanced protein, carbs & greens", note: "Lean protein, moderate whole grains, generous vegetables", priority: 2 },
          { startTime: "16:30", endTime: "16:45", title: "Afternoon hydration & light snack", note: "500ml water; optional Greek yogurt, nuts, or low-GI fruit", priority: 1 },
          { startTime: "18:00", endTime: "18:30", title: "Dinner · Light, fiber-rich & lower carb", note: "Fish, poultry, or tofu with leafy greens; finish 3h before sleep", priority: 2 },
        ],
      },
    },
  ];
}
