import { describe, expect, it } from "vitest";
import {
  MONEY_MASK,
  bpToPercentInput,
  budgetProgress,
  centsToYuanInput,
  formatMoney,
  groupTransactionsByDate,
  parsePercentToBp,
  parseYuanToCents,
  shiftMonthKey,
  transactionSign,
} from "../financeFormat";
import type { FinanceTransaction } from "../financeTypes";

function tx(overrides: Partial<FinanceTransaction>): FinanceTransaction {
  return {
    id: "t", type: "expense", amountCents: 100, categoryId: null, categoryName: null, categorySystemKey: null, categoryColor: null,
    accountId: "a", accountName: "Wallet", targetAccountId: null, targetAccountName: null, occurredOn: "2026-11-29", note: "",
    tags: [], linkedItemId: null, linkedItemName: null, linkedNoteId: null, createdAt: "", updatedAt: "", ...overrides,
  };
}

describe("finance yuan/cent conversion", () => {
  it("parses yuan strings to integer cents without floating point drift", () => {
    expect(parseYuanToCents("12.34")).toBe(1234);
    expect(parseYuanToCents("0.1")).toBe(10);
    expect(parseYuanToCents("0.29")).toBe(29);
    expect(parseYuanToCents("1,234.5")).toBe(123450);
    expect(parseYuanToCents("¥8")).toBe(800);
    expect(parseYuanToCents(".5")).toBe(50);
    expect(parseYuanToCents("12.")).toBe(1200);
    expect(parseYuanToCents("1.005")).toBeNull();
    expect(parseYuanToCents("abc")).toBeNull();
    expect(parseYuanToCents("")).toBeNull();
    expect(parseYuanToCents("-3")).toBeNull();
    expect(parseYuanToCents("-3.5", { allowNegative: true })).toBe(-350);
    expect(parseYuanToCents("1000000000000")).toBeNull();
  });

  it("round-trips cents back to an input string", () => {
    expect(centsToYuanInput(1234)).toBe("12.34");
    expect(centsToYuanInput(5)).toBe("0.05");
    expect(centsToYuanInput(-150)).toBe("-1.50");
    for (const cents of [0, 1, 99, 100, 123456789]) expect(parseYuanToCents(centsToYuanInput(cents))).toBe(cents);
  });

  it("formats with grouping, sign and privacy mask", () => {
    expect(formatMoney(123456789)).toBe("¥1,234,567.89");
    expect(formatMoney(-5)).toBe("-¥0.05");
    expect(formatMoney(500, { signed: true })).toBe("+¥5.00");
    expect(formatMoney(123456, { masked: true })).toBe(MONEY_MASK);
  });

  it("converts depreciation percentages to basis points", () => {
    expect(parsePercentToBp("20")).toBe(2000);
    expect(parsePercentToBp("12.5")).toBe(1250);
    expect(parsePercentToBp("101")).toBeNull();
    expect(bpToPercentInput(2000)).toBe("20");
    expect(bpToPercentInput(1250)).toBe("12.5");
    expect(bpToPercentInput(null)).toBe("");
  });
});

describe("finance grouping and summaries", () => {
  it("groups by date and sums only income and expense", () => {
    const groups = groupTransactionsByDate([
      tx({ id: "1", occurredOn: "2026-11-29", type: "expense", amountCents: 300 }),
      tx({ id: "2", occurredOn: "2026-11-29", type: "income", amountCents: 1000 }),
      tx({ id: "3", occurredOn: "2026-11-29", type: "transfer", amountCents: 9999 }),
      tx({ id: "4", occurredOn: "2026-11-28", type: "adjustment", amountCents: -50 }),
    ]);
    expect(groups.map((group) => group.date)).toEqual(["2026-11-29", "2026-11-28"]);
    expect(groups[0]).toMatchObject({ incomeCents: 1000, expenseCents: 300 });
    expect(groups[0].items).toHaveLength(3);
    expect(groups[1]).toMatchObject({ incomeCents: 0, expenseCents: 0 });
  });

  it("derives balance direction per transaction type", () => {
    expect(transactionSign(tx({ type: "income" }))).toBe(1);
    expect(transactionSign(tx({ type: "expense" }))).toBe(-1);
    expect(transactionSign(tx({ type: "transfer" }))).toBe(0);
    expect(transactionSign(tx({ type: "adjustment", amountCents: -1 }))).toBe(-1);
  });

  it("reports budget progress and overspending", () => {
    expect(budgetProgress(500, 0)).toBeNull();
    expect(budgetProgress(2500, 10000)).toEqual({ ratio: 0.25, over: false, remainingCents: 7500 });
    expect(budgetProgress(12000, 10000)).toEqual({ ratio: 1, over: true, remainingCents: -2000 });
  });

  it("shifts month keys across years", () => {
    expect(shiftMonthKey("2026-01", -1)).toBe("2025-12");
    expect(shiftMonthKey("2026-12", 1)).toBe("2027-01");
  });
});
