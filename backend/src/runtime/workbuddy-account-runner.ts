// Independent trusted runner: no Nowen DB, filesystem tools or public gateway.
// Deploy under an unprivileged account/container with only its own profile mounted.
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { bodyLimit } from "hono/body-limit";
import { timingSafeEqual, createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { findCli, cliEnvironment, makeCliRun } from "./ai-cli-runner";
import { cliModels } from "./ai-cli-models";
import { workBuddyAuth } from "./ai-cli-auth";
import { officialWorkBuddyLogin, workBuddyJob, workBuddySubject } from "./workbuddy-account-protocol";
type State = "signedIn" | "signedOut" | "pending" | "unavailable" | "failed";
type Entry = { controller: AbortController; state: State; checkedAt: number; login?: Promise<string | undefined>; authTask?: Promise<void>; running: number; models?: {id:string;name:string}[]; modelsAt?:number; modelTask?:Promise<{id:string;name:string}[]> };
const hash = (v: string) => createHash("sha256").update(v).digest();
const token = process.env.NOWEN_WORKBUDDY_RUNNER_TOKEN || "";
const profile = process.env.NOWEN_WORKBUDDY_RUNNER_PROFILE || "";
if (token.length < 32 || !isAbsolute(profile)) throw new Error("Runner needs an independent profile and private service token");
process.env.ELECTRON_USER_DATA = profile;
process.env.NOWEN_WORKBUDDY_RUNNER = "1";
mkdirSync(profile, { recursive: true, mode: 0o700 });
const accounts = new Map<string, Entry>();
function entry(id: string) {
  let e = accounts.get(id);
  if (!e) { e = { controller: new AbortController(), state: "signedOut", checkedAt: 0, running: 0 }; accounts.set(id,e); }
  return e;
}
async function probe(id: string, e: Entry, login = false, open?: (url: string) => Promise<void>) {
  const program = findCli("workbuddy");
  if (!program?.bundled) return "unavailable" as State;
  const cwd = mkdtempSync(join(tmpdir(),"nowen-wb-account-"));
  try {
    const result = await workBuddyAuth(program, cliEnvironment(program,id), cwd, login,
      AbortSignal.any([e.controller.signal, AbortSignal.timeout(login ? 180000 : 20000)]), open);
    return result === "signedIn" || result === "signedOut" ? result : "failed";
  } catch { return "failed" as State; }
  finally { rmSync(cwd,{recursive:true,force:true}); }
}
async function status(id: string, e: Entry) {
  if (e.state === "pending" || e.running || Date.now() - e.checkedAt < 10000) return e.state;
  e.checkedAt = Date.now();
  e.state = await probe(id,e);
  return e.state;
}
async function models(id:string,e:Entry) {
  if(await status(id,e)!=="signedIn" || e.controller.signal.aborted) throw new Error("WorkBuddy needs login");
  if(e.models?.length && Date.now()-(e.modelsAt||0)<60000)return e.models;
  if(!e.modelTask)e.modelTask=cliModels("workbuddy",id,e.controller.signal).then(list=>{
    if(e.controller.signal.aborted)throw new Error("WorkBuddy authorization revoked");
    if(!list.length)throw new Error("WorkBuddy model list unavailable");
    e.models=list;e.modelsAt=Date.now();return list;
  }).finally(()=>{e.modelTask=undefined;});
  return e.modelTask;
}
const app = new Hono();
app.use("*", async (c,next) => {
  if (!timingSafeEqual(hash(c.req.header("Authorization") || ""),hash("Bearer " + token)) || c.req.header("Origin")) return c.json({error:"Unauthorized"},401);
  c.header("Cache-Control","no-store");
  await next();
});
app.use("*",bodyLimit({maxSize:1100000}));
app.get("/health", c => c.json({available:!!findCli("workbuddy")?.bundled}));
app.get("/:id/status", async c => {
  const id=workBuddySubject.parse(c.req.param("id"));
  return c.json({state:await status(id,entry(id))});
});
app.post("/:id/login", async c => {
  const id=workBuddySubject.parse(c.req.param("id")), e=entry(id);
  if (e.running || e.state === "pending") return c.json({state:"pending"},409);
  if (await status(id,e) === "signedIn") return c.json({state:"signedIn"});
  if(e.authTask || e.running)return c.json({state:"pending"},409);
  e.state="pending";
  let resolve!: (value:string|undefined)=>void;
  const url = new Promise<string|undefined>(r=>resolve=r);
  e.login=url;
  e.authTask=probe(id,e,true,async value=>{
    if (!officialWorkBuddyLogin(value)) throw new Error("Untrusted login destination");
    resolve(value);
  }).then(state=>{e.state=state;e.checkedAt=Date.now();resolve(undefined);}).finally(()=>{e.login=undefined;e.authTask=undefined;});
  const authUrl = await Promise.race([url,new Promise<undefined>(r=>(setTimeout(r,25000) as unknown as NodeJS.Timeout).unref())]);
  if (!authUrl && e.state==="pending") {e.controller.abort();accounts.delete(id);return c.json({state:"failed"},502);}
  return c.json({state:e.state,...(authUrl?{authUrl}:{})});
});
app.post("/:id/logout", async c => {
  const id=workBuddySubject.parse(c.req.param("id")),e=entry(id);
  e.controller.abort();
  e.state="pending";
  await e.authTask?.catch(()=>{});
  await e.modelTask?.catch(()=>{});
  accounts.delete(id);
  // This directory is only the isolated runner's provider account; never a Nowen library.
  rmSync(join(profile,"local-ai","workbuddy",id),{recursive:true,force:true});
  return c.json({state:"signedOut"});
});
app.get("/:id/models",async c=>{
  const id=workBuddySubject.parse(c.req.param("id"));
  try{return c.json({models:await models(id,entry(id))});}
  catch{return c.json({error:"WorkBuddy model list unavailable"},503);}
});
app.post("/:id/run",async c => {
  const id=workBuddySubject.parse(c.req.param("id")),e=entry(id);
  const input=workBuddyJob.safeParse(await c.req.json().catch(()=>null));
  if (!input.success) return c.json({error:"Invalid job"},400);
  if (e.running >= 2 || [...accounts.values()].reduce((n,a)=>n+a.running,0)>=4) return c.json({error:"Runner busy"},429);
  if (await status(id,e)!=="signedIn") return c.json({error:"WorkBuddy account needs login"},409);
  if(input.data.model){
    try{if(!(await models(id,e)).some(m=>m.id===input.data.model))return c.json({error:"Model unavailable"},422);}
    catch{return c.json({error:"Model list unavailable"},503);}
  }
  if(e.controller.signal.aborted)return c.json({error:"WorkBuddy authorization revoked"},409);
  if(e.running>=2||[...accounts.values()].reduce((n,a)=>n+a.running,0)>=4)return c.json({error:"Runner busy"},429);
  e.running++;
  const cancel=new AbortController(), encoder=new TextEncoder();
  const stream=new ReadableStream<Uint8Array>({
    start(controller) {
      const send=(value:object)=>controller.enqueue(encoder.encode(JSON.stringify(value)+"\n"));
      void makeCliRun({enabled:true,tool:"workbuddy",model:input.data.model},e.controller.signal,AbortSignal.any([cancel.signal,c.req.raw.signal]),id)(
        input.data.messages,{response_format:input.data.json?{type:"json_object"}:undefined},text=>send({text})
      ).then(()=>{if(!cancel.signal.aborted){send({done:true});controller.close();}},()=>{
        if(!cancel.signal.aborted){send({done:false});controller.close();}
      }).finally(()=>{e.running--;e.checkedAt=0;});
    },
    cancel(){cancel.abort();}
  });
  return new Response(stream,{headers:{"Content-Type":"application/x-ndjson","Cache-Control":"no-store"}});
});
app.onError((_err,c)=>c.json({error:"Runner request failed"},400));
const port=Number(process.env.NOWEN_WORKBUDDY_RUNNER_PORT||37921);
const server=serve({fetch:app.fetch,hostname:process.env.NOWEN_WORKBUDDY_RUNNER_HOST||"127.0.0.1",port});
for(const signal of ["SIGTERM","SIGINT"] as const) process.on(signal,()=>{for(const e of accounts.values())e.controller.abort();server.close();});
