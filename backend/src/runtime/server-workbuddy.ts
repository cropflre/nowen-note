import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import { getDbPath } from "../db/schema";
import { localCliScope, type CliRun } from "../services/local-cli";
import { getUserAISetting, setUserAISetting, isManualAIEnabled } from "../services/user-ai-settings";
import { embeddedRunner } from "./embedded-ai";
import { accountIdentity as identity, sessionActive, activateAccount } from "./server-ai-account";
import { officialWorkBuddyLogin,workBuddyModel,workBuddyModelList } from "./workbuddy-account-protocol";
const key = "ai_server_workbuddy_enabled";
const modelKey="ai_server_workbuddy_model";
const selectedModel=(user:string)=>getUserAISetting(user,modelKey)||"";
function runner() {
  if (process.env.NOWEN_EMBED_WORKBUDDY === "1") return embeddedRunner("workbuddy");
  try {
    const raw = process.env.NOWEN_WORKBUDDY_RUNNER_URL ? { url:process.env.NOWEN_WORKBUDDY_RUNNER_URL, token:process.env.NOWEN_WORKBUDDY_RUNNER_TOKEN } :
      JSON.parse(readFileSync(join(dirname(getDbPath()),".workbuddy-runner.json"),"utf8"));
    const u=new URL(raw.url);
    if (u.protocol!=="http:" || !["localhost","127.0.0.1","[::1]","nowen-workbuddy-runner"].includes(u.hostname) ||
        u.username || u.password || u.pathname!=="/" || u.search || u.hash || typeof raw.token!=="string" || raw.token.length<32) return;
    return {url:u.origin,token:raw.token as string};
  } catch{return;}
}
async function call(id:string,path:"status"|"login"|"logout"|"run"|"models",signal:AbortSignal,body?:object) {
  const cfg=runner();
  if(!cfg) throw new Error("WorkBuddy runner unavailable");
  return fetch(cfg.url+"/"+id+"/"+path,{method:path==="status"||path==="models"?"GET":"POST",headers:{Authorization:"Bearer "+cfg.token,"Content-Type":"application/json"},
    body:path==="status"||path==="models"?undefined:JSON.stringify(body||{}),redirect:"error",signal});
}
export const serverWorkBuddy=new Hono();
serverWorkBuddy.use("*",async(c,next)=>{
  if(!identity(c))return c.json({error:"请登录并开启 AI"},403);
  c.header("Cache-Control","no-store");c.header("Referrer-Policy","no-referrer");
  await next();
});
serverWorkBuddy.get("/",async c=>{
  const who=identity(c)!;
  if(!runner())return c.json({available:false,enabled:getUserAISetting(who.user,key)==="true"});
  let state="unavailable";
  try{const res=await call(who.id,"status",AbortSignal.timeout(25000)); if(res.ok)state=(await res.json() as any).state;}catch{}
  return c.json({available:true,enabled:getUserAISetting(who.user,key)==="true",state,model:selectedModel(who.user)});
});
serverWorkBuddy.post("/login",async c=>{
  const who=identity(c)!;
  try {
    const res=await call(who.id,"login",AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(35000)]));
    const result=await res.json() as {state:string;authUrl?:unknown};
    if(!res.ok)return c.json({error:"WorkBuddy 登录正在进行或暂时不可用"},409);
    if(result.authUrl!==undefined&&!officialWorkBuddyLogin(result.authUrl))return c.json({error:"WorkBuddy 登录地址无效"},502);
    if (!sessionActive(who.user, who.session)) return c.json({error:"登录会话已失效"},403);
    if (result.state === "signedIn") activateAccount(who.user, "workbuddy");
    return c.json({state:result.state,...(result.authUrl?{authUrl:result.authUrl}:{})});
  } catch{return c.json({error:"WorkBuddy 登录服务不可用"},503);}
});
serverWorkBuddy.post("/enable",async c=>{
  const who=identity(c)!;
  try {
    const res=await call(who.id,"status",AbortSignal.timeout(25000));
    if(!res.ok||(await res.json() as any).state!=="signedIn"||!sessionActive(who.user,who.session))return c.json({error:"请先完成 WorkBuddy 官方登录"},409);
    activateAccount(who.user, "workbuddy");
    return c.json({state:"signedIn",enabled:true});
  }catch{return c.json({error:"WorkBuddy 登录服务不可用"},503);}
});
async function fetchModels(id:string,signal:AbortSignal) {
  const res=await call(id,"models",signal);
  if(!res.ok)throw new Error("WorkBuddy models unavailable");
  return workBuddyModelList.parse((await res.json() as any).models);
}
serverWorkBuddy.get("/models",async c=>{
  const who=identity(c)!;
  try{return c.json({models:await fetchModels(who.id,AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(30000)])),model:selectedModel(who.user)});}
  catch{return c.json({error:"无法获取 WorkBuddy 模型列表，请重试"},503);}
});
serverWorkBuddy.post("/model",async c=>{
  const who=identity(c)!;
  const input=workBuddyModel.safeParse((await c.req.json().catch(()=>null))?.model);
  if(!input.success)return c.json({error:"无效模型"},400);
  try{
    const list=await fetchModels(who.id,AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(30000)]));
    if(input.data&&!list.some(m=>m.id===input.data))return c.json({error:"当前账号不支持此模型"},422);
    if(!sessionActive(who.user,who.session)||getUserAISetting(who.user,key)!=="true")return c.json({error:"WorkBuddy 未启用"},409);
    setUserAISetting(who.user,modelKey,input.data);
    return c.json({model:input.data});
  }catch{return c.json({error:"无法验证 WorkBuddy 模型列表"},503);}
});
serverWorkBuddy.post("/logout",async c=>{
  const who=identity(c)!;
  setUserAISetting(who.user,key,"false");
  setUserAISetting(who.user,modelKey,"");
  try {
    const res=await call(who.id,"logout",AbortSignal.timeout(25000));
    if(!res.ok)return c.json({error:"暂时无法注销运行器账号"},503);
    setUserAISetting(who.user,key,"false");
    return c.json({state:"signedOut",enabled:false});
  }catch{return c.json({error:"暂时无法注销运行器账号"},503);}
});
export function bindServerWorkBuddy(c:Context,next:()=>Promise<void>) {
  const user=c.req.header("X-User-Id");
  if(!user||c.req.header("X-Auth-Mode")==="api-token"||getUserAISetting(user,key)!=="true"||!isManualAIEnabled(user))return next();
  const who=identity(c);
  if(!who)return next();
  const model=selectedModel(who.user);
  const run:CliRun=async(messages,options,emit)=>{
    if(!sessionActive(who.user,who.session)||getUserAISetting(who.user,key)!=="true")throw new Error("WorkBuddy 授权已撤销");
    const signal=AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(Math.min(options.timeout_ms||120000,300000)),...(options.signal?[options.signal]:[])]);
    const res=await call(who.id,"run",signal,{messages,json:!!options.response_format,model});
    if(!res.ok||!res.body)throw new Error("WorkBuddy 服务离线、登录失效或繁忙；未切换其他模型");
    const decoder=new TextDecoder();let buffered="",done=false,bytes=0;
    const reader=res.body.getReader();
    const consume=(line:string)=>{
      if(!line)return;
      const msg=JSON.parse(line);
      if(typeof msg.text==="string"){if(!sessionActive(who.user,who.session)||getUserAISetting(who.user,key)!=="true")throw new Error("WorkBuddy 授权已撤销");emit(msg.text);}
      else if(msg.done===true)done=true;
      else if(msg.done===false)throw new Error("WorkBuddy 生成失败");
    };
    try{
      while(true){
        const {value,done:eof}=await reader.read();
        if(eof)break;
        bytes+=value.byteLength;if(bytes>8*1024*1024)throw new Error("WorkBuddy 响应过长");
        buffered+=decoder.decode(value,{stream:true});const lines=buffered.split("\n");buffered=lines.pop()!;lines.forEach(consume);
      }
      buffered+=decoder.decode();consume(buffered);
      if(!done)throw new Error("WorkBuddy 响应中断");
    }finally{await reader.cancel().catch(()=>{});}
  };
  return localCliScope.run({userId:who.user, location:"server", config:{enabled:true,tool:"workbuddy",model},run},next);
}
