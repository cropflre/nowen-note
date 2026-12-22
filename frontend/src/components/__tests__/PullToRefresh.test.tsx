import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PullToRefresh } from "../NoteList";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const haptic = vi.hoisted(() => ({
  light: vi.fn(),
  medium: vi.fn(),
  heavy: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  selection: vi.fn(),
}));

vi.mock("@/hooks/useCapacitor", () => ({ haptic }));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

function dispatchTouch(target: Element, type: string, clientY: number, clientX = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", {
    configurable: true,
    value: type === "touchend" || type === "touchcancel" ? [] : [{ clientX, clientY }],
  });
  Object.defineProperty(event, "changedTouches", {
    configurable: true,
    value: [{ clientX, clientY }],
  });
  target.dispatchEvent(event);
}

describe("PullToRefresh", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function renderPullToRefresh(onRefresh = vi.fn().mockResolvedValue(undefined)) {
    await act(async () => {
      root.render(
        <PullToRefresh onRefresh={onRefresh}>
          <div data-note-list-scroll-viewport="virtual">列表</div>
        </PullToRefresh>,
      );
    });

    const pullRoot = host.firstElementChild;
    const viewport = host.querySelector<HTMLElement>("[data-note-list-scroll-viewport='virtual']");
    expect(pullRoot).not.toBeNull();
    expect(viewport).not.toBeNull();
    return { pullRoot: pullRoot!, viewport: viewport!, onRefresh };
  }

  async function pullDown(pullRoot: Element, startY: number, endY: number) {
    await act(async () => {
      dispatchTouch(pullRoot, "touchstart", startY);
    });
    await act(async () => {
      dispatchTouch(pullRoot, "touchmove", endY);
    });
    await act(async () => {
      dispatchTouch(pullRoot, "touchend", endY);
    });
  }

  it("scrollTop 大于 0 时下拉不触发刷新", async () => {
    const { pullRoot, viewport, onRefresh } = await renderPullToRefresh();
    viewport.scrollTop = 30;

    await pullDown(pullRoot, 0, 200);

    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("scrollTop 为 0 且下拉超过阈值时触发刷新", async () => {
    const { pullRoot, viewport, onRefresh } = await renderPullToRefresh();
    viewport.scrollTop = 0;

    await pullDown(pullRoot, 0, 200);

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("刷新过程不调用 haptic", async () => {
    const { pullRoot, viewport } = await renderPullToRefresh();
    viewport.scrollTop = 0;

    await pullDown(pullRoot, 0, 200);

    expect(haptic.light).not.toHaveBeenCalled();
    expect(haptic.medium).not.toHaveBeenCalled();
    expect(haptic.success).not.toHaveBeenCalled();
    expect(haptic.error).not.toHaveBeenCalled();
  });

  const offset = (viewport: HTMLElement) => viewport.parentElement!.style.transform;
  const touch = (target: Element, type: string, clientY: number, clientX = 0) =>
    act(async () => dispatchTouch(target, type, clientY, clientX));

  it("系统中断触摸时列表立即归位，也不触发刷新", async () => {
    const { pullRoot, viewport, onRefresh } = await renderPullToRefresh();
    await touch(pullRoot, "touchstart", 0);
    await touch(pullRoot, "touchmove", 180);
    expect(offset(viewport)).toBe("translateY(81px)");

    await touch(pullRoot, "touchcancel", 180);

    expect(offset(viewport)).toBe("");
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("横向滑动整段都不带动列表，斜着下拉仍按下拉处理", async () => {
    const { pullRoot, viewport, onRefresh } = await renderPullToRefresh();
    await touch(pullRoot, "touchstart", 100, 300);
    await touch(pullRoot, "touchmove", 115, 240);
    expect(offset(viewport)).toBe("");
    await touch(pullRoot, "touchmove", 320, 230);
    expect(offset(viewport)).toBe("");
    await touch(pullRoot, "touchend", 320, 230);
    expect(onRefresh).not.toHaveBeenCalled();

    await touch(pullRoot, "touchstart", 100, 300);
    await touch(pullRoot, "touchmove", 200, 260);
    expect(offset(viewport)).toBe("translateY(45px)");
    await touch(pullRoot, "touchend", 200, 260);
    expect(offset(viewport)).toBe("");
  });

  it("长按弹出菜单后继续移动手指，不再拉动列表或刷新", async () => {
    const { pullRoot, viewport, onRefresh } = await renderPullToRefresh();
    await touch(pullRoot, "touchstart", 100);
    await act(async () => {
      viewport.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await touch(pullRoot, "touchmove", 300);
    expect(offset(viewport)).toBe("");
    await touch(pullRoot, "touchend", 300);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("刷新还没结束时再碰一下列表，提示保持到刷新完成", async () => {
    let finish!: () => void;
    const { pullRoot, viewport } = await renderPullToRefresh(
      vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })),
    );
    await pullDown(pullRoot, 0, 200);
    expect(offset(viewport)).toBe("translateY(42px)");
    for (const end of ["touchend", "touchcancel"]) {
      await touch(pullRoot, "touchstart", 50);
      await touch(pullRoot, end, 50);
      expect(offset(viewport)).toBe("translateY(42px)");
    }
    await act(async () => finish());
    expect(offset(viewport)).toBe("");
  });
});
