import { AsyncLocalStorage } from "node:async_hooks";
import type { AISettings, CallAIOptions } from "./ai-client";

export type CliTool = "codex" | "claude" | "workbuddy" | "qwen" | "doubao";
export type CliConfig = { enabled: boolean; tool: CliTool; model: string };
export const cliNames = { codex: "Codex", claude: "Claude Code", workbuddy: "WorkBuddy", qwen: "Qwen Code", doubao:"豆包" };
export type CliRun = (messages: unknown[], options: CallAIOptions, emit: (text: string) => void) => Promise<void>;
export type CliBinding = { userId: string; config: CliConfig; run: CliRun; location?: "server" | "desktop" };

// A capability scoped to a trusted local request. Never serialize it into an AI profile.
const lifetimes = new Map<string, AbortController>();
export function desktopAILifetime(userId: string) {
  let controller = lifetimes.get(userId);
  if (!controller) {
    controller = new AbortController();
    lifetimes.set(userId, controller);
  }
  return controller.signal;
}

export function cancelDesktopAI(userId: string) {
  lifetimes.get(userId)?.abort();
  lifetimes.delete(userId);
}

export function shutdownDesktopAI() {
  for (const userId of lifetimes.keys()) cancelDesktopAI(userId);
}

export const localCliScope = new AsyncLocalStorage<CliBinding>();
export function currentCli(userId: string) {
  const binding = localCliScope.getStore();
  return binding?.userId === userId ? binding : undefined;
}

export function cliSettings(userId: string, personal: AISettings): AISettings | undefined {
  const binding = currentCli(userId);
  if (!binding?.config.enabled) return;
  const { tool, model } = binding.config;
  return {
    ...personal, ai_provider: cliNames[tool], ai_model: model || "auto",
    ai_api_url: "cli://" + tool, ai_api_key: "", ai_custom_headers: "",
    localCli: binding.run,
  };
}

export async function cliChatResponse(run: CliRun, messages: unknown[], options: CallAIOptions, stream: boolean) {
  if (!stream) {
    let content = "";
    await run(messages, options, text => { content += text; });
    return Response.json({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
  }
  const cancel = new AbortController();
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const signal = options.signal ? AbortSignal.any([options.signal, cancel.signal]) : cancel.signal;
      void run(messages, { ...options, signal }, text => {
        const data = JSON.stringify({ choices: [{ delta: { content: text } }] });
        controller.enqueue(encoder.encode("data: " + data + "\n\n"));
      }).then(() => {
        if (cancel.signal.aborted) return;
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }, error => controller.error(error));
    },
    cancel() { cancel.abort(); },
  }), { headers: { "content-type": "text/event-stream" } });
}
