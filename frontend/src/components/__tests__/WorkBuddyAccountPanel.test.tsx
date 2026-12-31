// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import WorkBuddyAccountPanel from "../WorkBuddyAccountPanel";
const fake=vi.hoisted(()=>({status:vi.fn(),action:vi.fn(),models:vi.fn(),setModel:vi.fn()}));
vi.mock("@/lib/aiProfiles",()=>({getAIProfilesScope:()=>"account-fixture",aiProfiles:{workBuddyAccount:fake.status,workBuddyAction:fake.action,workBuddyModels:fake.models,workBuddySetModel:fake.setModel}}));
vi.mock("react-i18next",()=>({useTranslation:()=>({t:(key:string)=>key})}));
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
it("starts official web sign-in without pairing, then activates the account after confirmation",async()=>{
  vi.useFakeTimers();
  fake.status.mockResolvedValue({available:true,state:"signedOut",enabled:false});
  fake.models.mockResolvedValue({models:[{id:"fixture-model",name:"Fixture Model"}],model:""});
  fake.setModel.mockResolvedValue({model:"fixture-model"});
  fake.action.mockImplementation(async (name:string)=>name==="login"?{state:"pending",authUrl:"https://www.workbuddy.cn/login?probe=fixture"}:{state:"signedIn",enabled:true});
  const replace=vi.fn(),close=vi.fn();
  const popup={opener:{},location:{replace},close};
  const open=vi.spyOn(window,"open").mockReturnValue(popup as any);
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  try{
    await act(async()=>root.render(<WorkBuddyAccountPanel enabled/>));
    const login=[...host.querySelectorAll("button")].find(b=>b.textContent?.includes("workBuddyAccount.login"))!;
    expect(login).toBeDefined();expect(fake.action).not.toHaveBeenCalled();
    await act(async()=>login.click());
    expect(replace).toHaveBeenCalledWith("https://www.workbuddy.cn/login?probe=fixture");expect(popup.opener).toBeNull();
    fake.status.mockResolvedValue({available:true,state:"signedIn",enabled:false});
    await act(async()=>{await vi.advanceTimersByTimeAsync(4500);});
    expect(fake.action).toHaveBeenCalledWith("enable",expect.any(AbortSignal));
    expect(host.textContent).toContain("workBuddyAccount.active");
    const dropdown=host.querySelector("select")!;
    expect(dropdown.textContent).toContain("Fixture Model");
    await act(async()=>{dropdown.value="fixture-model";dropdown.dispatchEvent(new Event("change",{bubbles:true}));});
    expect(fake.setModel).toHaveBeenCalledWith("fixture-model");
    expect(dropdown.value).toBe("fixture-model");
  }finally{await act(async()=>root.unmount());host.remove();open.mockRestore();vi.useRealTimers();}
});
