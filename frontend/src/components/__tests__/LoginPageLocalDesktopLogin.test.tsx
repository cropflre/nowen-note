import React, { act } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { consumePendingAccountReauth } from "@/lib/accountLoginHistory";
import { discoverNowenApiPath, getServerUrl, resolveWebSocketPathAfterLogin, setServerUrl } from "@/lib/api";
import { loadRememberedCredentials } from "@/lib/rememberLogin";
import LoginPage from "../LoginPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { localHint, completeLocalLoginHint } = vi.hoisted(() => ({
  localHint: {
    serverUrl: "http://127.0.0.1:43127",
    username: "desktop",
    password: "local-secret-password",
    role: "admin" as const,
  },
  completeLocalLoginHint: vi.fn(async () => ({ ok: true })),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => options
    ? `${key} ${options.target || ""} ${options.reason || ""} ${options.date || ""}`
    : key }),
}));

vi.mock("@/hooks/useSiteSettings", () => ({
  useSiteSettings: () => ({
    siteConfig: { title: "nowen-note", favicon: "", icpBeian: "", editorFontFamily: "" },
  }),
}));

vi.mock("@/hooks/useCapacitor", () => ({ useKeyboardLayout: () => {} }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ height: 0 }) }));
vi.mock("@/components/AccountLoginHistory", () => ({ AccountLoginHistoryList: () => <div data-recent-accounts /> }));
vi.mock("@/lib/accountLoginHistory", () => ({ consumePendingAccountReauth: vi.fn(() => null) }));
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
  getDesktopLocalLoginHint: vi.fn(async () => localHint),
  completeDesktopLocalLoginHint: completeLocalLoginHint,
}));
vi.mock("@/lib/api", () => ({
  clearServerUrl: vi.fn(),
  fetchRegisterConfig: vi.fn(async () => ({ allowRegistration: true, hasUsers: true })),
  getServerUrl: vi.fn(() => ""),
  registerAccount: vi.fn(),
  setServerUrl: vi.fn(),
  discoverNowenApiPath: vi.fn(async () => null),
  resolveWebSocketPathAfterLogin: vi.fn(async () => true),
}));

