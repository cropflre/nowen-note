import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Check } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import NoteLoadingSkeleton from "../NoteLoadingSkeleton";
import QRCode from "../ui/QRCode";
import { SettingsTabHero } from "../settings/shell/SettingsVisualKit";
import { StudioSpecPreview } from "../PersonalStudio";
import SkinSwitcher from "../SkinSwitcher";

vi.mock("qrcode", () => ({ default: { toCanvas: vi.fn(async () => { throw new Error("mock QR failure"); }) } }));
vi.mock("@/hooks/useSkin", () => ({ useSkin: () => ({ skin: "default", setSkin: vi.fn() }) }));
vi.mock("@/lib/pluginApi", () => ({ pluginApi: {} }));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/lib/api", () => ({ getCurrentWorkspace: vi.fn(() => "personal") }));
vi.mock("../PersonalStudioAI", () => ({ PersonalStudioAI: () => null, PersonalStudioVersionHistory: () => null }));
vi.mock("../extension-center/CreateAppLanding", () => ({ CreateAppLanding: () => null }));
vi.mock("@/lib/pluginDashboard", () => ({ queueDashboardCard: vi.fn(), studioWidgetId: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

describe("remaining core application localization", () => {
  it("updates visible labels and QR fallback in all five locales without calling editor or app mutations", async () => {
    const spy=vi.spyOn(console,"error").mockImplementation(()=>{});
    const host=document.createElement("div");document.body.appendChild(host);const root=createRoot(host);
    const onBack=vi.fn(), onRetry=vi.fn(), onChange=vi.fn();
    const spec={schemaVersion:1 as const,name:"用户应用名称",description:"用户说明",layout:"list" as const,fields:[{id:"f_1",type:"text" as const,label:"用户字段"}],items:[{id:"item_1",values:{f_1:"原始记录"}}]};
    try {
      await act(async()=>{await i18n.changeLanguage("en"); root.render(<>
        <NoteLoadingSkeleton state={{requestId:1,pendingNoteId:null,pendingSummary:null,startedAt:null,visible:true,slow:false,error:null}} onBack={onBack} onRetry={onRetry} loadingLabel="Loading" errorTitle="Error" errorDescription="Failed" retryLabel="Retry" />
        <QRCode value="test-only-code" />
        <SettingsTabHero icon={Check} title="Settings" tagline="Tagline" groupLabel="Group" badgeTone="" heroGlow="" />
        <StudioSpecPreview spec={spec} onChange={onChange} />
        <SkinSwitcher />
      </>);});
      const emblem=host.querySelector<HTMLButtonElement>(".nowen-playful-emblem")!;
      await act(async()=>{emblem.click();emblem.click();emblem.click();});
      for(const language of ["zh-CN","zh-TW","en","ja","ko"]){
        await act(async()=>{await i18n.changeLanguage(language);});
        expect(Array.from(host.querySelectorAll("button")).some(b=>b.getAttribute("aria-label")===i18n.t("coreUiI18n.backToNotes"))).toBe(true);
        for(const key of ["coreUiI18n.qrFailed","personalStudioUi.addRecord","skinUi.paper.name"]) expect(host.textContent).toContain(i18n.t(key));
        expect(host.textContent).toContain(i18n.t("coreUiI18n.boop",{count:3}));
        expect(host.textContent).toContain("用户应用名称");
        expect(host.textContent).toContain("用户字段");
        expect(host.textContent).toContain("原始记录");
      }
      expect(onBack).not.toHaveBeenCalled();expect(onRetry).not.toHaveBeenCalled();expect(onChange).not.toHaveBeenCalled();
    } finally {await act(async()=>root.unmount());host.remove();spy.mockRestore();}
  });
});
