const BOOT_SPLASH_ID = "app-boot-splash";
const BOOT_SPLASH_VISIBLE_CLASS = "app-boot-splash--visible";
const BOOT_SPLASH_LEAVING_CLASS = "app-boot-splash--leaving";
const BOOT_SPLASH_MIN_VISIBLE_MS = 600;
const BOOT_SPLASH_LEAVE_MS = 200;

interface NowenBootWindow extends Window {
  __NOWEN_BOOT_TIMER__?: number;
  __NOWEN_BOOT_REVEAL_TIMER__?: number;
  __NOWEN_BOOT_SLOW_TIMER__?: number;
  __NOWEN_BOOT_VISIBLE_AT__?: number;
  __NOWEN_MARK_BOOT_READY__?: () => void;
  __NOWEN_REPORT_BOOT_STAGE__?: (stage: string) => void;
}

export function reportBootStage(stage: "runtime" | "rendering" | "authentication"): void {
  try {
    bootWindow().__NOWEN_REPORT_BOOT_STAGE__?.(stage);
  } catch {
    /* Diagnostics must not interrupt startup. */
  }
}

let dismissed = false;
let removeTimer: number | null = null;
let resolveDismissed: () => void = () => undefined;
const dismissedPromise = new Promise<void>((resolve) => {
  resolveDismissed = resolve;
});

/** 真实界面已经出现（启动卡片被撤下）时完成；热更新用它确认新包能正常启动。 */
export function whenBootSplashDismissed(): Promise<void> {
  return dismissedPromise;
}

function bootWindow(): NowenBootWindow {
  return window as NowenBootWindow;
}

function getReactRoot(): HTMLElement | null {
  return typeof document === "undefined" ? null : document.getElementById("root");
}

function concealReactRoot(): void {
  const root = getReactRoot();
  if (!root) return;
  // Opacity conceals the transient AuthGate/Suspense UI without inheriting a hidden
  // visibility state into descendants. The readiness observer can still inspect the real
  // mounted surface and reveal it at the correct moment.
  root.style.opacity = "0";
  root.style.pointerEvents = "none";
}

function revealReactRoot(): void {
  const root = getReactRoot();
  if (!root) return;
  root.style.opacity = "1";
  root.style.pointerEvents = "";
}

// This module is imported before ReactDOM.render. Hide the root before AuthGate or Suspense
// can paint a second full-screen spinner during the 260ms no-flash startup window.
concealReactRoot();

function clearBootTimers(): void {
  const target = bootWindow();
  if (target.__NOWEN_BOOT_TIMER__) window.clearTimeout(target.__NOWEN_BOOT_TIMER__);
  if (target.__NOWEN_BOOT_REVEAL_TIMER__) window.clearTimeout(target.__NOWEN_BOOT_REVEAL_TIMER__);
  if (target.__NOWEN_BOOT_SLOW_TIMER__) window.clearTimeout(target.__NOWEN_BOOT_SLOW_TIMER__);
  target.__NOWEN_BOOT_TIMER__ = undefined;
  target.__NOWEN_BOOT_REVEAL_TIMER__ = undefined;
  target.__NOWEN_BOOT_SLOW_TIMER__ = undefined;
}

function removeSplash(element: HTMLElement): void {
  element.remove();
  removeTimer = null;
}

/**
 * Dismiss the HTML startup splash exactly once.
 *
 * The splash is intentionally outside the React root, so it can cover lazy module loading,
 * authentication restoration and quick-login probing without exposing another full-screen
 * spinner underneath. Fast starts never reveal the card; once revealed it stays long enough
 * to avoid a distracting flash.
 */
