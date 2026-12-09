// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import type { ForeshadowingStatus, NovelForeshadowing } from "./types.js";

export const FORESHADOWING_STATUS_LABELS: Record<ForeshadowingStatus, string> = {
  open: "已埋设",
  advanced: "已推进",
  delayed: "已延期",
  resolved: "已回收",
};

/** 一键推进：埋设 → 推进 → 回收；延期的伏笔重新推进。已回收时返回 null。 */
export function nextForeshadowingStatus(status: ForeshadowingStatus): ForeshadowingStatus | null {
  if (status === "resolved") return null;
  return status === "advanced" ? "resolved" : "advanced";
}

export interface ForeshadowingAlert<T extends NovelForeshadowing = NovelForeshadowing> {
  item: T;
  /** 超过预期回收章节多少章 */
  overdueBy: number;
}

/** 未回收且已经越过预期回收章节的伏笔，拖得最久的排最前。 */
export function findOverdueForeshadowings<T extends NovelForeshadowing>(
  items: readonly T[],
  currentChapter: number | null | undefined,
): Array<ForeshadowingAlert<T>> {
  if (typeof currentChapter !== "number") return [];
  const alerts: Array<ForeshadowingAlert<T>> = [];
  for (const item of items) {
    if (item.status === "resolved" || item.expectedChapter === null || currentChapter <= item.expectedChapter) continue;
    alerts.push({ item, overdueBy: currentChapter - item.expectedChapter });
  }
  return alerts.sort((left, right) => right.overdueBy - left.overdueBy
    || (left.item.expectedChapter as number) - (right.item.expectedChapter as number));
}

const CHINESE_DIGITS: Record<string, number> = {
  零: 0, "〇": 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CHINESE_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

function parseChineseNumber(text: string): number | null {
  if (/^[零〇一二两三四五六七八九]+$/.test(text)) {
    // 一二三 → 123
    return text.split("").reduce((sum, char) => sum * 10 + CHINESE_DIGITS[char], 0);
  }
  let total = 0;
  let digit = 0;
  for (const char of text.split("")) {
    if (char in CHINESE_DIGITS) {
      digit = CHINESE_DIGITS[char];
    } else if (char in CHINESE_UNITS) {
      total += (digit || 1) * CHINESE_UNITS[char];
      digit = 0;
    } else {
      return null;
    }
  }
  return total + digit;
}

/** 从章节标题识别章节号：第12章 / 第一百零三章 / Chapter 8 / 012 雨夜。识别不出返回 null。 */
export function parseChapterNumber(title: string | null | undefined): number | null {
  const text = (title || "").replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0)).trim();
  const named = /第\s*([0-9]{1,5}|[零〇一二两三四五六七八九十百千]{1,9})\s*[章回节]/.exec(text);
  if (named) {
    const value = /^[0-9]/.test(named[1]) ? parseInt(named[1], 10) : parseChineseNumber(named[1]);
    return value !== null && value > 0 ? value : null;
  }
  const plain = /^(?:chapter|ch\.?)\s*([0-9]{1,5})\b/i.exec(text) || /^([0-9]{1,4})(?:$|[\s.、_：:-])/.exec(text);
  if (!plain) return null;
  const value = parseInt(plain[1], 10);
  return value > 0 ? value : null;
}
