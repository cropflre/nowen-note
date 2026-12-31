import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type { CliTool } from "../services/local-cli";
import { qwenAuth, withWorkBuddyGateway } from "./ai-cli-auth";
import { cliEnvironment, findCli, stopCliProcess, type Program } from "./ai-cli-runner";

type Model = { id: string; name: string };
// Same validation for discovery and saved overrides, including Claude's [1m] aliases.
export const modelId = /^(?=.{1,128}$)[a-zA-Z0-9][a-zA-Z0-9._:/+-]*(?:\[1m\])?$/;

export function modelChoices(tool: CliTool, rows: unknown): Model[] {
  const result = new Map<string, Model>();
  if (!Array.isArray(rows)) return [];
  for (const row of rows) {
    if (!row || row.hidden || row.disabled) continue;
    const id = typeof row === "string" ? row : tool === "codex" ? row.model ?? row.id
      : tool === "claude" ? row.value : tool === "qwen" ? row.modelId ?? row.value : row.id;
    if (typeof id !== "string" || !modelId.test(id) || result.has(id) || id === "default" || id === "auto") continue;
    const label = row.displayName ?? row.name;
    const name = typeof label === "string" && label.length <= 120 ? label.trim() || id : id;
    result.set(id, { id, name });
    if (result.size >= 256) break;
  }
  return [...result.values()];
}

// WorkBuddy initially returns its bundled defaults. Wait for the authenticated
// catalog to replace them. Keep a bounded fallback for older/offline clients.
export async function workBuddyModels(call: (path: string) => Promise<any>, signal: AbortSignal) {
  if ((await call("auth/account/status"))?.authenticated !== true) return [];
  const read = async () => modelChoices("workbuddy", (await call("model-variants/lite"))?.models);
  const first = await read();
  const initial = JSON.stringify(first);
  for (let attempt = 0; attempt < 10; attempt++) {
    await delay(500, undefined, { signal });
    const next = await read();
    if (next.length && JSON.stringify(next) !== initial) return next;
  }
  return first;
}

// Only initialize the official CLI protocol. No conversation, note, or prompt
// goes to the child. Only model IDs and short labels leave this module.
async function protocolModels(tool: "codex" | "claude", program: Program, env: NodeJS.ProcessEnv,
  cwd: string, signal: AbortSignal): Promise<Model[]> {
  const args = tool === "codex" ? ["app-server", "--listen", "stdio://"] :
    ["--safe-mode", "--print", "--input-format", "stream-json", "--output-format", "stream-json",
      "--verbose", "--tools", "", "--strict-mcp-config", "--permission-mode", "dontAsk", "--no-session-persistence"];
  const child = spawn(program.file, [...program.args, ...args], {
    cwd, env, shell: false, detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const stop = () => stopCliProcess(child);
  child.once("error", stop);
  child.stdin.on("error", stop);
  signal.addEventListener("abort", stop, { once: true });
  const send = (payload: object) => child.stdin.write(JSON.stringify(payload) + "\n");
  const lines = createInterface({ input: child.stdout });
  try {
    if (tool === "codex") {
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "nowen_note", title: "Nowen Note", version: "1.0.0" } } });
    } else {
      send({ type: "control_request", request_id: "nowen", request: { subtype: "initialize" } });
    }
    const models: unknown[] = [];
    let page = 0;
    for await (const line of lines) {
      signal.throwIfAborted();
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.error) return [];
      if (tool === "claude") {
        if (event.type === "control_response" && event.response?.request_id === "nowen") {
          return modelChoices(tool, event.response.response?.models);
        }
      } else if (event.id === page + 1) {
        if (page === 0) send({ method: "initialized" });
        else {
          if (!Array.isArray(event.result?.data)) return [];
          models.push(...event.result.data);
          if (!event.result.nextCursor || page >= 3) return modelChoices(tool, models);
        }
        const cursor = page ? event.result.nextCursor : undefined;
        page++;
        send({ id: page + 1, method: "model/list", params: { limit: 100, cursor } });
      }
    }
    return [];
  } finally {
    lines.close();
    signal.removeEventListener("abort", stop);
    stop();
  }
}

const inFlight = new Set<string>();
export async function cliModels(tool: CliTool, scope: string, request: AbortSignal): Promise<Model[]> {
  if(tool==="doubao")return [];
  const program = findCli(tool);
  const key = scope + ":" + tool;
  if (!program || inFlight.has(key)) return [];
  const signal = AbortSignal.any([request, AbortSignal.timeout(20000)]);
  signal.throwIfAborted();
  const cwd = mkdtempSync(join(tmpdir(), "nowen-models-"));
  inFlight.add(key);
  try {
    const env = cliEnvironment(program, scope);
    if (tool === "workbuddy") {
      const list = await withWorkBuddyGateway(program, env, cwd, signal, workBuddyModels);
      return list === "unsupported" ? [] : list;
    }
    if (tool === "qwen") {
      let choices: Model[] = [];
      await qwenAuth(program, env, cwd, false, signal, undefined, session => {
        choices = modelChoices(tool, session.models?.availableModels);
        if (!choices.length) {
          const group = session.configOptions?.find((o: any) => o.category === "model" || o.id === "model");
          choices = modelChoices(tool, group?.options?.flatMap((o: any) => o.options ?? [o]));
        }
      });
      return choices;
    }
    return await protocolModels(tool, program, env, cwd, signal);
  } finally {
    inFlight.delete(key);
    try { rmSync(cwd, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
