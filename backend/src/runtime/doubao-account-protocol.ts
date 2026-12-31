import { z } from "zod";
export { workBuddyJob as doubaoJob, workBuddySubject as doubaoSubject, workBuddyModel as doubaoModel, workBuddyModelList as doubaoModelList } from "./workbuddy-account-protocol";
export function validDoubaoQr(value:unknown): value is string {
  if(typeof value!=="string"||value.length>350000||!/^iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(value))return false;
  try {const png=Buffer.from(value,"base64");return png.length<=256000&&png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));}catch{return false;}
}
export function doubaoState(code:number|null,text:string) {
  if(code===0)return "signedIn";
  if(code===4||/login_required/.test(text))return "signedOut";
  return "failed";
}
export function parseDoubaoModels(raw:string) {
  const result=JSON.parse(raw);
  const rows=Array.isArray(result)?result:result.models??result.result?.models??result.data?.models??result.result??result.data;
  const schema=z.array(z.object({id:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,127}$/),name:z.string().min(1).max(120)})).max(256);
  if(!Array.isArray(rows))throw new Error("Invalid model catalog");
  const list=rows.map((r:any)=>({id:r.id??r.model_id??r.modelId??r.model,name:r.name??r.display_name??r.displayName??r.id??r.model_id??r.modelId??r.model}));
  return schema.parse(list);
}
export const doubaoArgs=(model="")=>["-p","-","--permission-mode","ask_always","--output-format","stream-json",...(model?["--model",model]:[])];
/** Reject any tool event; never render CLI logs, tool payloads or private reasoning. */
export function doubaoPublicText(raw:string) {
  let text="",final="",completed=false;
  for(const line of raw.split(/\r?\n/)){
    if(!line.trim())continue;
    const e=JSON.parse(line);
    const tool=(value:unknown):boolean=>{
      if(!value||typeof value!=="object")return false;
      if(Array.isArray(value))return value.some(tool);
      const o=value as Record<string,unknown>;
      if([o.type,o.kind,o.subtype].some(v=>typeof v==="string"&&/tool[_-]?(?:call|use|result)|permission[_-]?request|request[_-]?permission/i.test(v)))return true;
      return Object.entries(o).some(([k,v])=>k==="tool_calls"&&Array.isArray(v)&&v.length>0||tool(v));
    };
    if(tool(e))throw new Error("DOUBAO_TOOLS_FORBIDDEN");
    if(e.type==="error"||e.is_error)throw new Error("DOUBAO_FAILED");
    if(e.type==="stream_event"&&e.event?.delta?.type==="text_delta"&&typeof e.event.delta.text==="string")text+=e.event.delta.text;
    if(e.type==="assistant"&&Array.isArray(e.message?.content))final=e.message.content.filter((p:any)=>p.type==="text"&&typeof p.text==="string").map((p:any)=>p.text).join("");
    if(e.type==="result"){if(e.subtype&&e.subtype!=="success")throw new Error("DOUBAO_FAILED");completed=true;if(typeof e.result==="string")final=e.result;}
  }
  if(!completed||!(text||final))throw new Error("DOUBAO_INCOMPLETE");
  return text||final;
}
