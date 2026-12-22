import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useContextMenu } from "@/hooks/useContextMenu";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import ContextMenu, { type ContextMenuItem } from "../ContextMenu";

vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: { notebooks: [] } }), useAppActions: () => ({}) }));
vi.mock("@/lib/api", () => ({ api: {} }));
vi.mock("@/lib/exportService", () => ({ exportSingleNote: vi.fn(), exportSingleNoteAsImage: vi.fn(), exportSingleNoteAsPDF: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
const translate = (key: string) => key;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate, i18n: { language: "zh" } }) }));

const items: ContextMenuItem[] = [
  ...Array.from({ length: 16 }, (_, i) => ({ id: `item-${i}`, label: `操作 ${i}` })),
  { id: "more", label: "更多", children: [{ id: "export", label: "导出原件" }] },
];
const action = vi.fn();
const openCard = vi.fn();
let resizeObservers: Array<{ callback: () => void; targets: Element[] }> = [];
function Harness() {
  const { menu, menuRef, openMenuAt, closeMenu } = useContextMenu();
  return <>
    <button id="open" onClick={() => openMenuAt(370, 700, "notebook", "notebook")}>打开</button>
    <button id="card" onClick={openCard}>另一篇笔记</button>
    <ContextMenu {...menu} items={items} menuRef={menuRef} onAction={(id) => { action(id); closeMenu(); }} />
  </>;
}

/** 浏览器一次点按依次派发的事件。 */
function tap(target: Element, pointerType: "touch" | "mouse") {
  const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
  Object.defineProperty(down, "pointerType", { value: pointerType });
  target.dispatchEvent(down);
  for (const type of ["mousedown", "mouseup", "click"]) {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 }));
  }
}

describe("笔记管理菜单的可视区域与滚动", () => {
  let root: Root;
  let host: HTMLDivElement;
  let viewport: EventTarget & { height: number; width: number; offsetTop: number; offsetLeft: number };
  async function settle() { await act(async () => { await vi.advanceTimersByTimeAsync(20); }); }
  function menu() { return document.querySelector<HTMLElement>('[data-context-menu-id]'); }
  function mobileRow(label: string) {
    return Array.from(menu()!.querySelectorAll<HTMLButtonElement>(".sm\\:hidden button")).find((button) => button.textContent === label)!;
  }

  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("innerWidth", 390);
    viewport = Object.assign(new EventTarget(), { height: 800, width: 390, offsetTop: 0, offsetLeft: 0 });
    vi.stubGlobal("visualViewport", viewport);
    resizeObservers = [];
    vi.stubGlobal("ResizeObserver", class {
      entry: { callback: () => void; targets: Element[] };
      constructor(callback: () => void) { this.entry = { callback, targets: [] }; resizeObservers.push(this.entry); }
      observe(target: Element) { this.entry.targets.push(target); }
      unobserve() {}
      disconnect() { this.entry.targets = []; }
    });
    action.mockClear();
    openCard.mockClear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<Harness />));
    await act(async () => host.querySelector<HTMLButtonElement>("#open")!.click());
    await settle();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("菜单内部滚动不关闭，末项仍可选择", async () => {
    // 旧实现没有标记，先按原有固定定位结构定位以复现滚动即关闭。
    const rootMenu = menu() || host.querySelector<HTMLElement>('[style*="position: fixed"]')!;
    await act(async () => rootMenu.dispatchEvent(new Event("scroll")));
    expect(host.textContent).toContain("操作 15");
    const last = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "操作 15")!;
    await act(async () => last.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(action).toHaveBeenCalledWith("item-15");
  });

  it.each(["scroll", "mousedown", "escape"])("外部 %s 仍然关闭菜单", async (event) => {
    await act(async () => {
      if (event === "escape") document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      else document.body.dispatchEvent(new Event(event, { bubbles: true }));
    });
    expect(host.textContent).not.toContain("操作 15");
  });

  it("跟随缩小后的可视区域限高，桌面宽度也保留滚动", async () => {
    viewport.height = 300;
    viewport.width = 1000;
    viewport.offsetTop = 20;
    viewport.dispatchEvent(new Event("resize"));
    await settle();
    expect(menu()!.style.maxHeight).toBe("284px");
    expect(menu()!.className).toContain("overflow-y-auto");
    expect(menu()!.className).not.toContain("sm:overflow-visible");
    expect(Number.parseFloat(menu()!.style.top)).toBeGreaterThanOrEqual(28);
  });

  it("桌面子菜单放到滚动容器外，滚动和点击不会被误判为菜单外部", async () => {
    const parent = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    await act(async () => parent.click());
    await settle();
    const submenu = document.querySelector<HTMLElement>('[data-context-menu-submenu]')!;
    expect(submenu).not.toBeNull();
    expect(host.contains(submenu)).toBe(false);
    await act(async () => {
      submenu.dispatchEvent(new Event("scroll"));
      submenu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(menu()).not.toBeNull();
    await act(async () => submenu.querySelector("button")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(action).toHaveBeenCalledWith("export");
  });

  it("手机返回键先退出二级菜单，再收起菜单，之后不再拦截返回", async () => {
    await act(async () => mobileRow("更多").dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(mobileRow("导出原件")).toBeDefined();
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(menu()).not.toBeNull();
    expect(mobileRow("操作 0")).toBeDefined();
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(menu()).toBeNull();
    expect(consumeMobileBack()).toBe(false);
  });

  it("触摸菜单外的笔记只收起菜单，下一次点按才打开", async () => {
    const card = host.querySelector("#card")!;
    await act(async () => tap(card, "touch"));
    expect(menu()).toBeNull();
    expect(openCard).not.toHaveBeenCalled();
    await act(async () => tap(card, "touch"));
    expect(openCard).toHaveBeenCalledOnce();
  });

  it("滑动收起菜单后不影响下一次点按，鼠标点外面仍沿用原来的行为", async () => {
    const card = host.querySelector("#card")!;
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      card.dispatchEvent(down);
      card.dispatchEvent(new Event("pointercancel", { bubbles: true }));
    });
    expect(menu()).toBeNull();
    await act(async () => { card.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
    expect(openCard).toHaveBeenCalledOnce();

    await act(async () => host.querySelector<HTMLButtonElement>("#open")!.click());
    await act(async () => tap(card, "mouse"));
    expect(menu()).toBeNull();
    expect(openCard).toHaveBeenCalledTimes(2);
  });

  it("触摸收起菜单时，不拦截脚本触发的点击（例如导出完成后的下载）", async () => {
    const card = host.querySelector<HTMLButtonElement>("#card")!;
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      card.dispatchEvent(down);
      card.click();
    });
    expect(openCard).toHaveBeenCalledOnce();
    await act(async () => { card.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
    expect(openCard).toHaveBeenCalledOnce();
  });

  it("触摸菜单项仍会执行对应操作", async () => {
    await act(async () => tap(mobileRow("操作 3"), "touch"));
    expect(action).toHaveBeenCalledWith("item-3");
  });

  it("菜单打开后变高时重新贴合可视区域，末项不会落到屏幕外", async () => {
    const element = menu()!;
    Object.defineProperty(element, "offsetHeight", { configurable: true, value: 500 });
    await act(async () => resizeObservers.filter((entry) => entry.targets.includes(element)).forEach((entry) => entry.callback()));
    await settle();
    expect(Number.parseFloat(menu()!.style.top) + 500).toBeLessThanOrEqual(792);
  });

  it("手机上的菜单行保留足够的触摸高度", () => {
    for (const label of ["操作 0", "更多"]) expect(mobileRow(label).className).toContain("max-sm:h-11");
  });
});
