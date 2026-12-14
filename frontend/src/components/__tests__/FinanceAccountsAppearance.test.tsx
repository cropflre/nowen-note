// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCNFinanceTranslations } from "@/i18n/financeTranslations";
import type { FinanceAccount } from "@/features/finance/financeTypes";

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(), createCategory: vi.fn(), error: vi.fn(),
  createAccount: vi.fn(), updateAccount: vi.fn(), notifyChanged: vi.fn(), success: vi.fn(),
}));
vi.mock("@/components/ui/confirm", () => ({ prompt: mocks.prompt, confirm: vi.fn() }));
vi.mock("@/features/finance/financeApi", () => ({
  financeApi: { createCategory: mocks.createCategory, createAccount: mocks.createAccount, updateAccount: mocks.updateAccount },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.success, error: mocks.error } }));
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
import AccountsView from "@/features/finance/AccountsView";
import { FinanceContext, type FinanceContextValue } from "@/features/finance/financeUi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const account = (id: string, name: string, icon = "", color = ""): FinanceAccount => ({
  id, name, type: "ewallet", initialBalanceCents: 2300, balanceCents: 4500, icon, color, includeInNetWorth: true,
  sortOrder: 0, archived: false, createdAt: "", updatedAt: "",
});

const context: FinanceContextValue = {
  masked: false,
  accounts: [account("custom", "支付宝", "wallet", "#1677ff"), account("default", "微信")],
  categories: [{ id: "food", parentId: null, kind: "expense", name: "饭钱", systemKey: null, icon: "🍜", color: "#16a34a", sortOrder: 0 }],
  today: "2026-11-29",
  reloadMeta: async () => {},
  notifyChanged: mocks.notifyChanged,
  changeToken: 0,
};

function button(label: string, scope: ParentNode = document.body): HTMLButtonElement {
  const match = Array.from(scope.querySelectorAll("button")).find((element) => (
    element.getAttribute("aria-label") === label || element.textContent?.trim() === label
  ));
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

function dialog(label: string) {
  const element = document.body.querySelector<HTMLElement>(`[role="dialog"][aria-label="${label}"]`);
  if (!element) throw new Error(`Missing dialog: ${label}`);
  return element;
}

function setInput(scope: ParentNode, selector: string, value: string) {
  const element = scope.querySelector<HTMLInputElement>(selector);
  if (!element) throw new Error(`Missing input: ${selector}`);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("finance account appearance", () => {
  let host: HTMLDivElement;
  let root: Root;

  function accountCard(name: string) {
    const label = Array.from(host.querySelectorAll("div")).find((element) => element.textContent === name);
    let card = label?.parentElement;
    while (card && card !== host) {
      if (card.querySelector('button[aria-label="编辑"]')) return card;
      card = card.parentElement;
    }
    throw new Error(`Missing account: ${name}`);
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.createAccount.mockResolvedValue(account("created", "新钱包", "wallet", "#227766"));
    mocks.updateAccount.mockResolvedValue(context.accounts[0]);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<FinanceContext.Provider value={context}><AccountsView /></FinanceContext.Provider>);
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("renders the saved account icon and brand color, the type fallback, and the saved category emoji", () => {
    const custom = accountCard("支付宝");
    expect(custom.querySelector("svg.lucide-wallet")).not.toBeNull();
    expect(Array.from(custom.querySelectorAll("[style]"), (element) => element.getAttribute("style")).join(" "))
      .toMatch(/#1677ff|22,\s*119,\s*255/i);
    expect(accountCard("微信").querySelector("svg.lucide-smartphone")).not.toBeNull();
    const category = Array.from(host.querySelectorAll("li")).find((element) => element.textContent?.includes("饭钱"));
    expect(category?.textContent).toContain("🍜");
  });

  it("creates a subcategory under the selected parent and refreshes after confirmation", async () => {
    mocks.prompt.mockResolvedValue(" 早餐 ");
    mocks.createCategory.mockResolvedValue({ id: "breakfast", parentId: "food" });
    await act(async () => { button("为「饭钱」添加二级分类", host).click(); });
    expect(mocks.createCategory).toHaveBeenCalledWith({ kind: "expense", name: "早餐", parentId: "food" });
    expect(mocks.notifyChanged).toHaveBeenCalledTimes(1);
  });

  it("DCC-001: failed subcategory creation does not update the category list", async () => {
    mocks.prompt.mockResolvedValue("早餐");
    mocks.createCategory.mockRejectedValue(new Error("连接失败"));
    await act(async () => { button("为「饭钱」添加二级分类", host).click(); });
    expect(mocks.error).toHaveBeenCalledTimes(1);
    expect(mocks.notifyChanged).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("早餐");
  });

  it("saves custom icon and color on creation and refreshes the account list", async () => {
    await act(async () => { button("新建账户", host).click(); });
    const form = dialog("新建账户");
    await act(async () => { setInput(form, 'input[maxlength="60"]', "新钱包"); });
    await act(async () => { button("钱包", form).click(); });
    await act(async () => { setInput(form, 'input[type="color"]', "#227766"); });
    await act(async () => { button("保存", form).click(); });

    expect(mocks.createAccount).toHaveBeenCalledTimes(1);
    expect(mocks.createAccount).toHaveBeenCalledWith(expect.objectContaining({ name: "新钱包", icon: "wallet", color: "#227766" }));
    expect(mocks.notifyChanged).toHaveBeenCalledTimes(1);
  });

  it("clears both appearance fields when restoring an existing account to defaults", async () => {
    await act(async () => { button("编辑", accountCard("支付宝")).click(); });
    const form = dialog("编辑账户");
    expect(form.querySelector<HTMLInputElement>('input[type="color"]')?.value).toBe("#1677ff");
    await act(async () => { button("恢复默认", form).click(); });
    await act(async () => { button("保存", form).click(); });

    expect(mocks.updateAccount).toHaveBeenCalledTimes(1);
    expect(mocks.updateAccount).toHaveBeenCalledWith("custom", expect.objectContaining({ icon: "", color: "" }));
    expect(mocks.updateAccount.mock.calls[0][1]).not.toHaveProperty("initialBalanceCents");
    expect(mocks.notifyChanged).toHaveBeenCalledTimes(1);
  });

  it("keeps an icon-only edit open when saving fails and omits the existing color from the patch", async () => {
    mocks.updateAccount.mockRejectedValueOnce(new Error("连接失败"));
    await act(async () => { button("编辑", accountCard("支付宝")).click(); });
    const form = dialog("编辑账户");
    await act(async () => { button("纸币", form).click(); });
    await act(async () => { button("保存", form).click(); });

    expect(mocks.updateAccount).toHaveBeenCalledTimes(1);
    expect(mocks.updateAccount).toHaveBeenCalledWith("custom", expect.objectContaining({ icon: "banknote" }));
    expect(mocks.updateAccount.mock.calls[0][1]).not.toHaveProperty("color");
    const openForm = dialog("编辑账户");
    expect(openForm.querySelector('[role="alert"]')?.textContent).toContain("连接失败");
    expect(button("纸币", openForm).getAttribute("aria-pressed")).toBe("true");
    expect(accountCard("支付宝").querySelector("svg.lucide-wallet")).not.toBeNull();
    expect(mocks.notifyChanged).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });
});
