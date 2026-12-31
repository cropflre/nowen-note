import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { CliTool } from "../services/local-cli";
import { cliEnvironment, findCli, stopCliProcess, type Program } from "./ai-cli-runner";

type State = "signedIn" | "signedOut" | "unknown" | "unsupported" | "failed" | "timeout" | "busy";
const running = new Set<CliTool>();
const options = { detached: process.platform !== "win32", windowsHide: true, shell: false };

// These two CLIs open the system browser and own their OAuth callbacks and storage.
// Ignore stderr entirely and only parse the boolean from Claude's status JSON.
async function commandAuth(tool: "codex" | "claude", program: Program, env: NodeJS.ProcessEnv,
  cwd: string, login: boolean, signal: AbortSignal): Promise<State> {
  const run = (args: string[], readStatus = false) => new Promise<State>((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(program.file, [...program.args, ...args], {
      ...options, cwd, env, stdio: ["ignore", readStatus ? "pipe" : "ignore", "ignore"],
    });
    let output = "";
    child.stdout?.on("data", data => { if (output.length < 8192) output += data; });
    const stop = () => stopCliProcess(child);
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", reject);
    child.once("close", code => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) return reject(signal.reason);
      if (readStatus) {
        try {
          const result = JSON.parse(output);
          if (result.loggedIn === false) return resolve("signedOut");
          if (result.loggedIn === true && code === 0) return resolve("signedIn");
        } catch { /* Incompatible status format. Do not return CLI output. */ }
        return resolve("unknown");
      }
      resolve(code === 0 ? "signedIn" : code === 1 ? "signedOut" : "unknown");
    });
  });
  if (login && await run(tool === "codex" ? ["login"] : ["auth", "login"]) !== "signedIn") return "failed";
  return tool === "codex" ? run(["login", "status"]) : run(["auth", "status", "--json"], true);
}

function loopbackPort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => address && typeof address !== "string" ? resolve(address.port) : reject());
    });
  });
}

// Browser URLs can contain transient login identifiers. Keep them out of the
// renderer, API responses, logs, and the command line.
async function openCliLogin(url: string, signal: AbortSignal) {
  const id = randomUUID();
  if (!process.send || !process.connected) throw new Error("Desktop unavailable");
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  timeout.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const finish = (ok: boolean) => {
      process.off("message", receive);
      timeout.removeEventListener("abort", abort);
      if (ok) resolve();
      else reject(new Error("Browser unavailable"));
    };
    const abort = () => finish(false);
    const receive = (message: any) => {
      if (message?.type === "local-cli-login-result" && message.id === id) finish(message.ok === true);
    };
    timeout.addEventListener("abort", abort, { once: true });
    process.on("message", receive);
    process.send!({ type: "local-cli-login", id, url }, error => { if (error) finish(false); });
  });
}

