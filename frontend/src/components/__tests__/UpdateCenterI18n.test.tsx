import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

const mock = vi.hoisted(() => ({ callback: null as null | ((s: unknown) => void), check: vi.fn(async () => ({ ok: true })), install: vi.fn(async () => undefined) }));
vi.mock("@/lib/desktopBridge", () => ({
  isDesktop: () => true, isPortableDesktop: () => false,
  getAppInfo: vi.fn(async () => ({ version: "1.6.7" })),
  onUpdaterStatus: (callback: (s: unknown) => void) => { mock.callback = callback; return () => { mock.callback = null; }; },
  checkForUpdates: mock.check, quitAndInstall: mock.install,
  openMicrosoftStoreUpdates: vi.fn(),
}));
vi.mock("@/components/DesktopHotUpdate", () => ({ DesktopHotUpdateSection: () => null }));
vi.mock("@/lib/editorSafetyFlush", () => ({ runEditorSafetyFlush: vi.fn() }));
vi.mock("@/lib/api.impl", () => ({ getBaseUrl: () => "https://example.test" }));
import DesktopUpdateCenter from "../DesktopUpdateCenterCore";
import DockerUpdateCenter from "../DockerUpdateCenter";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); document.body.innerHTML = ""; });
describe("language-independent update center mounting", () => {
  it("locates version settings by stable data attributes and renders desktop UI in every language", async () => {
    localStorage.setItem("nowen-desktop-update-auto-check", "false");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => { await i18n.changeLanguage("en"); root.render(<><div data-nowen-desktop-update-host><span>Check for desktop updates</span></div><DesktopUpdateCenter /></>); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      expect(host.querySelector("[data-nowen-update-settings]")?.textContent).toContain("Automatic update preferences");
      await act(async () => { mock.callback?.({ phase: "update-available", status: "available", version: "1.6.8", currentVersion: "1.6.7" }); });
      const dialog = document.querySelector("[role=dialog]");
      expect(dialog?.textContent).toContain("Version v1.6.8 available");
      for (const language of ["zh-CN","zh-TW","ja","ko","en"]) {
        await act(async () => { await i18n.changeLanguage(language); });
        expect(host.textContent).toContain(i18n.t("updateUi.desktop.preferences"));
        expect(dialog?.textContent).toContain(i18n.t("updateUi.desktop.available",{version:"1.6.8"}));
        expect(dialog?.textContent).toContain(i18n.t("updateUi.desktop.officialSource"));
      }
      expect(dialog?.textContent).not.toMatch(/\p{Script=Han}/u);
      expect(mock.install).not.toHaveBeenCalled();
      expect(mock.check).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("renders Docker status and sudo dialog without making any mutation", async () => {
    const payload={current:{version:"1.6.7",image:"test-image",health:"healthy"},latest:{version:"1.6.8"},deployment:{type:"docker-compose-managed",label:"Compose",onlineUpdateEligible:true},updater:{configured:true,available:true,details:{}},canPreflight:true,updateAvailable:true};
    const fetchMock=vi.fn(async () => ({ ok:true,status:200,text:async()=>JSON.stringify(payload) }));
    vi.stubGlobal("fetch",fetchMock);
    const host=document.createElement("div");document.body.appendChild(host);const root=createRoot(host);
    try {
      await act(async()=>{await i18n.changeLanguage("en");root.render(<><section className="nowen-settings-card"><h3 data-nowen-version-heading>Version information</h3></section><DockerUpdateCenter /></>);});
      await act(async()=>{await new Promise(resolve=>setTimeout(resolve,80));});
      const panel=host.querySelector("[data-nowen-docker-update]")!;
      expect(panel.textContent).toContain("Docker server online upgrade");
      await act(async()=>{(panel.querySelector("button") as HTMLButtonElement).click();});
      const preflight=Array.from(panel.querySelectorAll("button")).find(b=>b.textContent?.includes("Preflight and back up"));
      expect(preflight).toBeDefined();
      await act(async()=>{preflight!.click();});
      for (const language of ["zh-CN","zh-TW","ja","ko","en"]) {
        await act(async()=>{await i18n.changeLanguage(language);});
        expect(panel.textContent).toContain(i18n.t("updateUi.docker.title"));
        expect(document.body.querySelector('input[type=password]')?.getAttribute("placeholder")).toBe(i18n.t("updateUi.docker.adminPassword"));
      }
      expect(fetchMock.mock.calls).toHaveLength(1); // status read only; no sudo, preflight or upgrade.
    } finally {await act(async()=>root.unmount());host.remove();}
  });
});
