import {useCallback,useId,useState,type KeyboardEvent} from "react";
import {Cloud} from "lucide-react";
import {useTranslation} from "react-i18next";
import WorkBuddyAccountPanel from "./WorkBuddyAccountPanel";
import DoubaoAccountPanel from "./DoubaoAccountPanel";

type Provider="workbuddy"|"doubao";

/** Switching tabs only switches the view, never the active AI provider.
 * Both account panels remain mounted so an in-flight OAuth/QR flow survives. */
export default function AIAccountConnections({enabled,preferred}:{enabled:boolean;preferred?:Provider}) {
  const {t}=useTranslation();
  const id=useId();
  const [available,setAvailable]=useState({workbuddy:false,doubao:false});
  const [chosen,setChosen]=useState<Provider>();
  const workbuddy=useCallback((visible:boolean)=>setAvailable(old=>old.workbuddy===visible?old:{...old,workbuddy:visible}),[]);
  const doubao=useCallback((visible:boolean)=>setAvailable(old=>old.doubao===visible?old:{...old,doubao:visible}),[]);
  const providers=(["workbuddy","doubao"] as const).filter(p=>available[p]);
  const active=chosen&&available[chosen]?chosen:preferred&&available[preferred]?preferred:providers[0];
  const select=(event:KeyboardEvent<HTMLButtonElement>,provider:Provider)=>{
    if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
    event.preventDefault();
    const index=providers.indexOf(provider);
    const next=providers[event.key==="Home"?0:event.key==="End"?providers.length-1:(index+(event.key==="ArrowLeft"?providers.length-1:1))%providers.length];
    if(next){setChosen(next);document.getElementById(id+"-tab-"+next)?.focus();}
  };
  return <div role="group" aria-label={t("aiSettingsI18n.accountConnections")} hidden={!active} className="min-w-0 overflow-hidden rounded-2xl border border-app-border bg-app-surface">
    <div role="tablist" aria-label={t("aiSettingsI18n.accountConnections")} className="flex min-w-0 gap-1 border-b border-app-border p-1.5">
      {providers.map(provider=><button key={provider} type="button" role="tab" id={id+"-tab-"+provider} aria-controls={id+"-panel-"+provider} aria-selected={active===provider} tabIndex={active===provider?0:-1} onKeyDown={event=>select(event,provider)} onClick={()=>setChosen(provider)} className={"flex min-h-10 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl px-2.5 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 "+(active===provider?"bg-app-bg border border-app-border text-tx-primary shadow-sm":"border border-transparent text-tx-secondary hover:bg-app-bg")}>
        <Cloud size={15} className={provider==="workbuddy"?"shrink-0 text-emerald-600 dark:text-emerald-400":"shrink-0 text-orange-500"}/>
        <span className="truncate">{provider==="workbuddy"?"WorkBuddy":t("aiSettingsI18n.accountTabDoubao")}</span>
      </button>)}
    </div>
    <div role="tabpanel" id={id+"-panel-workbuddy"} aria-labelledby={id+"-tab-workbuddy"} hidden={active!=="workbuddy"}><WorkBuddyAccountPanel enabled={enabled} onAvailabilityChange={workbuddy} compactTitle/></div>
    <div role="tabpanel" id={id+"-panel-doubao"} aria-labelledby={id+"-tab-doubao"} hidden={active!=="doubao"}><DoubaoAccountPanel enabled={enabled} onAvailabilityChange={doubao} compactTitle/></div>
  </div>
}
