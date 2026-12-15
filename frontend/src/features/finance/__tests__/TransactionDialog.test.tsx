// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCNFinanceTranslations } from "@/i18n/financeTranslations";
import type { FinanceAccount, FinanceCategory, FinanceTransaction } from "../financeTypes";

const mocks = vi.hoisted(() => ({ createTransaction: vi.fn(), updateTransaction: vi.fn(), notifyChanged: vi.fn() }));
vi.mock("../financeApi", () => ({
  financeApi: { createTransaction: mocks.createTransaction, updateTransaction: mocks.updateTransaction },
}));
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
import TransactionDialog from "../TransactionDialog";
import { FinanceContext, type FinanceContextValue } from "../financeUi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const account = (id: string, name: string): FinanceAccount => ({
  id, name, type: "cash", initialBalanceCents: 0, balanceCents: 0, icon: "", color: "", includeInNetWorth: true,
  sortOrder: 0, archived: false, createdAt: "", updatedAt: "",
});
const category = (id: string, kind: FinanceCategory["kind"], systemKey: string): FinanceCategory => ({
  id, kind, name: systemKey, systemKey, icon: "", color: "", sortOrder: 0,
});

function setInput(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("finance quick entry dialog", () => {
  let host: HTMLDivElement;
  let root: Root;
  const context: FinanceContextValue = {
    masked: false,
    accounts: [
      { ...account("wallet", "钱包"), icon: "👛", color: "#1677ff" },
      { ...account("bank", "银行卡"), icon: "💳", color: "#22c55e" },
      { ...account("archived", "归档账户"), archived: true },
    ],
    categories: [category("food", "expense", "food"), category("salary", "income", "salary"), category("electronics", "asset", "electronics")],
    today: "2026-11-29",
    reloadMeta: async () => {},
    notifyChanged: mocks.notifyChanged,
    changeToken: 0,
  };

  const render = async (onClose = vi.fn()) => {
    await act(async () => {
      root.render(<FinanceContext.Provider value={context}><TransactionDialog open onClose={onClose} /></FinanceContext.Provider>);
    });
    return onClose;
  };
  const button = (label: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.trim() === label)!;
  const amountInput = () => document.body.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createTransaction.mockResolvedValue({ transaction: { id: "t" }, item: null });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("submits yuan input as integer cents with an idempotency id and the selected category", async () => {
    const onClose = await render();
    await act(async () => { setInput(amountInput(), "12.3"); });
    await act(async () => { button("餐饮").click(); });
    await act(async () => { button("保存").click(); });

    expect(mocks.createTransaction).toHaveBeenCalledTimes(1);
    const payload = mocks.createTransaction.mock.calls[0][0];
    expect(payload).toMatchObject({ type: "expense", amountCents: 1230, accountId: "wallet", categoryId: "food", occurredOn: "2026-11-29" });
    expect(payload.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(payload.createAssetItem).toBeUndefined();
    expect(mocks.notifyChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("rejects amounts with more than two decimals without calling the API", async () => {
    await render();
    await act(async () => { setInput(amountInput(), "1.005"); });
    await act(async () => { button("保存").click(); });
    expect(mocks.createTransaction).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("请输入有效金额（最多两位小数）");
  });

  it("shows account icons in the picker and commits selection without closing the transaction dialog", async () => {
    const onClose = await render();
    const picker = document.body.querySelector("details")!;
    const trigger = picker.querySelector("summary")!;
    const key = (element: HTMLElement, name: string) => {
      element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    };
    expect(trigger.textContent).toContain("👛");
    await act(async () => { key(trigger, "ArrowDown"); });
    const options = [...picker.querySelectorAll("button")];
    expect(picker.open).toBe(true);
    expect(options.map((option) => option.textContent)).toEqual(["👛钱包", "💳银行卡"]);
    expect(document.activeElement).toBe(options[0]);
    await act(async () => { key(options[0], "ArrowDown"); });
    expect(document.activeElement).toBe(options[1]);
    await act(async () => { key(options[1], "Escape"); });
    expect(picker.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(onClose).not.toHaveBeenCalled();
    expect(trigger.textContent).toContain("钱包");

    await act(async () => { key(trigger, "End"); });
    await act(async () => { options[1].click(); });
    expect(trigger.textContent).toContain("💳");
    await act(async () => { setInput(amountInput(), "12.3"); });
    await act(async () => { button("保存").click(); });
    expect(mocks.createTransaction.mock.calls[0][0]).toMatchObject({ accountId: "bank" });
  });

  it("sends createAssetItem only when the add-to-items switch is on", async () => {
    await render();
    await act(async () => { setInput(amountInput(), "6999"); });
    const toggle = [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][0];
    await act(async () => { toggle.click(); });
    const nameInput = [...document.body.querySelectorAll<HTMLInputElement>("input")].find((el) => el.maxLength === 100)!;
    await act(async () => { setInput(nameInput, "笔记本电脑"); });
    const assetCategory = [...document.body.querySelectorAll<HTMLSelectElement>("select")].at(-1)!;
    await act(async () => {
      assetCategory.value = "electronics";
      assetCategory.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => { button("保存").click(); });
    expect(mocks.createTransaction.mock.calls[0][0]).toMatchObject({
      type: "expense",
      amountCents: 699900,
      createAssetItem: { name: "笔记本电脑", categoryId: "electronics" },
    });
  });

  it("does not offer item creation for income", async () => {
    await render();
    await act(async () => { button("收入").click(); });
    expect(document.body.textContent).not.toContain("同时加入我的物品");
    expect(button("工资")).toBeDefined();
  });
});

describe("finance quick entry dialog · time of day and category levels", () => {
  let host: HTMLDivElement;
  let root: Root;
  const custom = (id: string, kind: FinanceCategory["kind"], name: string, parentId: string | null = null): FinanceCategory => ({
    id, kind, name, systemKey: null, icon: "", color: "", sortOrder: 0, parentId,
  });
  const context: FinanceContextValue = {
    masked: false,
    accounts: [account("wallet", "钱包")],
    categories: [
      custom("transport", "expense", "交通"),
      custom("car", "expense", "私家车", "transport"),
      custom("fuel", "expense", "油费", "car"),
      custom("parking", "expense", "停车费", "car"),
      custom("meals", "expense", "饭钱"),
      custom("side", "income", "副业"),
    ],
    today: "2026-11-29",
    reloadMeta: async () => {},
    notifyChanged: mocks.notifyChanged,
    changeToken: 0,
  };
  const editingFuel: FinanceTransaction = {
    id: "tx-fuel", type: "expense", amountCents: 20000, categoryId: "fuel", categoryName: "油费", categorySystemKey: null,
    categoryColor: null, accountId: "wallet", accountName: "钱包", targetAccountId: null, targetAccountName: null,
    occurredOn: "2026-11-20", occurredTime: "21:40", note: "", tags: [], linkedItemId: null, linkedItemName: null,
    linkedNoteId: null, createdAt: "", updatedAt: "",
  };

  const render = async (editing?: FinanceTransaction) => {
    await act(async () => {
      root.render(<FinanceContext.Provider value={context}><TransactionDialog open onClose={vi.fn()} editing={editing} /></FinanceContext.Provider>);
    });
  };
  const button = (label: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
  const pressed = (label: string) => button(label)?.getAttribute("aria-pressed");
  const amountInput = () => document.body.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  const timeInput = () => document.body.querySelector<HTMLInputElement>('input[type="time"]')!;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createTransaction.mockResolvedValue({ transaction: { id: "t" }, item: null });
    mocks.updateTransaction.mockResolvedValue({ id: "tx-fuel" });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it("defaults a new entry to the current local date and HH:mm", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 29, 8, 5));
    await render();
    expect(timeInput().value).toBe("08:05");
    await act(async () => { setInput(amountInput(), "30"); });
    await act(async () => { button("保存")!.click(); });
    expect(mocks.createTransaction.mock.calls[0][0]).toMatchObject({ occurredOn: "2026-11-29", occurredTime: "08:05" });
  });

  it("sends a null time when the user clears it, so the entry keeps only its date", async () => {
    await render();
    expect(timeInput().value).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
    await act(async () => { setInput(timeInput(), ""); });
    await act(async () => { setInput(amountInput(), "30"); });
    await act(async () => { button("保存")!.click(); });
    expect(mocks.createTransaction.mock.calls[0][0]).toMatchObject({ occurredTime: null });
  });

  it("expands subcategories one level at a time and can stop at level 2", async () => {
    await render();
    expect(button("交通")).toBeDefined();
    expect(button("私家车")).toBeUndefined();
    await act(async () => { button("交通")!.click(); });
    expect(button("私家车")).toBeDefined();
    expect(button("油费")).toBeUndefined();
    await act(async () => { button("私家车")!.click(); });
    await act(async () => { button("油费")!.click(); });
    expect(["交通", "私家车", "油费", "停车费"].map(pressed)).toEqual(["true", "true", "true", "false"]);

    // 点路径上的上级分类：只选到该级，下一级仍展开可改选。
    await act(async () => { button("私家车")!.click(); });
    expect(["私家车", "油费"].map(pressed)).toEqual(["true", "false"]);
    await act(async () => { setInput(amountInput(), "200"); });
    await act(async () => { button("保存")!.click(); });
    expect(mocks.createTransaction.mock.calls[0][0]).toMatchObject({ categoryId: "car" });
  });

  it("opens a level-3 entry with its path expanded and its saved time", async () => {
    await render(editingFuel);
    expect(["交通", "私家车", "油费"].map(pressed)).toEqual(["true", "true", "true"]);
    expect(timeInput().value).toBe("21:40");
    // 再点一次当前分类退回上一级。
    await act(async () => { button("油费")!.click(); });
    await act(async () => { button("保存")!.click(); });
    expect(mocks.updateTransaction).toHaveBeenCalledWith("tx-fuel", expect.objectContaining({ categoryId: "car", occurredTime: "21:40" }));
  });
});
