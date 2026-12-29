// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider,initReactI18next } from "react-i18next";
import en from "@/i18n/locales/en/sync.json";
import zhCN from "@/i18n/locales/zh-CN/sync.json";
import zhTW from "@/i18n/locales/zh-TW/sync.json";
import ja from "@/i18n/locales/ja/sync.json";
import ko from "@/i18n/locales/ko/sync.json";
import type { SyncScopesResponse, SyncScopeStatus } from "@/lib/syncLocalApi";
import { WorkspaceScopePanel } from "../settings/WorkspaceScopePanel";

const mocked=vi.hoisted(() => ({
  load:vi.fn(), export:vi.fn(), copy:vi.fn(), token:"token-a", server:"https://server-a",
}));
vi.mock("@/lib/api",()=>({getServerUrl:()=>mocked.server}));
vi.mock("@/lib/authSession",()=>({getAccessToken:()=>mocked.token}));
vi.mock("@/lib/syncLocalApi",()=>({
  fetchSyncScopes:mocked.load,exportSyncScope:mocked.export,copySyncScopeToPersonal:mocked.copy,
}));

const i18n=createInstance();
const translations={en,"zh-CN":zhCN,"zh-TW":zhTW,ja,ko};
let root:Root, host:HTMLElement;
const scope=(id:string,status:SyncScopeStatus["accessStatus"]="active",extra:Partial<SyncScopeStatus>={}):SyncScopeStatus=>({
  scopeKey:`workspace:${id}`,workspaceId:id,workspaceName:id,profileId:"profile-a",role:"editor",
  canWrite:1,accessFingerprint:"fp",accessStatus:status,pendingMutations:0,conflictCount:0,
  updatedAt:"2026-12-29",...extra,
});
const response=(items:SyncScopeStatus[],profileId="profile-a"):SyncScopesResponse=>({items,profileId});
const pending=<T,>()=>{
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {resolve,promise};
};
const button=(label:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent?.includes(label))!;
const mount=()=>act(async()=>root.render(<I18nextProvider i18n={i18n}><WorkspaceScopePanel/></I18nextProvider>));
beforeEach(async()=>{
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  mocked.token="token-a"; mocked.server="https://server-a";
  if(!i18n.isInitialized) await i18n.use(initReactI18next).init({
    lng:"en",resources:Object.fromEntries(Object.entries(translations).map(([k,v])=>[k,{translation:v}])),fallbackLng:false,interpolation:{escapeValue:false},
  }); else await i18n.changeLanguage("en");
  host=document.createElement("div");document.body.appendChild(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.restoreAllMocks();});

describe("per-workspace synchronization diagnostics",()=>{
  it("DCC-011: keeps active and frozen queue details separate and does not claim cloud confirmation for an empty queue",async()=>{
    mocked.load.mockResolvedValue(response([
      scope("Research team","active",{pendingMutations:3,inflightMutations:1,conflictCount:2,lastSyncAt:"2026-12-29 01:00:00"}),
      scope("Removed team","access_revoked",{canWrite:0,pendingMutations:370,inflightMutations:2,conflictCount:27}),
      scope("Read only","active",{canWrite:0,pendingMutations:4,inflightMutations:0}),
      scope("Empty queue"),
      scope("private","active",{workspaceId:null,scopeKey:"personal"}),
    ]));
    await mount();
    const cards=[...host.querySelectorAll('[data-testid="workspace-sync-scope"]')];
    expect(cards).toHaveLength(4);
    expect(cards[0].textContent).toContain("Eligible local queue: 3");
    expect(cards[0].textContent).toContain("In flight: 1");
    expect(cards[0].textContent).toContain("Eligible conflicts: 2");
    expect(cards[0].textContent).toContain("Last server check:");
    expect(cards[1].textContent).toContain("Frozen, retained queue: 370");
    expect(cards[1].textContent).toContain("Frozen conflicts: 27");
    expect(cards[1].textContent).toContain("Copy to personal space");
    expect(cards[2].textContent).toContain("Read-only");
    expect(cards[2].textContent).not.toContain("Copy to personal space");
    expect(cards[3].textContent).toContain("No local queued changes");
    expect(cards[3].textContent).toContain("In flight: unavailable in this version");
    expect(cards[3].textContent).not.toContain("Synced");
    expect(host.textContent).not.toContain("private");
  });

  it("DCC-006: discards a delayed prior-account read and refreshes only the current profile",async()=>{
    const old=pending<SyncScopesResponse>();
    mocked.load.mockReturnValueOnce(old.promise).mockResolvedValueOnce(response([scope("New workspace","active",{profileId:"profile-b"})],"profile-b"));
    await mount();
    await act(async()=>{
      mocked.token="token-b"; mocked.server="https://server-b";
      window.dispatchEvent(new Event("nowen:token-changed"));
    });
    expect(host.textContent).toContain("New workspace");
    await act(async()=>old.resolve(response([scope("Old secret workspace","access_revoked")])));
    expect(host.textContent).not.toContain("Old secret workspace");
    expect(host.textContent).toContain("New workspace");
    expect(host.textContent).not.toContain("Export local copy");
  });

  it("DCC-006: sends the exact profile with a confirmed recovery and hides late success after server switch",async()=>{
    mocked.load.mockResolvedValueOnce(response([scope("Revoked team","access_revoked")]))
      .mockResolvedValue(response([scope("New team","active",{profileId:"profile-b"})],"profile-b"));
    const result=pending<unknown>(); mocked.copy.mockReturnValue(result.promise);
    vi.spyOn(window,"confirm").mockReturnValue(true);
    await mount();
    await act(async()=>button("Copy to personal space").click());
    expect(mocked.copy).toHaveBeenCalledWith("workspace:Revoked team","profile-a");
    await act(async()=>{mocked.server="https://server-b";window.dispatchEvent(new Event("nowen:server-url-changed"));});
    await act(async()=>result.resolve({copied:{notes:1}}));
    expect(host.textContent).toContain("New team");
    expect(host.textContent).not.toContain("Revoked team");
    expect(host.textContent).not.toContain(translations.en.syncSettingsTab.workspaceCopySuccess);
  });

  it.each(Object.entries(translations))("localizes the queue state for %s",async(language,translation)=>{
    mocked.load.mockResolvedValue(response([scope("Team","active",{pendingMutations:1,inflightMutations:0})]));
    await i18n.changeLanguage(language);
    await mount();
    expect(host.textContent).toContain(translation.syncSettingsTab.workspacePending);
    expect(host.textContent).toContain(translation.syncSettingsTab.workspaceEvidenceHint);
  });

  it("shows an error with a refresh action rather than hiding the workspace panel",async()=>{
    mocked.load.mockRejectedValueOnce(new Error("failed")).mockResolvedValue(response([scope("Retry team")]));
    await mount();
    expect(host.textContent).toContain(translations.en.syncSettingsTab.workspaceLoadFailed);
    await act(async()=>button("Refresh workspace status").click());
    expect(host.textContent).toContain("Retry team");
  });
});
