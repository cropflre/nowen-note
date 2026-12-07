/**
 * TASK-RECURRENCE-LUNAR-01: 农历转换适配层
 *
 * 封装 lunar-javascript 库，提供：
 * - 公历转农历
 * - 农历转公历（含日期溢出兜底）
 * - 计算农历年循环的下一次公历日期
 *
 */

import { Solar, Lunar, LunarYear } from "lunar-javascript";

export interface LunarInfo {
  lunarYear: number;
  lunarMonth: number; // 1-12
  lunarDay: number;
  leap: boolean;
  monthChinese: string; // "正"~"腊"
  dayChinese: string; // "初一"~"三十"
}

export interface LunarRepeatRule {
  interval: number;
  lunarMonth: number; // 1-12
  lunarDay: number; // 1-30
  leap?: boolean;
}

/** 公历日期字符串 → 农历信息 */
export function solarToLunar(dateStr: string): LunarInfo {
  const [y, m, d] = dateStr.split("-").map(Number);
  const solar = Solar.fromYmd(y, m, d);
  const lunar = solar.getLunar();
  return {
    lunarYear: lunar.getYear(),
    lunarMonth: Math.abs(lunar.getMonth()),
    lunarDay: lunar.getDay(),
    leap: lunar.getMonth() < 0,
    monthChinese: lunar.getMonthInChinese(),
    dayChinese: lunar.getDayInChinese(),
  };
}

/** 闰月不存在时回退到平月，日期超出目标月时取月末。 */
export function lunarToSolar(lunarYear: number, lunarMonth: number, lunarDay: number, leap = false): string | null {
  if (!Number.isInteger(lunarYear) || lunarYear < 1 || lunarYear > 9999
    || !Number.isInteger(lunarMonth) || lunarMonth < 1 || lunarMonth > 12
    || !Number.isInteger(lunarDay) || lunarDay < 1 || lunarDay > 30) return null;
  const year = LunarYear.fromYear(lunarYear);
  const month = leap && year.getMonth(-lunarMonth) ? -lunarMonth : lunarMonth;
  const target = year.getMonth(month);
  if (!target) return null;
  return Lunar.fromYmd(lunarYear, month, Math.min(lunarDay, target.getDayCount())).getSolar().toYmd();
}

/**
 * 计算农历年循环的下一次公历日期。
 *
 * 规则：
 * 1. baseDate 转换为农历，取 lunarYear
 * 2. nextLunarYear = lunarYear + interval
 * 3. 用 rule.lunarMonth / rule.lunarDay 转换为目标公历
 * 4. 如果 lunarDay 不存在（如小月三十），落到该月最后一天
 */
export function getNextLunarYearDate(baseDate: Date, rule: LunarRepeatRule): Date | null {
  const baseStr = `${baseDate.getFullYear()}-${String(baseDate.getMonth() + 1).padStart(2, "0")}-${String(baseDate.getDate()).padStart(2, "0")}`;
  try {
    const { lunarYear } = solarToLunar(baseStr);
    const solarStr = lunarToSolar(lunarYear + rule.interval, rule.lunarMonth, rule.lunarDay, rule.leap);
    return solarStr ? new Date(`${solarStr}T00:00:00`) : null;
  } catch {
    // 公历改历时跳过的历史日期无法转换为农历。
    return null;
  }
}
