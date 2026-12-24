import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { getDb, runAtBoot } from "./db/schema";
import { JWT_SECRET } from "./lib/auth-security";
import { hashApiToken, recordTokenUsage, type ResolvedApiToken } from "./lib/api-tokens";
import { resolveTokenNotebookAccess } from "./services/apiTokenNotebookAccess";
import { logAudit } from "./services/audit";

const chatGptCallback = "https://chatgpt.com/connector_platform_oauth_redirect";

function configuredGeminiCallback(): string | undefined {
  const redirect = process.env.NOWEN_MCP_GEMINI_REDIRECT_URI?.trim();
  return redirect && /^https:\/\/oauth-redirect\.googleusercontent\.com\/[ra]\/[A-Za-z0-9_-]+$/.test(redirect)
    ? redirect : undefined;
}

export function isGeminiOAuthConfigured(): boolean {
  return configuredGeminiCallback() !== undefined;
}

function clientName(redirect: string): "ChatGPT" | "Gemini" {
  return redirect === chatGptCallback ? "ChatGPT" : "Gemini";
}

function callbackAllowed(redirect: string): boolean {
  return redirect === chatGptCallback || redirect === configuredGeminiCallback();
}
const metadata = "/.well-known/oauth-protected-resource/mcp";
const accessSeconds = 3600;
const grantDays = 30;
const random = () => randomBytes(32).toString("base64url");
const readScopes = ["notes:read", "notebooks:read"];
const writeScopes = [...readScopes, "notes:write", "notebooks:write"];
type Service = { resource: string; origin: string; allowWrite: boolean };
type GetService = () => Service | null;

export function oauthChallenge(service: Service | null) {
  return service ? `Bearer resource_metadata="${service.origin}${metadata}", scope="mcp"` : "Bearer";
}

// Independent, additive tables like api_tokens. Only hashes of bearer credentials are persisted.
function initTables() {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
      hash TEXT PRIMARY KEY, clientId TEXT NOT NULL, resource TEXT NOT NULL, challenge TEXT NOT NULL,
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, userVersion INTEGER NOT NULL,
      books TEXT NOT NULL, expires INTEGER NOT NULL, extendedRead INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS mcp_oauth_code_expiry ON mcp_oauth_codes(expires);
    CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
      tokenId TEXT PRIMARY KEY REFERENCES api_tokens(id) ON DELETE CASCADE,
      clientId TEXT NOT NULL, resource TEXT NOT NULL, userVersion INTEGER NOT NULL, accessExpires INTEGER NOT NULL, extendedRead INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mcp_oauth_refresh (
      hash TEXT PRIMARY KEY, tokenId TEXT NOT NULL REFERENCES mcp_oauth_grants(tokenId) ON DELETE CASCADE,
      used INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS mcp_oauth_refresh_grant ON mcp_oauth_refresh(tokenId);
  `);
  // Upgrade existing installations without broadening any outstanding codes or grants.
  // Keep the privilege in the OAuth grant, not in mutable or public PAT scopes.
  for (const table of ["mcp_oauth_codes", "mcp_oauth_grants"] as const) {
    const db = getDb();
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "extendedRead")) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN extendedRead INTEGER NOT NULL DEFAULT 0`);
    }
  }
}

// Authenticate each public registration against its exact redirect URI; no anonymous registrations are stored.
function clientId(origin: string, nonce: string, callback: string) {
  const signature = createHmac("sha256", JWT_SECRET).update(`mcp-dcr-v1\n${origin}\n${callback}\n${nonce}`).digest("base64url");
  return nonce + "." + signature;
}

function registeredCallback(origin: string, id: string): string | undefined {
  if (!/^[\w-]{43}\.[\w-]{43}$/.test(id)) return;
  return [chatGptCallback, configuredGeminiCallback()].find(redirect =>
    redirect !== undefined && id === clientId(origin, id.slice(0, 43), redirect));
}

