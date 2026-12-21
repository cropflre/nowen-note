/**
 * 财务前端纯函数：元 ↔ 分的精确转换（只做字符串解析，不做浮点乘法）、脱敏、分组。
 * 物品折旧/日均成本等指标由后端统一计算并随响应返回，前端不重复实现。
 */
import type { FinanceCategory, FinanceSubscriptionCycle, FinanceTransaction } from "./financeTypes";

export const MONEY_MASK = "****";
const MAX_CENTS = 99_999_999_999;

/** "12.3" → 1230；不合法、超过两位小数或超出范围时返回 null。 */
export function parseYuanToCents(input: string, options: { allowNegative?: boolean } = {}): number | null {
  const raw = input.trim().replace(/[,，\s]/g, "").replace(/^¥/, "");
  const match = /^(-)?(\d+)(?:\.(\d{0,2}))?$/.exec(raw) ?? /^(-)?()\.(\d{1,2})$/.exec(raw);
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  if (sign && !options.allowNegative) return null;
  if (whole.length > 12) return null;
  const cents = Number(whole || "0") * 100 + Number(fraction.padEnd(2, "0"));
  if (cents > MAX_CENTS) return null;
  return sign && cents !== 0 ? -cents : cents;
}

/** 1230 → "12.30"，用于回填输入框。 */
export function centsToYuanInput(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export interface MoneyFormatOptions {
  masked?: boolean;
  /** 正数前加 "+"。 */
  signed?: boolean;
  locale?: string;
  currencySymbol?: string;
}

/** 带千分位的金额展示；隐私模式下统一返回 "****"。 */
export function formatMoney(cents: number, options: MoneyFormatOptions = {}): string {
  if (options.masked) return MONEY_MASK;
  const symbol = options.currencySymbol ?? "¥";
  const sign = cents < 0 ? "-" : options.signed && cents > 0 ? "+" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString(options.locale ?? "zh-CN");
  return `${sign}${symbol}${whole}.${String(abs % 100).padStart(2, "0")}`;
}

/** "20" / "12.5" → 基点（2000 / 1250）；仅支持 0~100、最多两位小数。 */
export function parsePercentToBp(input: string): number | null {
  const cents = parseYuanToCents(input);
  if (cents === null || cents > 10_000) return null;
  return cents;
}

export function bpToPercentInput(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return "";
  return bp % 100 === 0 ? String(bp / 100) : centsToYuanInput(bp).replace(/0$/, "");
}

/** 交易对余额的方向：+1 收入/转入，-1 支出/转出；校准按符号。 */
export function transactionSign(tx: Pick<FinanceTransaction, "type" | "amountCents">): 1 | -1 | 0 {
  if (tx.type === "income") return 1;
  if (tx.type === "expense") return -1;
  if (tx.type === "adjustment") return tx.amountCents > 0 ? 1 : -1;
  return 0;
}

export interface TransactionDayGroup {
  date: string;
  items: FinanceTransaction[];
  incomeCents: number;
  expenseCents: number;
}

/** 按发生日期分组（保持输入顺序），并汇总当日收支；转账与校准不计入收支。 */
export function groupTransactionsByDate(transactions: FinanceTransaction[]): TransactionDayGroup[] {
  const groups = new Map<string, TransactionDayGroup>();
  for (const tx of transactions) {
    let group = groups.get(tx.occurredOn);
    if (!group) {
      group = { date: tx.occurredOn, items: [], incomeCents: 0, expenseCents: 0 };
      groups.set(tx.occurredOn, group);
    }
    group.items.push(tx);
    if (tx.type === "income") group.incomeCents += tx.amountCents;
    if (tx.type === "expense") group.expenseCents += tx.amountCents;
  }
  return [...groups.values()];
}

export function localDateKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  if (!year || !month || !day) return dateKey;
  const date = new Date(year, month - 1, day + deltaDays);
  return localDateKey(date);
}

/** 按自然月顺延，月末/闰日封顶在目标月最后一天。 */
export function addMonthsDateKey(dateKey: string, months: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  if (!year || !month || !day) return dateKey;
  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  return localDateKey(new Date(targetYear, targetMonth, Math.min(day, maxDay)));
}

/** 根据开始日期、扣费周期与次数计算预计结束日期。 */
export function computeSubscriptionEndByCount(
  startDateKey: string,
  cycle: FinanceSubscriptionCycle,
  count: number,
  cycleDays?: number | null,
): string | null {
  if (!startDateKey || !Number.isInteger(count) || count < 1) return null;
  switch (cycle) {
    case "weekly":
      return shiftDateKey(startDateKey, 7 * count);
    case "monthly":
      return addMonthsDateKey(startDateKey, count);
    case "quarterly":
      return addMonthsDateKey(startDateKey, 3 * count);
    case "yearly":
      return addMonthsDateKey(startDateKey, 12 * count);
    case "custom": {
      const days = cycleDays && Number.isInteger(cycleDays) && cycleDays > 0 ? cycleDays : 30;
      return shiftDateKey(startDateKey, days * count);
    }
  }
}

export function shiftMonthKey(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const total = year * 12 + (month - 1) + offset;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** 预算进度：ratio 截断在 0~1，超支时 over=true。budget 为 0 表示未设置。 */
export function budgetProgress(expenseCents: number, budgetCents: number): { ratio: number; over: boolean; remainingCents: number } | null {
  if (budgetCents <= 0) return null;
  return {
    ratio: Math.min(1, Math.max(0, expenseCents / budgetCents)),
    over: expenseCents > budgetCents,
    remainingCents: budgetCents - expenseCents,
  };
}

export function groupCategories(categories: FinanceCategory[]) {
  const groups = categories.filter((c) => !c.parentId).map((parent) => ({ parent, children: [] as FinanceCategory[] }));
  const byId = new Map(groups.map((group) => [group.parent.id, group]));
  for (const category of categories) {
    if (category.parentId) byId.get(category.parentId)?.children.push(category);
  }
  return groups;
}
