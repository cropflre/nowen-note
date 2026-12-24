import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { consentHandler, isGeminiOAuthConfigured, oauthChallenge, oauthRouter, resolveOAuthAccess } from "./mcp-oauth";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getDb } from "./db/schema";
import { looksLikeApiToken, resolveApiToken } from "./lib/api-tokens";
import { isSystemAdmin } from "./middleware/acl";
import { systemSettingsRepository } from "./repositories";
import { unrestrictedHost } from "./plugins/unrestrictedHost";

const entry = path.resolve(__dirname, "../../packages/nowen-mcp/dist/embedded-http.js");
const settingKey = "mcp_server_config";
interface McpSettings { enabled: boolean; allowWrite: boolean; publicUrl: string }
const defaults: McpSettings = { enabled: false, allowWrite: false, publicUrl: "" };

function readSettings(): McpSettings {
  const raw = systemSettingsRepository.get(settingKey)?.value;
  if (!raw) return { ...defaults };
  const value = JSON.parse(raw) as McpSettings;
  return { enabled: value.enabled === true, allowWrite: value.allowWrite === true, publicUrl: value.publicUrl || "" };
}

function oauthService(settings = readSettings()) {
  if (!settings.enabled || !existsSync(entry) || !validPublicUrl(settings.publicUrl)) return null;
  const url = new URL(settings.publicUrl);
  if (url.protocol !== "https:" || url.pathname !== "/mcp") return null;
  return { origin: url.origin, resource: url.href, allowWrite: settings.allowWrite };
}

export function createMcpOAuthRouter() {
  return oauthRouter(oauthService);
}

// A network caller cannot supply this object identity. Never accept an MCP access token on public REST.
const internalRequests = new WeakSet<Request>();
export function resolveInternalMcpToken(request: Request, token: string) {
  if (!internalRequests.delete(request)) return null;
  return resolveOAuthAccess(token, oauthService());
}

const oauthBasicReads = new Set(["nowen_list_notebooks", "nowen_list_notes", "nowen_read_note", "nowen_search", "nowen_get_knowledge_tree"]);
const oauthWrites = new Set(["nowen_create_note", "nowen_update_note", "nowen_create_notebook",
  "nowen_preview_knowledge_tree_change", "nowen_apply_knowledge_tree_change"]);
// Only opt-in reads with existing notebook-level and note ACL checks.
// Deliberately exclude global tag counts, attachment catalogs/signed URLs,
// link-resolution previews, personal finance/tasks and management tools.
const oauthExtendedReads = new Map<string, RegExp>([
  ["nowen_get_backlinks", /^\/api\/notes\/[A-Za-z0-9_-]{1,256}\/backlinks$/],
  ["nowen_get_block", /^\/api\/blocks\/[A-Za-z0-9_-]{1,256}\/blk_[A-Za-z0-9_-]{6,}$/],
  ["nowen_search_blocks", /^\/api\/blocks\/search$/],
  ["nowen_get_block_backlinks", /^\/api\/blocks\/[A-Za-z0-9_-]{1,256}\/blk_[A-Za-z0-9_-]{6,}\/backlinks$/],
]);
type OAuthCapabilities = { allowWrite: boolean; extendedRead: boolean };
function allowedTool(name: string, policy: OAuthCapabilities) {
  return oauthBasicReads.has(name) || (policy.extendedRead && oauthExtendedReads.has(name)) || (policy.allowWrite && oauthWrites.has(name));
}
function validExtendedArguments(name: string, raw: unknown) {
  if (!oauthExtendedReads.has(name)) return true;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const args = raw as Record<string, unknown>;
  const safeId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
  // These identifiers are interpolated into REST paths by the MCP SDK wrapper.
  if (name === "nowen_search_blocks") return args.notebookId === undefined || safeId(args.notebookId);
  if (!safeId(args.noteId) || ["search", "graph", "resolve", "note"].includes(String(args.noteId))) return false;
  if (name === "nowen_get_backlinks") return true;
  return typeof args.blockId === "string" && /^blk_[A-Za-z0-9_-]{6,252}$/.test(args.blockId);
}