// Gemini's flow may omit the RFC 8707 parameter. This server exposes exactly one
// resource and still binds the grant and issued tokens to that canonical URL.
function validResource(p: URLSearchParams, service: Service, redirect?: string) {
  return p.get("resource") === service.resource || Boolean(redirect && redirect !== chatGptCallback && !p.has("resource"));
}

function uniqueParams(value: string) {
  const params = new URLSearchParams(value);
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (seen.has(key)) return null;
    seen.add(key);
  }
  return params;
}

function authorization(value: string, service: Service) {
  if (value.length > 8192) return null;
  const p = uniqueParams(value);
  if (!p) return null;
  const id = p.get("client_id") || "";
  const challenge = p.get("code_challenge") || "";
  const callback = registeredCallback(service.origin, id);
  if (!callback || p.get("redirect_uri") !== callback || !validResource(p, service, callback)
    || p.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge)
    || p.get("response_type") !== "code" || (p.has("scope") && p.get("scope") !== "mcp")
    || !p.get("state") || p.has("request") || p.has("request_uri")) return null;
  return { id, challenge, callback, state: p.get("state")! };
}

const consentSchema = z.object({
  request: z.string().max(8192), userId: z.string(), approved: z.boolean(),
  writableIds: z.array(z.string().min(1).max(256)).max(500),
  notebookIds: z.array(z.string().min(1).max(256)).max(500),
  extendedRead: z.boolean().default(false),
});

