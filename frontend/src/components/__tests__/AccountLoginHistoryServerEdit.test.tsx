import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountLoginHistoryDialog, AccountLoginHistoryList } from "@/components/AccountLoginHistory";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/accountLoginSwitch", () => ({
  switchAccountLogin: vi.fn(),
}));

function changeInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("账号历史服务器地址编辑", () => {
  let root: Root | null = null;
  let list: unknown;
  let save: unknown;
  let loadToken: unknown;
  let remove: unknown;

  beforeEach(() => {
    vi.stubGlobal("WebSocket", undefined);
    localStorage.clear();
    localStorage.setItem("nowen-token", "current-token");
    localStorage.setItem("nowen-server-url", "https://current.example.com");
    localStorage.setItem("nowen-account-history-current-id", "history-1");

    list = vi.fn(async () => [
      {
        id: "history-2",
        serverUrl: "http://192.168.10.44:7316",
        userId: "user-2",
        username: "admin",
        displayName: "管理员",
        avatarUrl: "",
        lastUsedAt: 200,
        requiresReauth: false,
      },
      {
        id: "history-1",
        serverUrl: "https://current.example.com",
        userId: "user-1",
        username: "alice",
        displayName: "Alice",
        avatarUrl: "",
        lastUsedAt: 100,
        requiresReauth: false,
      },
    ]);
    save = vi.fn(async () => ({ ok: true, id: "history-2-new" }));
    loadToken = vi.fn(async () => ({ ok: true, token: "saved-token", refreshToken: "saved-refresh" }));
    remove = vi.fn(async () => ({ ok: true }));

    Object.assign(window, { nowenDesktop: {
      isDesktop: true,
      accountHistory: {
        list,
        save,
        loadToken,
        markRequiresReauth: vi.fn(async () => ({ ok: true })),
        remove,
      },
    } });
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    Reflect.deleteProperty(window, "nowenDesktop");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("点击铅笔后测试新地址并迁移历史记录，不删除账号凭据", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
      JSON.stringify({ status: "ok", version: "1.5.0" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<AccountLoginHistoryList />);
      await flush();
    });

    const editButtons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="auth.serverAddress"]');
    expect(editButtons).toHaveLength(2);
    await act(async () => {
      editButtons[0].click();
    });

    const input = document.querySelector<HTMLInputElement>("[data-account-server-input]");
    expect(input?.value).toBe("http://192.168.10.44:7316");
    await act(async () => {
      changeInput(input!, "192.168.10.50:7316");
    });

    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-account-server-save]")?.click();
      await flush();
      await flush();
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://192.168.10.50:7316/api/health",
      expect.objectContaining({ redirect: "manual", signal: expect.any(AbortSignal) }),
    );
    expect(loadToken).toHaveBeenCalledWith("history-2");
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: "http://192.168.10.50:7316",
      userId: "user-2",
      username: "admin",
      token: "saved-token",
      refreshToken: "saved-refresh",
      lastUsedAt: 200,
    }));
    expect(remove).toHaveBeenCalledWith("history-2");
    expect(document.querySelector("[data-account-server-input]")).toBeNull();
  });

  it("新地址健康检查失败时保留旧记录", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ status: "error" }),
    } as Response);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<AccountLoginHistoryList />);
      await flush();
    });
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('button[aria-label="auth.serverAddress"]')[0].click();
    });
    const input = document.querySelector<HTMLInputElement>("[data-account-server-input]");
    await act(async () => {
      changeInput(input!, "192.168.10.99:7316");
      document.querySelector<HTMLButtonElement>("[data-account-server-save]")?.click();
      await flush();
    });

    expect(save).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("auth.loginHistory.connectFailed");
  });

  it("Esc 和手机返回键都先关服务器地址，再关账号窗口", async () => {
    const onClose = vi.fn();
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => {
      root?.render(<AccountLoginHistoryDialog open onClose={onClose} />);
      await flush();
    });
    const openEditor = () => act(async () => {
      document.querySelectorAll<HTMLButtonElement>('button[aria-label="auth.serverAddress"]')[0].click();
    });
    const press = {
      escape: () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
      back: () => consumeMobileBack(),
    };
    for (const close of [press.escape, press.back]) {
      onClose.mockClear();
      await openEditor();
      expect(document.querySelector("[data-account-server-input]")).not.toBeNull();
      await act(async () => { close(); });
      expect(document.querySelector("[data-account-server-input]")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => { close(); });
      expect(onClose).toHaveBeenCalledTimes(1);
    }
  });
});
