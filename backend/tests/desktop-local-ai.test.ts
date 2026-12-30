import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { bindDesktopAI, desktopAI, identifyDesktopAI } from "../src/runtime/desktop-ai";
import { cliArgs, cliEvents } from "../src/runtime/ai-cli-runner";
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
const input=fs.readFileSync(0,"utf8");
const args=process.argv.slice(2);
if (process.env.ELECTRON_LOCAL_ACCOUNT_SECRET || process.env.NOWEN_DESKTOP_AI_SESSION || process.env.DB_PATH || args.join(" ").includes("SYNTHETIC")) process.exit(2);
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