// Mounted behind the normal session middleware, never behind a public login or password form.
export function consentHandler(getService: GetService): MiddlewareHandler {
  return async c => {
    const parsed = consentSchema.safeParse(await c.req.json().catch(() => null));
    const service = getService();
    const userId = c.req.header("X-User-Id");
    if (!service || !userId || c.req.header("X-Auth-Mode") === "api-token" ||
        c.req.header("Origin") !== service.origin || !matchesHost(c, service) ||
        !parsed.success || parsed.data.userId !== userId) return c.json({ error: "access_denied" }, 403);
    const { request, approved, writableIds, notebookIds, extendedRead } = parsed.data;
    const auth = authorization(request, service);
    if (!auth) return c.json({ error: "invalid_request" }, 400);
    const url = new URL(auth.callback);
    url.searchParams.set("iss", service.origin);
    url.searchParams.set("state", auth.state);
    if (!approved) {
      url.searchParams.set("error", "access_denied");
      return c.json({ redirect: url.href });
    }
    const selected = new Set(notebookIds);
    const writable = new Set(writableIds);
    if (!selected.size || (writable.size && !service.allowWrite) || writableIds.some(id => !selected.has(id))) {
      return c.json({ error: "access_denied" }, 403);
    }
    const db = getDb();
    const user = db.prepare("SELECT tokenVersion FROM users WHERE id=? AND isDisabled=0").get(userId) as {tokenVersion:number} | undefined;
    if (!user) return c.json({ error: "access_denied" }, 403);
    const books = [];
    for (const id of selected) {
      const { level } = resolveTokenNotebookAccess(userId, id);
      if (level < (writable.has(id) ? 2 : 1)) return c.json({ error: "access_denied" }, 403);
      books.push({ id, write: writable.has(id) });
    }
    const code = "nkc_" + random();
    db.prepare("DELETE FROM mcp_oauth_codes WHERE expires<=?").run(Date.now());
    db.prepare(`DELETE FROM mcp_oauth_grants WHERE tokenId IN (
      SELECT id FROM api_tokens WHERE revokedAt IS NOT NULL OR expiresAt<=?
    )`).run(new Date().toISOString());
    db.prepare(`INSERT INTO mcp_oauth_codes(hash,clientId,resource,challenge,userId,userVersion,books,expires,extendedRead)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(hashApiToken(code), auth.id, service.resource, auth.challenge, userId,
        user.tokenVersion, JSON.stringify(books), Date.now() + 120_000, extendedRead ? 1 : 0);
    url.searchParams.set("code", code);
    return c.json({ redirect: url.href });
  };
}

function revoke(tokenId: string) {
  const db = getDb();
  db.prepare("UPDATE api_tokens SET revokedAt=datetime('now') WHERE id=? AND revokedAt IS NULL").run(tokenId);
  db.prepare("DELETE FROM mcp_oauth_grants WHERE tokenId=?").run(tokenId);
}

function redeemCode(p: URLSearchParams, service: Service, client: string) {
  const verifier = p.get("code_verifier") || "";
  const callback = registeredCallback(service.origin, client);
  if (!callback || !/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier) || p.get("redirect_uri") !== callback || !validResource(p, service, callback)) return;
  const db = getDb();
  const hash = hashApiToken(p.get("code") || "");
  const code = db.prepare(`SELECT c.userId,c.userVersion,c.books,c.extendedRead FROM mcp_oauth_codes c JOIN users u ON c.userId=u.id
    WHERE c.hash=? AND c.expires>? AND c.clientId=? AND c.resource=? AND c.challenge=?
      AND u.isDisabled=0 AND u.tokenVersion=c.userVersion`).get(hash, Date.now(), client, service.resource,
    createHash("sha256").update(verifier).digest("base64url")) as {userId:string; userVersion:number; books:string; extendedRead:number} | undefined;
  if (!code) return;
  db.prepare("DELETE FROM mcp_oauth_codes WHERE hash=?").run(hash);
  const books = JSON.parse(code.books) as {id:string; write:boolean}[];
  const write = books.some(book => book.write);
  if ((write && !service.allowWrite) || books.some(book =>
    resolveTokenNotebookAccess(code.userId, book.id).level < (book.write ? 2 : 1))) return;
  const id = "oauth-" + randomUUID();
  const expires = new Date(Date.now() + grantDays * 86400_000).toISOString();
  db.prepare(`INSERT INTO api_tokens(id,userId,name,tokenHash,scopes,resourceMode,expiresAt)
    VALUES (?,?,?,?,?,'restricted',?)`).run(id, code.userId, `MCP · ${clientName(callback)} (OAuth)`, hashApiToken(random()),
      JSON.stringify(write ? writeScopes : readScopes), expires);
  const insert = db.prepare("INSERT INTO api_token_resources(id,tokenId,resourceId,permission) VALUES (?,?,?,?)");
  for (const book of books) insert.run(randomUUID(), id, book.id, book.write ? "write" : "read");
  db.prepare(`INSERT INTO mcp_oauth_grants(tokenId,clientId,resource,userVersion,accessExpires,extendedRead)
    VALUES (?,?,?,?,0,?)`).run(id, client, service.resource, code.userVersion, code.extendedRead === 1 ? 1 : 0);
  logAudit(code.userId, "system", "mcp_oauth_authorized", { write, extendedRead: code.extendedRead === 1, notebookCount: books.length },
    { targetType: "api_token", targetId: id });
  return id;
}

function redeemRefresh(p: URLSearchParams, service: Service, client: string) {
  const hash = hashApiToken(p.get("refresh_token") || "");
  const db = getDb();
  const row = db.prepare(`SELECT r.tokenId,r.used FROM mcp_oauth_refresh r
    JOIN mcp_oauth_grants g ON g.tokenId=r.tokenId JOIN api_tokens t ON t.id=g.tokenId JOIN users u ON u.id=t.userId
    WHERE r.hash=? AND g.clientId=? AND g.resource=? AND u.isDisabled=0 AND u.tokenVersion=g.userVersion
      AND t.revokedAt IS NULL AND t.expiresAt>? AND t.resourceMode='restricted'`)
    .get(hash, client, service.resource, new Date().toISOString()) as {tokenId:string; used:number} | undefined;
  if (!row) return;
  // Retain spent hashes until expiry so replay of ANY ancestor invalidates the whole grant.
  if (row.used) {
    revoke(row.tokenId);
    return;
  }
  db.prepare("UPDATE mcp_oauth_refresh SET used=1 WHERE hash=?").run(hash);
  return row.tokenId;
}

function exchange(p: URLSearchParams, service: Service) {
  const db = getDb();
  const client = p.get("client_id") || "";
  if (!registeredCallback(service.origin, client)) return;
  return db.transaction(() => {
    const id = p.get("grant_type") === "authorization_code" ? redeemCode(p, service, client) : redeemRefresh(p, service, client);
    if (!id) return;
    const access = "nko_" + random();
    const refresh = "nkr_" + random();
    db.prepare("UPDATE api_tokens SET tokenHash=? WHERE id=?").run(hashApiToken(access), id);
    db.prepare("UPDATE mcp_oauth_grants SET accessExpires=? WHERE tokenId=?").run(Date.now() + accessSeconds * 1000, id);
    db.prepare("INSERT INTO mcp_oauth_refresh(hash,tokenId) VALUES (?,?)").run(hashApiToken(refresh), id);
    return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: accessSeconds, scope: "mcp" };
  }).immediate();
}

export type ResolvedMcpOAuthAccess = ResolvedApiToken & { extendedRead: boolean };

export function resolveOAuthAccess(raw: string, service: Service | null): ResolvedMcpOAuthAccess | null {
  if (!service || !/^nko_[\w-]{43}$/.test(raw)) return null;
  const db = getDb();
  const row = db.prepare(`SELECT t.id,t.userId,t.scopes,g.clientId,g.extendedRead FROM api_tokens t JOIN mcp_oauth_grants g ON g.tokenId=t.id
    JOIN users u ON u.id=t.userId WHERE t.tokenHash=? AND g.resource=? AND g.accessExpires>?
    AND t.revokedAt IS NULL AND t.expiresAt>? AND t.resourceMode='restricted' AND u.isDisabled=0 AND u.tokenVersion=g.userVersion`)
    .get(hashApiToken(raw), service.resource, Date.now(), new Date().toISOString()) as {id:string;userId:string;scopes:string;clientId:string;extendedRead:number} | undefined;
  if (!row || !registeredCallback(service.origin, row.clientId)) return null;
  recordTokenUsage(db, row.id);
  db.prepare("UPDATE api_tokens SET lastUsedAt=datetime('now') WHERE id=? AND (lastUsedAt IS NULL OR lastUsedAt<datetime('now','-1 minute'))").run(row.id);
  return { tokenId: row.id, userId: row.userId, scopes: JSON.parse(row.scopes), resourceMode: "restricted", extendedRead: row.extendedRead === 1 };
}

function matchesHost(c: Context, service: Service) {
  return (c.req.header("Host") || new URL(c.req.url).host).toLowerCase() === new URL(service.origin).host;
}

export function oauthRouter(getService: GetService) {
  runAtBoot(initTables);
  const router = new Hono<{ Variables: { service: Service } }>();
  const guard: MiddlewareHandler<{ Variables: { service: Service } }> = async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const service = getService();
    if (!service) return c.json({ error: "MCP_DISABLED" }, 404);
    if (!matchesHost(c, service)) return c.json({ error: "INVALID_HOST" }, 403);
    c.set("service", service);
    await next();
  };
  for (const path of [metadata, "/.well-known/oauth-protected-resource"]) {
    router.get(path, guard, c => {
      const { origin, resource } = c.get("service");
      return c.json({ resource, authorization_servers: [origin], scopes_supported: ["mcp"], bearer_methods_supported: ["header"] });
    });
  }
  router.get("/.well-known/oauth-authorization-server", guard, c => {
    const { origin } = c.get("service");
    return c.json({ issuer: origin, authorization_endpoint: origin + "/oauth/authorize", token_endpoint: origin + "/oauth/token",
      registration_endpoint: origin + "/oauth/register", revocation_endpoint: origin + "/oauth/revoke",
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
      authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"], scopes_supported: ["mcp"] });
  });
  const limit = bodyLimit({ maxSize: 16_384 });
  router.post("/oauth/register", guard, limit, async c => {
    if (c.req.header("Content-Type")?.split(";")[0].trim() !== "application/json")
      return c.json({ error: "invalid_client_metadata" }, 400);
    const data = await c.req.json().catch(() => null);
    const requested: unknown = data?.redirect_uris;
    const gemini = configuredGeminiCallback();
    let callback: string | undefined;
    if (Array.isArray(requested) && requested.length === 1 &&
        typeof requested[0] === "string" && callbackAllowed(requested[0])) {
      callback = requested[0];
    } else if (gemini && Array.isArray(requested) && requested.length >= 2 && requested.length <= 6 &&
        requested.includes(gemini)) {
      // Gemini may submit production, sandbox, and test relay URLs together.
      // Validate the proposal but only register and return the configured production callback.
      const suffix = new URL(gemini).pathname.slice(3);
      const proposal = new Set(["", "-sandbox", "-test"].flatMap(env => ["r", "a"].map(mode =>
        `https://oauth-redirect${env}.googleusercontent.com/${mode}/${suffix}`)));
      if (new Set(requested).size === requested.length && requested.every(uri => proposal.has(uri))) callback = gemini;
    }
    if (!callback) return c.json({ error: "invalid_redirect_uri" }, 400);
    if ((data.token_endpoint_auth_method !== undefined && data.token_endpoint_auth_method !== "none")
      || (data.grant_types !== undefined && (!Array.isArray(data.grant_types) || !data.grant_types.includes("authorization_code")
        || data.grant_types.some((g: unknown) => g !== "authorization_code" && g !== "refresh_token")))
      || (data.response_types !== undefined && (!Array.isArray(data.response_types)
        || data.response_types.length !== 1 || data.response_types[0] !== "code")))
      return c.json({ error: "invalid_client_metadata" }, 400);
    return c.json({ client_id: clientId(c.get("service").origin, random(), callback), client_name: clientName(callback), redirect_uris: [callback],
      token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201);
  });
  router.get("/oauth/authorize", guard, c => {
    const service = c.get("service");
    const query = new URL(c.req.url).searchParams.toString();
    if (!authorization(query, service)) return c.json({ error: "invalid_request" }, 400);
    return c.redirect(service.origin + "/mcp-consent#" + query);
  });
  for (const path of ["/oauth/token", "/oauth/revoke"]) {
    router.post(path, guard, limit, async c => {
      const service = c.get("service");
      const p = c.req.header("Content-Type")?.split(";")[0].trim() === "application/x-www-form-urlencoded"
        ? uniqueParams(await c.req.text()) : null;
      if (!p || !p.get("client_id")) return c.json({ error: "invalid_request" }, 400);
      if (path === "/oauth/revoke") {
        if (!p.get("token")) return c.json({ error: "invalid_request" }, 400);
        const hash = hashApiToken(p.get("token")!);
        const row = getDb().prepare(`SELECT g.tokenId FROM mcp_oauth_grants g JOIN api_tokens t ON t.id=g.tokenId
          WHERE g.clientId=? AND g.resource=? AND (t.tokenHash=? OR g.tokenId IN (SELECT tokenId FROM mcp_oauth_refresh WHERE hash=?))`)
          .get(p.get("client_id"), service.resource, hash, hash) as {tokenId:string} | undefined;
        if (row) getDb().transaction(revoke)(row.tokenId);
        return c.body(null, 200);
      }
      if (!["authorization_code", "refresh_token"].includes(p.get("grant_type") || "")) return c.json({ error: "unsupported_grant_type" }, 400);
      if (p.has("resource") && p.get("resource") !== service.resource) return c.json({ error: "invalid_target" }, 400);
      if (p.has("scope") && p.get("scope") !== "mcp") return c.json({ error: "invalid_scope" }, 400);
      const result = exchange(p, service);
      return result ? c.json(result) : c.json({ error: "invalid_grant" }, 400);
    });
  }
  return router;
}
