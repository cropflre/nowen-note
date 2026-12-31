import { useEffect,useRef,useState } from "react";
import { ScanLine,RefreshCw,Cloud,Loader2 } from "lucide-react";
import AIAccountRow from "./AIAccountRow";
import { useTranslation } from "react-i18next";
import { aiProfiles,getAIProfilesScope,type DoubaoAccountStatus,type CliModel } from "@/lib/aiProfiles";
export function doubaoQrImage(qr?:string){
  return qr&&qr.length<=350000&&/^iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(qr)?"data:image/png;base64,"+qr:undefined;
}
export default function DoubaoAccountPanel({enabled,onAvailabilityChange,compactTitle=false}:{enabled:boolean;onAvailabilityChange?:(available:boolean)=>void;compactTitle?:boolean}){
  const {t}=useTranslation();const label=(key:string)=>t("aiSettingsI18n.doubaoAccount."+key);
  const scope=getAIProfilesScope(), generation=useRef(0), busyRef=useRef(false);
  const [status,setStatus]=useState<DoubaoAccountStatus>();
  const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
  const [models,setModels]=useState<CliModel[]>([]),[modelsFailed,setModelsFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();generation.current++;busyRef.current=false;setBusy(false);setStatus(undefined);setFailed(false);setModels([]);
    let polling=false;
    async function refresh(){
      if(!enabled||polling||busyRef.current||controller.signal.aborted)return;
      polling=true;
      try{const result=await aiProfiles.doubaoAccount(controller.signal);if(!controller.signal.aborted&&!busyRef.current)setStatus(result);}
      catch{/* optional integration on older servers */}
      finally{polling=false;}
    }
    void refresh();const timer=setInterval(()=>void refresh(),4000);
    return()=>{controller.abort();clearInterval(timer);};
  },[scope,enabled]);
  const ready=enabled&&status?.state==="signedIn";
  async function refreshModels(signal?:AbortSignal){
    const stamp=generation.current;setModelsFailed(false);
    try{const result=await aiProfiles.doubaoModels(signal);if(!signal?.aborted&&stamp===generation.current){setModels(result.models);setStatus(prev=>prev?{...prev,model:result.model}:prev);}}
    catch{if(!signal?.aborted&&stamp===generation.current)setModelsFailed(true);}
  }
  useEffect(()=>{const ctl=new AbortController();if(ready)void refreshModels(ctl.signal);else setModels([]);return()=>ctl.abort();},[scope,ready]);
  async function act(action:"login"|"enable"|"logout"){
    if(busyRef.current||!enabled)return;
    const stamp=generation.current;busyRef.current=true;setBusy(true);setFailed(false);
    try{
      const result=await aiProfiles.doubaoAction(action);
      if(stamp!==generation.current)return;
      setStatus(old=>({...old,...result,qr:result.qr,code:result.code,enabled:result.enabled??old?.enabled}));
      window.dispatchEvent(new Event("nowen:ai-profiles-changed"));
    }catch{if(stamp===generation.current)setFailed(true);}
    finally{if(stamp===generation.current){busyRef.current=false;setBusy(false);}}
  }
  async function choose(model:string){
    if(!status?.enabled||busyRef.current)return;
    const stamp=generation.current;busyRef.current=true;setBusy(true);
    try{const result=await aiProfiles.doubaoSetModel(model);if(stamp===generation.current){setStatus(old=>old?{...old,model:result.model}:old);window.dispatchEvent(new Event("nowen:ai-profiles-changed"));}}
    catch{if(stamp===generation.current)setFailed(true);}
    finally{if(stamp===generation.current){busyRef.current=false;setBusy(false);}}
  }
  const visible=Boolean(enabled&&(status?.available||status?.enabled));
  useEffect(()=>{onAvailabilityChange?.(visible);},[visible,onAvailabilityChange]);
  if(!visible||!status)return null;
  const image=status.state==="pending"?doubaoQrImage(status.qr):undefined;
  return <AIAccountRow
    compactTitle={compactTitle}
    name={label("title")}
    icon={<Cloud size={17} className="text-orange-500"/>}
    badge={<span className="rounded-full bg-orange-500/10 px-2 py-0.5 text-[11px] text-orange-700 dark:text-orange-300">{label("experimental")}</span>}
    status={<><span className={ready?"text-emerald-700 dark:text-emerald-300":undefined}>{label(status.state==="failed"?"failedState":status.state||"unavailable")}</span>{status.enabled?" · "+label("active"):""}</>}
    help={label("help")} privacy={label("privacy")}
    actions={<>
      {!ready&&status.state!=="pending"&&<button type="button" disabled={busy} onClick={()=>void act("login")} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-orange-600 px-3 text-xs text-white disabled:opacity-50 sm:min-h-8"><ScanLine size={15}/>{label("login")}</button>}
      {ready&&!status.enabled&&<button type="button" disabled={busy} onClick={()=>void act("enable")} className="min-h-10 rounded-lg bg-orange-600 px-3 text-xs text-white sm:min-h-8">{label("enable")}</button>}
      {(ready||status.state==="pending"||status.enabled)&&<button type="button" disabled={busy} onClick={()=>void act("logout")} className="min-h-10 rounded-lg border border-app-border px-2.5 text-xs text-tx-secondary disabled:opacity-50 sm:min-h-8">{label("logout")}</button>}
    </>}>
    {image&&<div className="inline-flex flex-col items-center rounded-xl border border-app-border p-3"><img width={200} height={200} alt={label("qr")} src={image}/><span className="mt-2 text-xs text-tx-secondary">{label("scan")}</span></div>}
    {status.state==="pending"&&!image&&<p className="flex items-center gap-1 text-xs"><Loader2 size={14} className="animate-spin motion-reduce:animate-none"/>{label("waitingQr")}</p>}
    {status.code==="DOUBAO_AUTH_UNAVAILABLE"&&<p role="alert" className="rounded-lg bg-orange-500/10 p-2 text-xs text-orange-700 dark:text-orange-300">{label("authUnavailable")}</p>}
    {ready&&<div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl bg-app-surface">
      <label htmlFor="doubao-account-model" className="shrink-0 text-xs font-medium text-tx-secondary">{label("model")}</label>
      <select id="doubao-account-model" value={status.model||""} title={status.model||label("autoModel")} disabled={!status.enabled||busy||modelsFailed||!models.length} onChange={e=>void choose(e.target.value)} className="min-h-10 min-w-0 flex-1 basis-36 rounded-lg border border-app-border bg-app-surface px-2.5 text-sm sm:min-h-9">
        <option value="">{label("autoModel")}</option>
        {status.model&&!models.some(m=>m.id===status.model)&&<option value={status.model} disabled>{status.model}</option>}
        {models.map(m=><option key={m.id} value={m.id}>{m.name}{models.some(other=>other.id!==m.id&&other.name.toLowerCase()===m.name.toLowerCase())?" · "+m.id:""}</option>)}
      </select>
      <button type="button" title={label("refresh")} aria-label={label("refresh")} disabled={busy} className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-app-border text-tx-secondary disabled:opacity-50 sm:min-h-9 sm:min-w-9" onClick={()=>void refreshModels()}><RefreshCw size={15}/></button>
      {modelsFailed&&<p role="alert" className="w-full text-xs text-tx-secondary">{label("modelFailed")}</p>}
    </div>}
    {failed&&<p role="alert" className="text-xs text-orange-700 dark:text-orange-300">{label("failed")}</p>}
  </AIAccountRow>;
}
