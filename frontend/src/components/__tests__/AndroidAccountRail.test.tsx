import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NavRail from "../NavRail";
import { DEFAULT_USER_PREFERENCES } from "@/lib/userPreferenceAccountCache";
import { broadcastLogout } from "@/lib/api";
import { enterMobileLocalMode, isMobileLocalMode, resumeMobileAccountMode } from "@/lib/mobileLocalMode";

const mocks = vi.hoisted(() => ({
  reload: vi.fn(), choose: vi.fn(), confirm: vi.fn(), settings: vi.fn(), diagnostics: vi.fn(),
  disableSync: vi.fn(), connectSyncServer: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn(),
}));

vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init: () => undefined }, useTranslation: () => ({
  t: (key: string, options?: { count?: number }) => options?.count === undefined ? key : `${key}(${options.count})`,
}) }));
vi.mock("@/components/ui/confirm", () => ({ choose: mocks.choose, confirm: mocks.confirm }));
vi.mock("@/lib/syncLocalApi", () => ({
  fetchSyncSettings: mocks.settings, fetchSyncDiagnostics: mocks.diagnostics,
  disableSync: mocks.disableSync, connectSyncServer: mocks.connectSyncServer,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock("@/lib/mobileLocalMode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mobileLocalMode")>();
  return {
    ...actual,
    enterMobileLocalMode: vi.fn(actual.enterMobileLocalMode),
    resumeMobileAccountMode: vi.fn(actual.resumeMobileAccountMode),
  };
});
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: { viewMode: "notes", sidebarCollapsed: false, selectedNotebookId: null, selectedTagIds: [], searchQuery: "" } }),
  useAppActions: () => ({}),
}));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: DEFAULT_USER_PREFERENCES }) }));
vi.mock("@/hooks/useRailMode", () => ({ useRailMode: () => ["label"] }));
vi.mock("@/hooks/useSidebarTextStyle", () => ({ useSidebarTextStyle: () => ["classic"] }));
vi.mock("@/hooks/useMobileRailHidden", () => ({ useMobileRailHidden: () => [false, vi.fn()] }));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/lib/api", () => ({
  api: {}, broadcastLogout: vi.fn(), clearServerUrl: vi.fn(),
  getCurrentWorkspace: () => "personal", getServerUrl: () => "https://server",
}));
vi.mock("@/lib/desktopBridge", () => ({
  isDesktop: () => false, getAppInfo: vi.fn(), getDiagnosticsInfo: vi.fn(), clearDesktopLocalAuth: vi.fn(), switchDesktopToFull: vi.fn(),
}));
vi.mock("@/lib/offlineQueue", () => ({ clearQueue: vi.fn(), clearLocalIdMap: vi.fn(), getQueueLength: () => 0 }));
vi.mock("@/lib/accountLoginHistory", () => ({ isAccountLoginHistorySupported: () => true }));
vi.mock("@/components/AccountLoginHistory", () => ({
  AccountLoginHistoryDialog: ({ open, onClose }: { open: boolean; onClose: () => void }) => open
    ? <div role="dialog" aria-label="auth.loginHistory.title"><button onClick={onClose}>close</button></div> : null,
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
const render = async (variant: "desktop" | "mobile" = "mobile") => { await act(async () => root.render(<NavRail variant={variant} />)); };
const railLabels = () => [...host.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
const railButton = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
// The switch reads sync state and awaits dialogs; let every queued promise settle.
const tapSwitchToLocal = async () => {
  await act(async () => railButton("sidebar.switchToLocal").click());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const syncingSettings = {
  mode: "server", authorized: true, authorizationState: "ready", engineRunning: true,
  profiles: [{ serverUrl: "https://notes.example.com" }], activeProfile: { serverUrl: "https://notes.example.com" },
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings.mockReset().mockResolvedValue(syncingSettings);
  mocks.diagnostics.mockReset().mockResolvedValue({ pendingMutations: 0 });
  mocks.disableSync.mockReset().mockResolvedValue({ mode: "device-only", retainedPendingMutations: 0, message: "" });
  mocks.connectSyncServer.mockReset().mockResolvedValue({ mode: "server" });
  mocks.choose.mockReset().mockResolvedValue(null);
  mocks.confirm.mockReset().mockResolvedValue(false);
  localStorage.clear(); localStorage.setItem("nowen-token", "token");
  Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
  const realWindow = window;
  vi.stubGlobal("window", new Proxy(realWindow, {
    get: (target, key) => key === "location" ? { origin: "http://localhost", reload: mocks.reload } : Reflect.get(target, key, target),
  }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); Reflect.deleteProperty(window,"Capacitor"); });
describe("Android rail account actions", () => {
  it("shows the desktop utility order in signed-in Android mode", async () => {
    await render();
    const labels = [...host.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
    expect(labels.slice(-4)).toEqual([
      "sidebar.settings", "auth.loginHistory.title", "sidebar.switchToLocal", "sidebar.logout",
    ]);
    expect(labels).not.toContain("sidebar.loginAndSync");
  });
  it("opens and closes the same account dialog from mobile and desktop rails", async () => {
    for (const variant of ["mobile", "desktop"] as const) {
      await render(variant);
      const account = host.querySelector<HTMLButtonElement>('[aria-label="auth.loginHistory.title"]')!;
      expect(account.textContent).toBe("auth.loginHistory.shortTitle");
      await act(async () => account.click());
      expect(host.querySelector('[role="dialog"]')).not.toBeNull();
      await act(async () => host.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
      expect(host.querySelector('[role="dialog"]')).toBeNull();
    }
  });
  it("DCC-006: tapping switch-to-local reads sync state and asks first instead of silently changing data space", async () => {
    await render();
    await tapSwitchToLocal();
    expect(mocks.settings).toHaveBeenCalledOnce();
    expect(mocks.diagnostics).toHaveBeenCalledOnce();
    expect(mocks.choose).toHaveBeenCalledOnce();
    const options = mocks.choose.mock.calls[0][0];
    expect(options.title).toBe("mobileSync.offline.chooseTitle");
    expect(options.choices.map((choice: { value: string }) => choice.value)).toEqual(["pause", "local-space"]);
    expect(options.description).not.toContain("mobileSync.offline.pendingNotice");
    // Cancelling the choice leaves the account space, its sync and the session untouched.
    expect(enterMobileLocalMode).not.toHaveBeenCalled();
    expect(mocks.disableSync).not.toHaveBeenCalled();
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(isMobileLocalMode()).toBe(false);
    expect(localStorage.getItem("nowen-token")).toBe("token");
  });
  it("DCC-009: pausing sync stays in the current account database and points to Data & Sync to resume", async () => {
    mocks.choose.mockResolvedValue("pause");
    await render();
    await tapSwitchToLocal();
    expect(mocks.disableSync).toHaveBeenCalledOnce();
    expect(mocks.toastSuccess).toHaveBeenCalledWith("mobileSync.offline.paused", expect.any(Number));
    expect(enterMobileLocalMode).not.toHaveBeenCalled();
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(isMobileLocalMode()).toBe(false);
    expect(localStorage.getItem("nowen-token")).toBe("token");

    mocks.disableSync.mockRejectedValue(new Error("database busy"));
    await tapSwitchToLocal();
    expect(mocks.toastError).toHaveBeenCalledWith("mobileSync.settingsChangeFailed");
    expect(enterMobileLocalMode).not.toHaveBeenCalled();
  });
  it("DCC-006: the separate device space needs an explicit confirmation that shows pending account changes", async () => {
    localStorage.setItem("nowen-server-url", "https://notes.example.com");
    mocks.diagnostics.mockResolvedValue({ pendingMutations: 3 });
    mocks.choose.mockResolvedValue("local-space");
    await render();
    await tapSwitchToLocal();
    expect(mocks.choose.mock.calls[0][0].description).toContain("mobileSync.offline.pendingNotice(3)");
    expect(mocks.confirm).toHaveBeenCalledOnce();
    const confirmation = mocks.confirm.mock.calls[0][0];
    expect(confirmation.title).toBe("mobileSync.offline.confirmLocalSpaceTitle");
    expect(confirmation.description).toContain("mobileSync.offline.confirmLocalSpaceBody");
    expect(confirmation.description).toContain("mobileSync.offline.pendingNotice(3)");
    expect(confirmation.description).toContain("mobileSync.offline.localSpaceImportNotice");
    expect(enterMobileLocalMode).not.toHaveBeenCalled();
    expect(mocks.reload).not.toHaveBeenCalled();

    mocks.confirm.mockResolvedValue(true);
    await tapSwitchToLocal();
    expect(enterMobileLocalMode).toHaveBeenCalledOnce();
    expect(mocks.reload).toHaveBeenCalledOnce();
    expect(mocks.disableSync).not.toHaveBeenCalled();
    expect(isMobileLocalMode()).toBe(true);
    expect(localStorage.getItem("nowen-token")).toBe("token");
    expect(localStorage.getItem("nowen-server-url")).toBe("https://notes.example.com");
  });
  it("says the account is already offline when sync is paused and offers only resume or the device space", async () => {
    const paused = { ...syncingSettings, mode: "device-only", activeProfile: null, engineRunning: false };
    mocks.settings.mockResolvedValue(paused);
    mocks.diagnostics.mockResolvedValue({ pendingMutations: 2 });
    mocks.choose.mockResolvedValue("resume");
    await render();
    await tapSwitchToLocal();
    const options = mocks.choose.mock.calls[0][0];
    expect(options.title).toBe("mobileSync.offline.pausedTitle");
    expect(options.description).toContain("mobileSync.offline.pausedBody");
    expect(options.description).toContain("mobileSync.offline.pendingNotice(2)");
    expect(options.choices.map((choice: { value: string }) => choice.value)).toEqual(["resume", "local-space"]);
    expect(mocks.connectSyncServer).toHaveBeenCalledWith({ serverUrl: "https://notes.example.com" });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("mobileSync.offline.resumed");
    expect(mocks.disableSync).not.toHaveBeenCalled();
    expect(enterMobileLocalMode).not.toHaveBeenCalled();

    // Expired credentials cannot resume in place; the user is sent to sign in again.
    mocks.settings.mockResolvedValue({ ...paused, authorized: false, authorizationState: "expired" });
    await tapSwitchToLocal();
    expect(mocks.connectSyncServer).toHaveBeenCalledOnce();
    expect(localStorage.getItem("nowen-mobile-account-login-requested")).toBe("1");
    expect(mocks.reload).toHaveBeenCalledOnce();
  });
  it("DCC-006: the device space offers a one-tap return to the saved account, separate from signing into another one", async () => {
    localStorage.setItem("nowen-server-url", "https://notes.example.com");
    localStorage.setItem("nowen-mobile-force-local-mode", "1");
    await render();
    const labels = railLabels();
    expect(labels.slice(-3)).toEqual(["sidebar.settings", "sidebar.resumeAccount", "sidebar.loginOtherAccount"]);
    expect(labels).not.toContain("sidebar.switchToLocal");
    expect(labels).not.toContain("sidebar.loginAndSync");
    expect(labels).not.toContain("sidebar.logout");
    expect(railButton("sidebar.resumeAccount").textContent).toBe("sidebar.resumeAccountShort");
    expect(railButton("sidebar.loginOtherAccount").textContent).toBe("sidebar.loginOtherAccountShort");

    await act(async () => railButton("sidebar.resumeAccount").click());
    expect(resumeMobileAccountMode).toHaveBeenCalledOnce();
    expect(mocks.reload).toHaveBeenCalledOnce();
    expect(isMobileLocalMode()).toBe(false);
    expect(localStorage.getItem("nowen-token")).toBe("token");
    expect(localStorage.getItem("nowen-mobile-account-login-requested")).toBeNull();

    localStorage.setItem("nowen-mobile-force-local-mode", "1");
    await render();
    await act(async () => railButton("sidebar.loginOtherAccount").click());
    expect(localStorage.getItem("nowen-mobile-account-login-requested")).toBe("1");
    expect(mocks.reload).toHaveBeenCalledTimes(2);
  });
  it("keeps the single sign-in entry in the device space when no complete account session is saved", async () => {
    localStorage.setItem("nowen-mobile-force-local-mode", "1");
    await render();
    const labels = railLabels();
    expect(labels.slice(-2)).toEqual(["sidebar.settings", "sidebar.loginAndSync"]);
    expect(labels).not.toContain("sidebar.resumeAccount");
    expect(labels).not.toContain("sidebar.logout");
    expect(labels).not.toContain("auth.loginHistory.title");
    expect(labels).not.toContain("sidebar.switchToLocal");
  });
  it("preserves the web account history and logout actions", async () => {
    Reflect.deleteProperty(window, "Capacitor"); await render();
    expect(host.querySelector('[aria-label="sidebar.logout"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="auth.loginHistory.title"]')).not.toBeNull();
  });
  it("Android sign-out requests the login screen instead of falling back to the device space", async () => {
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="sidebar.logout"]')!.click());
    expect(broadcastLogout).toHaveBeenCalledWith("user_logout");
    expect(localStorage.getItem("nowen-mobile-account-login-requested")).toBe("1");
    expect(mocks.reload).toHaveBeenCalledOnce();
  });
});
