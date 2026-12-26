// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const VISIBLE = "app-boot-splash--visible";
let frames: Array<() => void>;
const paint = () => { const due = frames; frames = []; due.forEach((run) => run()); };

beforeEach(() => {
  vi.resetModules();
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  document.body.innerHTML = '<div id="app-boot-splash" class="app-boot-splash"></div><div id="root"></div>';
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("安卓打开应用时网页的加载画面马上露出，画出来之后才撤系统启动图", async () => {
  const { takeOverSystemSplash } = await import("../bootSplash");
  const hide = vi.fn();
  takeOverSystemSplash(hide);

  const splash = document.getElementById("app-boot-splash")!;
  expect(splash.classList).toContain(VISIBLE);
  // 不淡入：启动图淡出时底下就是完整的加载画面。
  expect(splash.style.transition).toBe("none");
  paint();
  expect(hide).not.toHaveBeenCalled();
  paint();
  expect(hide).toHaveBeenCalledOnce();
  expect(splash.style.transition).toBe("");
});

it("界面已经可用时不再露出加载画面，只撤系统启动图", async () => {
  const { dismissBootSplash, takeOverSystemSplash } = await import("../bootSplash");
  dismissBootSplash();
  const hide = vi.fn();
  takeOverSystemSplash(hide);
  paint();
  paint();

  expect(document.getElementById("app-boot-splash")).toBeNull();
  expect(hide).toHaveBeenCalledOnce();
});
