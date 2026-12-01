import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secureMocks = vi.hoisted(() => {
  const store = new Map<string, string>();
  let delayNextSet: Promise<void> | null = null;
  const api = {
    setKeyPrefix: vi.fn(async () => undefined),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      if (delayNextSet) {
        const pending = delayNextSet;
        delayNextSet = null;
        await pending;
      }
      store.set(key, value);
    }),
    remove: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
  return {
    store,
    api,
    setNextWriteDelay(promise: Promise<void>) {
      delayNextSet = promise;
    },
  };
});

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => Reflect.get(window, "Capacitor")?.getPlatform?.() || "android",
  },
}));

vi.mock("@aparajita/capacitor-secure-storage", () => ({
  SecureStorage: secureMocks.api,
}));

import { api, broadcastLogout, setServerUrl } from "@/lib/api";
import { clearAuthTokens, getAccessToken, getRefreshToken, storeAuthTokens } from "@/lib/authSession";
import {
  completeMobileAccountLogin,
  enterMobileLocalMode,
  isMobileAccountLoginRequested,
  isMobileLocalMode,
  requestMobileAccountLogin,
} from "@/lib/mobileLocalMode";
import { MOBILE_SYNC_AUTH_REQUIRED_EVENT, shouldRetainNativeOfflineSession } from "@/lib/nativeOfflineSession";
import {
  __resetNativeSessionPersistenceForTests,
  persistNativeActiveSession,
  restoreNativeActiveSession,
} from "@/lib/nativeSessionPersistence";

function installAndroidCapacitor(): void {
  Object.assign(window, {
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => "android",
      platform: "android",
    },
  });
}

function makeJwt(payload: Record<string, unknown>): string {
  return `header.${btoa(JSON.stringify(payload))}.signature`;
}

