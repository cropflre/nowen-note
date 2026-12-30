import { z } from "zod";
import type { AISettings } from "./ai-client";

export const ollamaOptionsSchema = z.object({
  thinking: z.enum(["default", "off", "on"]).default("default"),
  timeoutSeconds: z.number().int().min(30).max(300).default(120),
}).strict();

export type OllamaOptions = z.infer<typeof ollamaOptionsSchema>;

export function parseOllamaOptions(input: unknown): OllamaOptions {
  const result = ollamaOptionsSchema.safeParse(input);
  if (!result.success) throw new Error("Ollama 思考模式无效或请求超时不在 30～300 秒范围内");
  return result.data;
}

export function storedOllamaOptions(json?: string): OllamaOptions {
  try { return parseOllamaOptions(JSON.parse(json || "{}")); }
  catch { return parseOllamaOptions({}); }
}

export function chatRequestPolicy(settings: AISettings, fallbackMs: number, probe = false) {
  if (settings.ai_provider !== "ollama") return { timeoutMs: fallbackMs, fields: {} };
  // The remote NAS owns its model configuration and enforces the actual deadline.
  if (settings.ai_remote_shared) return { timeoutMs: probe ? 65_000 : 305_000, fields: {} };
  const options = storedOllamaOptions(settings.ai_ollama_options);
  const thinking = probe ? "off" : options.thinking;
  return {
    timeoutMs: probe ? 60_000 : options.timeoutSeconds * 1000,
    fields: thinking === "default" ? {} : { reasoning_effort: thinking === "off" ? "none" : "medium" },
  };
}

export function isAIProbeTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}
