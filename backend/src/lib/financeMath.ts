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
