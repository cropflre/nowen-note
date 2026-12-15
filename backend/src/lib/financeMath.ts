/**
 * 财务与资产中心纯计算工具。
 *
 * 金额一律为整数「分」，比率为基点（1% = 100bp），日期为 YYYY-MM-DD。
 * 乘法使用 BigInt，避免大额 × 天数 × 比率时超出安全整数范围。
 */

export type AssetStatus = "active" | "idle" | "sold" | "retired";
export type ValuationMode = "manual" | "depreciation";

/** 单笔金额上限：约 9.99 亿元，远低于 Number.MAX_SAFE_INTEGER。 */
export const MAX_AMOUNT_CENTS = 99_999_999_999;

export function isAmountCents(value: unknown, options: { allowZero?: boolean; allowNegative?: boolean } = {}): value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return false;
  if (Math.abs(value) > MAX_AMOUNT_CENTS) return false;
  if (value === 0) return !!options.allowZero;
  if (value < 0) return !!options.allowNegative;
  return true;
}

export function isDateKey(raw: unknown): raw is string {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [year, month, day] = raw.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

export function isMonthKey(raw: unknown): raw is string {
  return typeof raw === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw);
}

/** 记账时分：24 小时制 HH:mm。 */
export function isTimeKey(raw: unknown): raw is string {
  return typeof raw === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw);
}

/** 从 "YYYY-MM-DD HH:MM[:SS]" 取出合法的 HH:mm；只有日期或时分越界时返回 null。 */
export function timeKeyFromTimestamp(raw: string | null | undefined): string | null {
  const match = /[T\s](\d{2}):(\d{2})/.exec(raw ?? "");
  const value = match ? `${match[1]}:${match[2]}` : null;
  return isTimeKey(value) ? value : null;
}

export function localDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function dayNumber(dateKey: string): number {
  const [year, month, day] = dateKey.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** b - a（天），日期均为 YYYY-MM-DD。 */
export function daysBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}

