import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { serverDoubao } from "../src/runtime/server-doubao";
import { doubaoArgs,doubaoPublicText,parseDoubaoModels,validDoubaoQr } from "../src/runtime/doubao-account-protocol";
import { serverWorkBuddy } from "../src/runtime/server-workbuddy";
import { bindDesktopAI, desktopAI, identifyDesktopAI } from "../src/runtime/desktop-ai";
import { modelChoices, workBuddyModels } from "../src/runtime/ai-cli-models";
import { workBuddyAuth, qwenAuth } from "../src/runtime/ai-cli-auth";
import { cliArgs, cliEvents, cliEnvironment } from "../src/runtime/ai-cli-runner";
import { getDb, closeDb } from "../src/db/schema";
import { getUserAISettings, setUserAISettings } from "../src/services/user-ai-settings";
import { resolveUserChatSettings } from "../src/services/user-chat-settings";
import { callAgentModel } from "../src/agent/model";
import { currentCli } from "../src/services/local-cli";
import ai from "../src/routes/ai";
import reliable from "../src/routes/ai-reliable";
import profiles from "../src/routes/shared-ai-profiles";

const app = new Hono();
const user = "cli-test";
const token = "a".repeat(64);
const config = { enabled: true, tool: "codex", model: "test-model" };
const dir = process.env.ELECTRON_USER_DATA!;
const fixture = path.join(dir, "codex");
const log = path.join(dir, "calls");
const originalPath = process.env.PATH;

test.before(() => {
  assert.equal(process.env.NODE_ENV, "test");
  for (const id of [user, "other"]) getDb().prepare("INSERT INTO users(id,username,passwordHash) VALUES (?,?,?)").run(id,id,"fake");
  process.env.ELECTRON_LOCAL_ACCOUNT_SECRET = "z".repeat(64);
  process.env.NOWEN_DESKTOP_AI_SESSION = token;
  process.env.PATH = dir + path.delimiter + originalPath;
  fs.writeFileSync(fixture, `#!/usr/bin/env node
const fs=require("node:fs");
const args=process.argv.slice(2);
const input=args[0]==="app-server"?"":fs.readFileSync(0,"utf8");
if (process.env.ELECTRON_LOCAL_ACCOUNT_SECRET || process.env.NOWEN_DESKTOP_AI_SESSION || process.env.DB_PATH || args.join(" ").includes("SYNTHETIC")) process.exit(2);
if (args[0] === "app-server") {
  console.log(JSON.stringify({id:1,result:{}}));
  console.log(JSON.stringify({id:2,result:{data:[
    {id:"model-1",model:"model-1",displayName:"Model 1",description:"private"},
    {id:"hidden",hidden:true}, {id:"--bad"}, {id:"model-1"}]}}));
  process.exit(0);
}
if (args[0] === "login") {
  if (args.length === 1) fs.writeFileSync(${JSON.stringify(log + ".signedIn")}, "1");
  console.log("SENSITIVE_DO_NOT_RETURN");
  process.exit(fs.existsSync(${JSON.stringify(log + ".signedIn")}) ? 0 : 1);
}
fs.appendFileSync(${JSON.stringify(log)}, "call\\n");
if (input.includes("FAIL_NOW")) { console.error("PRIVATE_STDERR"); process.exit(1); }
if (input.includes("WAIT_NOW")) setTimeout(()=>{},20000);
else {
  const text = input.includes("agent_fixture") ? '{"calls":[{"name":"draft","arguments":{"text":"OK"}}]}' : "TEST_OK";
  console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));
  console.log(JSON.stringify({type:"turn.completed"}));
}`, { mode: 0o700 });
});

test.after(() => { process.env.PATH = originalPath; closeDb(); });

app.use("*", identifyDesktopAI);
app.use("*", bindDesktopAI);
app.route("/cli", desktopAI);
app.route("/workbuddy-account", serverWorkBuddy);
app.route("/doubao-account", serverDoubao);
app.route("/ai", ai);
app.route("/ai", profiles);
app.route("/reliable", reliable);
app.get("/agent", async c => {
  const settings = resolveUserChatSettings(user);
  assert.equal(currentCli("other"), undefined);
  assert.equal(resolveUserChatSettings(user, true).localCli, undefined);
  const result = await callAgentModel(settings, [{ role: "user", content: "agent_fixture" }],
    [{ type: "function", function: { name: "draft", description: "preview", parameters: {} } }], c.req.raw.signal);
  return c.json(result);
});

