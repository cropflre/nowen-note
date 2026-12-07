import { Solar, Lunar, LunarYear } from "lunar-javascript";

export interface LunarInfo {
  lunarYear: number;
  lunarMonth: number;
  lunarDay: number;
  leap: boolean;
  monthChinese: string;
  dayChinese: string;
}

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

export interface LunarRepeatRule {
  interval: number;
  lunarMonth: number;
  lunarDay: number;
  leap?: boolean;
}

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

export const LUNAR_MONTH_NAMES = [
  "正月", "二月", "三月", "四月", "五月", "六月",
  "七月", "八月", "九月", "十月", "冬月", "腊月",
];

export const LUNAR_DAY_NAMES = [
  "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
  "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
  "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
];
