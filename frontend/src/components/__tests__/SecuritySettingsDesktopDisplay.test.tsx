// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCN from "@/i18n/locales/zh-CN.json";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const harness = vi.hoisted(() => ({
  fetchSyncSettings: vi.fn(),
  getAppInfo: vi.fn(),
  listLibraries: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: {
    getMe: vi.fn(async () => ({ id: "desktop-id", username: "desktop", displayName: "Local Desktop User", role: "admin" })),
    getTwoFactorStatus: vi.fn(async () => ({ enabled: false, recoveryCodesRemaining: 0 })),
    listSessions: vi.fn(async () => ({ sessions: [] })),
    journals: {
      getPrivacyStatus: vi.fn(async () => ({ isPasswordProtected: false, unlocked: false })),
      ensurePrivacyRoot: vi.fn(async () => ({ isPasswordProtected: false, unlocked: false })),
    },
  },
  getServerUrl: () => "http://127.0.0.1:57892",
  broadcastAuthChanged: vi.fn(),
  withSudo: vi.fn(),
}));

vi.mock("@/lib/desktopBridge", () => ({
  getAppInfo: harness.getAppInfo,
}));

vi.mock("@/lib/syncLocalApi", () => ({
  fetchSyncSettings: harness.fetchSyncSettings,
}));

vi.mock("@/lib/dateTime", () => ({ formatAppDateTime: (value: string) => value }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn(), prompt: vi.fn() }));
vi.mock("@/components/ui/QRCode", () => ({ default: () => null }));
vi.mock("@/hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({ prefs: { folderAutoLockMinutes: 15, folderLockOnBackground: true, journalLockOnEntry: false }, setPref: vi.fn() }),
}));
vi.mock("@/lib/knowledgeTreePassword", () => ({
  loadUnlockedFolderIds: () => new Set<string>(),
  clearFolderUnlockTokens: vi.fn(),
  KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT: "mock-lock-changed",
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: {} }));
vi.mock("@/hooks/useMobileBackClose", () => ({ useMobileBackClose: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import SecuritySettings from "@/components/SecuritySettings";

describe("SecuritySettings 桌面托管账户友好身份展示", () => {
  let root: Root | null = null;

  beforeEach(() => {
    harness.fetchSyncSettings.mockReset();
    harness.getAppInfo.mockReset();
    harness.listLibraries.mockReset();
    harness.getAppInfo.mockResolvedValue({ mode: "full", runtime: "local" });
    harness.listLibraries.mockResolvedValue({ activeId: "default", libraries: [] });
    (window as any).nowenDesktop = {
      isDesktop: true,
      accountLibraries: {
        list: harness.listLibraries,
      },
    };
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    delete (window as any).nowenDesktop;
  });

  async function renderSecurity() {
    const i18n = createInstance();
    await i18n.init({
      lng: "zh-CN",
      resources: { "zh-CN": { translation: zhCN } },
      fallbackLng: false,
      interpolation: { escapeValue: false },
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<I18nextProvider i18n={i18n}><SecuritySettings /></I18nextProvider>);
      await Promise.resolve();
      await Promise.resolve();
    });
    return host;
  }

  it("未连接服务器时徽标显示「本地模式」，不露出 @desktop", async () => {
    harness.fetchSyncSettings.mockResolvedValue({
      mode: "device-only",
      activeProfile: null,
      profiles: [],
      authorized: false,
      authorizationState: "missing",
      engineRunning: false,
    });
    const host = await renderSecurity();
    const badge = host.querySelector("[data-security-account-badge]");
    expect(badge?.textContent).toBe("本地模式");
    expect(badge?.textContent).not.toContain("desktop");
  });

  it("已连接 NAS 同步且位于独立库时，展示「@zhangsan · 本地同步」与独立库徽标", async () => {
    harness.fetchSyncSettings.mockResolvedValue({
      mode: "server",
      activeProfile: {
        id: "p1",
        name: "@zhangsan",
        serverUrl: "https://nas.example.com",
        remoteUserId: "u1",
        enabled: true,
      },
      profiles: [],
      authorized: true,
      authorizationState: "ready",
      engineRunning: true,
      engineState: "idle",
      lastError: null,
    });
    harness.listLibraries.mockResolvedValue({
      activeId: "b".repeat(64),
      libraries: [{ id: "b".repeat(64), username: "zhangsan", serverUrl: "https://nas.example.com" }],
    });
    const host = await renderSecurity();
    const badge = host.querySelector("[data-security-account-badge]");
    expect(badge?.textContent).toBe("@zhangsan · 本地同步");
    expect(host.textContent).toContain("@zhangsan · 独立本地库");
    expect(badge?.textContent).not.toContain("desktop");
  });

  it("NAS 离线时徽标显示「@zhangsan · 离线使用」", async () => {
    harness.fetchSyncSettings.mockResolvedValue({
      mode: "server",
      activeProfile: {
        id: "p1",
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
    const host = await renderSecurity();
    const badge = host.querySelector("[data-security-account-badge]");
    expect(badge?.textContent).toBe("@zhangsan · 离线使用");
  });
});
