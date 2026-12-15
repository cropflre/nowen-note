// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCNFinanceTranslations } from "@/i18n/financeTranslations";
import type { FinanceOverview } from "../financeTypes";

const mocks = vi.hoisted(() => ({ overview: vi.fn() }));
vi.mock("../financeApi", () => ({ financeApi: { overview: mocks.overview } }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh-CN" },
    t: (key: string, values: Record<string, unknown> = {}) => {
      const found = key.split(".").reduce((value: unknown, part) => (value as Record<string, unknown>)?.[part], zhCNFinanceTranslations);
      let text = typeof found === "string" ? found : String(values.defaultValue ?? key);
      for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{{${name}}}`, String(value));
      return text;
    },
  }),
}));
import OverviewView from "../OverviewView";
import { FinanceContext, type FinanceContextValue } from "../financeUi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (categoryId: string | null, name: string | null, parentId: string | null, depth: number, amountCents: number, selfAmountCents: number) => ({
  categoryId, name, parentId, depth, amountCents, selfAmountCents, systemKey: null, color: null,
});

/** 交通 750 = 自身 100 + 私家车 650（自身 200 + 油费 450）；餐饮 800；未分类 30。 */
const overview = (withTree = true): FinanceOverview => ({
  month: "2026-11",
  includeAssets: true,
  netWorthCents: 0,
  funds: { assetsCents: 0, liabilitiesCents: 0, netCents: 0 },
  assets: { currentValueCents: 0, totalCostCents: 0, activeCount: 0, idleCount: 0, dailyCostCents: 0 },
  monthSummary: { incomeCents: 0, expenseCents: 1_580, balanceCents: -1_580 },
  trend: ["06", "07", "08", "09", "10", "11"].map((month) => ({ month: `2026-${month}`, incomeCents: 0, expenseCents: 0 })),
  expenseByCategory: [
    { categoryId: "meals", name: "餐饮", systemKey: null, color: null, amountCents: 800 },
    { categoryId: "transport", name: "交通", systemKey: null, color: null, amountCents: 750 },
    { categoryId: null, name: null, systemKey: null, color: null, amountCents: 30 },
  ],
  ...(withTree ? {
    expenseCategoryTree: [
      node("meals", "餐饮", null, 1, 800, 800),
      node("transport", "交通", null, 1, 750, 100),
      node(null, null, null, 1, 30, 30),
      node("car", "私家车", "transport", 2, 650, 200),
      node("fuel", "油费", "car", 3, 450, 450),
    ],
  } : {}),
  assetValueByCategory: [],
  topDailyCost: [],
});

describe("finance overview · expense drill-down", () => {
  let host: HTMLDivElement;
  let root: Root;
  const context: FinanceContextValue = {
    masked: false,
    accounts: [],
    categories: [],
    today: "2026-11-29",
    reloadMeta: async () => {},
    notifyChanged: vi.fn(),
    changeToken: 0,
  };
  const render = async () => {
    await act(async () => {
      root.render(
        <FinanceContext.Provider value={context}>
          <OverviewView includeAssets onIncludeAssetsChange={vi.fn()} budgetCents={0} onBudgetChange={vi.fn()} />
        </FinanceContext.Provider>,
      );
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  const expenseCard = () => [...host.querySelectorAll("h3")].find((el) => el.textContent === "本月支出分类")!.parentElement!.parentElement!.parentElement!;
  /** 当前层级的行：[文本, 是否可下钻]。 */
  const rows = () => [...expenseCard().querySelectorAll("ul > li")].map((li) => [
    li.querySelector("span.truncate")?.textContent ?? "",
    li.querySelector(":scope > button") !== null,
  ]);
  const amounts = () => [...expenseCard().querySelectorAll("ul > li span.font-semibold")].map((el) => el.textContent);
  const crumb = () => expenseCard().querySelector('nav[aria-label="分类层级"]');
  const clickRow = async (label: string) => {
    const li = [...expenseCard().querySelectorAll("ul > li")].find((el) => el.querySelector("span.truncate")?.textContent === label)!;
    await act(async () => { li.querySelector<HTMLButtonElement>(":scope > button")!.click(); });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("shows level-1 totals and drills down to levels 2 and 3 with a breadcrumb", async () => {
    mocks.overview.mockResolvedValue(overview());
    await render();
    expect(rows()).toEqual([["餐饮", false], ["交通", true], ["未分类", false]]);
    expect(amounts()).toEqual(["¥8.00", "¥7.50", "¥0.30"]);
    expect(crumb()).toBeNull();

    await clickRow("交通");
    expect(crumb()?.textContent).toContain("全部分类");
    expect(crumb()?.textContent).toContain("交通¥7.50");
    // 子分类合计 + 直接记在「交通」上的金额 = 上级金额，不重复计算。
    expect(rows()).toEqual([["私家车", true], ["交通（未细分）", false]]);
    expect(amounts()).toEqual(["¥6.50", "¥1.00"]);

    await clickRow("私家车");
    expect(rows()).toEqual([["油费", false], ["私家车（未细分）", false]]);
    expect(amounts()).toEqual(["¥4.50", "¥2.00"]);

    const back = [...crumb()!.querySelectorAll("button")].find((el) => el.textContent === "交通")!;
    await act(async () => { back.click(); });
    expect(rows()).toEqual([["私家车", true], ["交通（未细分）", false]]);
    const all = [...crumb()!.querySelectorAll("button")].find((el) => el.textContent === "全部分类")!;
    await act(async () => { all.click(); });
    expect(crumb()).toBeNull();
    expect(rows()).toEqual([["餐饮", false], ["交通", true], ["未分类", false]]);
  });

  it("falls back to level-1 totals without drill-down when an older server sends no tree", async () => {
    mocks.overview.mockResolvedValue(overview(false));
    await render();
    expect(rows()).toEqual([["餐饮", false], ["交通", false], ["未分类", false]]);
    expect(amounts()).toEqual(["¥8.00", "¥7.50", "¥0.30"]);
  });
});
