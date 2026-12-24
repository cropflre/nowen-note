import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  reload: vi.fn(),
  handle: null as null | ((url: string, init?: RequestInit) => Promise<Response>),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/hooks/useSiteSettings", () => ({
  useSiteSettings: () => ({
    siteConfig: { title: "nowen-note", favicon: "", icpBeian: "", editorFontFamily: "" },
  }),
}));
vi.mock("@/hooks/useCapacitor", () => ({ useKeyboardLayout: () => {} }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ height: 0 }) }));
vi.mock("@/components/AccountLoginHistory", () => ({ AccountLoginHistoryList: () => null }));
vi.mock("@/lib/accountLoginHistory", () => ({ consumePendingAccountReauth: () => null }));
vi.mock("@/lib/rememberLogin", () => ({
  canPersistPassword: vi.fn(async () => false),
  loadRememberedCredentials: vi.fn(async () => null),
  saveRememberedCredentials: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/ugreenRemoteAccess", () => ({
  isUgreenRemoteAccessUrl: () => false,
  openUgreenRemoteWorkspace: vi.fn(),
}));
vi.mock("@/lib/desktopBridge", () => ({
  getDesktopLocalLoginHint: vi.fn(async () => null),
  completeDesktopLocalLoginHint: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
}));
vi.mock("@aparajita/capacitor-secure-storage", () => ({
  SecureStorage: {
    setKeyPrefix: vi.fn(async () => undefined),
    get: vi.fn(async () => null),
    set: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  },
}));

import LoginPage from "../LoginPage";
import TwoFactorLoginChallengeCenter from "../TwoFactorLoginChallengeCenter";
import { getServerUrl } from "@/lib/api";
import { isMobileAccountLoginRequested, isMobileLocalMode, requestMobileAccountLogin } from "@/lib/mobileLocalMode";
import { clearTwoFactorLoginChallenge, installTwoFactorLoginChallengeBridge } from "@/lib/twoFactorLoginChallenge";

const SERVER = "http://192.168.1.20:5260";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

const realFetch = window.fetch;
const realWindow = window;
const network = vi.fn((input: RequestInfo | URL, init?: RequestInit) => mocks.handle!(requestUrl(input), init));
let verifyAttempts = 0;

function respondAsServer(options: { dropFirstVerify?: boolean } = {}) {
  verifyAttempts = 0;
  mocks.handle = async (url) => {
    if (url === `${SERVER}/api/auth/login`) {
      return json({ requires2FA: true, ticket: "ticket-2fa", username: "alice" });
    }
    if (url === `${SERVER}/api/auth/2fa/verify`) {
      verifyAttempts += 1;
      // Android 原生 HTTP 偶发：第一次 POST 复用了已断开的连接，没有任何 HTTP 响应。
      if (options.dropFirstVerify && verifyAttempts === 1) throw new TypeError("Failed to fetch");
      return json({ token: "token-2fa", refreshToken: "refresh-2fa", user: { id: "user-alice", username: "alice" } });
    }
    return json({ allowRegistration: false, hasUsers: true });
  };
}

async function settle(rounds = 1) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
}

async function waitFor(assertion: () => void, timeoutMs = 2000) {
  const startedAt = Date.now();
  let lastError: unknown;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
    }
    await settle();
  }
  throw lastError;
}

describe("安卓/鸿蒙端开启两步验证后的账号登录", () => {
  let host: HTMLDivElement;
  let root: Root;

  const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

  beforeAll(() => {
    // 与真实启动顺序一致：先有原生 HTTP，再装两步验证挑战观察器。
    window.fetch = network as typeof window.fetch;
    installTwoFactorLoginChallengeBridge();
    globalThis.fetch = window.fetch;
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: () => {} });
  });

  afterAll(() => {
    window.fetch = realFetch;
    globalThis.fetch = realFetch;
    if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  });

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearTwoFactorLoginChallenge();
    mocks.reload.mockReset();
    network.mockClear();
    Object.assign(window, {
      Capacitor: { isNativePlatform: () => true, getPlatform: () => "android", platform: "android" },
    });
    // 用户在「仅此设备」模式点了「登录账号」。
    requestMobileAccountLogin();
    // jsdom 的 Location.reload 不可替换，给 window.location 换一个只读快照加 reload 桩。
    const { href, origin, protocol, host: locationHost, hostname, port, pathname, search, hash } = realWindow.location;
    const location = { href, origin, protocol, host: locationHost, hostname, port, pathname, search, hash, reload: mocks.reload };
    vi.stubGlobal("scrollTo", vi.fn());
    vi.stubGlobal("window", new Proxy(realWindow, {
      get: (target, key) => (key === "location" ? location : Reflect.get(target, key, target)),
    }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, "Capacitor");
    clearTwoFactorLoginChallenge();
    localStorage.clear();
    sessionStorage.clear();
  });

  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function signInUntilChallenge() {
    const onLogin = vi.fn();
    await act(async () => {
      root.render(
        <>
          <LoginPage isClientMode onLogin={onLogin} />
          <TwoFactorLoginChallengeCenter />
        </>,
      );
    });
    await type(host.querySelector<HTMLInputElement>('input[aria-label="server.addressLabel"]')!, "192.168.1.20:5260");
    await type(host.querySelector<HTMLInputElement>('input[autocomplete="username"]')!, "alice");
    await type(host.querySelector<HTMLInputElement>('input[autocomplete="current-password"]')!, "secret");
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    let dialog: HTMLElement | null = null;
    await waitFor(() => {
      dialog = host.querySelector<HTMLElement>('[aria-labelledby="two-factor-login-title"]');
      expect(dialog).not.toBeNull();
    });
    return { dialog: dialog!, onLogin };
  }

  async function submitCode(dialog: HTMLElement, code: string) {
    await type(dialog.querySelector<HTMLInputElement>("#two-factor-login-code")!, code);
    await act(async () => {
      dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  }

  it("DCC-006: 验证码通过后把令牌与签发它的服务器一起落盘，刷新后直接进入账号而不是回到登录页", async () => {
    respondAsServer();
    const { dialog } = await signInUntilChallenge();
    // 第一步只发了挑战票据：此时还没有正式登录态。
    expect(localStorage.getItem("nowen-token")).toBeNull();

    await submitCode(dialog, "099689");
    await waitFor(() => expect(mocks.reload).toHaveBeenCalledTimes(1));

    expect(network).toHaveBeenCalledWith(`${SERVER}/api/auth/2fa/verify`, expect.objectContaining({ method: "POST" }));
    expect(localStorage.getItem("nowen-token")).toBe("token-2fa");
    // 刷新后 AuthGate 依据这三项决定是否进入账号：服务器地址必须是签发令牌的那台。
    expect(getServerUrl()).toBe(SERVER);
    expect(isMobileAccountLoginRequested()).toBe(false);
    expect(isMobileLocalMode()).toBe(false);
  });

  it("两步验证请求第一次没有拿到响应时自动补发一次，不让用户以为验证码错了", async () => {
    respondAsServer({ dropFirstVerify: true });
    const { dialog } = await signInUntilChallenge();

    await submitCode(dialog, "099689");
    await waitFor(() => expect(mocks.reload).toHaveBeenCalledTimes(1));

    expect(verifyAttempts).toBe(2);
    expect(localStorage.getItem("nowen-token")).toBe("token-2fa");
    expect(getServerUrl()).toBe(SERVER);
  });
});
