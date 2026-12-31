import { useEffect, useRef, useState } from "react";
import { Cloud, LogIn, Loader2, RefreshCw } from "lucide-react";
import AIAccountRow from "./AIAccountRow";
import { useTranslation } from "react-i18next";
import { aiProfiles, getAIProfilesScope, type WorkBuddyAccountStatus, type CliModel } from "@/lib/aiProfiles";
function validUrl(value?:string){
  try{const u=new URL(value!);return !u.username&&!u.password&&!u.hash&&u.pathname==="/login"&&["https://www.workbuddy.cn","https://www.codebuddy.ai","https://www.codebuddy.cn","https://copilot.tencent.com"].includes(u.origin);}catch{return false;}
}
export default function WorkBuddyAccountPanel({enabled,onAvailabilityChange,compactTitle=false}:{enabled:boolean;onAvailabilityChange?:(available:boolean)=>void;compactTitle?:boolean}){
  const {t}=useTranslation();const label=(key:string)=>t("aiSettingsI18n.workBuddyAccount."+key);
  const [status,setStatus]=useState<WorkBuddyAccountStatus>();
  const [busy,setBusy]=useState(false),[error,setError]=useState(false),[link,setLink]=useState("");
  const [models,setModels]=useState<CliModel[]>([]),[modelsLoading,setModelsLoading]=useState(false),[modelFailed,setModelFailed]=useState(false);
  const scope=getAIProfilesScope(), pending=useRef(false), loginRequested=useRef(false), generation=useRef(0);
  const modelGeneration=useRef(0);
  const changed=()=>window.dispatchEvent(new Event("nowen:ai-profiles-changed"));
  useEffect(()=>{
    const ctl=new AbortController();generation.current++;setStatus(undefined);setBusy(false);setError(false);setLink("");pending.current=false;loginRequested.current=false;
    if(!enabled)return()=>ctl.abort();
    let fetching=false;
    const poll=async()=>{
      if(fetching||pending.current||ctl.signal.aborted)return;
      fetching=true;
      try{
        let result=await aiProfiles.workBuddyAccount(ctl.signal);
        if(ctl.signal.aborted||pending.current)return;
        if(loginRequested.current&&result.state==="signedIn"&&!result.enabled){
          const active=await aiProfiles.workBuddyAction("enable",ctl.signal);
          result={...result,...active};loginRequested.current=false;changed();
        }
        if(ctl.signal.aborted)return;
        if(result.state==="signedIn")setLink("");
        setStatus(result);
      }catch{/* Old servers don't expose this optional integration. */}
      finally{fetching=false;}
    };
    void poll();const timer=setInterval(()=>void poll(),4000);
    return()=>{ctl.abort();clearInterval(timer);};
  },[scope,enabled]);
  const action=async(name:"login"|"enable"|"logout")=>{
    if(pending.current||!enabled)return;
    const current=generation.current;pending.current=true;setBusy(true);setError(false);
    // The browser opens the official login page, not an embedded third-party form.
    const popup=name==="login"?window.open("about:blank","_blank"):null;
    if(popup)popup.opener=null;
    try{
      const result=await aiProfiles.workBuddyAction(name);
      if(current!==generation.current){popup?.close();return;}
      if(name==="login"&&validUrl(result.authUrl)){
        setLink(result.authUrl!);loginRequested.current=true;
        if(popup)popup.location.replace(result.authUrl!);
      }else{popup?.close();loginRequested.current=false;}
      if(name==="logout")setLink("");
      setStatus(prev=>({...prev,...result,enabled:result.enabled??(name==="login"&&result.state==="signedIn"?true:prev?.enabled)}));
      changed();
    }catch{popup?.close();if(current===generation.current){setError(true);loginRequested.current=false;}}
    finally{if(current===generation.current){pending.current=false;setBusy(false);}}
  };
  const ready=Boolean(enabled&&status?.state==="signedIn"&&status.enabled);
  const refreshModels=async(signal?:AbortSignal)=>{
    const current=++modelGeneration.current;
    setModelsLoading(true);setModelFailed(false);
    try{
      const result=await aiProfiles.workBuddyModels(signal);
      if(signal?.aborted||modelGeneration.current!==current)return;
      setModels(result.models);
      setStatus(prev=>prev?{...prev,model:result.model}:prev);
    }catch{if(!signal?.aborted&&modelGeneration.current===current)setModelFailed(true);}
    finally{if(modelGeneration.current===current)setModelsLoading(false);}
  };
  useEffect(()=>{
    const ctl=new AbortController();modelGeneration.current++;setModels([]);setModelsLoading(false);setModelFailed(false);
    if(ready)void refreshModels(ctl.signal);
    return()=>{ctl.abort();modelGeneration.current++;};
  },[scope,ready]);
  const selectModel=async(model:string)=>{
    if(!ready||pending.current)return;
    const current=generation.current;
    pending.current=true;setBusy(true);setError(false);
    try{
      const result=await aiProfiles.workBuddySetModel(model);
      if(current!==generation.current)return;
      setStatus(prev=>prev?{...prev,model:result.model}:prev);changed();
    }catch{if(current===generation.current)setError(true);}
    finally{if(current===generation.current){pending.current=false;setBusy(false);}}
  };
  const visible=Boolean(enabled&&(status?.available||status?.enabled));
  useEffect(()=>{onAvailabilityChange?.(visible);},[visible,onAvailabilityChange]);
  if(!visible||!status)return null;
  const signed=status.state==="signedIn";
  return <AIAccountRow
    compactTitle={compactTitle}
    name={label("title")}
    icon={<Cloud size={17} className="text-emerald-600 dark:text-emerald-400"/>}
    badge={<span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">{label("allDevices")}</span>}
    status={<><span className={signed?"text-emerald-700 dark:text-emerald-300":undefined}>{label(status.state||"unavailable")}</span>{status.enabled?" · "+label("active"):""}</>}
    help={<>{label("help")}{ready&&<span className="block">{label("modelHelp")}</span>}</>} privacy={label("privacy")}
    actions={<>
      {!signed&&status.state!=="pending"&&<button type="button" disabled={busy||!status.available} onClick={()=>void action("login")} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-xs text-white disabled:opacity-50 sm:min-h-8">{busy?<Loader2 size={15} className="animate-spin"/>:<LogIn size={15}/>} {label("login")}</button>}
      {link&&<a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center rounded-lg border border-app-border px-2.5 text-xs sm:min-h-8">{label("openLogin")}</a>}
      {signed&&!status.enabled&&<button type="button" disabled={busy} onClick={()=>void action("enable")} className="min-h-10 rounded-lg bg-emerald-700 px-3 text-xs text-white sm:min-h-8">{label("enable")}</button>}
      {(signed||status.enabled||status.state==="pending")&&<button type="button" disabled={busy} onClick={()=>void action("logout")} className="min-h-10 rounded-lg border border-app-border px-2.5 text-xs text-tx-secondary hover:bg-app-surface disabled:opacity-50 sm:min-h-8">{label("logout")}</button>}
    </>}>
    {ready&&<div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl bg-app-surface">
      <label htmlFor="workbuddy-account-model" className="shrink-0 text-xs font-medium text-tx-secondary">{label("model")}</label>
      <select id="workbuddy-account-model" value={status.model||""} title={status.model||label("autoModel")} onChange={e=>void selectModel(e.target.value)} disabled={busy||modelsLoading||modelFailed||!models.length} className="min-h-10 min-w-0 flex-1 basis-36 rounded-lg border border-app-border bg-app-surface px-2.5 text-sm sm:min-h-9">
        <option value="">{label("autoModel")}</option>
        {status.model&&!models.some(m=>m.id===status.model)&&<option value={status.model} disabled>{status.model}</option>}
        {models.map(m=><option key={m.id} value={m.id}>{m.name}{models.some(other=>other.id!==m.id&&other.name.toLowerCase()===m.name.toLowerCase())?" · "+m.id:""}</option>)}
      </select>
      <button type="button" title={label("refreshModels")} aria-label={label("refreshModels")} disabled={busy||modelsLoading} onClick={()=>void refreshModels()} className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-app-border text-tx-secondary disabled:opacity-50 sm:min-h-9 sm:min-w-9"><RefreshCw size={15} className={modelsLoading?"animate-spin motion-reduce:animate-none":""}/></button>
      {(modelFailed||modelsLoading)&&<p role={modelFailed?"alert":"status"} className="w-full text-xs text-tx-secondary">{modelFailed?label("modelsFailed"):label("loadingModels")}</p>}
    </div>}
    {error&&<p role="alert" className="text-xs text-red-500">{label("error")}</p>}
  </AIAccountRow>;
}
