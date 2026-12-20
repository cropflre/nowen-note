// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCNMessages from "@/i18n/locales/zh-CN.json";
import type { FinanceAsset, FinanceCategory } from "../financeTypes";

const mocks = vi.hoisted(() => ({ createAsset: vi.fn(), updateAsset: vi.fn(), notifyChanged: vi.fn() }));
vi.mock("../financeApi", () => ({
  financeApi: { createAsset: mocks.createAsset, updateAsset: mocks.updateAsset },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh-CN" },
    t: (key: string, values: Record<string, unknown> = {}) => {
      const found = key.split(".").reduce((value: unknown, part) => (value as Record<string, unknown>)?.[part], zhCNMessages);
      let text = typeof found === "string" ? found : String(values.defaultValue ?? key);
      for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{{${name}}}`, String(value));
      return text;
    },
  }),
}));

import AssetDialog from "../AssetDialog";
import { FinanceContext, type FinanceContextValue } from "../financeUi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const assetCategory = (id: string, systemKey: string): FinanceCategory => ({
  id, kind: "asset", name: systemKey, systemKey, icon: "", color: "", sortOrder: 0,
});

function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("finance asset dialog", () => {
  let host: HTMLDivElement;
  let root: Root;
  const context: FinanceContextValue = {
    masked: false,
    accounts: [],
    categories: [
      assetCategory("electronics", "electronics"),
      assetCategory("home", "home"),
      { ...assetCategory("headphones", "耳机"), systemKey: null, parentId: "electronics" },
    ],
    today: "2026-12-20",
    reloadMeta: async () => {},
    notifyChanged: mocks.notifyChanged,
    changeToken: 0,
  };

  const render = async (editing: FinanceAsset | null = null, onClose = vi.fn()) => {
    await act(async () => {
      root.render(
        <FinanceContext.Provider value={context}>
          <AssetDialog open onClose={onClose} editing={editing} />
        </FinanceContext.Provider>,
      );
    });
    return onClose;
  };

  const button = (label: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.trim() === label)!;
  const buttonContaining = (text: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.includes(text))!;
  const nameInput = () => document.body.querySelector<HTMLInputElement>('input[aria-label="名称"]')!;
  const priceInput = () => document.body.querySelector<HTMLInputElement>('input[aria-label="购入价（元）"]')!;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAsset.mockResolvedValue({ id: "asset-1" });
    mocks.updateAsset.mockResolvedValue({ id: "asset-1" });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("keeps advanced options collapsed by default and creates an item with minimal input", async () => {
    const onClose = await render();
    expect(document.body.querySelector('textarea[aria-label="备注"]')).toBeNull();
    expect(document.body.textContent).not.toContain("按年折旧");

    await act(async () => {
      setInput(nameInput(), "AirPods Pro");
      setInput(priceInput(), "1899");
    });
    await act(async () => { button("数码电子").click(); });
    await act(async () => { button("耳机").click(); });
    await act(async () => { button("保存").click(); });

    expect(mocks.createAsset).toHaveBeenCalledTimes(1);
    expect(mocks.createAsset.mock.calls[0][0]).toMatchObject({
      name: "AirPods Pro",
      categoryId: "headphones",
      purchasePriceCents: 189900,
      manualValueCents: 189900,
      extraCostCents: 0,
      valuationMode: "manual",
      purchasedOn: "2026-12-20",
    });
    expect(mocks.notifyChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("supports quick date, depreciation presets, target days preset, and collapsed summary badges", async () => {
    await render();
    await act(async () => {
      setInput(nameInput(), "咖啡机");
      setInput(priceInput(), "3650");
    });

    await act(async () => { buttonContaining("今天").click(); });
    await act(async () => { button("昨天").click(); });
    expect(buttonContaining("昨天").textContent).toContain("昨天");

    await act(async () => { buttonContaining("更多细节").click(); });
    await act(async () => { button("按年折旧").click(); });
    await act(async () => { button("30%").click(); });
    await act(async () => { button("1年").click(); });
    expect(document.body.textContent).toContain("¥10.00/天");

    const noteArea = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="备注"]')!;
    await act(async () => { setInput(noteArea, "官网入手"); });

    await act(async () => { buttonContaining("更多细节").click(); });
    expect(buttonContaining("更多细节").textContent).toContain("折旧 30%");
    expect(buttonContaining("更多细节").textContent).toContain("365 天");

    await act(async () => { button("保存").click(); });
    expect(mocks.createAsset.mock.calls[0][0]).toMatchObject({
      name: "咖啡机",
      purchasePriceCents: 365000,
      valuationMode: "depreciation",
      annualDepreciationBp: 3000,
      purchasedOn: "2026-12-19",
      targetDays: 365,
      note: "官网入手",
    });
  });

  it("validates required name and auto-expands advanced fields when editing existing details", async () => {
    await render();
    await act(async () => { button("保存").click(); });
    expect(mocks.createAsset).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("请填写名称");

    await render({
      id: "a1",
      name: "显示器",
      categoryId: "electronics",
      categoryName: "electronics",
      categorySystemKey: "electronics",
      categoryColor: null,
      status: "active",
      purchasePriceCents: 250000,
      extraCostCents: 10000,
      valuationMode: "manual",
      manualValueCents: 200000,
      annualDepreciationBp: null,
      salvageValueCents: 0,
      purchasedOn: "2026-10-01",
      startedOn: "2026-10-02",
      endedOn: null,
      warrantyUntil: "2029-10-01",
      targetDays: 1095,
      soldPriceCents: null,
      linkedNoteId: null,
      purchaseTransactionId: null,
      saleTransactionId: null,
      note: "4K 27寸",
      metrics: {
        holdingDays: 80,
        totalCostCents: 260000,
        currentValueCents: 200000,
        netCostCents: 60000,
        dailyCostCents: 3250,
        targetProgress: 80 / 1095,
      },
    });

    const noteArea = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="备注"]');
    expect(noteArea?.value).toBe("4K 27寸");
    await act(async () => { button("保存").click(); });
    expect(mocks.updateAsset).toHaveBeenCalledWith("a1", expect.objectContaining({
      name: "显示器",
      extraCostCents: 10000,
      targetDays: 1095,
      note: "4K 27寸",
    }));
  });
});
