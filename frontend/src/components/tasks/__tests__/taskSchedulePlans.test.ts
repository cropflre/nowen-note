import { describe, expect, it } from "vitest";
import {
  buildPresetPlans,
  findConflictingScheduleSlotKeys,
  formatScheduleRuleSummary,
  shiftMonthKey,
  totalScheduleMinutes,
  type RuleSummaryLabels,
} from "../taskSchedulePlans";

const zhLabels: RuleSummaryLabels = {
  typeLabels: {
    daily: "每天计划",
    weekdays: "周一到周五",
    weekends: "周末计划",
    monthly_weekends: "每月周末",
    monthly_weekdays: "每月工作日",
    custom_dates: "自定义日期",
    custom_weekly: "每周自定义",
    custom_monthly: "每月自定义",
  },
  weekdayShort: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
  monthUnit: "月",
  everyMonth: "全年每月",
  allOccurrences: "当月全部",
  occurrenceLabels: {
    1: "第 1 个",
    2: "第 2 个",
    3: "第 3 个",
    4: "第 4 个",
    [-1]: "最后一个",
  },
  everyNWeeks: (n) => `每 ${n} 周`,
  monthDayUnit: (d) => `${d} 日`,
  lastDay: "包含每月最后一天",
  dateCount: (count) => `等 ${count} 天`,
};

describe("taskSchedulePlans helpers", () => {
  it("formats rule summaries across all schedule types", () => {
    expect(formatScheduleRuleSummary({ scheduleType: "daily", rule: {} }, zhLabels)).toBe("每天计划");
    expect(
      formatScheduleRuleSummary(
        { scheduleType: "monthly_weekends", rule: { months: [1, 6], weekOccurrences: [1, -1] } },
        zhLabels,
      ),
    ).toBe("1、6月 · 第 1 个 / 最后一个 · 每月周末");
    expect(
      formatScheduleRuleSummary(
        { scheduleType: "custom_weekly", rule: { weekdays: [1, 3, 5], weekInterval: 2 } },
        zhLabels,
      ),
    ).toBe("每 2 周 · 周一、周三、周五");
    expect(
      formatScheduleRuleSummary(
        {
          scheduleType: "custom_monthly",
          rule: { monthDays: [1, 15], includeLastDay: true, nthWeekdays: [{ nth: -1, weekday: 0 }] },
        },
        zhLabels,
      ),
    ).toBe("全年每月 · 1 日、15 日 · 包含每月最后一天 · 最后一个周日");
    expect(
      formatScheduleRuleSummary(
        {
          scheduleType: "custom_dates",
          rule: { dates: ["2026-05-01", "2026-05-03", "2026-05-10", "2026-05-20"] },
        },
        zhLabels,
      ),
    ).toBe("2026-05-01、2026-05-03 等 4 天");
  });

  it("detects overlapping schedule slots while ignoring point-in-time slots", () => {
    const conflicts = findConflictingScheduleSlotKeys([
      { planId: "p1", id: "s1", startTime: "09:00", endTime: "10:30" },
      { planId: "p1", id: "s2", startTime: "10:00", endTime: "11:00" },
      { planId: "p1", id: "s3", startTime: "11:00", endTime: "12:00" },
      { planId: "p2", id: "s4", startTime: "10:15", endTime: null },
    ]);
    expect([...conflicts].sort()).toEqual(["p1:s1", "p1:s2"]);
  });

  it("calculates total scheduled minutes and shifts month keys across year boundaries", () => {
    expect(
      totalScheduleMinutes([
        { startTime: "08:30", endTime: "09:00" },
        { startTime: "10:00", endTime: null },
        { startTime: "14:00", endTime: "15:30" },
      ]),
    ).toBe(120);
    expect(shiftMonthKey("2026-01", -1)).toBe("2025-12");
    expect(shiftMonthKey("2026-12", 1)).toBe("2027-01");
  });

  it("provides localized quick-start presets including fitness and diet without overlap", () => {
    const zh = buildPresetPlans(true);
    const en = buildPresetPlans(false);
    expect(zh.map((p) => p.key)).toEqual(["workday", "weekend", "monthly_review", "fitness", "diet"]);
    expect(en.map((p) => p.key)).toEqual(["workday", "weekend", "monthly_review", "fitness", "diet"]);
    expect(zh[0].input.slots.length).toBeGreaterThanOrEqual(3);

    const fitness = zh.find((p) => p.key === "fitness")!;
    const diet = zh.find((p) => p.key === "diet")!;
    const workday = zh.find((p) => p.key === "workday")!;
    expect(fitness.input.applyMode).toBe("merge");
    expect(fitness.input.scheduleType).toBe("custom_weekly");
    expect(diet.input.applyMode).toBe("merge");
    expect(diet.input.scheduleType).toBe("daily");

    // Merging workday + diet + fitness on the same day should have zero time conflicts
    const combinedSlots = [workday, diet, fitness].flatMap((preset) =>
      preset.input.slots.map((slot, idx) => ({
        planId: preset.key,
        id: `${preset.key}-${idx}`,
        startTime: slot.startTime,
        endTime: slot.endTime ?? null,
      })),
    );
    expect([...findConflictingScheduleSlotKeys(combinedSlots)]).toEqual([]);
  });
});