async function waitFor(assertion: () => void) {
  const startedAt = Date.now();
  let lastError: unknown;
  while (Date.now() - startedAt < 1000) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

describe("桌面端本地登录信息提示", () => {
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
    completeLocalLoginHint.mockClear();
    vi.mocked(discoverNowenApiPath).mockReset().mockResolvedValue(null);
    vi.mocked(resolveWebSocketPathAfterLogin).mockReset().mockResolvedValue(true);
    vi.mocked(setServerUrl).mockClear();
    Object.assign(window, { nowenDesktop: { isDesktop: true } });
    // 登录页滚动的是自己的容器；jsdom 没有实现元素滚动，定时器触发时会抛错。
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      token: "token-local",
      refreshToken: "refresh-local",
      user: { id: "user-local", username: "desktop" },
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    Reflect.deleteProperty(window, "nowenDesktop");
    vi.unstubAllGlobals();
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("退出后仅在用户点击本地模式时恢复 desktop 会话，不提交密码或清空队列", async () => {
    localStorage.setItem("nowen-prefer-cloud", "1");
    localStorage.setItem("nowen-offline-queue", "pending");
    const resumeLocalAuth = vi.fn().mockResolvedValueOnce({ ok: false, error: "BACKEND_UNAVAILABLE" }).mockResolvedValueOnce({
      serverUrl: localHint.serverUrl, token: "fresh", user: { username: "desktop", id: "local" },
    });
    Object.assign(window, { nowenDesktop: { isDesktop: true, resumeLocalAuth,
      getAppInfo: async () => ({ runtime: "local", localServerUrl: localHint.serverUrl }) } });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const onAccountLogin = vi.fn();
    await act(async () => root?.render(<LoginPage isClientMode onLogin={vi.fn()} onAccountLogin={onAccountLogin} />));
    const button = () => host.querySelector<HTMLButtonElement>("[data-local-desktop-entry] button");
    await waitFor(() => expect(button()).not.toBeNull());
    expect(resumeLocalAuth).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain(localHint.password);
    await act(async () => button()!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("auth.localEntry.unavailable");
    expect(localStorage.getItem("nowen-prefer-cloud")).toBe("1");
    expect(onAccountLogin).not.toHaveBeenCalled();
    await act(async () => button()!.click());
    expect(onAccountLogin).toHaveBeenCalledWith("fresh", expect.objectContaining({ username: "desktop" }));
    expect(setServerUrl).toHaveBeenCalledWith(localHint.serverUrl);
    expect(localStorage.getItem("nowen-prefer-cloud")).toBeNull();
    expect(localStorage.getItem("nowen-offline-queue")).toBe("pending");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("展示地址账号密码，一键填入并在登录成功后隐藏", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const onLogin = vi.fn();

    await act(async () => {
      root?.render(<LoginPage isClientMode onLogin={onLogin} />);
    });

    await waitFor(() => {
      expect(host.textContent).toContain(localHint.serverUrl);
      expect(host.textContent).toContain(localHint.username);
      expect(host.textContent).toContain(localHint.password);
    });

    const fillButton = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "auth.localDesktopLogin.fillButton");
    await act(async () => fillButton?.click());

    expect(host.querySelector<HTMLInputElement>('input[autocomplete="username"]')?.value).toBe(localHint.username);
    expect(host.querySelector<HTMLInputElement>('input[autocomplete="current-password"]')?.value).toBe(localHint.password);

    await act(async () => {
      host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    await waitFor(() => {
      expect(completeLocalLoginHint).toHaveBeenCalledWith(localHint.serverUrl, localHint.username);
      expect(onLogin).toHaveBeenCalledWith("token-local", expect.objectContaining({ username: "desktop" }));
      expect(host.querySelector("[data-desktop-local-login-hint]")).toBeNull();
    });
  });

  async function renderWithLocalHint(onLogin = vi.fn()) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<LoginPage isClientMode onLogin={onLogin} />));
    await waitFor(() => expect(host.textContent).toContain(localHint.serverUrl));
    await act(async () => Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "auth.localDesktopLogin.fillButton")?.click());
    return host;
  }

  async function submit(host: HTMLElement) {
    await act(async () => host.querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  }

  it("登录前不做 /health 或 WebSocket 探测，登录接口正常即进入工作台", async () => {
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    await submit(host);
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith("token-local", expect.objectContaining({ username: "desktop" })));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(`${localHint.serverUrl}/api/auth/login`, expect.objectContaining({ method: "POST", redirect: "manual" }));
    expect(discoverNowenApiPath).not.toHaveBeenCalled();
    // WebSocket 在登录后后台确认，不阻塞进入工作台。
    expect(resolveWebSocketPathAfterLogin).toHaveBeenCalledWith(localHint.serverUrl);
    expect(setServerUrl).toHaveBeenCalledWith(localHint.serverUrl);
  });

  it("WebSocket 后台确认失败时仍进入工作台", async () => {
    vi.mocked(resolveWebSocketPathAfterLogin).mockResolvedValue(false);
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    await submit(host);
    await waitFor(() => expect(onLogin).toHaveBeenCalledTimes(1));
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("区分连续无 HTTP 响应与 Nowen 返回的密码错误", async () => {
    const host = await renderWithLocalHint();
    vi.mocked(setServerUrl).mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await submit(host);
      await waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("auth.serverUnreachable"));
      // 只自动补发一次，补发仍无响应才提示；不显示地址、状态码等技术细节。
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(host.querySelector('[role="alert"]')?.textContent).not.toContain(localHint.serverUrl);
      expect(Array.from(host.querySelectorAll('[role="alert"] button')).map((button) => button.textContent)).toEqual(["auth.retryConnection"]);

      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "用户名或密码错误" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })));
      await submit(host);
      await waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("auth.invalidCredentials"));
      // 服务端已给出 Nowen 响应时不重发、不探测其他路径。
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(discoverNowenApiPath).not.toHaveBeenCalled();
      expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(host.querySelector('[role="alert"] button')).toBeNull();
    } finally {
      warnLog.mockRestore();
    }
  });

  it("登录请求第一次没有 HTTP 响应时自动补发一次，用户不必再点", async () => {
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    vi.stubGlobal("fetch", vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        token: "token-after-retry",
        user: { id: "user-local", username: "desktop" },
      }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await submit(host);
      await waitFor(() => expect(onLogin).toHaveBeenCalledWith("token-after-retry", expect.objectContaining({ username: "desktop" })));
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(host.querySelector('[role="alert"]')).toBeNull();
    } finally {
      warnLog.mockRestore();
    }
  });

  it("重试按钮重新提交同一账号", async () => {
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } })));
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await submit(host);
      await waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("auth.serverUnreachable"));
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
        token: "token-retry", user: { id: "user-local", username: "desktop" },
      }), { status: 200, headers: { "Content-Type": "application/json" } })));
      await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
      await waitFor(() => expect(onLogin).toHaveBeenCalledWith("token-retry", expect.any(Object)));
    } finally {
      warnLog.mockRestore();
    }
  });

  it("代理返回 200 HTML 时不判为成功，确认同一入口下的兼容路径后再提交", async () => {
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    vi.mocked(discoverNowenApiPath).mockResolvedValueOnce({
      mode: "public-prefix",
      serverBaseUrl: localHint.serverUrl,
      apiBaseUrl: `${localHint.serverUrl}/public/api`,
      apiPath: "/public/api",
      websocketUrl: "ws://127.0.0.1:43127/public/ws",
      websocketPath: "/public/ws",
    });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("<!doctype html><title>Lucky</title>", { status: 200, headers: { "Content-Type": "text/html" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        token: "token-lucky", user: { id: "user-local", username: "desktop" },
      }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await submit(host);
      await waitFor(() => expect(onLogin).toHaveBeenCalledWith("token-lucky", expect.any(Object)));
      expect(discoverNowenApiPath).toHaveBeenCalledWith(localHint.serverUrl, `${localHint.serverUrl}/api`);
      expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
        `${localHint.serverUrl}/api/auth/login`,
        `${localHint.serverUrl}/public/api/auth/login`,
      ]);
    } finally {
      warnLog.mockRestore();
    }
  });

  it("代理返回 200 HTML 且找不到 Nowen 路径时提示连接失败，不进入工作台", async () => {
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html><body>home</body></html>", { status: 200, headers: { "Content-Type": "text/html" } })));
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await submit(host);
      await waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("auth.serverUnreachable"));
      expect(onLogin).not.toHaveBeenCalled();
      expect(localStorage.getItem("nowen-token")).toBeNull();
      expect(setServerUrl).not.toHaveBeenCalled();
    } finally {
      warnLog.mockRestore();
    }
  });

  it.each([
    ["跳转", () => new Response(null, { status: 302, headers: { Location: "https://auth.example.com/login" } })],
    ["代理登录页", () => new Response('<form><input type="password" name="pwd"></form>', { status: 200, headers: { "Content-Type": "text/html" } })],
    ["Basic 认证", () => new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Basic realm=gw" } })],
  ])("代理网关%s要求交互验证时提供打开原地址的入口", async (_label, response) => {
    const host = await renderWithLocalHint();
    vi.mocked(setServerUrl).mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await submit(host);
      await waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("auth.gatewayVerificationRequired"));
      expect(fetch).toHaveBeenCalledTimes(1);
      const button = host.querySelector<HTMLButtonElement>('[role="alert"] button')!;
      expect(button.textContent).toBe("auth.openInBrowser");
      await act(async () => button.click());
      expect(open).toHaveBeenCalledWith(localHint.serverUrl, "_blank", "noopener,noreferrer");
    } finally {
      open.mockRestore();
      warnLog.mockRestore();
    }
  });

  it("真实两步验证挑战进入验证码步骤，不先保存服务器或令牌", async () => {
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ requires2FA: true, ticket: "ticket-1", username: "desktop" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "token-2fa", user: { id: "user-local", username: "desktop" } }), { status: 200 })));
    await submit(host);
    await waitFor(() => expect(host.querySelector('input[autocomplete="one-time-code"]')).not.toBeNull());
    expect(setServerUrl).not.toHaveBeenCalled();
    expect(localStorage.getItem("nowen-token")).toBeNull();
    const code = host.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(code, "123456");
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit(host);
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith("token-2fa", expect.any(Object)));
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe(`${localHint.serverUrl}/api/auth/2fa/verify`);
    expect(setServerUrl).toHaveBeenCalledWith(localHint.serverUrl);
  });

  it("连续提交只发出一个登录请求", async () => {
    const host = await renderWithLocalHint();
    vi.mocked(setServerUrl).mockClear();
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
    await submit(host);
    await submit(host);
    await submit(host);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(host.querySelector('button[type="submit"]')?.textContent).toContain("auth.signingIn");
    await act(async () => finish(new Response(JSON.stringify({ error: "用户名或密码错误" }), { status: 401 })));
    await waitFor(() => expect(host.textContent).toContain("auth.invalidCredentials"));
  });

  it("主表单不再显示探测结果、重新检测入口或明文提示", async () => {
    const host = await renderWithLocalHint();
    vi.mocked(setServerUrl).mockClear();
    expect(host.textContent).not.toContain("auth.recheckConnection");
    expect(host.textContent).not.toContain("server.connectionDiagnostics");
    expect(host.querySelector("[data-insecure-connection-notice]")).toBeNull();
    expect(host.querySelector('[aria-haspopup="listbox"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[aria-label="server.addressLabel"]')?.value).toBe(localHint.serverUrl);
  });

  it("登录页高度用类声明，旧 WebView 不支持 dvh 时由 index.css 回退到 vh，页面仍可滚动", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<LoginPage isClientMode onLogin={vi.fn()} />));
    const container = host.firstElementChild as HTMLElement;
    expect(container.className).toContain("overflow-y-auto");
    expect(container.className).toContain("min-h-[100dvh]");
    expect(container.className).toContain("max-h-[100dvh]");
    // 内联 dvh 在旧 WebView 中会被整条丢弃，回退规则也匹配不到。
    expect(container.getAttribute("style") || "").not.toContain("dvh");

    const css = readFileSync(path.join(process.cwd(), "src/index.css"), "utf8");
    const start = css.indexOf("@supports not (height: 100dvh)");
    const fallback = css.slice(start, css.indexOf("@supports", start + 1));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(fallback).toContain(".min-h-\\[100dvh\\] { min-height: 100vh !important; }");
    expect(fallback).toContain(".max-h-\\[100dvh\\] { max-height: 100vh !important; }");
  });

  it("保留设备本地入口", async () => {
    const onContinueLocal = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<LoginPage isClientMode onLogin={vi.fn()} onContinueLocal={onContinueLocal} />));
    await act(async () => Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "auth.continueLocal")?.click());
    expect(onContinueLocal).toHaveBeenCalledTimes(1);
  });
  it("DCC-006: failed login to another server keeps the current server and session", async () => {
    localStorage.setItem("nowen-token", "previous-access-token");
    localStorage.setItem("nowen-refresh-token", "previous-refresh-token");
    const onLogin = vi.fn();
    const host = await renderWithLocalHint(onLogin);
    vi.mocked(setServerUrl).mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "用户名或密码错误" }), { status: 401 })));
    await submit(host);
    await waitFor(() => expect(host.textContent).toContain("auth.invalidCredentials"));
    expect(onLogin).not.toHaveBeenCalled();
    expect(setServerUrl).not.toHaveBeenCalled();
    expect(localStorage.getItem("nowen-token")).toBe("previous-access-token");
    expect(localStorage.getItem("nowen-refresh-token")).toBe("previous-refresh-token");
  });
});

