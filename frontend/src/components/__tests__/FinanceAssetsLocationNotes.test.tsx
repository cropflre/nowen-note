// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCNFinanceTranslations } from "@/i18n/financeTranslations";
import type { FinanceAsset, FinanceAssetDetail, FinanceCategory } from "@/features/finance/financeTypes";

const mocks = vi.hoisted(() => ({
  assets: vi.fn(),
  asset: vi.fn(),
  assetLocations: vi.fn(),
  createAsset: vi.fn(),
  updateAsset: vi.fn(),
  searchNotes: vi.fn(),
  setViewMode: vi.fn(),
  pushNoteAppPath: vi.fn(),
  notifyChanged: vi.fn(),
}));
vi.mock("@/features/finance/financeApi", () => ({
  financeApi: {
    assets: mocks.assets,
    asset: mocks.asset,
    assetLocations: mocks.assetLocations,
    createAsset: mocks.createAsset,
    updateAsset: mocks.updateAsset,
  },
}));
vi.mock("@/lib/api", () => ({ api: { searchNotes: mocks.searchNotes } }));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => ({ setViewMode: mocks.setViewMode }) }));
vi.mock("@/lib/noteDeepLink", () => ({ pushNoteAppPath: mocks.pushNoteAppPath }));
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
import AssetDialog from "@/features/finance/AssetDialog";
import AssetsView from "@/features/finance/AssetsView";
import { FinanceContext, type FinanceContextValue } from "@/features/finance/financeUi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const category = (id: string, name: string, parentId: string | null = null): FinanceCategory => ({
  id, kind: "asset", name, systemKey: null, icon: "", color: "", sortOrder: 0, parentId,
});

const asset = (overrides: Partial<FinanceAsset> = {}): FinanceAsset => ({
  id: "camera", name: "相机", categoryId: "phone", categoryName: "手机", categorySystemKey: null, categoryColor: null,
  categoryPath: [{ id: "digital", name: "数码", systemKey: null }, { id: "phone", name: "手机", systemKey: null }],
  status: "active", purchasePriceCents: 100_000, extraCostCents: 0, valuationMode: "manual", manualValueCents: 100_000,
  annualDepreciationBp: null, salvageValueCents: 0, purchasedOn: "2026-01-01", startedOn: null, endedOn: null,
  soldPriceCents: null, warrantyUntil: null, targetDays: null, note: "", location: "书房",
  linkedNoteId: "note-warranty", linkedNoteIds: ["note-warranty", "note-old", "note-gone"],
  purchaseTransactionId: null, saleTransactionId: null,
  metrics: { holdingDays: 332, totalCostCents: 100_000, currentValueCents: 100_000, netCostCents: 0, dailyCostCents: 301, targetProgress: null },
  ...overrides,
});

const detail: FinanceAssetDetail = {
  ...asset(),
  linkedNotes: [
    { id: "note-warranty", title: "保修卡", updatedAt: "2026-11-01", isTrashed: false, status: "active" },
    { id: "note-old", title: "旧说明书", updatedAt: "2026-10-01", isTrashed: true, status: "trashed" },
    { id: "note-gone", title: null, updatedAt: null, isTrashed: false, status: "unavailable" },
  ],
  transactions: [],
};

