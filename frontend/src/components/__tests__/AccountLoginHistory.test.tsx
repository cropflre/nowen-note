import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountLoginHistoryList } from "@/components/AccountLoginHistory";
import type { DesktopAccountHistoryAPI } from "@/lib/desktopBridge";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const switchHarness = vi.hoisted(() => ({
  switchAccountLogin: vi.fn(),
  fetchSyncSettings: vi.fn(),
}));

vi.mock("@/lib/accountLoginSwitch", () => ({
  switchAccountLogin: switchHarness.switchAccountLogin,
}));

vi.mock("@/lib/syncLocalApi", () => ({
  fetchSyncSettings: switchHarness.fetchSyncSettings,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("账号登录历史列表", () => {
  let root: Root | null = null;
  const remove = vi.fn(async () => ({ ok: true }));

  beforeEach(() => {
    localStorage.clear();
    switchHarness.switchAccountLogin.mockReset();
    switchHarness.fetchSyncSettings.mockReset();
    switchHarness.fetchSyncSettings.mockResolvedValue({
      mode: "device-only",
      activeProfile: null,
      profiles: [],
      authorized: false,
      authorizationState: "missing",
      engineRunning: false,
    });
    (window as any).nowenDesktop = {
      isDesktop: true,
      accountHistory: {
        list: vi.fn(async () => [
          {
            id: "history-2",
            serverUrl: "https://other.example.com",
            userId: "user-2",
            username: "bob",
            displayName: "Bob",
            avatarUrl: "",
            lastUsedAt: 200,
            requiresReauth: true,
          },
          {
            id: "history-1",
            serverUrl: "https://notes.example.com",
            userId: "user-1",
            username: "alice",
            displayName: "Alice",
            avatarUrl: "",
            lastUsedAt: 100,
            requiresReauth: false,
          },
        ]),
        save: vi.fn(async () => ({ ok: true })),
        loadToken: vi.fn(async () => ({ ok: false, error: "TOKEN_UNAVAILABLE" })),
        markRequiresReauth: vi.fn(async () => ({ ok: true })),
        remove,
      },
    };
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    delete (window as any).nowenDesktop;
    vi.restoreAllMocks();
  });

  it("展示不同服务器上的全部账号及重登状态", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<AccountLoginHistoryList title="最近登录" />);
      await Promise.resolve();
    });

    expect(host.textContent).toContain("最近登录");
    expect(host.textContent).toContain("Bob");
    expect(host.textContent).toContain("other.example.com");
    expect(host.textContent).toContain("Alice");
    expect(host.textContent).toContain("notes.example.com");
    expect(host.textContent).toContain("auth.loginHistory.reauth");
  });

  it("登录页已有本机入口时，不再列出内置 desktop 账号和它的回环地址", async () => {
    const account = { userId: "u", displayName: "", avatarUrl: "", lastUsedAt: 1, requiresReauth: false };
    const bridge = (window as unknown as { nowenDesktop: { accountHistory: DesktopAccountHistoryAPI } }).nowenDesktop;
    bridge.accountHistory.list = vi.fn(async () => [
      { ...account, id: "built-in", serverUrl: "http://127.0.0.1:57892", username: "desktop" },
      { ...account, id: "old-port", serverUrl: "http://127.0.0.1:57893", username: "desktop" },
      { ...account, id: "local-other", serverUrl: "http://127.0.0.1:57892", username: "alice" },
      { ...account, id: "remote", serverUrl: "https://nas.example.com", username: "desktop" },
    ]);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const names = () => Array.from(host.querySelectorAll("[data-account-login-history] .text-xs.text-tx-tertiary")).map((el) => el.textContent);

    await act(async () => root?.render(<AccountLoginHistoryList hideLocalDesktopAccount />));
    expect(names()).toEqual(["@alice · 127.0.0.1:57892", "@desktop · nas.example.com"]);

    await act(async () => root?.render(<AccountLoginHistoryList />));
    expect(names()).toHaveLength(4);
  });

  it("可单独删除一条历史记录", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<AccountLoginHistoryList />);
      await Promise.resolve();
    });

    const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="auth.loginHistory.remove"]');
    await act(async () => {
      buttons[0].click();
      await Promise.resolve();
    });

    expect(remove).toHaveBeenCalledWith("history-2");
  });

  it("登录页点击最近账号后直接建立登录态，不触发整页刷新", async () => {
    const switchedUser = {
      id: "user-2",
      username: "bob",
      email: null,
      avatarUrl: null,
      displayName: "Bob",
      createdAt: "2026-07-28T00:00:00.000Z",
    };
    switchHarness.switchAccountLogin.mockResolvedValue({
      status: "switched",
      token: "target-token",
      user: switchedUser,
    });
    const onSwitched = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<AccountLoginHistoryList onSwitched={onSwitched} />);
      await Promise.resolve();
    });
    const accountButton = host.querySelector<HTMLButtonElement>("[data-account-login-history] div button");
    await act(async () => {
      accountButton?.click();
      await Promise.resolve();
    });

    expect(onSwitched).toHaveBeenCalledWith("target-token", switchedUser);
  });

  it("历史会话失效时在登录页原地预填重登，不触发整页刷新", async () => {
    switchHarness.switchAccountLogin.mockResolvedValue({
      status: "requires_reauth",
      message: "该会话已被下线",
    });
    const onRequiresReauth = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<AccountLoginHistoryList onRequiresReauth={onRequiresReauth} />);
      await Promise.resolve();
    });
    const accountButton = host.querySelector<HTMLButtonElement>("[data-account-login-history] div button");
    await act(async () => {
      accountButton?.click();
      await Promise.resolve();
    });

    expect(onRequiresReauth).toHaveBeenCalledWith(
      expect.objectContaining({ id: "history-2", username: "bob" }),
      "该会话已被下线",
    );
  });

  it("登录页默认只展示最近两个账号，可展开查看其余账号", async () => {
    (window as any).nowenDesktop.accountHistory.list = vi.fn(async () => [
      {
        id: "history-4",
        serverUrl: "https://four.example.com",
        userId: "user-4",
        username: "dora",
        displayName: "Dora",
        avatarUrl: "",
        lastUsedAt: 400,
        requiresReauth: false,
      },
      {
        id: "history-3",
        serverUrl: "https://three.example.com",
        userId: "user-3",
        username: "charlie",
        displayName: "Charlie",
        avatarUrl: "",
        lastUsedAt: 300,
        requiresReauth: false,
      },
      {
        id: "history-2",
        serverUrl: "https://other.example.com",
        userId: "user-2",
        username: "bob",
        displayName: "Bob",
        avatarUrl: "",
        lastUsedAt: 200,
        requiresReauth: false,
      },
      {
        id: "history-1",
        serverUrl: "https://notes.example.com",
        userId: "user-1",
        username: "alice",
        displayName: "Alice",
        avatarUrl: "",
        lastUsedAt: 100,
        requiresReauth: false,
      },
    ]);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<AccountLoginHistoryList title="最近登录" />);
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Dora");
    expect(host.textContent).toContain("Charlie");
    expect(host.textContent).not.toContain("Bob");
    const toggle = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("auth.loginHistory.showAll"),
    );
    await act(async () => {
      (toggle as HTMLButtonElement)?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Bob");
    expect(host.textContent).toContain("Alice");
  });

  it("桌面本机工作区已同步 NAS 账号时展示同步横幅并禁用该 NAS 账号的重复切换", async () => {
    localStorage.setItem("nowen-token", "local-token");
    localStorage.setItem("nowen-server-url", "http://127.0.0.1:57892");
    localStorage.setItem("nowen-account-history-current-id", "history-local");
    const desktop = (window as Window & { nowenDesktop?: { accountHistory: DesktopAccountHistoryAPI } }).nowenDesktop;
    if (!desktop) throw new Error("缺少桌面账号历史测试夹具");
    desktop.accountHistory.list = vi.fn(async () => [
      {
        id: "history-local",
        serverUrl: "http://127.0.0.1:57892",
        userId: "desktop-user",
        username: "desktop",
        displayName: "本机用户",
        avatarUrl: "",
        lastUsedAt: 300,
        requiresReauth: false,
      },
      {
        id: "history-billy",
        serverUrl: "http://home.uniquexm.cn:3001",
        userId: "billy-id",
        username: "Billy",
        displayName: "Billy",
        avatarUrl: "",
        lastUsedAt: 200,
        requiresReauth: false,
      },
      {
        id: "history-alice-same-nas",
        serverUrl: "http://home.uniquexm.cn:3001",
        userId: "alice-id",
        username: "Alice",
        displayName: "Alice",
        avatarUrl: "",
        lastUsedAt: 100,
        requiresReauth: false,
      },
    ]);
    switchHarness.fetchSyncSettings.mockResolvedValue({
      mode: "server",
      activeProfile: {
        id: "profile-1",
        name: "home.uniquexm.cn:3001",
        serverUrl: "http://home.uniquexm.cn:3001",
        remoteUserId: "billy-id",
        enabled: true,
      },
      profiles: [],
      authorized: true,
      authorizationState: "ready",
      engineRunning: true,
    });
    const onOpenSyncSettings = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<AccountLoginHistoryList onOpenSyncSettings={onOpenSyncSettings} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const banner = host.querySelector("[data-desktop-sync-status]");
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("auth.loginHistory.localSyncBanner");

    const accountButtons = Array.from(host.querySelectorAll<HTMLButtonElement>("[data-account-login-history] .group > button:first-child"));
    expect(accountButtons).toHaveLength(3);
    // 本机当前账号与已同步的 Billy 均禁用切换，避免假切换回弹；同 NAS 的其他账号仍可切换。
    expect(accountButtons[0].disabled).toBe(true);
    expect(accountButtons[1].disabled).toBe(true);
    expect(accountButtons[1].textContent).toContain("auth.loginHistory.synced");
    expect(accountButtons[2].disabled).toBe(false);

    await act(async () => {
      accountButtons[1].click();
      await Promise.resolve();
    });
    expect(switchHarness.switchAccountLogin).not.toHaveBeenCalled();

    const openSyncBtn = host.querySelector<HTMLButtonElement>("[data-open-sync-settings]");
    await act(async () => {
      openSyncBtn?.click();
    });
    expect(onOpenSyncSettings).toHaveBeenCalledTimes(1);
    // 桌面工作台内不再直接露出内置 desktop 用户名或 127.0.0.1 回环地址
    expect(accountButtons[0].textContent).not.toContain("@desktop");
    expect(accountButtons[0].textContent).not.toContain("127.0.0.1");
  });

  it("桌面工作台未连接服务器、离线使用与在线直连均展示准确身份状态且不露出 desktop", async () => {
    const desktop = (window as Window & { nowenDesktop?: any }).nowenDesktop;
    desktop.accountHistory.list = vi.fn(async () => [
      {
        id: "history-local",
        serverUrl: "http://127.0.0.1:57892",
        userId: "desktop-user",
        username: "desktop",
        displayName: "Local Desktop User",
        avatarUrl: "",
        lastUsedAt: 300,
        requiresReauth: false,
      },
    ]);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    // 1. 本地模式（未连接 NAS）
    localStorage.setItem("nowen-token", "local-token");
    localStorage.setItem("nowen-server-url", "http://127.0.0.1:57892");
    localStorage.setItem("nowen-account-history-current-id", "history-local");
    switchHarness.fetchSyncSettings.mockResolvedValue({
      mode: "device-only",
      activeProfile: null,
      profiles: [],
      authorized: false,
      authorizationState: "missing",
      engineRunning: false,
    });
    await act(async () => {
      root?.render(<AccountLoginHistoryList />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const localBanner = host.querySelector("[data-desktop-sync-status]");
    expect(localBanner?.getAttribute("data-desktop-account-kind")).toBe("local-only");
    expect(host.textContent).not.toContain("@desktop");
    expect(host.textContent).not.toContain("Local Desktop User");

    // 2. NAS 离线使用
    switchHarness.fetchSyncSettings.mockResolvedValue({
      mode: "server",
      activeProfile: {
        id: "profile-1",
        name: "@zhangsan",
        serverUrl: "https://nas.example.com",
        remoteUserId: "u1",
        enabled: true,
      },
      profiles: [],
      authorized: true,
      authorizationState: "ready",
      engineRunning: true,
      engineState: "offline",
      lastError: "NETWORK_UNAVAILABLE",
    });
    await act(async () => {
      window.dispatchEvent(new CustomEvent("nowen:desktop-sync-changed"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector("[data-desktop-sync-status]")?.getAttribute("data-desktop-account-kind")).toBe("local-offline");

    // 3. 在线直连模式
    localStorage.setItem("nowen-server-url", "https://nas.example.com");
    localStorage.setItem("nowen-self-username", "zhangsan");
    localStorage.removeItem("nowen-account-history-current-id");
    desktop.accountHistory.list = vi.fn(async () => [
      {
        id: "history-online",
        serverUrl: "https://nas.example.com",
        userId: "u1",
        username: "zhangsan",
        displayName: "Zhang San",
        avatarUrl: "",
        lastUsedAt: 400,
        requiresReauth: false,
      },
    ]);
    await act(async () => {
      root?.render(<AccountLoginHistoryList key="online" />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector("[data-desktop-sync-status]")?.getAttribute("data-desktop-account-kind")).toBe("online-direct");
  });
});
