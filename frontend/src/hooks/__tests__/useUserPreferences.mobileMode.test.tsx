import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserPreferencesProvider, useUserPreferences } from "../useUserPreferences";
import { DEFAULT_USER_PREFERENCES, readAccountPreferenceCache } from "@/lib/userPreferenceAccountCache";
import { enterMobileLocalMode, requestMobileAccountLogin, MOBILE_LOCAL_USER_ID } from "@/lib/mobileLocalMode";
import { setMobileSyncEnabled } from "@/lib/mobileSyncStatus";
import { SERVER_ENDPOINT_CHANGED_EVENT } from "@/lib/serverEndpointState";
import { SERVER_URL_CHANGED_EVENT } from "@/lib/api.impl";

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { getUserPreferences: mocks.get, updateUserPreferences: mocks.put } }));
vi.mock("@/lib/knowledgeTreeAutoLock", () => ({ installKnowledgeTreeAutoLock: () => () => {} }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
let preferences: ReturnType<typeof useUserPreferences>;
const token = (userId: string) => `header.${btoa(JSON.stringify({userId}))}.sig`;
const remote = (userId = "account") => ({
  ...DEFAULT_USER_PREFERENCES, userId, hasPreferences: true, revision: 7,
  defaultEditorMode: "md", readingDensity: "compact", codeBlockTheme: "dracula",
  hiddenNavigationModules: ["shares"],
});
function Probe() {
  preferences = useUserPreferences();
  return <span>{JSON.stringify(preferences.prefs)}</span>;
}
const mount = async () => { await act(async () => root.render(<UserPreferencesProvider><Probe /></UserPreferencesProvider>)); };
beforeEach(() => {
  localStorage.clear(); mocks.get.mockReset(); mocks.put.mockReset();
  Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
  setMobileSyncEnabled(true);
  localStorage.setItem("nowen-token", token("account"));
  mocks.get.mockResolvedValue(remote());
  mocks.put.mockImplementation(async (patch) => ({ ...remote(), ...patch, revision: 8 }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); Reflect.deleteProperty(window,"Capacitor"); });
describe("account preferences across Android device-only mode", () => {
  it("preserves offline note typography until acknowledged and removes styles on account switch", async () => {
    await mount();
    const typography = { indent: true, tabIndent: true, headings: { h2: { size: 23 } } };
    mocks.put.mockRejectedValueOnce(new Error("offline"));
    await act(async () => preferences.setPref("noteTypography", typography));
    expect(document.documentElement.hasAttribute("data-note-tab-indent")).toBe(true);
    expect(host.querySelector("style")?.textContent).toContain("font-size:23px");
    expect(readAccountPreferenceCache(localStorage, "account")?.pending.noteTypography).toEqual(typography);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(readAccountPreferenceCache(localStorage, "account")?.pending).toEqual({});
    expect(preferences.prefs.noteTypography).toEqual(typography);
    await act(async () => enterMobileLocalMode());
    expect(document.documentElement.hasAttribute("data-note-tab-indent")).toBe(false);
    expect(host.querySelector("style")).toBeNull();
  });

  it("updates code wrapping immediately in both directions and restores the active account choice", async () => {
    await mount();
    expect(document.documentElement.dataset.codeBlockWordWrap).toBe("true");
    await act(async () => preferences.setPref("codeBlockWordWrap", false));
    expect(document.documentElement.dataset.codeBlockWordWrap).toBe("false");
    await act(async () => preferences.setPref("codeBlockWordWrap", true));
    expect(document.documentElement.dataset.codeBlockWordWrap).toBe("true");
    await act(async () => preferences.setPref("codeBlockWordWrap", false));
    mocks.get.mockResolvedValue(remote("other"));
    await act(async () => {
      localStorage.setItem("nowen-token", token("other"));
      window.dispatchEvent(new Event("nowen:token-changed"));
    });
    expect(preferences.prefs.codeBlockWordWrap).toBe(true);
    expect(document.documentElement.dataset.codeBlockWordWrap).toBe("true");
    expect(readAccountPreferenceCache(localStorage, "account")?.prefs.codeBlockWordWrap).toBe(false);
  });

  it("keeps the saved notification choice when an older refresh arrives after the save", async () => {
    mocks.get.mockResolvedValue({ ...remote(), hiddenNavigationModules: ["notifications"] });
    await mount();
    let finish!: (value: unknown) => void;
    mocks.get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => preferences.setPref("hiddenNavigationModules", []));
    expect(preferences.prefs.hiddenNavigationModules).toEqual([]);
    await act(async () => finish({ ...remote(), hiddenNavigationModules: ["notifications"] }));
    expect(preferences.prefs.hiddenNavigationModules).toEqual([]);
    expect(readAccountPreferenceCache(localStorage, "account")?.prefs.hiddenNavigationModules).toEqual([]);
  });
  it("keeps account settings local while sync is off, then uploads them after enabling sync", async () => {
    await mount();
    await act(async () => setMobileSyncEnabled(false));
    mocks.get.mockClear(); mocks.put.mockClear();
    await act(async () => preferences.setPref("codeBlockTheme", "github-light"));
    await act(async () => window.dispatchEvent(new Event("online")));
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
    expect(readAccountPreferenceCache(localStorage, "account")?.pending.codeBlockTheme).toBe("github-light");
    await act(async () => setMobileSyncEnabled(true));
    expect(mocks.put).toHaveBeenCalledWith(expect.objectContaining({ codeBlockTheme: "github-light" }));
    expect(preferences.prefs.codeBlockTheme).toBe("github-light");
  });
  it("restores synced account preferences after device-only preferences change", async () => {
    await mount();
    expect(preferences.prefs.defaultEditorMode).toBe("md");
    await act(async () => enterMobileLocalMode());
    expect(preferences.prefs.readingDensity).toBe(DEFAULT_USER_PREFERENCES.readingDensity);
    await act(async () => preferences.setPref("codeBlockTheme", "github-light"));
    await act(async () => preferences.setPref("defaultEditorMode", "tiptap"));
    expect(readAccountPreferenceCache(localStorage, MOBILE_LOCAL_USER_ID)?.prefs.codeBlockTheme).toBe("github-light");
    expect(mocks.put).not.toHaveBeenCalled();
    await act(async () => requestMobileAccountLogin());
    expect(preferences.prefs).toMatchObject({
      defaultEditorMode: "md", readingDensity: "compact", codeBlockTheme: "dracula", hiddenNavigationModules: ["shares"],
    });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(readAccountPreferenceCache(localStorage, "account")?.prefs.codeBlockTheme).toBe("dracula");
  });
  it("retries offline preference patches when the network returns", async () => {
    await mount(); mocks.put.mockRejectedValueOnce(new Error("offline"));
    await act(async () => preferences.setPref("readingDensity", "cozy"));
    expect(readAccountPreferenceCache(localStorage, "account")?.pending.readingDensity).toBe("cozy");
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(mocks.put).toHaveBeenCalledTimes(2);
    expect(preferences.prefs.readingDensity).toBe("cozy");
    expect(readAccountPreferenceCache(localStorage, "account")?.pending).toEqual({});
  });
  it("ignores an old account response after switching to another account", async () => {
    let finish!: (value: unknown) => void;
    mocks.get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await mount();
    mocks.get.mockResolvedValue({ ...remote("other"), codeBlockTheme: "github-light" });
    await act(async () => {
      localStorage.setItem("nowen-token", token("other"));
      window.dispatchEvent(new Event("nowen:token-changed"));
    });
    await act(async () => finish(remote()));
    expect(preferences.prefs.codeBlockTheme).toBe("github-light");
  });

  it("re-syncs account preferences when server endpoint, server URL, or foreground visibility changes", async () => {
    mocks.get.mockRejectedValueOnce(new Error("public proxy unreachable on LAN"));
    await mount();
    expect(preferences.prefs.timeZone).toBe(DEFAULT_USER_PREFERENCES.timeZone);

    mocks.get.mockResolvedValueOnce({ ...remote(), timeZone: "Asia/Shanghai", revision: 9 });
    await act(async () => {
      window.dispatchEvent(new CustomEvent(SERVER_ENDPOINT_CHANGED_EVENT, { detail: { serverUrl: "https://nas.test" } }));
    });
    expect(preferences.prefs.timeZone).toBe("Asia/Shanghai");

    mocks.get.mockResolvedValueOnce({ ...remote(), timeZone: "Asia/Tokyo", revision: 10 });
    await act(async () => {
      window.dispatchEvent(new CustomEvent(SERVER_URL_CHANGED_EVENT, { detail: { serverUrl: "http://192.168.1.2:3000" } }));
    });
    expect(preferences.prefs.timeZone).toBe("Asia/Tokyo");

    mocks.get.mockResolvedValueOnce({ ...remote(), timeZone: "UTC", revision: 11 });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(preferences.prefs.timeZone).toBe("UTC");
  });
});