export async function withWorkBuddyGateway<T>(program: Program, env: NodeJS.ProcessEnv, cwd: string,
  signal: AbortSignal, use: (call: (path: string, post?: boolean) => Promise<any>, active: AbortSignal) => Promise<T>): Promise<T | "unsupported"> {
  if (!program.bundled) return "unsupported";
  const port = await loopbackPort();
  const password = randomBytes(32).toString("hex");
  signal.throwIfAborted();
  const child = spawn(program.file, [...program.args, "--serve", "--host", "127.0.0.1", "--port", String(port),
    "--auth", "password", "--tools", "", "--strict-mcp-config", "--permission-mode", "dontAsk"], {
    ...options, cwd, env: { ...env, CODEBUDDY_GATEWAY_PASSWORD: password }, stdio: "ignore",
  });
  const stopped = new AbortController();
  child.once("error", () => stopped.abort());
  child.once("exit", () => stopped.abort());
  const active = AbortSignal.any([signal, stopped.signal]);
  const call = async (path: string, post = false) => {
    const res = await fetch("http://127.0.0.1:" + port + "/api/v1/" + path, {
      signal: AbortSignal.any([active, AbortSignal.timeout(post ? 30000 : 5000)]), redirect: "error",
      headers: { "Content-Type": "application/json", "X-CodeBuddy-Request": "1", Authorization: "Bearer " + password },
      method: post ? "POST" : "GET", body: post ? "{}" : undefined,
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("WorkBuddy unavailable");
    const json = await res.json();
    return json.data ?? json;
  };
  try {
    const startup = AbortSignal.any([active, AbortSignal.timeout(15000)]);
    while (true) {
      const health = await call("health").catch(() => undefined);
      if (health !== undefined) {
        if (!health || health.pid !== child.pid) return "unsupported";
        break;
      }
      await delay(200, undefined, { signal: startup });
    }
    return await use(call, active);
  } finally {
    stopCliProcess(child);
  }
}

export async function workBuddyAuth(program: Program, env: NodeJS.ProcessEnv, cwd: string,
  login: boolean, signal: AbortSignal, open = openCliLogin): Promise<State> {
  return withWorkBuddyGateway<State>(program, env, cwd, signal, async (call, active) => {
    let state = await call("auth/account/status");
    if (typeof state?.authenticated !== "boolean" || state.unavailable) return "unsupported";
    if (state.authenticated) return "signedIn";
    if (!login) return "signedOut";
    const result = await call("auth/account/login", true);
    if (!result) return "unsupported";
    if (result.loginError || !result.success) return "failed";
    if (result.authUrl) await open(result.authUrl, active);
    do {
      await delay(1000, undefined, { signal: active });
      state = await call("auth/account/status");
      if (state?.authenticated === true) return "signedIn";
    } while (state?.loginPending && !state.loginError);
    return "failed";
  });
}

// Qwen Code 0.35 removed its "auth" subcommand. Its ACP service can still
// complete official browser authorization. Never send a prompt to check status.
export async function qwenAuth(program: Program, env: NodeJS.ProcessEnv, cwd: string,
  login: boolean, signal: AbortSignal, open = openCliLogin, onSession?: (session: any) => void): Promise<State> {
  signal.throwIfAborted();
  const child = spawn(program.file, [...program.args, "--safe-mode", "--acp", "--no-chat-recording"], {
    ...options, cwd, env, stdio: ["pipe", "pipe", "ignore"],
  });
  const stop = () => stopCliProcess(child);
  child.stdin.on("error", stop);
  child.once("error", stop);
  signal.addEventListener("abort", stop, { once: true });
  const send = (id: number, method: string, params: object) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  const lines = createInterface({ input: child.stdout });
  let opened = false;
  try {
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    for await (const line of lines) {
      signal.throwIfAborted();
      const event = JSON.parse(line);
      if (event.id === 1) {
        if (event.result?.protocolVersion !== 1) return "unsupported";
        if (login) send(2, "authenticate", { methodId: "qwen-oauth" });
        else send(3, "session/new", { cwd, mcpServers: [] });
      } else if (login && event.method === "authenticate/update" && event.params?._meta?.authUri && !opened) {
        opened = true;
        await open(event.params._meta.authUri, signal);
      } else if (login && event.id === 2) {
        if (event.error) return "failed";
        send(3, "session/new", { cwd, mcpServers: [] });
      } else if (event.id === 3) {
        if (event.result?.sessionId) {
          onSession?.(event.result);
          return "signedIn";
        }
        return event.error?.code === -32000 ? "signedOut" : "unknown";
      }
    }
    signal.throwIfAborted();
    return "unsupported";
  } finally {
    lines.close();
    signal.removeEventListener("abort", stop);
    stop();
  }
}

export async function cliAuth(tool: CliTool, action: "status" | "login", scope: string, request: AbortSignal): Promise<State> {
  if(tool==="doubao")return "unsupported";
  if (running.has(tool)) return "busy";
  const program = findCli(tool);
  if (!program) return "unsupported";
  const login = action === "login";
  const timeout = AbortSignal.timeout(login ? 180000 : 20000);
  const signal = AbortSignal.any([request, timeout]);
  let cwd: string | undefined;
  running.add(tool);
  try {
    cwd = mkdtempSync(join(tmpdir(), "nowen-auth-"));
    const env = cliEnvironment(program, scope);
    if (tool === "qwen") return await qwenAuth(program, env, cwd, login, signal);
    return tool === "workbuddy"
      ? await workBuddyAuth(program, env, cwd, login, signal)
      : await commandAuth(tool, program, env, cwd, login, signal);
  } catch {
    return timeout.aborted ? "timeout" : login ? "failed" : "unknown";
  } finally {
    running.delete(tool);
    if (cwd) { try { rmSync(cwd, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}
