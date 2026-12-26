import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import NavRailCustomization from "../NavRailCustomization";
import { NAVIGATION_MODULE_IDS, type NavigationModuleId } from "@/lib/navigationVisibility";

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/hooks/useMobileBackClose", () => ({ useMobileBackClose: () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mocks = { order: vi.fn(), hide: vi.fn(), manage: vi.fn(), shortcut: vi.fn(), labels: vi.fn(), open: vi.fn() };
const startOrder: NavigationModuleId[] = ["all", "favorites", "tasks", "diary"];
let host: HTMLDivElement, root: Root;
function Fixture({ mobile = false }: { mobile?: boolean }) {
  const [order, setOrder] = useState(startOrder);
  const [hidden, setHidden] = useState<NavigationModuleId[]>([]);
  return <NavRailCustomization
    ids={order.filter(id => startOrder.includes(id) && !hidden.includes(id))}
    order={order} mobile={mobile} iconOnly={false}
    onOrder={next => { mocks.order(next); setOrder(next); }}
    onHide={id => { mocks.hide(id); setHidden(prev => [...prev, id]); }}
    onManage={mocks.manage} onShortcuts={mocks.shortcut} onToggleLabels={mocks.labels}
    renderItem={id => <button onClick={() => mocks.open(id)}>{id}</button>}>
    <button data-fixed-entry="">plugin</button>
  </NavRailCustomization>;
}
const row = (id: string) => host.querySelector<HTMLElement>(`[data-nav-rail-reorder-id="${id}"]`)!;
const order = () => Array.from(host.querySelectorAll<HTMLElement>("[data-nav-rail-reorder-id]")).map(el => el.dataset.navRailReorderId);
const menu = () => document.body.querySelector("[data-nav-rail-context-menu]")!;
const select = (key: string) => {
  const button = [...menu().querySelectorAll("button")].find(el => el.textContent === key)!;
  act(() => button.click());
};
function rightClick(el: HTMLElement) {
  act(() => { el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 100 })); });
}
function pointer(el: HTMLElement, type: string, x: number, y: number, pointerType = "mouse") {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: pointerType }, isPrimary: { value: true } });
  act(() => { el.dispatchEvent(e); });
}
function touch(el: HTMLElement, type: string, x: number, y: number) { pointer(el, type, x, y, "touch"); }
function layout() {
  const rect = (y: number, height: number) => ({ x: 0, y, left: 0, top: y, right: 64, bottom: y + height, width: 64, height, toJSON: () => ({}) });
  const list = host.querySelector<HTMLElement>("[data-nav-rail-navigation]")!;
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => rect(0, 240));
  for (const el of Array.from(list.querySelectorAll<HTMLElement>("[data-nav-rail-reorder-id]"))) {
    const top = () => order().indexOf(el.dataset.navRailReorderId!) * 40;
    Object.defineProperty(el, "offsetTop", { configurable: true, get: top });
    Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => 40 });
    vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => rect(top(), 40));
    vi.spyOn(el.querySelector("button")!, "getBoundingClientRect").mockImplementation(() => rect(top(), 40));
  }
}
beforeEach(() => { vi.clearAllMocks(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
async function render(mobile = false) { await act(async () => root.render(<Fixture mobile={mobile}/>)); }
describe("rail direct customization", () => {
  it("pointer drag previews live order, then saves once on release, retaining hidden IDs", async () => {
    await render(); layout();
    pointer(row("diary"), "pointerdown", 25, 140);
    pointer(row("diary"), "pointermove", 25, 36);
    expect(document.body.querySelector("[data-nav-rail-drag-ghost]")).not.toBeNull();
    expect(order()).toEqual(["all", "diary", "favorites", "tasks"]);
    expect(mocks.order).not.toHaveBeenCalled();
    pointer(row("diary"), "pointerup", 25, 36);
    expect(order()).toEqual(["all", "diary", "favorites", "tasks"]);
    expect(mocks.order).toHaveBeenCalledTimes(1);
    expect(mocks.order.mock.lastCall?.[0]).toHaveLength(NAVIGATION_MODULE_IDS.length);
    expect(document.body.querySelector("[data-nav-rail-drag-ghost]")).toBeNull();
    expect(host.querySelector("[data-fixed-entry]")?.closest("[data-nav-rail-reorder-id]")).toBeNull();
  });
  it("cancels a drag on Escape without writing and restores the original order", async () => {
    await render(); layout();
    pointer(row("all"), "pointerdown", 25, 20);
    pointer(row("all"), "pointermove", 25, 125);
    expect(order()).not.toEqual(startOrder);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(order()).toEqual(startOrder);
    expect(mocks.order).not.toHaveBeenCalled();
    expect(document.body.querySelector("[data-nav-rail-drag-ghost]")).toBeNull();
  });
  it("context actions move, hide, and open settings without navigation", async () => {
    await render();
    rightClick(row("tasks"));
    select("preferences.navigation.railMoveTop");
    expect(order()[0]).toBe("tasks");
    rightClick(row("favorites"));
    select("preferences.navigation.railHide");
    expect(row("favorites")).toBeNull();
    expect(mocks.hide).toHaveBeenCalledWith("favorites");
    rightClick(row("all"));
    expect([...menu().querySelectorAll("button")].find(el => el.textContent === "preferences.navigation.railHide")?.disabled).toBe(true);
    select("preferences.navigation.railShortcuts");
    expect(mocks.shortcut).toHaveBeenCalledOnce();
    rightClick(row("diary"));
    select("preferences.navigation.railManage");
    expect(mocks.manage).toHaveBeenCalledOnce();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it("blank rail resets order and toggles labels; ordinary click still navigates", async () => {
    await render();
    rightClick(host.querySelector<HTMLElement>("[data-nav-rail-navigation]")!);
    select("preferences.navigation.railReset");
    expect(mocks.order).toHaveBeenCalledWith([...NAVIGATION_MODULE_IDS]);
    rightClick(host.querySelector<HTMLElement>("[data-nav-rail-navigation]")!);
    select("preferences.navigation.railIconsOnly");
    expect(mocks.labels).toHaveBeenCalledOnce();
    act(() => row("tasks").querySelector("button")!.click());
    expect(mocks.open).toHaveBeenCalledWith("tasks");
  });
  it("touch long press enters edit mode; drag saves once and does not navigate", async () => {
    await render(true); layout(); vi.useFakeTimers();
    touch(row("diary"), "pointerdown", 12, 140);
    act(() => vi.advanceTimersByTime(450));
    touch(row("diary"), "pointerup", 12, 140);
    act(() => row("diary").querySelector("button")!.click());
    expect(mocks.open).not.toHaveBeenCalled();
    expect(host.querySelector("[data-nav-rail-editing]")).not.toBeNull();
    touch(row("diary"), "pointerdown", 12, 140);
    touch(row("diary"), "pointermove", 12, 36);
    touch(row("diary"), "pointerup", 12, 36);
    expect(order()).toEqual(["all", "diary", "favorites", "tasks"]);
    expect(mocks.order).toHaveBeenCalledOnce();
    act(() => host.querySelector<HTMLButtonElement>("[data-nav-rail-edit-done]")!.click());
    expect(host.querySelector("[data-nav-rail-editing]")).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it("touch scrolling before long press never enters edit mode", async () => {
    await render(true); vi.useFakeTimers();
    touch(row("tasks"), "pointerdown", 10, 10);
    touch(row("tasks"), "pointermove", 10, 30);
    act(() => vi.advanceTimersByTime(500));
    expect(host.querySelector("[data-nav-rail-editing]")).toBeNull();
  });
});
