import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import { TaskSchedulePlanEditor } from "../TaskSchedulePlanEditor";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN", resolvedLanguage: "zh-CN" },
  }),
}));

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("TaskSchedulePlanEditor", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("submits a monthly_weekends plan with multiple time slots", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    await act(async () => {
      root.render(<TaskSchedulePlanEditor open onClose={onClose} onSubmit={onSubmit} />);
    });

    const dialog = document.body.querySelector("[role='dialog']")!;
    expect(dialog).toBeTruthy();

    const nameInput = dialog.querySelector<HTMLInputElement>(
      "input[placeholder='tasks.schedulePlans.fields.namePlaceholder']",
    )!;
    await act(async () => {
      setInputValue(nameInput, "每月第一个周末学习计划");
    });

    const buttons = Array.from(dialog.querySelectorAll("button"));
    const monthlyWeekendBtn = buttons.find((b) =>
      b.textContent?.includes("tasks.schedulePlans.types.monthly_weekends"),
    )!;
    await act(async () => {
      monthlyWeekendBtn.click();
    });

    const occ1Btn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "tasks.schedulePlans.occurrences.1",
    )!;
    await act(async () => {
      occ1Btn.click();
    });

    const slotTitle1 = dialog.querySelector<HTMLInputElement>(
      "input[aria-label='tasks.schedulePlans.fields.slotTitle 1']",
    )!;
    await act(async () => {
      setInputValue(slotTitle1, "早上复习");
    });

    const addSlotBtn = Array.from(dialog.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("tasks.schedulePlans.fields.addSlot"),
    )!;
    await act(async () => {
      addSlotBtn.click();
    });

    const slotTitle2 = dialog.querySelector<HTMLInputElement>(
      "input[aria-label='tasks.schedulePlans.fields.slotTitle 2']",
    )!;
    await act(async () => {
      setInputValue(slotTitle2, "下午实战");
    });

    const form = dialog.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.name).toBe("每月第一个周末学习计划");
    expect(payload.scheduleType).toBe("monthly_weekends");
    expect(payload.rule).toEqual({ weekOccurrences: [1] });
    expect(payload.slots).toHaveLength(2);
    expect(payload.slots[0].title).toBe("早上复习");
    expect(payload.slots[1].title).toBe("下午实战");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("blocks submit with validation alert when activity title is missing", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(<TaskSchedulePlanEditor open onClose={vi.fn()} onSubmit={onSubmit} />);
    });

    const dialog = document.body.querySelector("[role='dialog']")!;
    const nameInput = dialog.querySelector<HTMLInputElement>(
      "input[placeholder='tasks.schedulePlans.fields.namePlaceholder']",
    )!;
    await act(async () => {
      setInputValue(nameInput, "未填事项的计划");
    });

    const form = dialog.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(dialog.querySelector("[role='alert']")).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("手机返回键和 Esc 只关掉计划窗口，正在保存时不关", async () => {
    const onClose = vi.fn();
    const show = (saving: boolean) => act(async () => {
      root.render(<TaskSchedulePlanEditor open saving={saving} onClose={onClose} onSubmit={vi.fn()} />);
    });
    const escape = () => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await show(true);
    expect(consumeMobileBack()).toBe(true);
    await escape();
    expect(onClose).not.toHaveBeenCalled();
    await show(false);
    expect(consumeMobileBack()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    await escape();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
