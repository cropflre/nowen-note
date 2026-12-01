import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCN from "../../i18n/locales/zh-CN.json";
import en from "../../i18n/locales/en.json";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(async () => "account-password" as string | null),
  disableTwoFactor: vi.fn(async () => ({ success: true })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/lib/api", () => ({
  api: {
    getMe: vi.fn(async () => ({ id: "user-alice", username: "alice" })),
    getTwoFactorStatus: vi.fn(async () => ({ enabled: true, enabledAt: "2026-11-01T00:00:00Z", recoveryCodesRemaining: 8 })),
    listSessions: vi.fn(async () => ({ sessions: [] })),
    disableTwoFactor: mocks.disableTwoFactor,
  },
  broadcastAuthChanged: vi.fn(),
  // 与真实 withSudo 的约定一致：先问密码，取消则不执行；拿到 sudo 令牌后再执行操作。
  withSudo: vi.fn(async (action: (sudoToken: string) => Promise<unknown>, askPassword: () => Promise<string | null>) => {
    const password = await askPassword();
    if (!password) return null;
    return { result: await action("sudo-token"), sudoToken: "sudo-token" };
  }),
}));
vi.mock("@/lib/desktopBridge", () => ({ getAppInfo: vi.fn(async () => null) }));
vi.mock("@/lib/dateTime", () => ({ formatAppDateTime: (value: string) => value }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn(async () => false), prompt: mocks.prompt }));
vi.mock("@/components/ui/QRCode", () => ({ default: () => null }));
vi.mock("@/components/FolderAutoLockSettings", () => ({ default: () => null }));
vi.mock("@/components/settings/JournalPrivacySettingsCard", () => ({ default: () => null }));

import SecuritySettings from "../SecuritySettings";

async function settle(rounds = 5) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
}

describe("关闭两步验证的二次确认", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.prompt.mockClear();
    mocks.disableTwoFactor.mockClear();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("输入动态码后弹出的确认框要求登录密码，文案不再让用户重复输入动态码", async () => {
    await act(async () => root.render(<SecuritySettings />));
    await settle();

    const startDisable = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "securitySettings.twoFactor.disableButton")!;
    await act(async () => startDisable.click());

    const codeInput = host.querySelector<HTMLInputElement>('input[placeholder="123456"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(codeInput, "099689");
      codeInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirmDisable = Array.from(codeInput.parentElement!.querySelectorAll("button"))
      .find((button) => button.textContent === "securitySettings.twoFactor.disableButton")!;
    await act(async () => confirmDisable.click());
    await settle();

    expect(mocks.prompt).toHaveBeenCalledTimes(1);
    expect(mocks.prompt).toHaveBeenCalledWith(expect.objectContaining({
      title: "securitySettings.twoFactor.disablePasswordPrompt",
      type: "password",
      placeholder: "securitySettings.currentPasswordPlaceholder",
    }));
    expect(mocks.disableTwoFactor).toHaveBeenCalledWith("099689", "sudo-token");

    const zhPrompt = zhCN.securitySettings.twoFactor.disablePasswordPrompt;
    const enPrompt = en.securitySettings.twoFactor.disablePasswordPrompt;
    expect(zhPrompt).toContain("密码");
    expect(zhPrompt).not.toMatch(/动态码|恢复码/);
    expect(enPrompt).toMatch(/password/i);
    expect(enPrompt).not.toMatch(/6-digit|recovery/i);
  });
});