async function oauthCatalog(response: Response, policy: OAuthCapabilities) {
  if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) return response;
  const body = await response.json() as { result?: { tools?: { name: string }[] } };
  if (Array.isArray(body.result?.tools)) {
    body.result.tools = body.result.tools.filter(tool => allowedTool(tool.name, policy))
      .map(tool => ({ ...tool, annotations: { readOnlyHint: oauthBasicReads.has(tool.name) || oauthExtendedReads.has(tool.name) },
        securitySchemes: [{ type: "oauth2", scopes: ["mcp"] }] }));
  }
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  return Response.json(body, { status: response.status, headers });
}

function validPublicUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      && !url.search && !url.hash && url.pathname.endsWith("/mcp");
  } catch { return false; }
}

type Dispatch = (request: Request) => Response | Promise<Response>;

export function createMcpSettingsRouter(dispatch?: Dispatch): Hono {
  const router = new Hono();
  router.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!c.req.header("X-User-Id") || c.req.header("X-Auth-Mode") === "api-token") {
      return c.json({ error: "MCP 服务设置需要登录会话", code: "FORBIDDEN" }, 403);
    }
    await next();
  });
  router.post("/oauth/consent", bodyLimit({ maxSize: 65536 }), consentHandler(oauthService));
  const status = (userId: string) => ({ ...readSettings(), available: existsSync(entry), canManage: isSystemAdmin(userId), geminiConfigured: isGeminiOAuthConfigured() });
  router.get("/", c => c.json(status(c.req.header("X-User-Id") || "")));
  router.put("/", bodyLimit({ maxSize: 4096 }), async c => {
    const userId = c.req.header("X-User-Id") || "";
    if (!isSystemAdmin(userId)) return c.json({ error: "仅管理员可启停 MCP 服务", code: "FORBIDDEN" }, 403);
    let body;
    try { body = await c.req.json(); }
    catch (error) {
      if (error instanceof Error && error.name === "BodyLimitError") return c.json({ error: "MCP_REQUEST_TOO_LARGE" }, 413);
      return c.json({ error: "INVALID_JSON" }, 400);
    }
    if (!body || typeof body.enabled !== "boolean" || typeof body.allowWrite !== "boolean"
        || typeof body.publicUrl !== "string" || body.publicUrl.length > 2048
        || (body.enabled || body.publicUrl) && !validPublicUrl(body.publicUrl)) {
      return c.json({ error: "请提供有效的 MCP 开关、写入开关与 HTTP(S) /mcp 地址", code: "INVALID_MCP_SETTINGS" }, 400);
    }
    if (body.enabled && !existsSync(entry)) {
      return c.json({ error: "当前安装未包含内置 MCP，请使用支持此功能的官方 Docker 镜像", code: "MCP_UNAVAILABLE" }, 409);
    }
    systemSettingsRepository.set(settingKey, JSON.stringify({
      enabled: body.enabled, allowWrite: body.allowWrite, publicUrl: body.publicUrl,
    }));
    return c.json(status(userId));
  });
  router.post("/probe", bodyLimit({ maxSize: 4096 }), async c => {
    if (!dispatch) {
      return c.json({ error: "当前服务不支持服务端连接检测", code: "unavailable" }, 503);
    }
    let body: { token?: unknown } | null = null;
    try { body = await c.req.json(); }
    catch (error) {
      if (error instanceof Error && error.name === "BodyLimitError") return c.json({ error: "MCP_REQUEST_TOO_LARGE", code: "probeFailed" }, 413);
      return c.json({ error: "INVALID_JSON", code: "probeFailed" }, 400);
    }
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!looksLikeApiToken(token)) {
      return c.json({ error: "连接检测失败，请检查服务地址或授权后重试", code: "probeFailed" }, 400);
    }
    const settings = readSettings();
    if (!settings.enabled || !existsSync(entry)) {
      return c.json({ error: "暂时无法连接，请稍后重试", code: "unavailable" }, 409);
    }
    if (!validPublicUrl(settings.publicUrl)) {
      return c.json({ error: "连接地址有误，请联系管理员检查", code: "invalidAddress" }, 400);
    }
    const userId = c.req.header("X-User-Id") || "";
    const db = getDb();
    const identity = resolveApiToken(db, token);
    const user = identity && db.prepare("SELECT isDisabled FROM users WHERE id = ?").get(identity.userId) as { isDisabled: number } | undefined;
    if (!identity || identity.userId !== userId || !user || user.isDisabled) {
      return c.json({ error: "当前账号没有连接权限，请联系管理员", code: "forbidden" }, 403);
    }
    const target = new URL(settings.publicUrl);
    const internalTarget = `${target.origin}/mcp`;
    const rpc = async (method: string, params: unknown, id: number): Promise<{ ok: true; result: any } | { ok: false }> => {
      const request = new Request(internalTarget, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-03-26",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      const response = await dispatch(request);
      let payload: { result?: any; error?: unknown } | null = null;
      try { payload = await response.json() as { result?: any; error?: unknown }; } catch { payload = null; }
      if (!response.ok || !payload || payload.error) return { ok: false };
      return { ok: true, result: payload.result };
    };
    let stage: "initialize" | "tools" | "grant" = "initialize";
    const failure = () => c.json({ error: "连接检测失败，请检查服务地址或授权后重试", code: "probeFailed", stage }, 502);
    try {
      const initialized = await rpc("initialize", {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "nowen-quick-connect", version: "1" },
      }, 1);
      if (!initialized.ok) return failure();
      if (initialized.result?.serverInfo?.name !== "nowen-note") {
        return c.json({ error: "这个地址不是 Nowen Note MCP 服务", code: "notNowen", stage }, 422);
      }
      const protocolVersion = initialized.result?.protocolVersion;
      if (typeof protocolVersion !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(protocolVersion)) return failure();
      stage = "tools";
      const listing = await rpc("tools/list", {}, 2);
      if (!listing.ok) return failure();
      const tools = listing.result?.tools;
      if (!Array.isArray(tools) || !tools.some((tool: { name?: string } | null) => tool?.name === "nowen_list_notebooks")) {
        return c.json({ error: "服务尚未提供笔记工具", code: "toolsMissing", stage }, 422);
      }
      stage = "grant";
      const listed = await rpc("tools/call", { name: "nowen_list_notebooks", arguments: {} }, 3);
      if (!listed.ok) return failure();
      if (!Array.isArray(listed.result?.content) || listed.result.isError) {
        return c.json({ error: "笔记本授权检测未通过，请检查所选范围", code: "grantCheckFailed", stage }, 422);
      }
      // Only return bounded metadata, never names, tool output or any credential.
      // Internal dispatch does not prove public ingress or a third-party client works.
      return c.json({ ok: true, mode: "server", publicUrl: settings.publicUrl, protocolVersion, toolCount: tools.length });
    } catch {
      return failure();
    }
  });
  return router;
}

