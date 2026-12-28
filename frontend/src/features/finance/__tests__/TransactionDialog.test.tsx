// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCNMessages from "@/i18n/locales/zh-CN.json";
import type { FinanceAccount, FinanceCategory } from "../financeTypes";

const mocks = vi.hoisted(() => ({ createTransaction: vi.fn(), updateTransaction: vi.fn(), notifyChanged: vi.fn() }));
vi.mock("../financeApi", () => ({
  financeApi: { createTransaction: mocks.createTransaction, updateTransaction: mocks.updateTransaction },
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
import TransactionDialog from "../TransactionDialog";
import { FinanceContext, alignFocusedFieldInScrollContainer, type FinanceContextValue } from "../financeUi";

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
    categories: [
      category("food", "expense", "food"), category("salary", "income", "salary"), category("electronics", "asset", "electronics"),
      { ...category("breakfast", "expense", "早餐"), systemKey: null, parentId: "food" },
    ],
    today: "2026-11-29",
    reloadMeta: async () => {},
    notifyChanged: mocks.notifyChanged,
    changeToken: 0,
  };

  const render = async (onClose = vi.fn(), editing: Parameters<typeof TransactionDialog>[0]["editing"] = null) => {
    await act(async () => {
      root.render(
        <FinanceContext.Provider value={context}>
          <TransactionDialog open onClose={onClose} editing={editing} />
        </FinanceContext.Provider>,
      );
    });
    return onClose;
  };
  const button = (label: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.trim() === label)!;
  const buttonContaining = (text: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.includes(text))!;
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

  it("expands only the selected parent and saves the chosen subcategory", async () => {
    await render();
    expect(button("早餐")).toBeUndefined();
    await act(async () => { button("餐饮").click(); });
    expect(button("餐饮").getAttribute("aria-expanded")).toBe("true");
    await act(async () => { button("早餐").click(); });
    expect(button("早餐").getAttribute("aria-pressed")).toBe("true");
    await act(async () => { button("早餐").click(); });
    expect(button("餐饮").getAttribute("aria-pressed")).toBe("true");
    await act(async () => { button("收入").click(); });
    await act(async () => { button("支出").click(); });
    expect(button("早餐")).toBeUndefined();
    await act(async () => { button("餐饮").click(); });
    await act(async () => { button("早餐").click(); setInput(amountInput(), "10"); });
    await act(async () => { button("保存").click(); });
    expect(mocks.createTransaction.mock.calls[0][0].categoryId).toBe("breakfast");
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

  it("keeps secondary options collapsed by default and sends createAssetItem only when enabled", async () => {
    await render();
    expect(document.body.querySelector('input[type="checkbox"]')).toBeNull();
    expect(document.body.querySelector('input[aria-label="标签"]')).toBeNull();

    await act(async () => { setInput(amountInput(), "6999"); });
    await act(async () => { buttonContaining("更多细节").click(); });

    const tagsInput = document.body.querySelector<HTMLInputElement>('input[aria-label="标签"]')!;
    await act(async () => { setInput(tagsInput, "数码 办公"); });
    const toggle = [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][0];
    await act(async () => { toggle.click(); });
    const nameInput = [...document.body.querySelectorAll<HTMLInputElement>("input")].find((el) => el.maxLength === 100)!;
    await act(async () => { setInput(nameInput, "笔记本电脑"); });
    const assetCategory = [...document.body.querySelectorAll<HTMLSelectElement>("select")].at(-1)!;
    await act(async () => {
      assetCategory.value = "electronics";
      assetCategory.dispatchEvent(new Event("change", { bubbles: true }));
    });

    // 折叠后仍应展示已填摘要，且保存时保留这些字段
    await act(async () => { buttonContaining("更多细节").click(); });
    expect(buttonContaining("更多细节").textContent).toContain("#2");
    expect(buttonContaining("更多细节").textContent).toContain("同步物品");

    await act(async () => { button("保存").click(); });
    expect(mocks.createTransaction.mock.calls[0][0]).toMatchObject({
      type: "expense",
      amountCents: 699900,
      tags: ["数码", "办公"],
      createAssetItem: { name: "笔记本电脑", categoryId: "electronics" },
    });
  });

  it("supports one-tap yesterday quick date and transfer account swap", async () => {
    await render();
    expect(buttonContaining("今天").textContent).toContain("今天");
    await act(async () => { buttonContaining("今天").click(); });
    await act(async () => { button("昨天").click(); });
    expect(buttonContaining("昨天").textContent).toContain("昨天");

    await act(async () => { button("转账").click(); });
    const pickers = [...document.body.querySelectorAll("details")];
    const targetOptions = [...pickers[1].querySelectorAll("button")];
    await act(async () => { targetOptions.find((el) => el.textContent?.includes("银行卡"))!.click(); });

    const swapBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="互换转出与转入账户"]')!;
    await act(async () => { swapBtn.click(); });
    await act(async () => { setInput(amountInput(), "88"); });
    await act(async () => { button("保存").click(); });

    expect(mocks.createTransaction.mock.calls[0][0]).toMatchObject({
      type: "transfer",
      amountCents: 8800,
      accountId: "bank",
      targetAccountId: "wallet",
      occurredOn: "2026-11-28",
    });
  });

  it("auto-expands more details when editing an entry with tags", async () => {
    await render(vi.fn(), {
      id: "tx-1",
      type: "expense",
      amountCents: 3500,
      accountId: "wallet",
      accountName: "钱包",
      targetAccountId: null,
      targetAccountName: null,
      categoryId: "food",
      categoryName: "food",
      categorySystemKey: "food",
      categoryColor: null,
      occurredOn: "2026-11-29",
      note: "冰美式",
      tags: ["咖啡"],
      linkedItemId: null,
      linkedItemName: null,
      linkedNoteId: null,
      createdAt: "",
      updatedAt: "",
    });
    const tagsInput = document.body.querySelector<HTMLInputElement>('input[aria-label="标签"]');
    expect(tagsInput?.value).toBe("咖啡");
  });

  it("does not offer item creation for income", async () => {
    await render();
    await act(async () => { button("收入").click(); });
    await act(async () => { buttonContaining("更多细节").click(); });
    expect(document.body.textContent).not.toContain("同时加入我的物品");
    expect(button("工资")).toBeDefined();
  });

  it("places save button in the top-right header, avoids the soft keyboard, and scrolls the note input into view", async () => {
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    try {
      await render();
      const header = document.body.querySelector<HTMLElement>("[data-finance-modal-header]")!;
      const saveBtn = header.querySelector<HTMLButtonElement>("[data-finance-tx-save]");
      const closeBtn = header.querySelector<HTMLButtonElement>('button[aria-label="关闭"]');
      expect(saveBtn).not.toBeNull();
      expect(closeBtn).not.toBeNull();
      // Header places close on the left and save on the top-right.
      const headerButtons = [...header.querySelectorAll("button")];
      expect(headerButtons[0]).toBe(closeBtn);
      expect(headerButtons.at(-1)).toBe(saveBtn);
      expect(document.body.querySelector("[data-finance-modal-footer]")).not.toBeNull();

      // Simulate Android overlay soft keyboard opening (340px tall).
      await act(async () => {
        document.documentElement.dataset.keyboard = "open";
        document.documentElement.style.setProperty("--keyboard-height", "340px");
        await Promise.resolve();
        while (rafCallbacks.length > 0) rafCallbacks.shift()?.(performance.now());
      });

      const viewportShell = document.body.querySelector<HTMLElement>("[data-finance-modal-viewport]")!;
      expect(viewportShell.dataset.keyboardOpen).toBe("true");
      expect(viewportShell.style.height).toBe("504px");
      // Secondary bottom footer hides while typing so note input gets full space above the keyboard.
      expect(document.body.querySelector("[data-finance-modal-footer]")).toBeNull();
      // Top-right save button stays visible and functional while keyboard is open.
      expect(header.querySelector("[data-finance-tx-save]")).not.toBeNull();

      // Focusing the note field scrolls it cleanly above the bottom edge of the modal body.
      const body = document.body.querySelector<HTMLElement>("[data-finance-modal-body]")!;
      const noteInput = document.body.querySelector<HTMLInputElement>('input[aria-label="备注"]')!;
      body.scrollTop = 0;
      body.getBoundingClientRect = () => new DOMRect(0, 80, 390, 320);
      noteInput.getBoundingClientRect = () => new DOMRect(16, 460, 358, 36);

      await act(async () => {
        noteInput.focus();
        while (rafCallbacks.length > 0) rafCallbacks.shift()?.(performance.now());
      });
      // Target bottom (496) exceeded visible bottom (400 - 20 = 380) by 116px.
      expect(body.scrollTop).toBe(116);

      // Direct pure-geometry check for scrolling back upward if focused field is clipped at top.
      noteInput.getBoundingClientRect = () => new DOMRect(16, 50, 358, 36);
      expect(alignFocusedFieldInScrollContainer(body, noteInput, 20)).toBe(true);
      expect(body.scrollTop).toBe(66);

      // Saving from the top-right header works without dismissing the keyboard.
      await act(async () => {
        setInput(amountInput(), "28.5");
        setInput(noteInput, "午饭");
      });
      await act(async () => { saveBtn!.click(); });
      expect(mocks.createTransaction).toHaveBeenCalledWith(expect.objectContaining({
        amountCents: 2850,
        note: "午饭",
      }));
    } finally {
      delete document.documentElement.dataset.keyboard;
      document.documentElement.style.removeProperty("--keyboard-height");
      Object.defineProperty(window, "innerHeight", { value: originalInnerHeight, configurable: true });
      vi.unstubAllGlobals();
    }
  });
});