describe("桌面完整版登录页：本机入口优先", () => {
  const address = localHint.serverUrl;
  const localSession = { serverUrl: address, token: "fresh", refreshToken: "fresh-refresh", user: { username: "desktop", id: "local" } };
  let root: Root | null = null;
  let host: HTMLElement;
  let resumeLocalAuth: Mock;
  let resetLocalAuth: Mock;
  let onAccountLogin: Mock;
  let onLogin: Mock;

  const byText = (text: string) => Array.from(host.querySelectorAll("button")).find((el) => el.textContent?.includes(text));
  const card = () => host.querySelector<HTMLButtonElement>("[data-local-desktop-entry] button");
  const serverInput = () => host.querySelector<HTMLInputElement>('input[aria-label="server.addressLabel"]');
  const field = (name: string) => host.querySelector<HTMLInputElement>(`input[autocomplete="${name}"]`);
  const alertText = () => host.querySelector('[role="alert"]')?.textContent || "";
  const click = (element: HTMLElement | null | undefined) => act(async () => element!.click());

  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function renderPage(info: Record<string, unknown> = {}) {
    Object.assign(window, { nowenDesktop: { isDesktop: true, resumeLocalAuth, resetLocalAuth,
      getAppInfo: async () => ({ runtime: "local", localRuntimeAvailable: true, localServerUrl: address, ...info }) } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<LoginPage isClientMode onLogin={onLogin} onAccountLogin={onAccountLogin} />));
  }

  beforeEach(() => {
    localStorage.clear();
    // 退出本机账号后就是这个状态：当前服务器仍是本机地址，并且不再自动登录
    localStorage.setItem("nowen-prefer-cloud", "1");
    localStorage.setItem("nowen-offline-queue", "pending");
    vi.mocked(getServerUrl).mockReturnValue(address);
    vi.mocked(setServerUrl).mockClear();
    vi.mocked(consumePendingAccountReauth).mockReset().mockReturnValue(null);
    vi.mocked(loadRememberedCredentials).mockReset().mockResolvedValue(null);
    resumeLocalAuth = vi.fn(async () => localSession);
    resetLocalAuth = vi.fn(async () => ({ ok: true, token: "recovered", refreshToken: "recovered-refresh", user: localSession.user }));
    onAccountLogin = vi.fn();
    onLogin = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      token: "token-password", user: { id: "local", username: "desktop" },
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    vi.mocked(getServerUrl).mockReturnValue("");
    Reflect.deleteProperty(window, "nowenDesktop");
    vi.unstubAllGlobals();
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("首屏只突出本机入口，不显示本机地址，也不要求填写登录表单", async () => {
    await renderPage();
    expect(card()?.textContent).toContain("auth.localEntry.title");
    expect(card()?.textContent).toContain("auth.localEntry.description");
    expect(host.querySelector("form")).toBeNull();
    expect(host.innerHTML).not.toContain("127.0.0.1");
    // 只和远程服务器有关的提示不出现在首屏
    for (const key of ["auth.clientNote", "auth.resetServer", "auth.defaultCredentials", "auth.registerTab"]) {
      expect(host.textContent).not.toContain(key);
    }
    expect(byText("auth.localEntry.remoteTitle")?.getAttribute("aria-expanded")).toBe("false");
    await click(card());
    expect(onAccountLogin).toHaveBeenCalledWith("fresh", expect.objectContaining({ username: "desktop" }));
    expect(localStorage.getItem("nowen-refresh-token")).toBe("fresh-refresh");
  });

  it("展开远程登录时不带入本机地址和本机账号密码", async () => {
    vi.mocked(loadRememberedCredentials).mockResolvedValue({
      serverUrl: address, username: "desktop", password: "local-only-password", hasPassword: true, autoLogin: false,
    });
    const { canPersistPassword } = await import("@/lib/rememberLogin");
    vi.mocked(canPersistPassword).mockResolvedValueOnce(true);
    await renderPage();
    await click(byText("auth.localEntry.remoteTitle"));
    expect(byText("auth.localEntry.remoteTitle")?.getAttribute("aria-expanded")).toBe("true");
    expect(serverInput()?.value).toBe("");
    expect(field("username")?.value).toBe("");
    expect(field("current-password")?.value).toBe("");
    // 远程登录仍走原来的提交流程
    await type(serverInput()!, "https://nas.example.com");
    await type(field("username")!, "alice");
    await type(field("current-password")!, "remote-password");
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await waitFor(() => expect(onLogin).toHaveBeenCalled());
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("https://nas.example.com/api/auth/login");
    // 可以再收起，回到只有本机入口的状态
    await click(byText("auth.localEntry.remoteTitle"));
    expect(host.querySelector("form")).toBeNull();
  });

  it("输入框获得焦点后滚动到登录页的可见区域", async () => {
    await renderPage();
    await click(byText("auth.localEntry.remoteTitle"));
    await act(async () => serverInput()!.focus());
    await waitFor(() => expect(HTMLElement.prototype.scrollTo).toHaveBeenCalled());
  });

  it("记住的是远程服务器时，展开后保留它的地址和账号", async () => {
    const { canPersistPassword } = await import("@/lib/rememberLogin");
    vi.mocked(canPersistPassword).mockResolvedValueOnce(true);
    vi.mocked(loadRememberedCredentials).mockResolvedValue({
      serverUrl: "https://nas.example.com", username: "alice", password: "remote-password", hasPassword: true, autoLogin: false,
    });
    await renderPage();
    expect(host.querySelector("form")).toBeNull();
    await click(byText("auth.localEntry.remoteTitle"));
    expect(serverInput()?.value).toBe("https://nas.example.com");
    expect(field("username")?.value).toBe("alice");
    expect(field("current-password")?.value).toBe("remote-password");
  });

  it.each([
    ["LOCAL_ACCOUNT_REQUIRES_MANUAL_LOGIN", "auth.localEntry.requiresManualLogin"],
    ["LOCAL_ACCOUNT_DISABLED", "auth.localEntry.disabled"],
    ["ACCOUNT_LOCKED", "auth.localEntry.locked"],
  ])("%s 说明原因并可原地恢复，恢复成功后直接进入工作台", async (error, message) => {
    resumeLocalAuth.mockResolvedValue({ ok: false, error });
    await renderPage();
    expect(byText("auth.localEntry.recover")).toBeUndefined();
    await click(card());
    expect(alertText()).toContain(message);
    expect(resetLocalAuth).not.toHaveBeenCalled();
    expect(onAccountLogin).not.toHaveBeenCalled();

    // 主进程弹窗里选了取消：什么都不改，仍可再次恢复
    resetLocalAuth.mockResolvedValueOnce({ ok: false, cancelled: true });
    await click(byText("auth.localEntry.recover"));
    expect(onAccountLogin).not.toHaveBeenCalled();
    expect(alertText()).toContain(message);
    expect(localStorage.getItem("nowen-prefer-cloud")).toBe("1");

    await click(byText("auth.localEntry.recover"));
    expect(resetLocalAuth).toHaveBeenCalledTimes(2);
    expect(onAccountLogin).toHaveBeenCalledWith("recovered", expect.objectContaining({ username: "desktop" }));
    expect(setServerUrl).toHaveBeenLastCalledWith(address);
    expect(localStorage.getItem("nowen-token")).toBe("recovered");
    expect(localStorage.getItem("nowen-prefer-cloud")).toBeNull();
    expect(localStorage.getItem("nowen-offline-queue")).toBe("pending");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("恢复失败时说明结果并保留重试入口和待处理写入，不显示内部错误或地址", async () => {
    resumeLocalAuth.mockResolvedValue({ ok: false, error: "LOCAL_ACCOUNT_DISABLED" });
    resetLocalAuth.mockResolvedValue({ ok: false, error: "connect ECONNREFUSED 127.0.0.1:43127" });
    await renderPage();
    await click(card());
    await click(byText("auth.localEntry.recover"));
    expect(alertText()).toContain("auth.localEntry.recoverFailed");
    expect(host.innerHTML).not.toContain("127.0.0.1");
    expect(byText("auth.localEntry.recover")).toBeDefined();
    expect(onAccountLogin).not.toHaveBeenCalled();
    expect(localStorage.getItem("nowen-offline-queue")).toBe("pending");
  });

  it.each(["BACKEND_UNAVAILABLE", "HTTP_403", "LOCAL_RUNTIME_UNAVAILABLE"])(
    "%s 不是账号问题，不提供恢复按钮", async (error) => {
      resumeLocalAuth.mockResolvedValue({ ok: false, error });
      await renderPage();
      await click(card());
      expect(alertText()).toContain("auth.localEntry.unavailable");
      expect(byText("auth.localEntry.recover")).toBeUndefined();
      expect(card()?.disabled).toBe(false);
    },
  );

  it("取消进入本地空间时不提示错误", async () => {
    resumeLocalAuth.mockResolvedValue({ cancelled: true });
    await renderPage();
    await click(card());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(onAccountLogin).not.toHaveBeenCalled();
  });

  it("返回的不是当前本机服务的 desktop 会话时拒绝进入", async () => {
    for (const session of [{ ...localSession, serverUrl: "http://127.0.0.1:9" }, { ...localSession, user: { id: "x", username: "someone" } }]) {
      resumeLocalAuth.mockResolvedValueOnce(session);
      await renderPage();
      await click(card());
      expect(alertText()).toContain("clipper.resumeError");
      expect(onAccountLogin).not.toHaveBeenCalled();
      expect(localStorage.getItem("nowen-token")).toBeNull();
      act(() => root?.unmount());
      root = null;
      host.remove();
    }
  });

  it("改过密码或开启两步验证的本机账号仍可用密码登录，不必恢复，也不用填地址", async () => {
    resumeLocalAuth.mockResolvedValue({ ok: false, error: "LOCAL_ACCOUNT_REQUIRES_MANUAL_LOGIN" });
    await renderPage();
    await click(card());
    await click(byText("auth.localEntry.passwordLogin"));
    expect(card()).toBeNull();
    expect(serverInput()).toBeNull();
    expect(host.innerHTML).not.toContain("127.0.0.1");
    expect(field("username")?.value).toBe("desktop");
    await type(field("current-password")!, "my-own-password");
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith("token-password", expect.any(Object)));
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(`${address}/api/auth/login`);
    expect(resetLocalAuth).not.toHaveBeenCalled();
  });

  it("本机密码不会带进远程登录，返回后远程表单保持原样", async () => {
    const { canPersistPassword } = await import("@/lib/rememberLogin");
    vi.mocked(canPersistPassword).mockResolvedValueOnce(true);
    vi.mocked(loadRememberedCredentials).mockResolvedValue({
      serverUrl: "https://nas.example.com", username: "alice", password: "remote-password", hasPassword: true, autoLogin: false,
    });
    await renderPage();
    await click(byText("auth.localEntry.passwordLogin"));
    expect(field("username")?.value).toBe("desktop");
    expect(field("current-password")?.value).toBe("");
    await type(field("current-password")!, "local-only-password");
    await click(byText("common.back"));
    expect(card()).not.toBeNull();
    expect(host.querySelector("form")).toBeNull();
    await click(byText("auth.localEntry.remoteTitle"));
    expect(serverInput()?.value).toBe("https://nas.example.com");
    expect(field("username")?.value).toBe("alice");
    expect(field("current-password")?.value).toBe("remote-password");
  });

  it("用密码登录本机账号时，只回填这台电脑上记住的账号", async () => {
    vi.mocked(loadRememberedCredentials).mockResolvedValue({
      serverUrl: address, username: "alice", password: "alice-local", hasPassword: true, autoLogin: false,
    });
    await renderPage();
    await click(byText("auth.localEntry.passwordLogin"));
    expect(field("username")?.value).toBe("alice");
    expect(field("current-password")?.value).toBe("alice-local");
  });

  it("DCC-006: 旧账号可从登录首页进入，缺少托管账号时不提供空账号重置", async () => {
    resumeLocalAuth.mockResolvedValueOnce({ ok: false, error: "LOCAL_ACCOUNT_NOT_FOUND" })
      .mockResolvedValueOnce({ ...localSession, user: { id: "old", username: "alice" }, renamed: true });
    await renderPage({ hasRenamedAccount: true });
    expect(host.querySelector("[data-recent-accounts]")).not.toBeNull();
    await click(card());
    expect(alertText()).toContain("auth.localEntry.notFound");
    expect(byText("auth.localEntry.recover")).toBeUndefined();
    await click(byText("auth.localEntry.resumeRenamed"));
    expect(resumeLocalAuth).toHaveBeenLastCalledWith("renamed");
    expect(onAccountLogin).toHaveBeenCalledWith("fresh", expect.objectContaining({ id: "old" }));
    expect(resetLocalAuth).not.toHaveBeenCalled();
    expect(localStorage.getItem("nowen-offline-queue")).toBe("pending");
  });

  it("本机数据里没有 desktop 账号时，不预填不存在的用户名", async () => {
    resumeLocalAuth.mockResolvedValue({ ok: false, error: "LOCAL_ACCOUNT_NOT_FOUND" });
    await renderPage();
    await click(card());
    await click(byText("auth.localEntry.passwordLogin"));
    expect(field("username")?.value).toBe("");
  });

  it("端口变化后，旧端口上记住的 desktop 密码也不会填进远程表单", async () => {
    const { canPersistPassword } = await import("@/lib/rememberLogin");
    vi.mocked(canPersistPassword).mockResolvedValueOnce(true);
    vi.mocked(loadRememberedCredentials).mockResolvedValue({
      serverUrl: "http://127.0.0.1:57893", username: "desktop", password: "local-only-password", hasPassword: true, autoLogin: false,
    });
    await renderPage();
    await click(byText("auth.localEntry.remoteTitle"));
    expect(serverInput()?.value).toBe("");
    expect(field("current-password")?.value).toBe("");
  });

  it("页面存储不随端口变化，上次的本机端口不会预填进远程表单", async () => {
    localStorage.setItem("nowen-server-url-last", "http://127.0.0.1:57892");
    await renderPage();
    await click(byText("auth.localEntry.remoteTitle"));
    expect(serverInput()?.value).toBe("");
    expect(host.innerHTML).not.toContain("57892");
  });

  it("这台电脑上自己部署的服务不是内置服务，仍按远程服务器预填", async () => {
    localStorage.setItem("nowen-server-url-last", "http://127.0.0.1:3001");
    await renderPage();
    await click(byText("auth.localEntry.remoteTitle"));
    expect(serverInput()?.value).toBe("http://127.0.0.1:3001");
  });

  it("端口变化后，本机其他账号重新登录时用当前的本机地址", async () => {
    vi.mocked(consumePendingAccountReauth).mockReturnValueOnce({ id: "a", serverUrl: "http://127.0.0.1:57892", username: "alice" });
    await renderPage();
    expect(serverInput()).toBeNull();
    expect(field("username")?.value).toBe("alice");
    await type(field("current-password")!, "alice-local");
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await waitFor(() => expect(onLogin).toHaveBeenCalled());
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(`${address}/api/auth/login`);
  });

  it("需要重新登录远程账号时直接展开远程表单", async () => {
    vi.mocked(consumePendingAccountReauth).mockReturnValueOnce({ id: "a", serverUrl: "https://nas.example.com", username: "alice" });
    await renderPage();
    expect(card()).not.toBeNull();
    expect(serverInput()?.value).toBe("https://nas.example.com");
    expect(field("username")?.value).toBe("alice");
    expect(alertText()).toContain("auth.loginHistory.sessionExpired");
  });

  it("需要重新登录的是本机 desktop 账号时，只提示从本机入口重新进入", async () => {
    vi.mocked(consumePendingAccountReauth).mockReturnValueOnce({ id: "a", serverUrl: address, username: "desktop" });
    await renderPage();
    expect(host.querySelector("form")).toBeNull();
    expect(alertText()).toContain("auth.localEntry.sessionExpired");
    expect(byText("auth.localEntry.recover")).toBeUndefined();
    expect(host.innerHTML).not.toContain("127.0.0.1");
  });

  it("需要重新登录的是本机其他账号时，直接进入本机密码登录且不显示地址", async () => {
    vi.mocked(consumePendingAccountReauth).mockReturnValueOnce({ id: "a", serverUrl: address, username: "alice" });
    await renderPage();
    expect(serverInput()).toBeNull();
    expect(field("username")?.value).toBe("alice");
    expect(alertText()).toContain("auth.loginHistory.sessionExpired");
    expect(host.innerHTML).not.toContain("127.0.0.1");
  });

  it.each([
    ["外置开发后端没有托管账号", { localRuntimeAvailable: false }],
    ["当前直接连接远程服务器", { runtime: "remote", localServerUrl: null }],
  ])("%s 时不显示本机入口，保留原来的登录表单", async (_label, info) => {
    await renderPage(info);
    expect(card()).toBeNull();
    expect(host.querySelector("form")).not.toBeNull();
    expect(byText("auth.localEntry.remoteTitle")).toBeUndefined();
  });

  it("确认本机服务是否可用之前不闪现远程表单", async () => {
    let resolve!: (info: unknown) => void;
    Object.assign(window, { nowenDesktop: { isDesktop: true, resumeLocalAuth, resetLocalAuth,
      getAppInfo: () => new Promise((done) => { resolve = done; }) } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<LoginPage isClientMode onLogin={onLogin} />));
    expect(host.querySelector("form")).toBeNull();
    expect(card()).toBeNull();
    await act(async () => resolve({ runtime: "remote", localRuntimeAvailable: true, localServerUrl: null }));
    expect(host.querySelector("form")).not.toBeNull();
  });
});
