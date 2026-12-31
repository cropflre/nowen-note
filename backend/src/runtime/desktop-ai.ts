import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { cancelDesktopAI, currentCli, desktopAILifetime, localCliScope, type CliConfig } from "../services/local-cli";
import { isManualAIEnabled } from "../services/user-ai-settings";
import { isLocalDesktopRequest } from "./desktop-runtime";
import { bindServerDoubao } from "./server-doubao";
import { bindServerWorkBuddy } from "./server-workbuddy";
import { cliModels, modelId } from "./ai-cli-models";
import { cliAuth } from "./ai-cli-auth";
import { findCli, makeCliRun } from "./ai-cli-runner";

const configSchema = z.object({
  enabled: z.boolean(),
  tool: z.enum(["codex", "claude", "workbuddy", "qwen"]),
  model: z.string().trim().refine(id => !id || modelId.test(id)),
}).strict();
const trusted = new WeakSet<Request>();
const configs = new Map<string, CliConfig>();

// Remove the shell-only capability before tracing, logging, or forwarding any request.
export const identifyDesktopAI: MiddlewareHandler = async (c, next) => {
  const capability = c.req.header("X-Nowen-Local-AI");
  c.req.raw.headers.delete("X-Nowen-Local-AI");
  if (capability && capability.length >= 32 && capability === process.env.NOWEN_DESKTOP_AI_SESSION
      && isLocalDesktopRequest(c) && process.env.ELECTRON_USER_DATA) trusted.add(c.req.raw);
  await next();
};

function cliScopeId(userId: string) {
  return createHash("sha256").update(JSON.stringify([process.env.NOWEN_DESKTOP_LIBRARY_ID, userId])).digest("hex");
}

function configFile(userId: string) {
  return join(process.env.ELECTRON_USER_DATA!, "local-ai", cliScopeId(userId) + ".json");
}

function load(userId: string): CliConfig {
  const cached = configs.get(userId);
  if (cached) return cached;
  let config: CliConfig;
  try { config = configSchema.parse(JSON.parse(readFileSync(configFile(userId), "utf8"))); }
  catch (error: any) {
    if (error.code !== "ENOENT") throw new Error("本机 CLI 配置无法读取");
    config = { enabled: false, tool: "codex", model: "" };
  }
  configs.set(userId, config);
  return config;
}

// Installed after login verification. Never activate a CLI for API tokens or MCP.
export const bindDesktopAI: MiddlewareHandler = async (c, next) => {
  const userId = c.req.header("X-User-Id");
  if (!userId || c.req.header("X-Auth-Mode") === "api-token") return next();
  // A shared account works without the Electron capability. Management of local
  // executables always stays behind the main-window check below.
  const useAccount = () => bindServerDoubao(c, () => bindServerWorkBuddy(c, next));
  if (!trusted.has(c.req.raw)) return useAccount();
  // An unreadable CLI file must not prevent unrelated operations such as saving a note.
  const lifetime = desktopAILifetime(userId);
  let snapshot: CliConfig | undefined;
  return localCliScope.run({
    userId, location: "desktop",
    get config() { return snapshot ??= load(userId); },
    run: (messages, options, emit) => makeCliRun(snapshot ??= load(userId), lifetime, c.req.raw.signal, cliScopeId(userId))(messages, options, emit),
  }, () => c.req.path.startsWith("/api/ai/local-cli") || c.req.path.startsWith("/cli") ? next() : useAccount());
};

export const desktopAI = new Hono();
desktopAI.use("*", async (c, next) => {
  if (!trusted.has(c.req.raw) || !currentCli(c.req.header("X-User-Id")!)) return c.json({ error: "仅限本机桌面主窗口" }, 403);
  c.header("Cache-Control", "no-store");
  await next();
});
desktopAI.get("/", c => {
  const config = currentCli(c.req.header("X-User-Id")!)!.config;
  const tools = configSchema.shape.tool.options.filter(tool => findCli(tool));
  return c.json({ config, tools });
});
desktopAI.put("/", async c => {
  const userId = c.req.header("X-User-Id")!;
  const parsed = configSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "请检查 CLI 和模型名称" }, 400);
  const config = parsed.data;
  if (config.enabled && (!isManualAIEnabled(userId) || !findCli(config.tool))) {
    return c.json({ error: "请先开启 AI 并安装所选 CLI" }, 409);
  }
  const file = configFile(userId);
  mkdirSync(join(process.env.ELECTRON_USER_DATA!, "local-ai"), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(config), { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
  configs.set(userId, config);
  cancelDesktopAI(userId);
  return c.json({ config });
});
desktopAI.post("/models", async c => {
  const userId = c.req.header("X-User-Id")!;
  const parsed = configSchema.pick({ tool: true }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !isManualAIEnabled(userId)) return c.json({ error: "请开启 AI 并检查工具" }, 400);
  const signal = AbortSignal.any([desktopAILifetime(userId), c.req.raw.signal]);
  try {
    return c.json({ models: await cliModels(parsed.data.tool, cliScopeId(userId), signal) });
  } catch {
    return c.json({ error: "暂时无法读取本机 CLI 模型列表" }, 502);
  }
});

const authSchema = z.object({ tool: configSchema.shape.tool, action: z.enum(["login", "status"]) }).strict();
desktopAI.post("/auth", async c => {
  const userId = c.req.header("X-User-Id")!;
  const parsed = authSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !isManualAIEnabled(userId)) return c.json({ error: "请开启 AI 并检查登录选项" }, 400);
  const { tool, action } = parsed.data;
  const signal = AbortSignal.any([desktopAILifetime(userId), c.req.raw.signal]);
  return c.json({ state: await cliAuth(tool, action, cliScopeId(userId), signal) });
});

desktopAI.post("/test", async c => {
  const userId = c.req.header("X-User-Id")!;
  const parsed = configSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !isManualAIEnabled(userId)) return c.json({ error: "请开启 AI 并检查配置" }, 400);
  try {
    const run = makeCliRun(parsed.data, desktopAILifetime(userId), c.req.raw.signal, cliScopeId(userId));
    await run([{ role: "user", content: "Reply with OK only." }], { timeout_ms: 60_000 }, () => {});
    return c.json({ success: true });
  } catch { return c.json({ error: "CLI 测试失败，请检查官方工具登录、版本、模型和额度" }, 502); }
});
