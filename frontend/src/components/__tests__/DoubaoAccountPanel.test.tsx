// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import DoubaoAccountPanel,{doubaoQrImage} from "../DoubaoAccountPanel";
const fixture=vi.hoisted(()=>({status:vi.fn(),action:vi.fn(),models:vi.fn(),setModel:vi.fn()}));
vi.mock("@/lib/aiProfiles",()=>({getAIProfilesScope:()=>"account-fixture",aiProfiles:{doubaoAccount:fixture.status,doubaoAction:fixture.action,doubaoModels:fixture.models,doubaoSetModel:fixture.setModel}}));
vi.mock("react-i18next",()=>({useTranslation:()=>({t:(k:string)=>k})}));
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
it("displays only an official PNG QR after explicit login; does not enable before confirmation",async()=>{
  const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2xUAAAAAASUVORK5CYII=";
  expect(doubaoQrImage("https://example.test/img")).toBeUndefined();
  fixture.status.mockResolvedValue({available:true,state:"signedOut",enabled:false});
  fixture.action.mockResolvedValue({state:"pending",qr:png});
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  try{
    await act(async()=>root.render(<DoubaoAccountPanel enabled/>));
    expect(host.querySelector("img")).toBeNull();expect(fixture.action).not.toHaveBeenCalled();
    await act(async()=>[...host.querySelectorAll("button")].find(b=>b.textContent?.endsWith(".login"))!.click());
    expect(host.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,"+png);
    expect(fixture.action).toHaveBeenCalledWith("login");
    expect(fixture.action).not.toHaveBeenCalledWith("enable");
  }finally{await act(async()=>root.unmount());host.remove();}
});
