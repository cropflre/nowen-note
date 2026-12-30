import { chatRequestPolicy } from "../services/ollama-options";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { aiOutboundFetch } from "../services/ai-outbound-fetch.js";
import type { AISettings } from "../services/ai-client.js";
import { buildAIHeaders, hasAIAuth } from "../services/ai-provider-config.js";
import { resolveUserChatSettings } from "../services/user-chat-settings.js";
import { requestRemoteSharedChat } from "../services/remote-shared-ai.js";
import { redactSharedAIResponse } from "../services/shared-ai-response.js";

const evidence = new Map<string, { toolCalling: boolean; streaming: boolean; checkedAt: number }>();
const configurationKey = (settings: AISettings) => createHash("sha256").update(JSON.stringify(settings)).digest("hex");
export function agentModelCapabilities(settings: AISettings) {
  if (settings.ai_provider === "anthropic" && !settings.ai_remote_shared) return { chat: true, toolCalling: false, streaming: true, structuredOutput: "unverified", embedding: false, vision: "unverified", reasoning: "unverified", contextWindow: null };
  const observed = evidence.get(configurationKey(settings));
  return { chat: true, toolCalling: observed && Date.now() - observed.checkedAt < 3600000 ? observed.toolCalling : "unverified", streaming: observed?.streaming ?? "unverified", structuredOutput: "unverified", embedding: "unverified", vision: "unverified", reasoning: "unverified", contextWindow: null };
}
const callSchema = z.object({ id: z.string().min(1).max(200), type: z.literal("function"), function: z.object({ name: z.string().max(100), arguments: z.string().max(100_000) }) });
export type ToolCall = z.infer<typeof callSchema>;
export interface ToolDefinition { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface AgentMessage { role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }

/** Match the existing AI routes: local providers may run without an API key. */
export function agentModelConfigured(settings: AISettings): boolean {
  return Boolean(settings.ai_api_url.trim() && settings.ai_model.trim()
    && hasAIAuth(settings));
}

/** Incremental SSE parsing keeps separate indices and concatenates only protocol argument deltas. */
export async function readAgentResponse(response: Response, signal?: AbortSignal): Promise<any> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("MODEL_REQUEST_FAILED");
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  const streaming = response.headers.get("content-type")?.includes("text/event-stream");
  const decoder = new TextDecoder();
  let buffer = "", total = 0, done = false, usage: unknown;
  const calls = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>();
  const consume = (line: string) => {
    if (!line.startsWith("data:")) return;
    const value = line.slice(5).trim();
    if (!value) return;
    if (value === "[DONE]") { done = true; return; }
    const event = JSON.parse(value);
    if (event.usage) usage = event.usage;
    for (const delta of event.choices?.[0]?.delta?.tool_calls || []) {
      if (!Number.isInteger(delta.index) || delta.index < 0 || delta.index >= 12) throw new Error("INVALID_TOOL_CALL");
      const call = calls.get(delta.index) || { id: "", type: "function", function: { name: "", arguments: "" } };
      if (delta.id) call.id += delta.id;
      if (delta.type && delta.type !== "function") throw new Error("INVALID_TOOL_CALL");
      if (delta.function?.name) call.function.name += delta.function.name;
      if (delta.function?.arguments) call.function.arguments += delta.function.arguments;
      calls.set(delta.index, call);
    }
  };
  try {
    signal?.throwIfAborted();
    while (true) {
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > 400_000) throw new Error("MODEL_OUTPUT_LIMIT");
      buffer += decoder.decode(chunk.value, { stream: true });
      if (streaming) {
        let end: number;
        while (!done && (end = buffer.indexOf("\n")) >= 0) { consume(buffer.slice(0, end).replace(/\r$/, "")); buffer = buffer.slice(end + 1); }
        if (done) { buffer = ""; break; }
      }
    }
    buffer += decoder.decode();
    if (!streaming) return JSON.parse(buffer);
    if (buffer.trim()) consume(buffer);
    if (!done) throw new Error("MODEL_REQUEST_FAILED");
    return { choices: [{ message: { tool_calls: [...calls.entries()].sort(([a], [b]) => a - b).map(([, value]) => value) } }], usage };
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error("MODEL_TIMEOUT"), { code: "MODEL_TIMEOUT", name: "TimeoutError" });
    throw error;
  } finally { signal?.removeEventListener("abort", abort); void reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** Separate from legacy text extraction: tool arguments are never interpreted as Markdown. */
export async function callAgentModel(settings: AISettings, messages: AgentMessage[], tools: ToolDefinition[], signal: AbortSignal) {
  if (settings.shared_ai_user_id) settings = resolveUserChatSettings(settings.shared_ai_user_id);
  if (!agentModelConfigured(settings)) throw Object.assign(new Error("AI_NOT_CONFIGURED"), { code: "AI_NOT_CONFIGURED", status: 400 });
  if (settings.ai_provider === "anthropic" && !settings.ai_remote_shared) throw new Error("TOOL_CALLING_UNSUPPORTED");
  if (settings.localCli) {
    // The CLI only proposes calls. The existing agent owns validation, permissions and execution.
    const instructions = "Return only JSON {\"calls\":[{\"name\":\"tool name\",\"arguments\":{}}]}. Choose one or more of the following Nowen tools. Do not execute them. ";
    let text = "";
    await settings.localCli([{ role: "system", content: instructions + JSON.stringify(tools) }, ...messages],
      { signal, timeout_ms: 45_000, response_format: { type: "json_object" } }, delta => { text += delta; });
    if (text.length > 400_000) throw new Error("MODEL_OUTPUT_LIMIT");
    let result: unknown;
    try { result = JSON.parse(text); } catch { throw new Error("INVALID_TOOL_CALL"); }
    const proposed = z.object({ calls: z.array(z.object({
      name: z.string().refine(name => tools.some(tool => tool.function.name === name)),
      arguments: z.record(z.string(), z.unknown()),
    }).strict()).min(1).max(12) }).strict().safeParse(result);
    if (!proposed.success) throw new Error("INVALID_TOOL_CALL");
    const calls = proposed.data.calls.map(call => callSchema.parse({
      id: randomUUID(), type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }));
    return { calls, usage: null };
  }
  // DeepSeek rejects required tool_choice in thinking mode. Select by provider
  // or official endpoint, never by a guessed model-name capability.
  const host = new URL(settings.ai_api_url).hostname;
  const deepseek = settings.ai_provider === "deepseek" || host === "api.deepseek.com";
  const bailian = ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com", "dashscope-us.aliyuncs.com"].includes(host) || host.endsWith(".maas.aliyuncs.com");
  const policy = chatRequestPolicy(settings, 45_000);
  const deadline = new AbortController();
  const abort = () => deadline.abort(signal.reason);
  if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => deadline.abort(new DOMException("Model deadline exceeded", "TimeoutError")), policy.timeoutMs);
  const requestSignal = deadline.signal;
  try {
    const body = { ...policy.fields, model: settings.ai_model, messages, tools, tool_choice: "required", stream: true, max_tokens: 4096, ...(bailian ? { enable_thinking: false } : deepseek ? { thinking: { type: "disabled" } } : {}) };
    const rawResponse = settings.ai_remote_shared
      ? await requestRemoteSharedChat(settings, { messages, tools, tool_choice: "required", stream: true, max_tokens: 4096 }, requestSignal)
      : await aiOutboundFetch(`${settings.ai_api_url.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: buildAIHeaders(settings.ai_provider, settings.ai_api_key, settings.ai_custom_headers),
      body: JSON.stringify(body),
      signal: requestSignal,
      redirect: "error",
    });
    if (!rawResponse.ok) { void rawResponse.body?.cancel().catch(() => undefined); throw new Error(rawResponse.status === 400 || rawResponse.status === 422 ? "TOOL_CALLING_UNSUPPORTED" : "MODEL_REQUEST_FAILED"); }
    const response = settings.shared_ai_user_id && !settings.ai_remote_shared ? await redactSharedAIResponse(rawResponse, settings) : rawResponse;
    const data = await readAgentResponse(response, requestSignal);
    const calls = z.array(callSchema).min(1).max(12).safeParse(data?.choices?.[0]?.message?.tool_calls);
    if (evidence.size >= 256) evidence.delete(evidence.keys().next().value!);
    evidence.set(configurationKey(settings), { toolCalling: calls.success, streaming: response.headers.get("content-type")?.includes("text/event-stream") || false, checkedAt: Date.now() });
    if (!calls.success) throw new Error("TOOL_CALLING_UNSUPPORTED");
    if (new Set(calls.data.map(c => c.id)).size !== calls.data.length) throw new Error("INVALID_TOOL_CALL");
    return { calls: calls.data, usage: Number.isSafeInteger(data.usage?.total_tokens) && data.usage.total_tokens >= 0 ? data.usage.total_tokens : null };
  } catch (error) {
    if (requestSignal.aborted) throw Object.assign(new Error("MODEL_TIMEOUT"), { code: "MODEL_TIMEOUT", name: "TimeoutError" });
    throw error;
  } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
}
