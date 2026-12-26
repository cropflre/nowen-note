import i18n from "i18next";
import type { User } from "@/types";

const LOGIN_REQUESTED_KEY = "nowen-mobile-account-login-requested";
const FORCE_LOCAL_KEY = "nowen-mobile-force-local-mode";
const SERVER_URL_KEY = "nowen-server-url";

export const MOBILE_LOCAL_ACCOUNT_ID = "android-device-local";
export const MOBILE_LOCAL_USER_ID = "android-local-user";
export const MOBILE_LOCAL_MODE_CHANGED_EVENT = "nowen:mobile-local-mode-changed";

export function isAndroidNativeRuntime(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const capacitor = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string; platform?: string } }).Capacitor;
    const native = !!capacitor?.isNativePlatform?.()
      || (!!capacitor?.platform && capacitor.platform !== "web");
    const platform = capacitor?.getPlatform?.() || capacitor?.platform;
    // Historical export name: callers use this as the native local-first capability
    // gate. Harmony shares that repository; Capacitor still reports "harmony".
    return native && (platform === "android" || platform === "harmony");
  } catch {
    return false;
  }
}

function hasAccessToken(): boolean {
  try {
    return !!localStorage.getItem("nowen-token");
  } catch {
    return false;
  }
}

export function isMobileLocalMode(): boolean {
  if (!isAndroidNativeRuntime()) return false;
  try {
    if (localStorage.getItem(FORCE_LOCAL_KEY) === "1") return true;
    if (hasAccessToken()) return false;
    return localStorage.getItem(LOGIN_REQUESTED_KEY) !== "1";
  } catch {
    return true;
  }
}

function notifyModeChanged(): void {
  try { window.dispatchEvent(new Event(MOBILE_LOCAL_MODE_CHANGED_EVENT)); } catch { /* ignore */ }
}

export function isMobileAccountLoginRequested(): boolean {
  if (!isAndroidNativeRuntime()) return false;
  try { return localStorage.getItem(LOGIN_REQUESTED_KEY) === "1"; } catch { return false; }
}

export function requestMobileAccountLogin(): void {
  try {
    localStorage.removeItem(FORCE_LOCAL_KEY);
    localStorage.setItem(LOGIN_REQUESTED_KEY, "1");
  } catch { /* ignore */ }
  notifyModeChanged();
}

/** 保留已登录账号与令牌，进入不自动与账号同步的独立本机空间。 */
export function enterMobileLocalMode(): void {
  try {
    localStorage.setItem(FORCE_LOCAL_KEY, "1");
    localStorage.removeItem(LOGIN_REQUESTED_KEY);
  } catch { /* ignore */ }
  notifyModeChanged();
}

/** 本机仍保存着已登录账号的会话（令牌和服务器地址），可以不重新登录直接回到该账号空间。 */
export function hasSavedMobileAccountSession(): boolean {
  if (!isAndroidNativeRuntime()) return false;
  try {
    const serverUrl = localStorage.getItem(SERVER_URL_KEY)?.trim() || "";
    return hasAccessToken() && /^https?:\/\/.+/i.test(serverUrl);
  } catch {
    return false;
  }
}

/**
 * 从独立本机空间回到已保存会话的账号空间，两边的本机数据都不改动。
 * 令牌已过期时由登录守卫引导重新登录；没有已保存会话时返回 false 且不改变状态。
 */
export function resumeMobileAccountMode(): boolean {
  if (!hasSavedMobileAccountSession()) return false;
  try {
    localStorage.removeItem(FORCE_LOCAL_KEY);
    localStorage.removeItem(LOGIN_REQUESTED_KEY);
  } catch {
    return false;
  }
  notifyModeChanged();
  return true;
}

export function continueMobileLocalMode(): void {
  try {
    localStorage.setItem(FORCE_LOCAL_KEY, "1");
    localStorage.removeItem(LOGIN_REQUESTED_KEY);
  } catch { /* ignore */ }
  notifyModeChanged();
}

export function completeMobileAccountLogin(): void {
  try {
    localStorage.removeItem(LOGIN_REQUESTED_KEY);
    localStorage.removeItem(FORCE_LOCAL_KEY);
  } catch { /* ignore */ }
}

export function getMobileLocalUser(): User {
  return {
    id: MOBILE_LOCAL_USER_ID,
    username: "local",
    displayName: "仅此设备",
    email: null,
    avatarUrl: null,
    role: "user",
    createdAt: new Date(0).toISOString(),
  };
}

export class MobileLocalModeRemoteRequestError extends Error {
  readonly code = "MOBILE_LOCAL_ONLY";

  constructor(readonly path: string) {
    // 这句话会直接显示在界面上，接口地址只留给排查用。
    super(i18n.t("mobileSync.needsServer"));
    this.name = "MobileLocalModeRemoteRequestError";
  }
}