type EmbeddedHandler = (request: Request, options: {
  apiToken: string; fetch: typeof globalThis.fetch; allowWrite: boolean; restricted: boolean; parsedBody: unknown;
}) => Promise<Response>;
// Preserve native ESM import when the backend is compiled/bundled to CommonJS.
const importEsm = new Function("url", "return import(url)") as (url: string) => Promise<{ handleEmbeddedMcp: EmbeddedHandler }>;
let modulePromise: ReturnType<typeof importEsm> | undefined;

/** The result of a plugin tool call. A failure is a tool result with isError, as MCP prescribes, not a protocol error. */
async function pluginToolResult(name: string, args: Record<string, unknown>, caller: { userId: string; bearer: string; allowWrite: boolean }): Promise<Record<string, unknown>> {
  try {
    const value = await unrestrictedHost.callMcpTool(name, args, caller);
    if (value && typeof value === "object" && Array.isArray((value as { content?: unknown }).content)) return value as Record<string, unknown>;
    return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value ?? null) }] };
  } catch (error) {
    return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
  }
}

/** Appends plugin tools to the last page of a tools/list answer. */
async function withPluginTools(response: Response): Promise<Response> {
  const tools = unrestrictedHost.mcpTools();
  if (!tools.length || !(response.headers.get("Content-Type") || "").includes("application/json")) return response;
  const body = await response.json() as { result?: { tools?: unknown[]; nextCursor?: unknown } };
  if (Array.isArray(body.result?.tools) && !body.result.nextCursor) {
    body.result.tools.push(...tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
  }
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  return new Response(JSON.stringify(body), { status: response.status, headers });
}

/** Mounted outside /api: bearer authentication is mandatory even for initialize. */
export function createEmbeddedMcpRouter(dispatch: Dispatch): Hono {
  const router = new Hono();
  router.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    const settings = readSettings();
    if (!settings.enabled) return c.json({ error: "MCP_DISABLED" }, 404);
    if (!existsSync(entry)) return c.json({ error: "MCP_UNAVAILABLE" }, 503);
    const url = new URL(c.req.url);
    const publicUrl = new URL(settings.publicUrl);
    const actualHost = (c.req.header("Host") || url.host).toLowerCase();
    const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && actualHost === url.host;
    if (!localHost && actualHost !== publicUrl.host) return c.json({ error: "INVALID_HOST" }, 403);
    const origin = c.req.header("Origin");
    if (origin && origin !== publicUrl.origin && !(localHost && origin === url.origin)) {
      return c.json({ error: "INVALID_ORIGIN" }, 403);
    }
    if (origin) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Vary", "Origin");
    }
    if (c.req.method === "OPTIONS") {
      c.header("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Authorization, Content-Type, MCP-Protocol-Version");
      return c.body(null, 204);
    }
    const bearer = c.req.header("Authorization")?.match(/^Bearer ((?:nkn_|nko_)\S+)$/)?.[1] || "";
    const db = getDb();
    const identity = looksLikeApiToken(bearer) ? resolveApiToken(db, bearer) : resolveOAuthAccess(bearer, oauthService(settings));
    const user = identity && db.prepare("SELECT isDisabled FROM users WHERE id = ?").get(identity.userId) as { isDisabled: number } | undefined;
    if (!identity || !user || user.isDisabled) {
      c.header("WWW-Authenticate", oauthChallenge(oauthService(settings)));
      return c.json({ error: "API_TOKEN_INVALID" }, 401);
    }
    // Request-local context; never put credentials into process.env or logs.
    const oauth = bearer.startsWith("nko_");
    c.set("mcpIdentity" as never, { bearer, oauth, userId: identity.userId, restricted: identity.resourceMode === "restricted",
      extendedRead: oauth && "extendedRead" in identity && identity.extendedRead === true,
      allowWrite: settings.allowWrite && (!oauth || identity.scopes.includes("notes:write")) } as never);
    await next();
  });
  router.use("*", bodyLimit({ maxSize: 1_048_576, onError: c => c.json({ error: "MCP_REQUEST_TOO_LARGE" }, 413) }));
  router.all("/", async c => {
    if (c.req.method !== "POST") {
      c.header("Allow", "POST");
      return c.json({ error: "METHOD_NOT_ALLOWED" }, 405);
    }
    if (!(c.req.header("Content-Type") || "").toLowerCase().startsWith("application/json")) {
      return c.json({ error: "CONTENT_TYPE_REQUIRED" }, 415);
    }
    let parsedBody: unknown;
    try { parsedBody = await c.req.json(); }
    catch (error) {
      const tooLarge = error instanceof Error && error.name === "BodyLimitError";
      return c.json({ error: tooLarge ? "MCP_REQUEST_TOO_LARGE" : "INVALID_JSON" }, tooLarge ? 413 : 400);
    }
    const identity = c.get("mcpIdentity" as never) as { bearer: string; oauth: boolean; userId: string; restricted: boolean; allowWrite: boolean; extendedRead: boolean };
    const rpc = !Array.isArray(parsedBody) && parsedBody && typeof parsedBody === "object" ? parsedBody as { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } } : null;
    if (identity.oauth) {
      if (!rpc || typeof rpc.method !== "string" || !["initialize", "notifications/initialized", "notifications/cancelled", "ping", "tools/list", "tools/call"].includes(rpc.method)
        || (rpc.method === "tools/call" && (typeof rpc.params?.name !== "string" || !allowedTool(rpc.params.name, identity) || !validExtendedArguments(rpc.params.name, rpc.params.arguments)))) {
        return c.json({ jsonrpc: "2.0", id: rpc?.id ?? null, error: { code: -32601, message: "Method or tool unavailable" } });
      }
    }
    // Tools of API V4 plugins are answered here; everything else goes to the built-in MCP server.
    if (!identity.oauth && rpc?.method === "tools/call" && typeof rpc.params?.name === "string" && unrestrictedHost.mcpTools().some((tool) => tool.name === rpc.params!.name)) {
      const args = rpc.params.arguments && typeof rpc.params.arguments === "object" && !Array.isArray(rpc.params.arguments) ? rpc.params.arguments as Record<string, unknown> : {};
      return c.json({ jsonrpc: "2.0", id: rpc.id ?? null, result: await pluginToolResult(rpc.params.name, args, { userId: identity.userId, bearer: identity.bearer, allowWrite: identity.allowWrite && readSettings().allowWrite }) });
    }
    const extendedEndpoint = identity.oauth && rpc?.method === "tools/call" && typeof rpc.params?.name === "string"
      ? oauthExtendedReads.get(rpc.params.name) : undefined;
    const scopedFetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const current = readSettings();
      if (!current.enabled) return Response.json({ error: "MCP_DISABLED" }, { status: 403 });
      if (url.origin !== "http://localhost" || !url.pathname.startsWith("/api/")) {
        return Response.json({ error: "MCP_API_TARGET_DENIED" }, { status: 403 });
      }
      // A crafted ID or future tool change must not expand this read-only capability.
      if (extendedEndpoint && (request.method !== "GET" || !extendedEndpoint.test(url.pathname))) {
        return Response.json({ error: "MCP_API_TARGET_DENIED" }, { status: 403 });
      }
      if ((!identity.allowWrite || !current.allowWrite) && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        return Response.json({ error: "MCP_READ_ONLY" }, { status: 403 });
      }
      // Build fresh headers; the REST middleware revalidates this PAT and its
      // current scopes/grants on EVERY call, including calls within one tool.
      const headers = new Headers({ Authorization: `Bearer ${identity.bearer}` });
      if (request.headers.has("Content-Type")) headers.set("Content-Type", request.headers.get("Content-Type")!);
      const internal = new Request(request, { headers });
      if (identity.oauth) internalRequests.add(internal);
      return dispatch(internal);
    };
    try {
      modulePromise ??= importEsm(pathToFileURL(entry).href).catch(error => { modulePromise = undefined; throw error; });
      const { handleEmbeddedMcp } = await modulePromise;
      const response = await handleEmbeddedMcp(c.req.raw, { apiToken: identity.bearer, fetch: scopedFetch,
        allowWrite: identity.allowWrite, restricted: identity.restricted, parsedBody });
      if (identity.oauth) return rpc?.method === "tools/list" ? await oauthCatalog(response, identity) : response;
      return rpc?.method === "tools/list" ? await withPluginTools(response) : response;
    } catch {
      // Never include request bodies, credentials or raw upstream errors.
      return c.json({ error: "MCP_REQUEST_FAILED" }, 500);
    }
  });
  return router;
}