describe("Android 远端登录态持久化和过期保护", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    secureMocks.store.clear();
    localStorage.clear();
    __resetNativeSessionPersistenceForTests();
    installAndroidCapacitor();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    delete (window as { Capacitor?: unknown }).Capacitor;
  });

  it("DCC-009: restores mirrored remote session on Android cold start when WebView loses localStorage", async () => {
    const token = makeJwt({ userId: "user-remote", exp: Math.floor(Date.now() / 1000) + 3600 });
    requestMobileAccountLogin();
    setServerUrl("https://nas.example.com/");
    completeMobileAccountLogin();
    storeAuthTokens({ token, refreshToken: "refresh-remote" });

    await vi.waitFor(() => {
      expect(secureMocks.store.has("nowen.activeSession.v1")).toBe(true);
    });

    // Simulate Android process kill before Chromium WebView flushed localStorage.
    localStorage.clear();
    expect(isMobileLocalMode()).toBe(true);

    const restored = await restoreNativeActiveSession();
    expect(restored).toBe(true);
    expect(getAccessToken()).toBe(token);
    expect(getRefreshToken()).toBe("refresh-remote");
    expect(localStorage.getItem("nowen-server-url")).toBe("https://nas.example.com");
    expect(isMobileLocalMode()).toBe(false);
  });

  it("DCC-006: explicit Android logout clears mirrored session, prevents local-account fallback, and never resurrects on reopen", async () => {
    const token = makeJwt({ userId: "user-a", exp: Math.floor(Date.now() / 1000) + 3600 });
    setServerUrl("https://nas.example.com");
    let releaseDelayedWrite!: () => void;
    secureMocks.setNextWriteDelay(new Promise<void>((resolve) => { releaseDelayedWrite = resolve; }));

    storeAuthTokens({ token, refreshToken: "refresh-a" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));

    await broadcastLogout("user_logout");
    releaseDelayedWrite();
    await vi.waitFor(() => expect(secureMocks.api.remove).toHaveBeenCalledWith("nowen.activeSession.v1"));

    expect({
      token: getAccessToken(),
      loginRequested: localStorage.getItem("nowen-mobile-account-login-requested"),
      forceLocal: localStorage.getItem("nowen-mobile-force-local-mode"),
      isRequested: isMobileAccountLoginRequested(),
      isLocal: isMobileLocalMode(),
      secureKeys: [...secureMocks.store.keys()],
    }).toEqual({
      token: null,
      loginRequested: "1",
      forceLocal: null,
      isRequested: true,
      isLocal: false,
      secureKeys: [],
    });
    expect(await restoreNativeActiveSession()).toBe(false);

    // Even if login-requested flag were cleared later, the signed-out session stays removed.
    localStorage.clear();
    expect(await restoreNativeActiveSession()).toBe(false);
    expect(getAccessToken()).toBeNull();
  });

  it("DCC-006: native session restore respects explicit local-only mode and refuses cross-account partial merges", async () => {
    const tokenA = makeJwt({ userId: "user-a", exp: Math.floor(Date.now() / 1000) + 3600 });
    const tokenB = makeJwt({ userId: "user-b", exp: Math.floor(Date.now() / 1000) + 3600 });
    setServerUrl("https://server-a.example.com");
    storeAuthTokens({ token: tokenA, refreshToken: "refresh-a" });
    await persistNativeActiveSession();

    // Explicit device-only mode must not be overridden on restart.
    enterMobileLocalMode();
    expect(isMobileLocalMode()).toBe(true);
    expect(await restoreNativeActiveSession()).toBe(false);
    expect(isMobileLocalMode()).toBe(true);

    // Different token already in localStorage must never be paired with server A.
    localStorage.clear();
    localStorage.setItem("nowen-token", tokenB);
    expect(await restoreNativeActiveSession()).toBe(false);
    expect(localStorage.getItem("nowen-server-url")).toBeNull();

    // Different server already in localStorage must never be paired with token A.
    localStorage.clear();
    localStorage.setItem("nowen-server-url", "https://server-b.example.com");
    expect(await restoreNativeActiveSession()).toBe(false);
    expect(localStorage.getItem("nowen-token")).toBeNull();
  });

  it("DCC-009: API 401 expiration retains Android remote session offline instead of reloading into local mode, while revocation routes to account login", async () => {
    const expiredToken = makeJwt({ userId: "user-expired", exp: 1 });
    const activeToken = makeJwt({ userId: "user-active", exp: Math.floor(Date.now() / 1000) + 3600 });
    setServerUrl("https://nas.example.com");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const authRequiredEvents: Event[] = [];
    const onAuthRequired = (event: Event) => { authRequiredEvents.push(event); };
    window.addEventListener(MOBILE_SYNC_AUTH_REQUIRED_EVENT, onAuthRequired);

    try {
      // 1. Expired JWT + TOKEN_INVALID on regular API call -> retain bound session, do not drop to local mode.
      storeAuthTokens({ token: expiredToken, refreshToken: "expired-refresh" });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(
        JSON.stringify({ error: "Token 无效或已过期", code: "TOKEN_INVALID" }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      )));
      await expect(api.getMe()).rejects.toThrow("Token 无效或已过期");
      expect(getAccessToken()).toBe(expiredToken);
      expect(isMobileLocalMode()).toBe(false);
      expect(authRequiredEvents.length).toBeGreaterThanOrEqual(1);

      // 2. 30-day SESSION_EXPIRED on regular API call -> also retain bound session offline.
      expect(shouldRetainNativeOfflineSession("SESSION_EXPIRED", activeToken)).toBe(true);
      expect(shouldRetainNativeOfflineSession("ACCOUNT_DISABLED", activeToken)).toBe(false);
      storeAuthTokens({ token: activeToken, refreshToken: "expired-30d" });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(
        JSON.stringify({ error: "登录已超过 30 天，请重新登录", code: "SESSION_EXPIRED" }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      )));
      await expect(api.getMe()).rejects.toThrow("登录已超过 30 天，请重新登录");
      expect(getAccessToken()).toBe(activeToken);
      expect(isMobileLocalMode()).toBe(false);

      // 3. Explicit revocation (TOKEN_REVOKED) -> clears credentials and marks login-requested (not local account).
      storeAuthTokens({ token: activeToken, refreshToken: "revoked-refresh" });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(
        JSON.stringify({ error: "会话已被吊销", code: "TOKEN_REVOKED" }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      )));
      await expect(api.getMe()).rejects.toThrow("会话已被吊销");
      expect(getAccessToken()).toBeNull();
      expect(isMobileAccountLoginRequested()).toBe(true);
      expect(isMobileLocalMode()).toBe(false);
    } finally {
      window.removeEventListener(MOBILE_SYNC_AUTH_REQUIRED_EVENT, onAuthRequired);
      clearAuthTokens();
    }
  });
});