function setInput(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelect(element: HTMLSelectElement, value: string) {
  element.value = value;
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (label: string, scope: ParentNode = document.body) =>
  [...scope.querySelectorAll("button")].find((el) => el.textContent?.trim() === label || el.getAttribute("aria-label") === label);

describe("finance items · location and linked notes", () => {
  let host: HTMLDivElement;
  let root: Root;
  const context: FinanceContextValue = {
    masked: false,
    accounts: [],
    categories: [category("digital", "数码"), category("phone", "手机", "digital")],
    today: "2026-11-29",
    reloadMeta: async () => {},
    notifyChanged: mocks.notifyChanged,
    changeToken: 0,
  };
  const renderWith = async (node: React.ReactNode) => {
    await act(async () => {
      root.render(<FinanceContext.Provider value={context}>{node}</FinanceContext.Provider>);
    });
    await flush();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assetLocations.mockResolvedValue(["车库"]);
    mocks.searchNotes.mockResolvedValue([
      { id: "note-warranty", title: "保修卡", notebookId: "nb", updatedAt: "" },
      { id: "note-manual", title: "说明书", notebookId: "nb", updatedAt: "" },
    ]);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("suggests history and preset locations and links searched notes in the chosen order", async () => {
    mocks.createAsset.mockResolvedValue(asset({ id: "lamp" }));
    await renderWith(<AssetDialog open onClose={vi.fn()} />);
    const nameInput = document.body.querySelector<HTMLInputElement>('input[maxlength="100"]')!;
    const locationInput = document.body.querySelector<HTMLInputElement>('input[maxlength="60"]')!;
    await act(async () => { setInput(nameInput, "台灯"); });

    const suggestions = document.body.querySelector('[role="group"][aria-label="常用地点"]')!;
    const labels = [...suggestions.querySelectorAll("button")].map((el) => el.textContent?.trim());
    expect(labels[0]).toBe("车库");
    expect(labels).toContain("书房");
    await act(async () => { button("车库", suggestions)!.click(); });
    expect(locationInput.value).toBe("车库");

    const search = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索笔记标题或内容"]')!;
    await act(async () => { setInput(search, "说明"); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(mocks.searchNotes).toHaveBeenCalledWith("说明", 8);
    await act(async () => { button("说明书")!.click(); });
    await act(async () => { button("保修卡")!.click(); });
    const chips = () => [...document.body.querySelectorAll('ul[aria-label="关联笔记"] li')].map((el) => el.textContent?.trim());
    expect(chips()).toEqual(["说明书", "保修卡"]);
    expect(button("说明书")?.hasAttribute("disabled")).toBe(true);

    await act(async () => { button("取消关联「说明书」")!.click(); });
    expect(chips()).toEqual(["保修卡"]);
    await act(async () => { button("说明书")!.click(); });
    expect(chips()).toEqual(["保修卡", "说明书"]);

    await act(async () => { button("保存")!.click(); });
    expect(mocks.createAsset).toHaveBeenCalledWith(expect.objectContaining({
      name: "台灯",
      location: "车库",
      linkedNoteIds: ["note-warranty", "note-manual"],
    }));
  });

  it("keeps trashed and unavailable links when editing so the server preserves them", async () => {
    mocks.updateAsset.mockResolvedValue(asset());
    await renderWith(<AssetDialog open onClose={vi.fn()} editing={detail} />);
    const chips = [...document.body.querySelectorAll('ul[aria-label="关联笔记"] li')].map((el) => el.textContent?.trim());
    expect(chips).toEqual(["保修卡", "旧说明书在回收站", "笔记已删除或无权访问"]);
    expect(document.body.querySelector<HTMLInputElement>('input[maxlength="60"]')!.value).toBe("书房");
    const categorySelect = document.body.querySelector<HTMLSelectElement>("select")!;
    expect(categorySelect.value).toBe("phone");
    expect([...categorySelect.options].find((option) => option.value === "phone")?.textContent).toContain("└ 手机");

    await act(async () => { button("保存")!.click(); });
    expect(mocks.updateAsset).toHaveBeenCalledWith("camera", expect.objectContaining({
      location: "书房",
      linkedNoteIds: ["note-warranty", "note-old", "note-gone"],
    }));
  });

  it("filters the list by location, shows it on cards and opens linked notes from the drawer", async () => {
    mocks.assets.mockResolvedValue([asset()]);
    mocks.assetLocations.mockResolvedValue(["书房", "车库"]);
    mocks.asset.mockResolvedValue(detail);
    await renderWith(<AssetsView />);

    const card = [...host.querySelectorAll("button")].find((el) => el.textContent?.includes("相机"))!;
    expect(card.textContent).toContain("书房");
    const filter = host.querySelector<HTMLSelectElement>('select[aria-label="按地点筛选"]')!;
    expect([...filter.options].map((option) => option.textContent)).toEqual(["全部地点", "书房", "车库"]);
    await act(async () => { setSelect(filter, "车库"); });
    await flush();
    expect(mocks.assets).toHaveBeenLastCalledWith(expect.objectContaining({ location: "车库", today: "2026-11-29" }));

    await act(async () => { card.click(); });
    await flush();
    const drawer = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="相机"]')!;
    expect(drawer.textContent).toContain("数码 · 手机");
    expect(drawer.textContent).toContain("书房");
    expect(button("旧说明书", drawer)).toBeUndefined();
    expect(drawer.textContent).toContain("在回收站");
    expect(drawer.textContent).toContain("笔记已删除或无权访问");
    expect(button("笔记已删除或无权访问", drawer)).toBeUndefined();

    await act(async () => { button("保修卡", drawer)!.click(); });
    expect(mocks.setViewMode).toHaveBeenCalledWith("all");
    expect(mocks.pushNoteAppPath).toHaveBeenCalledWith("note-warranty");
  });
});