/** 返回 YYYY-MM 前推 offset 个月后的月份键。 */
export function shiftMonth(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const total = year * 12 + (month - 1) + offset;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

export function monthRange(monthKey: string): { from: string; to: string } {
  const [year, month] = monthKey.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${monthKey}-01`, to: `${monthKey}-${String(lastDay).padStart(2, "0")}` };
}

export interface AssetMetricInput {
  status: AssetStatus;
  purchasePriceCents: number;
  extraCostCents: number;
  valuationMode: ValuationMode;
  manualValueCents: number | null;
  annualDepreciationBp: number | null;
  salvageValueCents: number;
  purchasedOn: string;
  startedOn: string | null;
  endedOn: string | null;
  soldPriceCents: number | null;
  targetDays: number | null;
}

export interface AssetMetrics {
  holdingDays: number;
  totalCostCents: number;
  currentValueCents: number;
  netCostCents: number;
  dailyCostCents: number;
  /** 0..1，未设置目标天数时为 null。 */
  targetProgress: number | null;
}

function isEnded(status: AssetStatus): boolean {
  return status === "sold" || status === "retired";
}

/** 持有天数：起点为启用日（缺省为购入日），在役/闲置止于今天，已售出/退役止于结束日；至少 1 天。 */
export function holdingDays(item: Pick<AssetMetricInput, "status" | "purchasedOn" | "startedOn" | "endedOn">, today: string): number {
  const start = item.startedOn || item.purchasedOn;
  const end = isEnded(item.status) && item.endedOn ? item.endedOn : today;
  return Math.max(1, daysBetween(start, end) + 1);
}

/** 线性折旧：购入价按年折旧率随已使用天数递减，不低于残值且不低于 0。 */
export function depreciatedValueCents(
  purchasePriceCents: number,
  annualDepreciationBp: number,
  elapsedDays: number,
  salvageValueCents = 0,
): number {
  const days = Math.max(0, elapsedDays);
  const depreciation = (BigInt(purchasePriceCents) * BigInt(annualDepreciationBp) * BigInt(days)) / (10_000n * 365n);
  const value = BigInt(purchasePriceCents) - depreciation;
  const floor = BigInt(Math.max(0, Math.min(salvageValueCents, purchasePriceCents)));
  return Number(value > floor ? value : floor);
}

export function currentValueCents(item: AssetMetricInput, today: string): number {
  if (isEnded(item.status)) return 0;
  if (item.valuationMode === "manual") return item.manualValueCents ?? 0;
  const start = item.startedOn || item.purchasedOn;
  return depreciatedValueCents(
    item.purchasePriceCents,
    item.annualDepreciationBp ?? 0,
    daysBetween(start, today),
    item.salvageValueCents,
  );
}

export function computeAssetMetrics(item: AssetMetricInput, today: string): AssetMetrics {
  const days = holdingDays(item, today);
  const totalCostCents = item.purchasePriceCents + item.extraCostCents;
  const netCostCents = totalCostCents - (item.status === "sold" ? item.soldPriceCents ?? 0 : 0);
  return {
    holdingDays: days,
    totalCostCents,
    currentValueCents: currentValueCents(item, today),
    netCostCents,
    dailyCostCents: Math.round(netCostCents / days),
    targetProgress: item.targetDays ? Math.min(1, days / item.targetDays) : null,
  };
}

export interface BalanceSummary {
  assetsCents: number;
  liabilitiesCents: number;
  netCents: number;
}

/** 正余额计资产，负余额（如信用卡欠款）计负债。 */
export function summarizeBalances(balances: number[]): BalanceSummary {
  let assetsCents = 0;
  let liabilitiesCents = 0;
  for (const balance of balances) {
    if (balance >= 0) assetsCents += balance;
    else liabilitiesCents += -balance;
  }
  return { assetsCents, liabilitiesCents, netCents: assetsCents - liabilitiesCents };
}

export function centsToYuanString(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** CSV 单元格转义；文本单元格以公式字符开头时加 ' 防 CSV 注入。 */
export function csvCell(value: string | number | null | undefined, options: { text?: boolean } = {}): string {
  let raw = value === null || value === undefined ? "" : String(value);
  if (options.text && /^[=+\-@\t\r]/.test(raw)) raw = `'${raw}`;
  return /[",\r\n]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
}

// ----- 订阅服务周期推算与强弱匹配 -----

export type SubscriptionKind = "membership" | "utility";
export type SubscriptionCycle = "weekly" | "monthly" | "quarterly" | "yearly" | "custom";
export type SubscriptionStatus = "active" | "paused" | "cancelled" | "ended";
export type SubscriptionMatchStrength = "strong" | "weak";

export function addDaysToDateKey(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/** 按自然月推算，月末/闰日一律封顶在目标月最后一天（避免 1/31 + 1 月溢出到 3/3）。 */
export function addMonthsClamped(dateKey: string, months: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDay);
  return `${targetYear}-${String(targetMonth).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

/** 将订阅到期日向后推进一个计费周期（月末/闰日封顶）。 */
export function advanceSubscriptionDate(
  dateKey: string,
  cycle: SubscriptionCycle,
  cycleDays?: number | null,
): string {
  switch (cycle) {
    case "weekly":
      return addDaysToDateKey(dateKey, 7);
    case "monthly":
      return addMonthsClamped(dateKey, 1);
    case "quarterly":
      return addMonthsClamped(dateKey, 3);
    case "yearly":
      return addMonthsClamped(dateKey, 12);
    case "custom": {
      const days = cycleDays && Number.isInteger(cycleDays) && cycleDays > 0 ? cycleDays : 30;
      return addDaysToDateKey(dateKey, days);
    }
  }
}

/** 折合每月金额（整数分）。 */
export function monthlyEquivalentCents(
  amountCents: number,
  cycle: SubscriptionCycle,
  cycleDays?: number | null,
): number {
  if (amountCents <= 0) return 0;
  switch (cycle) {
    case "monthly":
      return amountCents;
    case "quarterly":
      return Math.round(amountCents / 3);
    case "yearly":
      return Math.round(amountCents / 12);
    case "weekly":
      return Math.round((amountCents * 365) / (7 * 12));
    case "custom": {
      const days = cycleDays && cycleDays > 0 ? cycleDays : 30;
      return Math.round((amountCents * 365) / (days * 12));
    }
  }
}

/** 折合每年金额（整数分）。 */
export function yearlyEquivalentCents(
  amountCents: number,
  cycle: SubscriptionCycle,
  cycleDays?: number | null,
): number {
  if (amountCents <= 0) return 0;
  switch (cycle) {
    case "monthly":
      return amountCents * 12;
    case "quarterly":
      return amountCents * 4;
    case "yearly":
      return amountCents;
    case "weekly":
      return Math.round((amountCents * 365) / 7);
    case "custom": {
      const days = cycleDays && cycleDays > 0 ? cycleDays : 30;
      return Math.round((amountCents * 365) / days);
    }
  }
}

/** 拆分匹配关键词（支持中英文逗号与顿号），去重去空。 */
export function parseMatchKeywords(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[,，、;\n]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

const LEADING_DECORATION_RE = /^[\s\-—–·•:：/\\|]+/;
const COUNTERPARTY_SEGMENT_RE = /[（(【\[]([^）)】\]]+)[）)】\]]/g;

/**
 * 按「位置」而非关键词长度判定订阅流水匹配强弱：
 * - 强匹配（strong）：交易对方（payee）包含关键词、备注以关键词开头、括号内对手方段包含关键词、或标签精确匹配；
 * - 弱匹配（weak）：仅在备注中间作为子串出现（例如「充电费用」命中「电费」）。
 */
export function matchSubscriptionTransaction(
  note: string,
  keywords: readonly string[],
  tags: readonly string[] = [],
  payee?: string | null,
): { strength: SubscriptionMatchStrength; keyword: string } | null {
  if (keywords.length === 0) return null;
  const rawNote = (note || "").trim();
  const normalizedNote = rawNote.replace(LEADING_DECORATION_RE, "").toLowerCase();
  const normalizedPayee = (payee || "").trim().toLowerCase();
  const normalizedTags = tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean);

  const counterpartySegments: string[] = [];
  COUNTERPARTY_SEGMENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COUNTERPARTY_SEGMENT_RE.exec(rawNote)) !== null) {
    const seg = match[1]?.trim().toLowerCase();
    if (seg) counterpartySegments.push(seg);
  }

  let weakHit: { strength: "weak"; keyword: string } | null = null;
  for (const keyword of keywords) {
    const needle = keyword.trim().toLowerCase();
    if (!needle) continue;

    if (normalizedPayee && normalizedPayee.includes(needle)) {
      return { strength: "strong", keyword };
    }
    if (normalizedNote.startsWith(needle)) {
      return { strength: "strong", keyword };
    }
    if (counterpartySegments.some((seg) => seg.includes(needle))) {
      return { strength: "strong", keyword };
    }
    if (normalizedTags.includes(needle)) {
      return { strength: "strong", keyword };
    }
    if (!weakHit && normalizedNote.includes(needle)) {
      weakHit = { strength: "weak", keyword };
    }
  }
  return weakHit;
}