function request(url: string, body?: unknown, headers: Record<string,string> = {}, address = "127.0.0.1") {
  return app.request("http://127.0.0.1:3456" + url, {
    method: body === undefined ? "GET" : ["/cli", "/reliable/config-enabled"].includes(url) ? "PUT" : "POST",
    headers: { host: "127.0.0.1:3456", "X-User-Id": user, "X-Nowen-Local-AI": token, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { incoming: { socket: { remoteAddress: address, localPort: 3456 } } });
}

test("rejects non-shell clients, proxies, API tokens, arbitrary tools, switches and paths", async () => {
  for (const headers of [{ "X-Nowen-Local-AI": "" }, { "X-Auth-Mode": "api-token" }, { "X-Forwarded-For": "127.0.0.1" }, { host: "remote" }]) {
    assert.equal((await request("/cli", config, headers)).status, 403);
  }
  assert.equal((await request("/cli", config, {}, "192.168.0.2")).status, 403);
  for (const patch of [{ tool: "bash" }, { model: "--help" }, { path: "/bin/sh" }]) {
    assert.equal((await request("/cli", { ...config, ...patch })).status, 400);
  }
});

test("only public text is shown, full replies never duplicate deltas, no tool permission bypass", () => {
  for (const tool of ["claude", "workbuddy"] as const) {
    let result = "";
    const events = cliEvents(tool, chunk => { result += chunk; });
    for (const delta of [{ type: "thinking_delta", text: "private" }, { type: "text_delta", text: "Hi" }]) {
      events.line(JSON.stringify({ type: "stream_event", event: { delta } }));
    }
    events.line(JSON.stringify({ type: "result", subtype: "success", result: "Hi" }));
    events.finish();
    assert.equal(result, "Hi");
    const args = cliArgs({ ...config, tool });
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.ok(args.includes("--strict-mcp-config"));
    assert.ok(!args.includes("--dangerously-skip-permissions"));
  }
  assert.throws(() => cliEvents("codex", () => {}).finish(), /INCOMPLETE/);
});

test("CLI-only user can write, ask, use structured calls, cancel and return to the unmodified API profile", { skip: process.platform === "win32" }, async () => {
  const previous = getUserAISettings(user);
  assert.equal((await request("/cli", config)).status, 200);
  assert.equal((await request("/cli/test", config)).status, 200);
  assert.equal((await (await request("/cli", undefined, { "X-User-Id": "other" })).json()).config.enabled, false);
  assert.equal((await (await request("/ai/profiles/available?activeOnly=1")).json()).localCli.enabled, true);
  assert.equal((await (await request("/reliable/status")).json()).source, "cli");
  assert.deepEqual((await (await request("/ai/settings")).json()).localCli, { provider: "Codex", model: config.model });
  assert.equal((await (await request("/ai/settings", undefined, { "X-Nowen-Local-AI": "" })).json()).localCli, undefined);
  assert.equal((await (await request("/reliable/status", undefined, { "X-Nowen-Local-AI": "" })).json()).localCli, undefined);
  for (const action of ["title", "polish", "tags"]) {
    const response = await request("/ai/chat", { action, text: "SYNTHETIC" });
    assert.match(await response.text(), /TEST_OK/);
  }
  const ask = await request("/reliable/ask", { mode: "selection", selectedText: "SYNTHETIC", question: "summarize" });
  assert.match(await ask.text(), /TEST_OK/);
  const agent = await (await request("/agent")).json();
  assert.equal(agent.calls[0].function.name, "draft");
  const before = fs.readFileSync(log, "utf8").length;
  const failed = await (await request("/ai/chat", { action: "polish", text: "FAIL_NOW" })).text();
  assert.match(failed, /cliError/);
  assert.doesNotMatch(failed, /PRIVATE_STDERR/);
  assert.equal(fs.readFileSync(log, "utf8").length, before + 5);
  const waiting = (await request("/ai/chat", { action: "polish", text: "WAIT_NOW" })).text();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal((await request("/cli", { ...config, enabled: false })).status, 200);
  assert.match(await waiting, /cliError/);
  assert.deepEqual(getUserAISettings(user), previous);
  assert.equal((await (await request("/reliable/status")).json()).source, "personal");
  setUserAISettings(user, [{ key: "ai_manual_enabled", value: "false" }]);
  assert.equal((await request("/cli", config)).status, 409);
  assert.equal((await request("/cli/test", config)).status, 400);
});

test("desktop CLI login restricts the command and returns only the verified state", { skip: process.platform === "win32" }, async () => {
  const body = { tool: "codex", action: "login" };
  assert.equal((await request("/cli/auth", body, { "X-Nowen-Local-AI": "" })).status, 403);
  assert.equal((await request("/cli/auth", body, { "X-Auth-Mode": "api-token" })).status, 403);
  for (const patch of [{ tool: "bash" }, { action: "logout" }, { url: "https://example.com" }]) {
    assert.equal((await request("/cli/auth", { ...body, ...patch })).status, 400);
  }
  setUserAISettings(user, [{ key: "ai_manual_enabled", value: "true" }]);
  assert.deepEqual(await (await request("/cli/auth", { ...body, action: "status" })).json(), { state: "signedOut" });
  assert.deepEqual(await (await request("/cli/auth", body)).json(), { state: "signedIn" });
});

test("Claude sign-in uses the official command and never includes account details in status", { skip: process.platform === "win32" }, async () => {
  fs.writeFileSync(path.join(dir, "claude"), `#!/usr/bin/env node
const args=process.argv.slice(2).join(" ");
if(args==="auth login")process.exit(0);
if(args!=="auth status --json")process.exit(2);
console.log(JSON.stringify({loggedIn:true,email:"example@example.com"}));`, { mode: 0o700 });
  const response = await request("/cli/auth", { tool: "claude", action: "login" });
  assert.deepEqual(await response.json(), { state: "signedIn" });
});

test("WorkBuddy checks the bound gateway, waits for browser sign-in, and reuses only this library's authorization", async () => {
  const script = path.join(dir, "gateway.cjs");
  fs.writeFileSync(script, `
    const fs=require("node:fs"),http=require("node:http"),path=require("node:path");
    const args=process.argv.slice(2);
    const port=args[args.indexOf("--port")+1];
    const file=path.join(process.env.CODEBUDDY_CONFIG_DIR,"authorized");
    const id=JSON.parse(process.env.ACC_PRODUCT_CONFIG_V3).authentication.id;
    let pending=false;
    http.createServer((req,res)=>{
      if(req.headers.authorization!=="Bearer "+process.env.CODEBUDDY_GATEWAY_PASSWORD ||
          req.headers["x-codebuddy-request"]!=="1" || args[args.indexOf("--auth")+1]!=="password") return res.writeHead(403).end();
      let data;
      if(req.url==="/api/v1/health") data={pid:process.pid};
      if(req.url==="/api/v1/auth/account/status") {
        if(pending) fs.writeFileSync(file,id);
        data={authenticated:fs.existsSync(file)&&fs.readFileSync(file,"utf8")===id,account:{userId:"private"}};
      }
      if(req.url==="/api/v1/auth/account/login" && req.method==="POST") {
        pending=true;
        data={success:true,authUrl:"https://www.workbuddy.cn/login?state=mock"};
      }
      res.end(JSON.stringify({data}));
    }).listen(Number(port), "127.0.0.1");`);
  const program = { file: process.execPath, args: [script], bundled: true };
  const env = cliEnvironment(program, "library1");
  const other = cliEnvironment(program, "library2");
  assert.notEqual(env.ACC_PRODUCT_CONFIG_V3, other.ACC_PRODUCT_CONFIG_V3);
  assert.equal(env.CODEBUDDY_GATEWAY_PASSWORD, undefined);
  const signal = AbortSignal.timeout(15000);
  let opened = 0;
  const open = async (url: string) => { assert.equal(url, "https://www.workbuddy.cn/login?state=mock"); opened++; };
  assert.equal(await workBuddyAuth(program, env, dir, true, signal, open), "signedIn");
  assert.equal(opened, 1);
  assert.equal(await workBuddyAuth(program, cliEnvironment(program, "library1"), dir, false, signal), "signedIn");
  assert.equal(await workBuddyAuth(program, other, dir, false, signal), "signedOut");
  const cancel = new AbortController();
  await assert.rejects(workBuddyAuth(program, other, dir, true, cancel.signal, async () => cancel.abort()), { name: "AbortError" });
  assert.equal(await workBuddyAuth(program, other, dir, false, signal), "signedOut");
});

test("Qwen headless requests turn off recording and refuse an unexpected tool manifest", () => {
  const args = cliArgs({ ...config, tool: "qwen" });
  assert.ok(args.includes("--bare") && args.includes("--no-chat-recording") && args.includes("--exclude-tools"));
  let text = "";
  const events = cliEvents("qwen", chunk => { text += chunk; });
  assert.throws(() => events.line(JSON.stringify({ type: "system", subtype: "init", tools: ["read_file"], mcp_servers: [] })), /CLI_TOOLS_ENABLED/);
  events.line(JSON.stringify({ type: "system", subtype: "init", tools: [], mcp_servers: [] }));
  events.line(JSON.stringify({ type: "result", subtype: "success", result: "OK" }));
  events.finish();
  assert.equal(text, "OK");
});

test("Qwen ACP authorization requests a browser then verifies a session without sending a prompt", async () => {
  const script = path.join(dir, "acp.cjs");
  fs.writeFileSync(script, `
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const {id,method,params}=JSON.parse(line);
      const reply=data=>console.log(JSON.stringify({jsonrpc:"2.0",id,...data}));
      if(method==="initialize") reply({result:{protocolVersion:1}});
      else if(method==="authenticate"&&params.methodId==="qwen-oauth") {
        reply({id:undefined,method:"authenticate/update",params:{_meta:{authUri:"https://chat.qwen.ai/authorize?user_code=fake"}}});
        reply({result:{}});
      } else if(method==="session/new") reply({result:{sessionId:"private"}});
      else process.exit(1);
    });`);
  const program = { file: process.execPath, args: [script], qwen: true };
  const env = cliEnvironment(program, "test-account");
  assert.notEqual(env.HOME, process.env.HOME);
  let count = 0;
  assert.equal(await qwenAuth(program, env, dir, true, AbortSignal.timeout(5000), async url => {
    assert.equal(new URL(url).hostname, "chat.qwen.ai");
    count++;
  }), "signedIn");
  assert.equal(count, 1);
});

test("local model discovery is desktop-only, rejects custom arguments and strips private metadata", { skip: process.platform === "win32" }, async () => {
  const req = { tool: "codex" };
  assert.equal((await request("/cli/models", req, { "X-Nowen-Local-AI": "" })).status, 403);
  assert.equal((await request("/cli/models", req, { "X-Auth-Mode": "api-token" })).status, 403);
  assert.equal((await request("/cli/models", { ...req, args: ["login"] })).status, 400);
  assert.equal((await request("/cli/models", { tool: "unknown" })).status, 400);
  setUserAISettings(user, [{ key: "ai_manual_enabled", value: "true" }]);
  const response = await request("/cli/models", req);
  assert.deepEqual(await response.json(), { models: [{ id: "model-1", name: "Model 1" }] });
});

test("WorkBuddy waits for account models instead of displaying bootstrap defaults", async () => {
  let reads = 0;
  const result = await workBuddyModels(async path => {
    if (path === "auth/account/status") return { authenticated: true };
    assert.equal(path, "model-variants/lite");
    if (++reads === 1) return { models: [{ id: "bootstrap" }] };
    return { models: [{ id: "live", name: "Full", apiKey: "private" }, { id: "paid", disabled: true }] };
  }, AbortSignal.timeout(2000));
  assert.deepEqual(result, [{ id: "live", name: "Full" }]);
  assert.deepEqual(await workBuddyModels(async path => {
    assert.equal(path, "auth/account/status");
    return { authenticated: false };
  }, AbortSignal.timeout(2000)), []);
});

test("model aliases, defaults and unsafe flags are handled across CLI protocols", () => {
  assert.deepEqual(modelChoices("claude", [{ value: "opus[1m]" }, { value: "default" }, { value: "--flag" }]),
    [{ id: "opus[1m]", name: "opus[1m]" }]);
  assert.deepEqual(modelChoices("qwen", [{ modelId: "qwen/max", name: "Qwen" }, { modelId: "bad args" }]),
    [{ id: "qwen/max", name: "Qwen" }]);
  assert.deepEqual(modelChoices("workbuddy", [{ id: "auto" }, { id: "a".repeat(129) }]), []);
});

test("DCC-006: server WorkBuddy official login URL and authorization are account-bound across authenticated web/desktop sessions", async () => {
  const { createServer } = await import("node:http");
  const { userSessionsRepository } = await import("../src/repositories/userSessionsRepository");
  const token = "runner-fixture-"+"a".repeat(48);
  const subjects = new Map<string,boolean>(); let primary="",runModel="";
  const server=createServer((req,res)=>{
    if(req.headers.authorization!=="Bearer "+token){res.writeHead(401).end();return;}
    const [,subject,action]=req.url!.split("/");
    if(!subject||!action){res.writeHead(404).end();return;}
    res.setHeader("Content-Type","application/json");
    if(action==="login" && primary && subjects.size===0){
      userSessionsRepository.revoke("account-expired");
      res.end(JSON.stringify({state:"signedIn"}));return;
    }
    if(action==="login"){primary=subject;subjects.set(subject,false);res.end(JSON.stringify({state:"pending",authUrl:"https://www.workbuddy.cn/login?test=synthetic"}));}
    else if(action==="status"){res.end(JSON.stringify({state:subjects.get(subject)?"signedIn":"signedOut"}));}
    else if(action==="models"){if(!subjects.get(subject)){res.writeHead(409).end();return;}res.end(JSON.stringify({models:[{id:"fixture-model",name:"Fixture Model"}]}));}
    else if(action==="logout"){subjects.delete(subject);res.end(JSON.stringify({state:"signedOut"}));}
    else if(action==="run"){if(!subjects.get(subject)){res.writeHead(409).end();return;}let input="";req.on("data",chunk=>input+=chunk);req.on("end",()=>{runModel=JSON.parse(input).model;res.end('{"text":"ACCOUNT_OK"}\n{"done":true}\n');});}
    else res.writeHead(404).end();
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const port=(server.address() as import("node:net").AddressInfo).port;
  process.env.NOWEN_WORKBUDDY_RUNNER_URL="http://127.0.0.1:"+port;
  process.env.NOWEN_WORKBUDDY_RUNNER_TOKEN=token;
  const web={"X-Nowen-Local-AI":"","X-Session-Id":"account-web"};
  const mobile={"X-Nowen-Local-AI":"","X-Session-Id":"account-mobile","X-Nowen-Client":"android"};
  const remoteDesktop={"X-Nowen-Local-AI":"","X-Session-Id":"account-desktop"};
  const other={"X-Nowen-Local-AI":"","X-Session-Id":"account-other","X-User-Id":"other"};
  for(const id of ["account-web","account-desktop","account-mobile","account-expired"])userSessionsRepository.create({id,userId:user,ip:"",userAgent:""});
  userSessionsRepository.create({id:"account-other",userId:"other",ip:"",userAgent:""});
  setUserAISettings(user,[{key:"ai_manual_enabled",value:"true"}]);
  try{
    assert.equal((await request("/workbuddy-account/login",{}, {...web,"X-Auth-Mode":"api-token"})).status,403);
    const login=await (await request("/workbuddy-account/login",{},web)).json();
    assert.equal(login.authUrl,"https://www.workbuddy.cn/login?test=synthetic");
    assert.equal((await request("/workbuddy-account/enable",{},web)).status,409);
    subjects.set(primary,true);
    assert.equal((await request("/workbuddy-account/enable",{},web)).status,200);
    assert.equal((await (await request("/workbuddy-account",undefined,remoteDesktop)).json()).enabled,true);
    assert.equal((await (await request("/workbuddy-account",undefined,other)).json()).enabled,false);
    assert.equal((await request("/workbuddy-account/models",undefined,other)).status,503);
    const catalog=await (await request("/workbuddy-account/models",undefined,remoteDesktop)).json();
    assert.deepEqual(catalog.models,[{id:"fixture-model",name:"Fixture Model"}]);
    assert.equal((await request("/workbuddy-account/model",{model:"unlisted"},web)).status,422);
    assert.equal((await request("/workbuddy-account/model",{model:"fixture-model"},web)).status,200);
    assert.equal((await (await request("/workbuddy-account",undefined,remoteDesktop)).json()).model,"fixture-model");

    assert.match(await (await request("/ai/chat",{action:"polish",text:"SYNTHETIC"},remoteDesktop)).text(),/ACCOUNT_OK/);
    const remoteStatus=await (await request("/reliable/status",undefined,remoteDesktop)).json();
    assert.equal(remoteStatus.source,"cli");assert.equal(remoteStatus.serverWorkBuddy,true);assert.equal(runModel,"fixture-model");
    assert.match(await (await request("/ai/chat",{action:"polish",text:"SYNTHETIC"},{"X-Session-Id":"account-desktop"})).text(),/ACCOUNT_OK/);
    assert.equal((await request("/cli/auth",{tool:"workbuddy",action:"login"},mobile)).status,403);
    assert.equal((await (await request("/workbuddy-account",undefined,mobile)).json()).model,"fixture-model");
    assert.match(await (await request("/reliable/ask",{mode:"selection",selectedText:"SYNTHETIC",question:"summarize"},mobile)).text(),/ACCOUNT_OK/);
    assert.equal((await request("/workbuddy-account/logout",{},remoteDesktop)).status,200);
    assert.equal((await (await request("/workbuddy-account",undefined,web)).json()).enabled,false);
    assert.equal((await (await request("/workbuddy-account",undefined,mobile)).json()).enabled,false);
    assert.equal(subjects.has(primary),false);assert.equal((await (await request("/workbuddy-account",undefined,web)).json()).model,"");
    assert.equal((await request("/workbuddy-account/login",{}, {...web,"X-Session-Id":"account-expired"})).status,403);
    assert.equal((await (await request("/workbuddy-account",undefined,web)).json()).enabled,false);
  }finally{
    delete process.env.NOWEN_WORKBUDDY_RUNNER_URL;delete process.env.NOWEN_WORKBUDDY_RUNNER_TOKEN;server.close();
    setUserAISettings(user,[{key:"ai_server_workbuddy_enabled",value:"false"}]);
  }
});

test("Doubao text-only arguments and output reject tool calls, unknown output, and untrusted QR",()=>{
  assert.deepEqual(doubaoArgs("fixture"),["-p","-","--permission-mode","ask_always","--output-format","stream-json","--model","fixture"]);
  assert.equal(doubaoPublicText('{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"OK"}}}\n{"type":"result","subtype":"success"}'),"OK");
  assert.throws(()=>doubaoPublicText('{"type":"assistant","message":{"content":[{"type":"tool_use","name":"read_file"}]}}\n{"type":"result","result":"secret"}'),/TOOLS_FORBIDDEN/);
  assert.throws(()=>doubaoPublicText('{"type":"assistant","message":{"content":[{"type":"text","text":"partial"}]}}'),/INCOMPLETE/);
  assert.equal(validDoubaoQr("https://example.test/qr.png"),false);
  assert.deepEqual(parseDoubaoModels('{"models":[{"model_id":"fixture","display_name":"Fixture"}]}'),[{id:"fixture",name:"Fixture"}]);
});
test("Doubao web QR requires an authenticated session, cannot enable a failed login, and only switches on explicit success",async()=>{
  const {createServer}=await import("node:http");
  const {userSessionsRepository}=await import("../src/repositories/userSessionsRepository");
  const token="doubao-test-"+"x".repeat(48),png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2xUAAAAAASUVORK5CYII=";
  let state="failed",subject="",selected="";
  const server=createServer((req,res)=>{
    if(req.headers.authorization!=="Bearer "+token){res.writeHead(401).end();return;}
    const [,id,action]=req.url!.split("/");
    res.setHeader("Content-Type","application/json");
    if(action==="login"){subject=id;res.end(JSON.stringify(state==="failed"?{state,code:"DOUBAO_AUTH_UNAVAILABLE"}:{state:"pending",qr:png}));}
    else if(action==="status"){res.end(JSON.stringify({available:true,state:id===subject?state:"signedOut",...(state==="pending"&&id===subject?{qr:png}:{})}));}
    else if(action==="models"&&id===subject&&state==="signedIn")res.end(JSON.stringify({models:[{id:"fixture-doubao",name:"Fixture Doubao"}]}));
    else if(action==="run"&&id===subject&&state==="signedIn"){let input="";req.on("data",chunk=>input+=chunk);req.on("end",()=>{selected=JSON.parse(input).model;res.end('{"text":"DOUBAO_OK"}\n{"done":true}\n');});}
    else if(action==="logout"&&id===subject){state="signedOut";res.end(JSON.stringify({state}));}
    else res.writeHead(403).end();
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  process.env.NOWEN_DOUBAO_RUNNER_URL="http://127.0.0.1:"+(server.address() as import("node:net").AddressInfo).port;
  process.env.NOWEN_DOUBAO_RUNNER_TOKEN=token;
  const web={"X-Nowen-Local-AI":"","X-Session-Id":"doubao-web"},other={"X-Nowen-Local-AI":"","X-User-Id":"other","X-Session-Id":"doubao-other"};
  userSessionsRepository.create({id:"doubao-web",userId:user,ip:"",userAgent:""});
  userSessionsRepository.create({id:"doubao-other",userId:"other",ip:"",userAgent:""});
  setUserAISettings(user,[{key:"ai_manual_enabled",value:"true"},{key:"ai_server_workbuddy_enabled",value:"false"}]);
  try{
    assert.equal((await request("/doubao-account/login",{}, {...web,"X-Auth-Mode":"api-token"})).status,403);
    assert.equal((await (await request("/doubao-account/login",{},web)).json()).code,"DOUBAO_AUTH_UNAVAILABLE");
    assert.equal((await request("/doubao-account/enable",{},web)).status,409);
    state="pending";assert.equal((await (await request("/doubao-account/login",{},web)).json()).qr,png);
    assert.equal((await (await request("/doubao-account",undefined,other)).json()).qr,undefined);
    assert.equal((await request("/doubao-account/enable",{},web)).status,409);
    state="signedIn";
    await request("/doubao-account/login",{},web);
    assert.equal((await (await request("/doubao-account",undefined,web)).json()).enabled,false);
    assert.equal((await request("/doubao-account/enable",{},web)).status,200);
    assert.equal((await request("/doubao-account/model",{model:"wrong"},web)).status,422);
    assert.equal((await request("/doubao-account/model",{model:"fixture-doubao"},web)).status,200);
    assert.match(await (await request("/ai/chat",{action:"polish",text:"synthetic fixture"},web)).text(),/DOUBAO_OK/);
    const mobile={...web,"X-Session-Id":"doubao-mobile","X-Nowen-Client":"ios"};
    userSessionsRepository.create({id:"doubao-mobile",userId:user,ip:"",userAgent:""});
    assert.equal((await (await request("/doubao-account",undefined,mobile)).json()).model,"fixture-doubao");
    assert.match(await (await request("/ai/chat",{action:"polish",text:"synthetic fixture"},mobile)).text(),/DOUBAO_OK/);
    assert.equal(selected,"fixture-doubao");
    assert.equal((await (await request("/reliable/status",undefined,web)).json()).serverDoubao,true);
    assert.equal((await request("/doubao-account/logout",{},web)).status,200);
    assert.equal((await (await request("/doubao-account",undefined,web)).json()).enabled,false);
  }finally{delete process.env.NOWEN_DOUBAO_RUNNER_URL;delete process.env.NOWEN_DOUBAO_RUNNER_TOKEN;server.close();setUserAISettings(user,[{key:"ai_server_doubao_enabled",value:"false"}]);}
});
