// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCNMessages from "@/i18n/locales/zh-CN.json";
import type { FinanceAccount, FinanceCategory, FinanceSubscription } from "../financeTypes";

const mocks = vi.hoisted(() => ({ createSubscription: vi.fn(), updateSubscription: vi.fn(), notifyChanged: vi.fn() }));
vi.mock("../financeApi", () => ({
  financeApi: { createSubscription: mocks.createSubscription, updateSubscription: mocks.updateSubscription },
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

import SubscriptionDialog from "../SubscriptionDialog";
import { FinanceContext, type FinanceContextValue } from "../financeUi";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const account = (id: string, name: string): FinanceAccount => ({
  id, name, type: "bank", initialBalanceCents: 0, balanceCents: 0, icon: "", color: "", includeInNetWorth: true,
  sortOrder: 0, archived: false, createdAt: "", updatedAt: "",
});
const category = (id: string, systemKey: string): FinanceCategory => ({
  id, kind: "expense", name: systemKey, systemKey, icon: "", color: "", sortOrder: 0,
});

function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("finance subscription dialog", () => {
  let host: HTMLDivElement;
  let root: Root;
  const context: FinanceContextValue = {
    masked: false,
    accounts: [account("bank", "招商银行")],
    categories: [category("digital", "digital")],
    today: "2026-12-21",
    reloadMeta: async () => {},
    notifyChanged: mocks.notifyChanged,
    changeToken: 0,
  };

  const render = async (editing: FinanceSubscription | null = null, onClose = vi.fn()) => {
    await act(async () => {
      root.render(
        <FinanceContext.Provider value={context}>
          <SubscriptionDialog open onClose={onClose} editing={editing} />
        </FinanceContext.Provider>,
      );
    });
    return onClose;
  };

  const button = (label: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.trim() === label)!;
  const buttonContaining = (text: string) => [...document.body.querySelectorAll("button")].find((el) => el.textContent?.includes(text))!;
  const nameInput = () => document.body.querySelector<HTMLInputElement>('input[aria-label="订阅名称"]')!;
  const amountInput = () => document.body.querySelector<HTMLInputElement>('input[aria-label="每期金额（元）"]')!;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createSubscription.mockResolvedValue({ id: "sub-1" });
    mocks.updateSubscription.mockResolvedValue({ id: "sub-1" });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("keeps advanced options collapsed by default and creates a subscription quickly", async () => {
    const onClose = await render();
    expect(document.body.querySelector('input[aria-label="流水匹配词"]')).toBeNull();
    expect(document.body.querySelector('textarea[aria-label="备注"]')).toBeNull();

    await act(async () => {
      setInput(nameInput(), "iCloud+");
      setInput(amountInput(), "21");
    });
    expect(document.body.textContent).toContain("¥252.00/年");

    await act(async () => { buttonContaining("下次付费日").click(); });
    await act(async () => { button("下个月").click(); });
    await act(async () => { button("自动续费").click(); });
    await act(async () => { button("保存").click(); });

    expect(mocks.createSubscription).toHaveBeenCalledTimes(1);
    expect(mocks.createSubscription.mock.calls[0][0]).toMatchObject({
      name: "iCloud+",
      kind: "membership",
      amountCents: 2100,
      cycle: "monthly",
      cycleDays: null,
      startedOn: "2026-12-21",
      nextDueOn: "2027-01-21",
      autoRenew: true,
      status: "active",
    });
    expect(mocks.notifyChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("supports utility kind, custom cycle, advanced drawer summary badges, and validation", async () => {
    await render();
    await act(async () => { button("保存").click(); });
    expect(mocks.createSubscription).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("请填写名称");

    await act(async () => { button("水电网账单").click(); });
    await act(async () => {
      setInput(nameInput(), "电费");
      setInput(amountInput(), "120");
    });
    await act(async () => { button("自定义").click(); });
    const daysInput = document.body.querySelector<HTMLInputElement>('input[aria-label="自定义周期天数"]')!;
    await act(async () => { setInput(daysInput, "60"); });
    expect(document.body.textContent).toContain("¥60.00/月");

    await act(async () => { buttonContaining("更多细节").click(); });
    const keywordsInput = document.body.querySelector<HTMLInputElement>('input[aria-label="流水匹配词"]')!;
    await act(async () => { setInput(keywordsInput, "国网电力"); });
    await act(async () => { button("已暂停").click(); });

    await act(async () => { buttonContaining("更多细节").click(); });
    expect(buttonContaining("更多细节").textContent).toContain("已暂停");
    expect(buttonContaining("更多细节").textContent).toContain("流水匹配词");

    await act(async () => { button("保存").click(); });
    expect(mocks.createSubscription.mock.calls[0][0]).toMatchObject({
      name: "电费",
      kind: "utility",
      amountCents: 12000,
      cycle: "custom",
      cycleDays: 60,
      matchKeywords: "国网电力",
      status: "paused",
    });
  });

  it("supports end date by count (times)", async () => {
    await render();
    await act(async () => {
      setInput(nameInput(), "连包优惠");
      setInput(amountInput(), "15");
    });

    await act(async () => { buttonContaining("结束日期").click(); });
    await act(async () => { button("按次数").click(); });
    await act(async () => { button("6次").click(); });
    expect(document.body.textContent).toContain("预计 2027-06-21 结束");

    await act(async () => { button("保存").click(); });
    expect(mocks.createSubscription.mock.calls[0][0]).toMatchObject({
      name: "连包优惠",
      startedOn: "2026-12-21",
      endedOn: "2027-06-21",
      totalCount: 6,
    });
  });

  it("supports end date by duration (months/years)", async () => {
    await render();
    await act(async () => {
      setInput(nameInput(), "年度视频会员");
      setInput(amountInput(), "198");
    });
    await act(async () => { buttonContaining("结束日期").click(); });
    await act(async () => { button("按年月").click(); });
    await act(async () => { button("3个月").click(); });
    expect(document.body.textContent).toContain("预计 2027-03-21 结束");
    await act(async () => { button("2年").click(); });
    expect(document.body.textContent).toContain("预计 2028-12-21 结束");

    await act(async () => { button("保存").click(); });
    expect(mocks.createSubscription.mock.calls[0][0]).toMatchObject({
      name: "年度视频会员",
      startedOn: "2026-12-21",
      endedOn: "2028-12-21",
      totalCount: null,
    });
  });

  it("auto-expands advanced details when editing a subscription with existing note or keywords", async () => {
    await render({
      id: "sub-9",
      name: "视频会员",
      kind: "membership",
      amountCents: 18000,
      monthlyEquivalentCents: 1500,
      yearlyEquivalentCents: 18000,
      cycle: "yearly",
      cycleDays: null,
      startedOn: "2026-01-01",
      nextDueOn: "2027-01-01",
      daysUntilDue: 11,
      autoRenew: true,
      accountId: "bank",
      accountName: null,
      categoryId: "digital",
      categoryName: null,
      categorySystemKey: null,
      categoryColor: null,
      matchKeywords: "某视频",
      keywords: ["某视频"],
      remindDaysBefore: null,
      tags: [],
      sortOrder: 0,
      status: "active",
      note: "到期前记得关自动续费",
      createdAt: "",
      updatedAt: "",
    });
    const noteArea = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="备注"]');
    expect(noteArea?.value).toBe("到期前记得关自动续费");
    await act(async () => { button("保存").click(); });
    expect(mocks.updateSubscription).toHaveBeenCalledWith(
      "sub-9",
      expect.objectContaining({ name: "视频会员", amountCents: 18000, matchKeywords: "某视频" }),
      "2026-12-21",
    );
  });
});
