import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmProvider, confirm, prompt } from "@/components/ui/confirm";
import i18n from "@/i18n";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe("ConfirmProvider", () => {
  let root: Root | null = null;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    vi.useFakeTimers();
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("Provider 延迟挂载时仍使用应用内输入弹窗", async () => {
    const nativePrompt = vi.spyOn(window, "prompt").mockReturnValue("原生输入");
    const result = prompt({ title: "保存为模板", defaultValue: "测试模板" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(nativePrompt).not.toHaveBeenCalled();

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<ConfirmProvider><div>应用内容</div></ConfirmProvider>);
    });

    expect(document.body.textContent).toContain("保存为模板");
    expect(document.body.querySelector<HTMLInputElement>("input")?.value).toBe("测试模板");

    const cancelButton = Array.from(document.body.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "取消");
    await act(async () => {
      cancelButton?.click();
    });
    await expect(result).resolves.toBeNull();
  });

  it("输入不合格时仍停在原来的输入框里，可以直接接着改", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root?.render(<ConfirmProvider><div /></ConfirmProvider>));
    const result = prompt({ title: "重命名", validate: (value) => (value === "占用" ? "名称已存在" : null), defaultValue: "占用" });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); }); // 弹窗画出来之后才开始计自动聚焦的时间
    const input = document.body.querySelector<HTMLInputElement>("input")!;
    expect(document.activeElement).toBe(input);

    for (let round = 0; round < 2; round += 1) {
      await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
      expect(document.body.textContent).toContain("名称已存在");
      expect(document.body.querySelector("input")).toBe(input);
      expect(document.activeElement).toBe(input);
    }

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "新名字");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await expect(result).resolves.toBe("新名字");
  });

  it("从菜单里打开的确认框一关闭，焦点就回到打开菜单的地方；那里已经没了就离开弹窗", async () => {
    // 与右键菜单一样：焦点先进菜单，菜单关闭时还给打开它的那一行。
    const Menu = ({ close }: { close: () => void }) => {
      const item = React.useRef<HTMLButtonElement>(null);
      React.useEffect(() => {
        const row = document.activeElement as HTMLElement;
        item.current!.focus();
        return () => { if (document.activeElement === document.body) row.focus(); };
      }, []);
      return <button ref={item} data-menu="" onClick={() => { close(); void confirm({ title: "删除笔记？", danger: true }); }}>删除</button>;
    };
    let removeRow = () => {};
    const Page = () => {
      const [open, setOpen] = React.useState(false);
      const [removed, setRemoved] = React.useState(false);
      removeRow = () => setRemoved(true);
      return <>{!removed && <button data-row="" onClick={() => setOpen(true)}>笔记</button>}{open && <Menu close={() => setOpen(false)} />}</>;
    };
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root?.render(<ConfirmProvider><Page /></ConfirmProvider>));
    const row = host.querySelector<HTMLElement>("[data-row]")!;
    const press = async (label: string) => {
      const button = [...document.querySelectorAll<HTMLElement>(".nowen-confirm-panel button, [role='dialog'] button")].reverse().find((item) => item.textContent?.trim() === label)!;
      button.focus();
      await act(async () => button.click());
    };

    for (const rowStays of [true, false]) {
      row.focus();
      await act(async () => row.click());
      await act(async () => host.querySelector<HTMLElement>("[data-menu]")!.click());
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      if (!rowStays) await act(async () => removeRow());
      await press("取消");
      expect(document.activeElement).toBe(rowStays ? row : document.body);
    }
  });

  it("没有指定按钮文字时跟随界面语言", async () => {
    await act(async () => { await i18n.changeLanguage("en"); });
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root?.render(<ConfirmProvider><div /></ConfirmProvider>));
    void prompt({ title: "Rename" });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await act(async () => {
      document.body.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const dialog = document.body.querySelector('[role="dialog"], .nowen-confirm-panel')!;
    expect(Array.from(dialog.querySelectorAll("button"), (button) => button.textContent || button.getAttribute("aria-label"))).toEqual(["Close", "Cancel", "Confirm"]);
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
