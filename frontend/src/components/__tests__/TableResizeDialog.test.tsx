import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TableResizeDialog } from "../TableGridPicker";
import i18n from "@/i18n";

describe("调整表格尺寸对话框", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onConfirm = vi.fn();
  const inputs = () => [...host.querySelectorAll<HTMLInputElement>('input[type="number"]')];
  const type = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const confirm = async () => {
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === i18n.t("common.confirm"))!;
    await act(async () => button.click());
  };

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    onConfirm.mockClear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<TableResizeDialog open initialRows={4} initialCols={5} onCancel={() => {}} onConfirm={onConfirm} />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("可以先清空再输入，不会残留 1", async () => {
    await type(inputs()[0], "");
    expect(inputs()[0].value).toBe("");
    await type(inputs()[0], "3");
    await confirm();
    expect(onConfirm).toHaveBeenCalledWith(3, 5);
  });

  it("留空确认时保持原尺寸，超出上限按上限处理", async () => {
    await type(inputs()[0], "");
    await type(inputs()[1], "999");
    await confirm();
    expect(onConfirm).toHaveBeenCalledWith(4, 20);
  });
});
