import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-mcp-oauth-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.ELECTRON_USER_DATA = dir;
process.env.JWT_SECRET = randomBytes(32).toString("hex");

test("DCC-006: ChatGPT OAuth binds PKCE, account, resource, notebook grants and rotating credentials", async () => {
  const { getDb, closeDb } = await import("../src/db/schema");
  const { initApiTokensTable, resolveApiToken } = await import("../src/lib/api-tokens");
  const { createEmbeddedMcpRouter, createMcpSettingsRouter, createMcpOAuthRouter, resolveInternalMcpToken } = await import("../src/mcp");
  const { enforceApiTokenAccess } = await import("../src/middleware/api-token-resource-scope");
  const { systemSettingsRepository } = await import("../src/repositories");
  const db = getDb();
  try {
    initApiTokensTable(db);
    (await import("../src/services/audit")).initAuditTables();
    db.exec(`INSERT INTO users (id,username,passwordHash,role) VALUES ('a','alice','x','user'), ('b','bob','x','user');
      INSERT INTO notebooks (id,name,userId) VALUES ('a1','Allowed','a'),('a2','Hidden','a'),('b1','Private','b');
      INSERT INTO notes (id,title,notebookId,userId,content,contentText) VALUES ('note','Before','a1','a','body','body');`);
    const app = new Hono();
    app.route("/mcp", createEmbeddedMcpRouter(request => app.fetch(request)));
    const origin = "https://note.example.com";
    const resource = origin + "/mcp";
    const configure = (enabled = true, allowWrite = true, publicUrl = resource) =>
      systemSettingsRepository.set("mcp_server_config", JSON.stringify({ enabled, allowWrite, publicUrl }));
    configure();
    app.route("/", createMcpOAuthRouter());
    app.use("/api/*", async (c, next) => {
      const token = c.req.header("Authorization")?.slice(7) || "";
      if (token === "session-a") c.req.raw.headers.set("X-User-Id", "a");
      else {
        const identity = resolveInternalMcpToken(c.req.raw, token) || resolveApiToken(db, token);
        if (!identity) return c.json({}, 401);
        for (const [key, value] of Object.entries({ "X-User-Id": identity.userId, "X-Auth-Mode": "api-token",
          "X-Api-Token-Id": identity.tokenId, "X-Api-Resource-Mode": identity.resourceMode, "X-Api-Scopes": identity.scopes.join(",") }))
          c.req.raw.headers.set(key, value);
      }
      await next();
    });
    app.use("/api/*", enforceApiTokenAccess);
    app.route("/api/mcp", createMcpSettingsRouter());
    app.route("/api/notebooks", (await import("../src/routes/notebooks")).default);
    app.route("/api/notes", (await import("../src/routes/notes")).default);
    app.route("/api/tokens", (await import("../src/routes/tokens")).default);
    const challenge = await app.request(resource);
    assert.equal(challenge.status, 401);
    assert.match(challenge.headers.get("WWW-Authenticate")!, /resource_metadata=/);
    const json = (url: string, body: unknown, from = origin) => app.request(url, { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer session-a", Origin: from }, body: JSON.stringify(body) });
    const metadata = origin + "/.well-known/oauth-protected-resource/mcp";
    assert.equal((await (await app.request(metadata)).json() as any).resource, resource);
    assert.equal((await app.request(metadata, { headers: { Host: "evil.example" } })).status, 403);
    const server = await (await app.request(origin + "/.well-known/oauth-authorization-server")).json() as any;
    assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
    const redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect";
    assert.equal((await json(server.registration_endpoint, { redirect_uris: [redirect_uri + ".evil"] })).status, 400);
    const registration = await json(server.registration_endpoint, { redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" });
    assert.equal(registration.status, 201);
    const { client_id } = await registration.json() as any;
    const verifier = randomBytes(32).toString("base64url");
    const params = { client_id, redirect_uri, resource, state: "random+state", scope: "mcp", response_type: "code",
      code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") };
    const authorize = (overrides = {}) => app.request(server.authorization_endpoint + "?" + new URLSearchParams({ ...params, ...overrides }));
    for (const bad of [{ client_id: "unknown" }, { redirect_uri: "https://evil.test" }, { resource: origin }, { code_challenge_method: "plain" }, { scope: "admin" }])
      assert.equal((await authorize(bad)).status, 400);
    const page = new URL((await authorize()).headers.get("location")!);
    assert.equal(page.origin + page.pathname, origin + "/mcp-consent");
    const request = page.hash.slice(1);
    const consent = (data = {}, from = origin) => json(origin + "/api/mcp/oauth/consent",
      { request, userId: "a", approved: true, writableIds: [], notebookIds: ["a1"], ...data }, from);
    for (const bad of [{ userId: "b" }, { notebookIds: ["b1"] }, { writableIds: ["a2"] }, { request: request + "&redirect_uri=https://evil.test" }])
      assert.ok((await consent(bad)).status >= 400);
    assert.equal((await consent({}, "https://evil.test")).status, 403);
    const callback = async (data = {}) => new URL((await (await consent(data)).json() as any).redirect);
    assert.equal((await callback({ approved: false })).searchParams.get("error"), "access_denied");
    const codeFor = async (write = false) => {
      const url = await callback({ writableIds: write ? ["a1"] : [] });
      assert.equal(url.origin + url.pathname, redirect_uri);
      assert.equal(url.searchParams.get("iss"), origin);
      assert.equal(url.searchParams.get("state"), params.state);
      return url.searchParams.get("code")!;
    };
    const form = (url: string, data: Record<string,string>) => app.request(url, { method: "POST", body: new URLSearchParams(data) });
    const exchange = (code: string, extra = {}) => form(server.token_endpoint, {
      grant_type: "authorization_code", resource, client_id, code, code_verifier: verifier, redirect_uri, ...extra });
    const refresh = (refresh_token: string, extra = {}) => form(server.token_endpoint, { grant_type: "refresh_token", refresh_token, client_id, resource, ...extra });
    const rpc = async (access: string, name?: string, args = {}) => app.request(resource, { method: "POST", headers: {
      Authorization: "Bearer " + access, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: name ? "tools/call" : "tools/list", params: name ? { name, arguments: args } : {} }) });
    const expired = await codeFor();
    db.prepare("UPDATE mcp_oauth_codes SET expires=0").run();
    assert.equal((await exchange(expired)).status, 400);
    const code = await codeFor();
    for (const bad of [{ code_verifier: "a".repeat(43) }, { redirect_uri: origin }, { resource: origin }, { client_id: "bad" }])
      assert.equal((await exchange(code, bad)).status, 400);
    const response = await exchange(code);
    assert.equal(response.status, 200);
    const grant = await response.json() as any;
    assert.equal((await exchange(code)).status, 400);
    const token = grant.access_token;
    const { redactLogText } = await import("../src/lib/log-redaction");
    for (const secret of [token, grant.refresh_token, code]) {
      assert.ok(!redactLogText("example " + secret).includes(secret));
      assert.ok(!JSON.stringify(db.prepare("SELECT * FROM audit_logs").all()).includes(secret));
    }
    assert.equal(resolveApiToken(db, token), null);
    assert.equal((await app.request(origin + "/api/notes", { headers: { Authorization: "Bearer " + token } })).status, 401);
    assert.equal((await rpc(grant.refresh_token)).status, 401);
    assert.equal((await rpc(token, "nowen_list_tasks")).status, 200);
    assert.ok((await (await rpc(token, "nowen_list_tasks")).json() as any).error);
    configure(true, true, "https://other.example.com/mcp");
    assert.equal((await app.request("https://other.example.com/mcp", { headers: { Authorization: "Bearer " + token } })).status, 401);
    configure();
    db.prepare("UPDATE users SET isDisabled=1 WHERE id='a'").run();
    assert.equal((await rpc(token)).status, 401);
    assert.equal((await refresh(grant.refresh_token)).status, 400);
    db.prepare("UPDATE users SET isDisabled=0 WHERE id='a'").run();
    const tools = (await (await rpc(token)).json() as any).result.tools;
    assert.ok(tools.some((tool: any) => tool.name === "nowen_search" && tool.annotations.readOnlyHint));
    assert.ok(!tools.some((tool: any) => tool.name === "nowen_update_note"));
    const listing = await (await rpc(token, "nowen_list_notebooks")).text();
    assert.match(listing, /Allowed/);
    assert.doesNotMatch(listing, /Hidden|Private/);
    const edit = { noteId: "note", title: "After" };
    await rpc(token, "nowen_update_note", edit);
    const title = () => (db.prepare("SELECT title FROM notes WHERE id='note'").get() as any).title;
    assert.equal(title(), "Before");
    assert.equal((await refresh(grant.refresh_token, { resource: origin })).status, 400);
    db.prepare("UPDATE mcp_oauth_grants SET accessExpires=0").run();
    assert.equal((await rpc(token)).status, 401);
    const rotated = await (await refresh(grant.refresh_token)).json() as any;
    assert.notEqual(rotated.refresh_token, grant.refresh_token);
    assert.equal((await rpc(token)).status, 401);
    assert.equal((await rpc(rotated.access_token)).status, 200);
    assert.equal((await refresh(grant.refresh_token)).status, 400);
    assert.equal((await rpc(rotated.access_token)).status, 401);
    const writer = await (await exchange(await codeFor(true))).json() as any;
    configure(true, false);
    assert.equal((await consent({ writableIds: ["a1"] })).status, 403);
    await rpc(writer.access_token, "nowen_update_note", edit);
    assert.equal(title(), "Before");
    configure();
    await rpc(writer.access_token, "nowen_update_note", edit);
    assert.equal(title(), "After");
    const row = db.prepare("SELECT id FROM api_tokens WHERE revokedAt IS NULL").get() as any;
    assert.equal((await app.request(origin + "/api/tokens/" + row.id, { method: "DELETE", headers: { Authorization: "Bearer session-a" } })).status, 200);
    assert.equal((await rpc(writer.access_token)).status, 401);
    assert.equal((await refresh(writer.refresh_token)).status, 400);
    const reset = await (await exchange(await codeFor())).json() as any;
    db.prepare("UPDATE users SET tokenVersion=tokenVersion+1 WHERE id='a'").run();
    assert.equal((await rpc(reset.access_token)).status, 401);
    assert.equal((await refresh(reset.refresh_token)).status, 400);
    const last = await (await exchange(await codeFor())).json() as any;
    assert.equal((await form(server.revocation_endpoint, { token: last.refresh_token, client_id })).status, 200);
    assert.equal((await rpc(last.access_token)).status, 401);
    const geminiRedirect = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-fixture";
    const otherGemini = geminiRedirect + "-different";
    const register = (redirect: string) => json(server.registration_endpoint, { redirect_uris: [redirect] });
    assert.equal((await register(geminiRedirect)).status, 400);
    process.env.NOWEN_MCP_GEMINI_REDIRECT_URI = geminiRedirect;
    try {
      assert.equal((await register(otherGemini)).status, 400);
      assert.equal((await register("https://oauth-redirect.googleusercontent.com.evil.test/r/user_bound_custom-mcp-fixture")).status, 400);
      assert.equal((await authorize({ redirect_uri: geminiRedirect })).status, 400);
      const proposal = ["", "-sandbox", "-test"].flatMap(env => ["r", "a"].map(mode =>
        `https://oauth-redirect${env}.googleusercontent.com/${mode}/user_bound_custom-mcp-fixture`));
      assert.equal((await json(server.registration_endpoint, { redirect_uris: [...proposal.slice(0, 5), otherGemini] })).status, 400);
      assert.equal((await json(server.registration_endpoint, { redirect_uris: proposal.slice(1) })).status, 400);
      const response = await json(server.registration_endpoint, { redirect_uris: proposal });
      assert.equal(response.status, 201);
      const { client_id: geminiClient, client_name: geminiName, redirect_uris: actualRedirects } = await response.json() as any;
      assert.deepEqual(actualRedirects, [geminiRedirect]);
      assert.equal(geminiName, "Gemini");
      const geminiParams = new URLSearchParams({
        ...params, client_id: geminiClient, redirect_uri: geminiRedirect,
      });
      geminiParams.delete("resource");
      const page = await app.request(server.authorization_endpoint + "?" + geminiParams);
      assert.equal(page.status, 302);
      const geminiRequest = new URL(page.headers.get("location")!).hash.slice(1);
      const approval = await consent({ request: geminiRequest });
      assert.equal(approval.status, 200);
      const result = new URL((await approval.json() as any).redirect);
      assert.equal(result.origin + result.pathname, geminiRedirect);
      assert.equal(result.searchParams.get("state"), params.state);
      const code = result.searchParams.get("code")!;
      const geminiExchange = (extra: Record<string, string> = {}) => form(server.token_endpoint, {
        grant_type: "authorization_code", client_id: geminiClient, code, code_verifier: verifier,
        redirect_uri: geminiRedirect, ...extra,
      });
      assert.equal((await geminiExchange({ redirect_uri: otherGemini })).status, 400);
      assert.equal((await geminiExchange({ client_id })).status, 400);
      assert.equal((await geminiExchange({ resource: origin })).status, 400);
      const tokenResponse = await geminiExchange();
      assert.equal(tokenResponse.status, 200);
      const pair = await tokenResponse.json() as any;
      const listing = await (await rpc(pair.access_token, "nowen_list_notebooks")).text();
      assert.match(listing, /Allowed/);
      assert.doesNotMatch(listing, /Hidden|Private/);
      assert.equal((await geminiExchange()).status, 400);
      delete process.env.NOWEN_MCP_GEMINI_REDIRECT_URI;
      assert.equal((await rpc(pair.access_token)).status, 401);
      assert.equal((await refresh(pair.refresh_token, { client_id: geminiClient })).status, 400);
    } finally {
      delete process.env.NOWEN_MCP_GEMINI_REDIRECT_URI;
    }
    configure(false);
    assert.equal((await app.request(metadata)).status, 404);
    configure(true, true, "http://note.example.com/mcp");
    assert.equal((await app.request(metadata)).status, 404);
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
