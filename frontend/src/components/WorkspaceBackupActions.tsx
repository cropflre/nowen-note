import { useRef, useState } from "react";
import { Download, Upload, ShieldCheck, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { WorkspaceBackupPreview } from "@/lib/api/workspaces";

const key="workspaceManagement.backup.";
function useErrorText() {
  const { t }=useTranslation();
  return (error:unknown)=> {
    const code=(error as {code?:string})?.code;
    return t(key+("WORKSPACE_BACKUP_TOO_LARGE"===code?"tooLarge":"WORKSPACE_BACKUP_SERVER_REQUIRED"===code?"serverOnly":("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT"===code||"WORKSPACE_BACKUP_SCOPE_MISMATCH"===code)?"unsupported":"failed"));
  };
}
export function WorkspaceBackupDownload({workspaceId,disabled}:{workspaceId:string;disabled?:boolean}) {
  const {t}=useTranslation(), errorText=useErrorText();
  const [busy,setBusy]=useState(false),[status,setStatus]=useState("");
  const [pending,setPending]=useState<{payload:{omitted:Array<{resource:string;count:number}>};sha256:string}|null>(null);
  async function download(){
    if(busy)return;
    setBusy(true);setStatus("");setPending(null);
    try{
      const result=await api.getWorkspaceBackup(workspaceId) as {payload:{omitted:Array<{resource:string;count:number}>};sha256:string};
      if(!Array.isArray(result?.payload?.omitted)||typeof result.sha256!=="string")throw new Error("invalid backup");
      setPending(result);
    }catch(e){setStatus(errorText(e));}
    finally{setBusy(false);}
  }
  function save(){
    if(!pending)return;
    const blob=new Blob([JSON.stringify(pending)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    try{
      const link=document.createElement("a");
      link.href=url;link.download="nowen-workspace-"+new Date().toISOString().slice(0,10)+".json";
      document.body.append(link);link.click();link.remove();
      setStatus(t(key+"downloaded"));setPending(null);
    }finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }
  return <div className="space-y-2 rounded-xl border border-app-border p-3">
    <p className="text-xs text-tx-secondary">{t(key+"scope")}</p>
    <Button variant="outline" type="button" disabled={disabled||busy} onClick={()=>void download()} className="w-full">
      {busy?<Loader2 className="mr-1.5 h-4 w-4 animate-spin"/>:<Download className="mr-1.5 h-4 w-4"/>}{t(key+"download")}
    </Button>
    {pending&&<div className="space-y-2">
      {pending.payload.omitted.length>0&&<div className="max-h-36 overflow-auto border rounded-lg p-2 text-xs text-amber-700 dark:text-amber-300">
        <p className="font-semibold">{t(key+"excluded")}</p>
        {pending.payload.omitted.map(r=><div key={r.resource} className="flex justify-between gap-1"><span>{t("workspaceManagement.lifecycle.resources."+r.resource,{defaultValue:r.resource})}</span><span>{r.count}</span></div>)}
      </div>}
      <Button type="button" size="sm" onClick={save} disabled={disabled||busy}>{t(key+"saveLimited")}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={()=>setPending(null)}>{t("common.cancel")}</Button>
    </div>}
    {status&&<p role="status" className="text-xs text-tx-secondary">{status}</p>}
  </div>;
}
export function WorkspaceBackupRecovery({onRecovered,onBusy}:{onRecovered:(id:string)=>void;onBusy?:(busy:boolean)=>void}) {
  const {t}=useTranslation(), errorText=useErrorText();
  const input=useRef<HTMLInputElement>(null);
  const [backup,setBackup]=useState<unknown>(null),[review,setReview]=useState<WorkspaceBackupPreview|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[confirmed,setConfirmed]=useState(false);
  const start=()=>{setBusy(true);onBusy?.(true);setError("");};
  const end=()=>{setBusy(false);onBusy?.(false);};
  const inspect=async(file:File)=>{
    setBackup(null);setReview(null);setConfirmed(false);start();
    try{
      if(file.size>24*1024*1024)throw {code:"WORKSPACE_BACKUP_TOO_LARGE"};
      const parsed=JSON.parse(await file.text());
      const result=await api.previewWorkspaceBackup(parsed);
      setBackup(parsed);setReview(result);
    }catch(e){setError(errorText(e));}finally{end();}
  };
  const restore=async()=>{
    if(!review?.canRestore||!confirmed||!backup||busy)return;
    start();
    try{
      const result=await api.recoverWorkspaceBackup(backup,review.sha256);
      setBackup(null);setReview(null);setConfirmed(false);onRecovered(result.workspaceId);
    }catch(e){setError(errorText(e));setConfirmed(false);}
    finally{end();}
  };
  return <div className="space-y-3 text-sm">
    <p className="text-xs leading-relaxed text-tx-secondary">{t(key+"restoreHint")}</p>
    <input ref={input} type="file" accept=".json,application/json" className="sr-only" aria-label={t(key+"choose")} disabled={busy}
      onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void inspect(file);}}/>
    <Button type="button" variant="outline" disabled={busy} className="w-full" onClick={()=>input.current?.click()}>
      {busy?<Loader2 className="h-4 w-4 mr-2 animate-spin"/>:<Upload className="h-4 w-4 mr-2"/>}{t(key+"choose")}
    </Button>
    {error&&<p role="alert" className="text-xs text-rose-600">{error}</p>}
    {review&&<>
      <p className="font-medium break-words flex items-center gap-2"><ShieldCheck className="h-4 w-4 shrink-0"/>{review.name}</p>
      <div className="max-h-48 overflow-auto rounded-lg border border-app-border p-3 text-xs">
        {review.resources.filter(r=>r.count>0).map(r=><div key={r.resource} className="flex justify-between gap-2 py-1"><span>{t("workspaceManagement.lifecycle.resources."+r.resource,{defaultValue:r.resource})}: {r.count}</span><span>{t(key+(r.restored?"restoredResource":"recordOnly"))}</span></div>)}
        {review.omitted.map((r,i)=><div key={r.resource+i} className="flex justify-between gap-2 py-1 text-amber-700"><span>{t("workspaceManagement.lifecycle.resources."+r.resource,{defaultValue:r.resource})}: {r.count}</span><span>{t(key+"omitted")}</span></div>)}
      </div>
      {review.alreadyRestored?<p role="status" className="text-xs text-tx-secondary">{t(key+"already")}</p>:review.conflict?<p role="alert" className="text-xs text-rose-600">{t(key+"failed")}</p>:
      <label className="flex gap-2 items-start text-xs"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>{t(key+"confirm")}</label>}
      <Button type="button" className="w-full" disabled={busy||!confirmed||!review.canRestore} onClick={()=>void restore()}>{t(key+"restore")}</Button>
    </>}
  </div>;
}
