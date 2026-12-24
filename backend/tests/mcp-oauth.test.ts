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
    // Emulate OAuth tables from an earlier release, including an unredeemed
    // code and a live grant. Additive boot migration must not expand either.
    db.exec(`CREATE TABLE mcp_oauth_codes (
      hash TEXT PRIMARY KEY, clientId TEXT NOT NULL, resource TEXT NOT NULL, challenge TEXT NOT NULL,
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, userVersion INTEGER NOT NULL,
      books TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE mcp_oauth_grants (
      tokenId TEXT PRIMARY KEY REFERENCES api_tokens(id) ON DELETE CASCADE,
      clientId TEXT NOT NULL, resource TEXT NOT NULL, userVersion INTEGER NOT NULL, accessExpires INTEGER NOT NULL
    );
    INSERT INTO api_tokens (id,userId,name,tokenHash,scopes,resourceMode) VALUES
      ('oauth-old-fixture','a','legacy','legacy-hash','["notes:read","notebooks:read"]','restricted');
    INSERT INTO mcp_oauth_codes VALUES
      ('legacy-code','legacy-client','https://note.example.com/mcp','legacy-challenge','a',0,'[]',0);
    INSERT INTO mcp_oauth_grants VALUES ('oauth-old-fixture','legacy-client','https://note.example.com/mcp',0,0);`);
    app.route("/", createMcpOAuthRouter());
    assert.equal(db.prepare("SELECT extendedRead FROM mcp_oauth_codes WHERE hash='legacy-code'").pluck().get(), 0);
    assert.equal(db.prepare("SELECT extendedRead FROM mcp_oauth_grants WHERE tokenId='oauth-old-fixture'").pluck().get(), 0);
    db.prepare("DELETE FROM api_tokens WHERE id='oauth-old-fixture'").run();
    // Replay the migration against the same database: must be idempotent.
    createMcpOAuthRouter();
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
    app.route("/api/blocks", (await import("../src/routes/blocks")).default);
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
    const serviceStatus = async () => (await app.request(origin + "/api/mcp", {
      headers: { Authorization: "Bearer session-a" },
    })).json() as Promise<Record<string, unknown>>;
    assert.equal((await serviceStatus()).geminiConfigured, false);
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
    const codeFor = async (write = false, extendedRead?: boolean) => {
      const url = await callback({ writableIds: write ? ["a1"] : [], ...(extendedRead === undefined ? {} : { extendedRead }) });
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
    assert.equal(tools.length, 5);
    assert.ok((await (await rpc(token, "nowen_get_backlinks", { noteId: "note" })).json() as any).error);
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
    const rotated = await (await refresh(grant.refresh_token, { extendedRead: "true" })).json() as any;
    assert.notEqual(rotated.refresh_token, grant.refresh_token);
    assert.equal((await rpc(token)).status, 401);
    assert.equal((await rpc(rotated.access_token)).status, 200);
    assert.equal((await (await rpc(rotated.access_token)).json() as any).result.tools.length, 5);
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
    // Explicit opt-in grants four new read-only capabilities; they never
    // include unselected notebooks, writes, global catalogs or destructive operations.
    const extended = await (await exchange(await codeFor(false, true))).json() as any;
    const expandedTools = (await (await rpc(extended.access_token)).json() as any).result.tools;
    assert.equal(expandedTools.length, 9);
    for (const name of ["nowen_get_backlinks", "nowen_get_block", "nowen_search_blocks", "nowen_get_block_backlinks"]) {
      assert.ok(expandedTools.some((tool: any) => tool.name === name && tool.annotations.readOnlyHint));
    }
    for (const name of ["nowen_delete_note", "nowen_list_tags", "nowen_list_attachments", "nowen_resolve_link",
      "nowen_update_note", "nowen_list_tasks", "nowen_create_backup"]) {
      assert.ok(!expandedTools.some((tool: any) => tool.name === name));
      assert.ok((await (await rpc(extended.access_token, name)).json() as any).error);
    }
    assert.equal((await consent({ extendedRead: "true" })).status, 403);
    const { syncNoteBlocks } = await import("../src/lib/noteBlocks");
    const { noteLinksRepository } = await import("../src/repositories/noteLinksRepository");
    const tiptap = (blockId: string, text: string) => JSON.stringify({ type: "doc", content: [
      { type: "paragraph", attrs: { blockId }, content: [{ type: "text", text }] },
    ] });
    const seedNote = (id: string, book: string, title: string, blockId: string) => {
      const content = tiptap(blockId, title);
      db.prepare(`INSERT INTO notes(id,title,notebookId,userId,content,contentText,contentFormat)
        VALUES (?,?,?,'a',?,?,'tiptap-json')`).run(id, title, book, content, title);
      syncNoteBlocks(db, id, content, "tiptap-json");
    };
    seedNote("allowedTarget", "a1", "Needle public", "blk_allowed_target");
    seedNote("allowedSource", "a1", "Needle public source", "blk_allowed_source");
    seedNote("hiddenNote", "a2", "Needle PRIVATE", "blk_hidden_source");
    for (const source of ["allowedSource", "hiddenNote"]) {
      noteLinksRepository.replaceLinksForSource("a", source, [{
        targetNoteId: "allowedTarget", targetBlockId: "blk_allowed_target", sourceBlockId: source === "hiddenNote" ? "blk_hidden_source" : "blk_allowed_source",
        linkType: "block", linkText: source === "hiddenNote" ? "PRIVATE" : "public source", excerpt: "",
      }] as any);
    }
    const invoke = async (name: string, args: Record<string, unknown>) =>
      (await (await rpc(extended.access_token, name, args)).json()) as any;
    for (const [name, args] of [
      ["nowen_get_backlinks", { noteId: "allowedTarget" }],
      ["nowen_get_block_backlinks", { noteId: "allowedTarget", blockId: "blk_allowed_target" }],
      ["nowen_search_blocks", { query: "Needle" }],
      ["nowen_get_block", { noteId: "allowedTarget", blockId: "blk_allowed_target" }],
    ] as const) {
      const returned = await invoke(name, args);
      assert.equal(returned.result?.isError, undefined);
      assert.match(JSON.stringify(returned), /public/);
      assert.doesNotMatch(JSON.stringify(returned), /PRIVATE|hiddenNote/);
    }
    for (const [name, args] of [
      ["nowen_get_block", { noteId: "hiddenNote", blockId: "blk_hidden_source" }],
      ["nowen_get_backlinks", { noteId: "hiddenNote" }],
      ["nowen_get_block_backlinks", { noteId: "hiddenNote", blockId: "blk_hidden_source" }],
      ["nowen_get_block", { noteId: "allowedTarget/../../notes/hiddenNote", blockId: "blk_allowed_target" }],
      ["nowen_get_block", { noteId: "search", blockId: "blk_allowed_target" }],
      ["nowen_get_block", { noteId: "allowedTarget", blockId: "%2e%2e" }],
    ] as const) {
      const denied = await invoke(name, args);
      assert.ok(denied.error || denied.result?.isError);
      assert.doesNotMatch(JSON.stringify(denied), /Needle PRIVATE/);
    }
    const narrowed = await invoke("nowen_search_blocks", { query: "Needle", notebookId: "a2" });
    assert.doesNotMatch(JSON.stringify(narrowed), /Needle PRIVATE|hiddenNote/);
    const expandedRotated = await (await refresh(extended.refresh_token)).json() as any;
    assert.equal((await (await rpc(expandedRotated.access_token)).json() as any).result.tools.length, 9);
    // A grant never supersedes its current notebook entitlement: removing a
    // notebook grants row immediately removes it from reads. This also covers
    // a sync of revoked notebook access without changing the credential.
    const { hashApiToken } = await import("../src/lib/api-tokens");
    const expandedId = db.prepare("SELECT id FROM api_tokens WHERE tokenHash=?").pluck().get(hashApiToken(expandedRotated.access_token));
    db.prepare("DELETE FROM api_token_resources WHERE tokenId=?").run(expandedId);
    const revokedRead = await (await rpc(expandedRotated.access_token, "nowen_get_block", {
      noteId: "allowedTarget", blockId: "blk_allowed_target",
    })).json() as any;
    assert.ok(revokedRead.result?.isError);
    assert.doesNotMatch(JSON.stringify(revokedRead), /Needle public/);
    const revokedSearch = await (await rpc(expandedRotated.access_token, "nowen_search_blocks", { query: "Needle" })).json() as any;
    assert.doesNotMatch(JSON.stringify(revokedSearch), /Needle public|PRIVATE/);
    const explicitWrite = await (await exchange(await codeFor(true, true))).json() as any;
    assert.equal((await (await rpc(explicitWrite.access_token)).json() as any).result.tools.length, 14);
    configure(true, false);
    assert.equal((await (await rpc(explicitWrite.access_token)).json() as any).result.tools.length, 9);
    configure();
    const geminiRedirect = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-fixture";
    const otherGemini = geminiRedirect + "-different";
    const register = (redirect: string) => json(server.registration_endpoint, { redirect_uris: [redirect] });
    assert.equal((await register(geminiRedirect)).status, 400);
    process.env.NOWEN_MCP_GEMINI_REDIRECT_URI = geminiRedirect;
    try {
      const configuredStatus = await serviceStatus();
      assert.equal(configuredStatus.geminiConfigured, true);
      assert.doesNotMatch(JSON.stringify(configuredStatus), /user_bound_custom-mcp-fixture/);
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
      assert.equal((await (await rpc(pair.access_token)).json() as any).result.tools.length, 5);
      assert.equal((await geminiExchange()).status, 400);
      // Gemini uses the same consent capability policy and only a new
      // explicit authorization, not its registration request, expands it.
      const expandedApproval = await consent({ request: geminiRequest, extendedRead: true });
      assert.equal(expandedApproval.status, 200);
      const expandedCode = new URL((await expandedApproval.json() as any).redirect).searchParams.get("code")!;
      const expandedGemini = await (await geminiExchange({ code: expandedCode })).json() as any;
      assert.equal((await (await rpc(expandedGemini.access_token)).json() as any).result.tools.length, 9);
      const expandedListing = await (await rpc(expandedGemini.access_token, "nowen_search_blocks", { query: "Needle" })).text();
      assert.match(expandedListing, /Needle public/);
      assert.doesNotMatch(expandedListing, /Needle PRIVATE|hiddenNote/);
      delete process.env.NOWEN_MCP_GEMINI_REDIRECT_URI;
      assert.equal((await rpc(pair.access_token)).status, 401);
      assert.equal((await refresh(pair.refresh_token, { client_id: geminiClient })).status, 400);
      assert.equal((await serviceStatus()).geminiConfigured, false);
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
