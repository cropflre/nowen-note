// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({preview:vi.fn(),restore:vi.fn(),t:(k:string)=>k}));
vi.mock("react-i18next",()=>({useTranslation:()=>({t:mocks.t})}));
vi.mock("@/lib/api",()=>({api:{previewWorkspaceBackup:mocks.preview,recoverWorkspaceBackup:mocks.restore}}));
import {WorkspaceBackupRecovery} from "../WorkspaceBackupActions";
let host:HTMLDivElement,root:Root;
const review={workspaceId:"new",name:"Recovered",sha256:"verified",alreadyRestored:false,canRestore:true,conflict:false,resources:[{resource:"notes",count:2,restored:true},{resource:"workspace_members",count:1,restored:false}],omitted:[{resource:"workspace_issues",count:3}],attachmentBytes:0};
const recovered=vi.fn();
beforeEach(()=>{
  vi.resetAllMocks();vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
  mocks.preview.mockResolvedValue(review);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
async function choose(){
  const input=host.querySelector('input[type="file"]')!;
  Object.defineProperty(input,"files",{configurable:true,value:[{size:2,text:async()=>JSON.stringify({hello:"backup"})}]});
  await act(async()=>input.dispatchEvent(new Event("change",{bubbles:true})));
}
const restoreButton=()=>[...host.querySelectorAll("button")].find(b=>b.textContent==="workspaceManagement.backup.restore")!;
it("DCC-002/006: workspace backup review requires explicit private restore confirmation",async()=>{
  await act(async()=>root.render(<WorkspaceBackupRecovery onRecovered={recovered}/>));
  await choose();
  expect(mocks.preview).toHaveBeenCalledWith({hello:"backup"});
  expect(host.textContent).toContain("workspaceManagement.backup.recordOnly");
  expect(host.textContent).toContain("workspaceManagement.backup.omitted");
  expect(restoreButton().disabled).toBe(true);
  expect(mocks.restore).not.toHaveBeenCalled();
  await act(async()=>host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(restoreButton().disabled).toBe(false);
  mocks.restore.mockResolvedValue({workspaceId:"new",name:"Recovered"});
  await act(async()=>restoreButton().click());
  expect(mocks.restore).toHaveBeenCalledWith({hello:"backup"},"verified");
  expect(recovered).toHaveBeenCalledWith("new");
});
it("existing or conflicting copies cannot be restored again",async()=>{
  mocks.preview.mockResolvedValue({...review,alreadyRestored:true,canRestore:false});
  await act(async()=>root.render(<WorkspaceBackupRecovery onRecovered={recovered}/>));
  await choose();expect(restoreButton().disabled).toBe(true);
  expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  expect(mocks.restore).not.toHaveBeenCalled();
});
