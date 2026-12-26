import i18n from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  completeMobileAccountLogin,
  continueMobileLocalMode,
  enterMobileLocalMode,
  getMobileLocalUser,
  hasSavedMobileAccountSession,
  isMobileLocalMode,
  MOBILE_LOCAL_MODE_CHANGED_EVENT,
  requestMobileAccountLogin,
  resumeMobileAccountMode,
} from "@/lib/mobileLocalMode";
import { MobileLocalModeRemoteRequestError } from "@/lib/mobileLocalModeError";

function installCapacitor(platform: string, native = true): void {
  Object.assign(window, { Capacitor: {
    isNativePlatform: () => native,
    getPlatform: () => platform,
    platform,
  } });
}

describe("Android 未登录本地模式", () => {
  beforeEach(() => {
    localStorage.clear();
    installCapacitor("android");
  });

  it("Android 无 token 时默认进入稳定的设备本地账号", () => {
    expect(isMobileLocalMode()).toBe(true);
    expect(getMobileLocalUser()).toMatchObject({
      id: "android-local-user",
      username: "local",
      displayName: "仅此设备",
    });
  });

  it("需要服务器的功能给出看得懂的说明，不把接口地址露给用户", () => {
    const translate = vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as never);
    const error = new MobileLocalModeRemoteRequestError("/api/note-templates");
    translate.mockRestore();
    expect(error).toMatchObject({ code: "MOBILE_LOCAL_ONLY", path: "/api/note-templates", message: "mobileSync.needsServer" });
  });

  it("用户主动进入登录页后暂停本地模式，返回后恢复", () => {
    requestMobileAccountLogin();
    expect(isMobileLocalMode()).toBe(false);

    continueMobileLocalMode();
    expect(isMobileLocalMode()).toBe(true);
  });

  it("登录成功或已有 token 时不再使用本地账号", () => {
    requestMobileAccountLogin();
    completeMobileAccountLogin();
    localStorage.setItem("nowen-token", "signed-in-token");
    expect(isMobileLocalMode()).toBe(false);
  });

  it("保留已登录令牌时也可以切换到设备离线模式", () => {
    localStorage.setItem("nowen-token", "signed-in-token");
    enterMobileLocalMode();
    expect(isMobileLocalMode()).toBe(true);

    requestMobileAccountLogin();
    expect(isMobileLocalMode()).toBe(false);
  });

  it("DCC-006: 进入独立本机空间保留账号会话，一键回到账号空间且不动任何本机数据", () => {
    localStorage.setItem("nowen-token", "signed-in-token");
    localStorage.setItem("nowen-refresh-token", "refresh-token");
    localStorage.setItem("nowen-server-url", "https://notes.example.com");
    const snapshot = () => Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => {
      const key = localStorage.key(index)!;
      return [key, localStorage.getItem(key)];
    }));
    const before = snapshot();
    const changed = vi.fn();
    window.addEventListener(MOBILE_LOCAL_MODE_CHANGED_EVENT, changed);
    try {
      enterMobileLocalMode();
      expect(isMobileLocalMode()).toBe(true);
      expect(hasSavedMobileAccountSession()).toBe(true);
      expect(localStorage.getItem("nowen-token")).toBe("signed-in-token");

      expect(resumeMobileAccountMode()).toBe(true);
      expect(isMobileLocalMode()).toBe(false);
      expect(changed).toHaveBeenCalledTimes(2);
      // 只撤掉本机空间标记：令牌、刷新令牌和服务器地址与进入前完全一致。
      expect(snapshot()).toEqual(before);
    } finally {
      window.removeEventListener(MOBILE_LOCAL_MODE_CHANGED_EVENT, changed);
    }
  });

  it("没有完整的已保存会话时，回到账号不会离开本机空间", () => {
    enterMobileLocalMode();
    expect(hasSavedMobileAccountSession()).toBe(false);
    expect(resumeMobileAccountMode()).toBe(false);
    expect(isMobileLocalMode()).toBe(true);

    localStorage.setItem("nowen-token", "signed-in-token");
    expect(hasSavedMobileAccountSession()).toBe(false);
    expect(resumeMobileAccountMode()).toBe(false);
    expect(isMobileLocalMode()).toBe(true);

    localStorage.setItem("nowen-server-url", "https://notes.example.com");
    installCapacitor("web", false);
    expect(hasSavedMobileAccountSession()).toBe(false);
    expect(resumeMobileAccountMode()).toBe(false);
  });

  it("不会改变 Web 和 iOS 的既有登录流程", () => {
    installCapacitor("web", false);
    expect(isMobileLocalMode()).toBe(false);

    installCapacitor("ios");
    expect(isMobileLocalMode()).toBe(false);
  });

  it("Harmony uses the same device-only lifecycle without pretending to be Android", () => {
    installCapacitor("harmony");
    expect(isMobileLocalMode()).toBe(true);
    requestMobileAccountLogin();
    expect(isMobileLocalMode()).toBe(false);
    continueMobileLocalMode();
    expect(isMobileLocalMode()).toBe(true);
    expect(Reflect.get(window, "Capacitor").getPlatform()).toBe("harmony");
  });
});
