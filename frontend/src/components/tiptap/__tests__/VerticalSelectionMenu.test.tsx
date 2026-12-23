import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VerticalSelectionMenu } from "../VerticalSelectionMenu";

describe("VerticalSelectionMenu", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("positions below the selection aligned to anchor.left so text is never covered", () => {
    act(() => {
      root.render(
        <VerticalSelectionMenu
          ariaLabel="选区菜单"
          bubble={{
            open: true,
            top: 136,
            left: 20,
            anchor: { top: 180, bottom: 204, left: 320, right: 640 },
          }}
        >
          <button type="button">复制</button>
        </VerticalSelectionMenu>,
      );
    });

    const menu = container.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(Number.parseFloat(menu.style.top)).toBe(212);
    expect(Number.parseFloat(menu.style.left)).toBe(320);

    const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    menu.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);
  });

  it("flips above the selection near the viewport bottom using measured height", () => {
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { value: 260, configurable: true });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { value: 208, configurable: true });
    try {
      act(() => {
        root.render(
          <VerticalSelectionMenu
            ariaLabel="选区菜单"
            bubble={{
              open: true,
              top: 656,
              left: 20,
              anchor: { top: 700, bottom: 724, left: 320, right: 640 },
            }}
          >
            <button type="button">复制</button>
          </VerticalSelectionMenu>,
        );
      });

      const menu = container.querySelector('[role="menu"]') as HTMLElement;
      // 700 - 260 - 8 = 432，菜单底边 432 + 260 = 692 <= 700 - 8，零遮挡
      expect(Number.parseFloat(menu.style.top)).toBe(432);
      expect(Number.parseFloat(menu.style.left)).toBe(320);
    } finally {
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
      if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", origOffsetWidth);
    }
  });
});