export function dismissBootSplash(): void {
  if (dismissed || typeof document === "undefined") return;
  dismissed = true;
  resolveDismissed();
  const target = bootWindow();
  try {
    if (typeof target.__NOWEN_MARK_BOOT_READY__ === "function") target.__NOWEN_MARK_BOOT_READY__();
  } catch {
    /* HTML boot diagnostics are best-effort only. */
  }
  clearBootTimers();

  const element = document.getElementById(BOOT_SPLASH_ID);
  if (!element) {
    revealReactRoot();
    return;
  }

  const visible = element.classList.contains(BOOT_SPLASH_VISIBLE_CLASS);
  if (!visible) {
    revealReactRoot();
    removeSplash(element);
    return;
  }

  const visibleAt = target.__NOWEN_BOOT_VISIBLE_AT__ || Date.now();
  const remaining = Math.max(0, BOOT_SPLASH_MIN_VISIBLE_MS - (Date.now() - visibleAt));
  window.setTimeout(() => {
    // Reveal the completed application underneath, then fade the only startup surface away.
    revealReactRoot();
    element.classList.add(BOOT_SPLASH_LEAVING_CLASS);
    removeTimer = window.setTimeout(() => removeSplash(element), BOOT_SPLASH_LEAVE_MS);
  }, remaining);
}

/**
 * 安卓：网页的加载画面马上接替系统启动图。系统启动图停着时，界面线程每一帧都在取消重画，
 * 启动时要读几十次本机数据库，每次都得多等一帧，打开应用会慢出一秒多。
 */
export function takeOverSystemSplash(hideSystemSplash: () => void): void {
  const element = document.getElementById(BOOT_SPLASH_ID);
  const target = bootWindow();
  if (!dismissed && element && !element.classList.contains(BOOT_SPLASH_VISIBLE_CLASS)) {
    if (target.__NOWEN_BOOT_REVEAL_TIMER__) window.clearTimeout(target.__NOWEN_BOOT_REVEAL_TIMER__);
    target.__NOWEN_BOOT_VISIBLE_AT__ = Date.now();
    element.style.transition = "none";
    element.classList.add(BOOT_SPLASH_VISIBLE_CLASS);
  }
  // 等加载画面真的画出来再撤，中间不会露出空白页。
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (element) element.style.transition = "";
    hideSystemSplash();
  }));
}

function isVisible(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return true;
  if (element.hidden || element.getAttribute("aria-hidden") === "true") return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none"
    && style.visibility !== "hidden"
    && style.opacity !== "0";
}

function isApplicationReady(root: HTMLElement): boolean {
  const explicitReadySelectors = [
    "[data-unified-sidebar]",
    "[data-nowen-knowledge-tree]",
    "form",
    "main",
    "article",
    "nav",
  ].join(",");

  if (Array.from(root.querySelectorAll(explicitReadySelectors)).some(isVisible)) return true;

  const visibleRootChildren = Array.from(root.children).filter(isVisible);
  if (visibleRootChildren.length === 0) return false;

  // AuthGate and Suspense previously produced a generic full-screen spinner. Keep the
  // branded splash above that transient state, but allow richer route/auth screens through.
  const spinnerCount = root.querySelectorAll(".animate-spin").length;
  const text = (root.textContent || "").replace(/\s+/g, " ").trim();
  const mediaCount = root.querySelectorAll("img, svg, canvas, video").length;
  return !(spinnerCount === 1 && mediaCount <= 1 && text.length < 80);
}

/**
 * Observe the React root and remove the startup splash only after a real application,
 * login, share or recovery surface has mounted. Returns an idempotent cleanup function.
 */
export function observeBootSplashReadiness(root: HTMLElement | null): () => void {
  if (!root || typeof MutationObserver === "undefined") {
    dismissBootSplash();
    return () => {};
  }
  let stopped = false;

  const check = () => {
    if (stopped || !isApplicationReady(root)) return;
    stopped = true;
    observer.disconnect();
    dismissBootSplash();
  };

  const observer = new MutationObserver(check);
  observer.observe(root, { childList: true, subtree: true, attributes: true });
  check();

  // React.StrictMode intentionally mounts, cleans up and mounts effects again in dev.
  // Cleanup must only detach this observer; cancelling the global fade/removal timers here
  // would leave the already-dismissed splash permanently covering the second mount.
  return () => {
    stopped = true;
    observer.disconnect();
  };
}
