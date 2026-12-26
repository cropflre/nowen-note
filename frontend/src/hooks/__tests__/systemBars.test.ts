// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hideSplashScreen } from "../useCapacitor";

const native = vi.hoisted(() => ({
  platform: "android",
  setStyle: vi.fn(async () => undefined),
  apply: vi.fn(async () => undefined),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => native.platform, isNativePlatform: () => true },
  registerPlugin: () => ({ apply: native.apply }),
}));
vi.mock("@capacitor/app", () => ({ App: {} }));
vi.mock("@capacitor/splash-screen", () => ({ SplashScreen: { hide: vi.fn() } }));
vi.mock("@capacitor/status-bar", () => ({
  StatusBar: { setStyle: native.setStyle, setBackgroundColor: async () => undefined },
  Style: { Dark: "DARK", Light: "LIGHT" },
}));
vi.mock("@capacitor/keyboard", () => ({ Keyboard: {} }));
vi.mock("@capacitor/haptics", () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

beforeEach(() => { vi.useFakeTimers(); native.platform = "android"; });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); document.documentElement.className = ""; });

it("系统启动图撤下时会把系统栏图标改回启动前的颜色，撤完要按应用主题再设一次", () => {
  document.documentElement.className = "dark";
  hideSplashScreen();
  expect(native.apply).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(500);
  expect(native.setStyle).toHaveBeenCalledTimes(2);
  expect(native.setStyle).toHaveBeenLastCalledWith({ style: "DARK" });
  expect(native.apply).toHaveBeenCalledTimes(2);
  expect(native.apply).toHaveBeenLastCalledWith({ color: "#0d1117", dark: true });
});

it("苹果设备不调用安卓的系统栏插件", () => {
  native.platform = "ios";
  hideSplashScreen();
  vi.advanceTimersByTime(500);
  expect(native.setStyle).toHaveBeenLastCalledWith({ style: "LIGHT" });
  expect(native.apply).not.toHaveBeenCalled();
});
