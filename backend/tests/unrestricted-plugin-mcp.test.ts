/**
 * MCP tools of API V4 plugins: listed next to the built-in tools, called with the caller's API token so its scopes,
 * notebook grants and the read-only setting of MCP also bind what the plugin does in Nowen.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { Hono } from "hono";
import { packPlugin, v4Manifest } from "./helpers/unrestrictedPluginFixture";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-plugin-mcp-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.ELECTRON_USER_DATA = dir;
process.env.NOWEN_PLUGIN_OPEN_MODE = "1";

const PLUGIN = "dev.mcp-tools";
const SERVER = `
export async function register(ctx) {
  const tool = (name, handler) => ctx.mcp.registerTool({ name, description: "test " + name, inputSchema: { type: "object", properties: { id: { type: "string" } } }, handler });
  tool("plugin_read_note", async (args, meta) => {
    const response = await ctx.api.fetch("/api/notes/" + args.id);
    const body = await response.json();
    return { status: response.status, title: body.title ?? null, userId: meta.userId };
  });
  tool("plugin_write_note", async () => {
    await ctx.api.fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notebookId: "mcp-book-a", title: "From MCP" }) });
    return "written";
  });
  tool("plugin_as_other_user", async () => ctx.api.fetch("/api/notes/mcp-note-b", { userId: "mcp-b" }));
  tool("plugin_fails", async () => { throw new Error("tool failed on purpose"); });
  tool("plugin_rich", async () => ({ content: [{ type: "text", text: "as the plugin wrote it" }] }));
}
`;

after(async () => {
  const { unrestrictedHost } = await import("../src/plugins/unrestrictedHost");
  const { closeDb } = await import("../src/db/schema");
  await unrestrictedHost.disposeAll();
  closeDb();
});

test("DCC-006: plugin MCP tools are listed and called with the caller's API token", async () => {
  const { getDb } = await import("../src/db/schema");
  const { initApiTokensTable, hashApiToken, resolveApiToken } = await import("../src/lib/api-tokens");
  const { enforceApiTokenAccess } = await import("../src/middleware/api-token-resource-scope");
  const { createEmbeddedMcpRouter, createMcpSettingsRouter } = await import("../src/mcp");
  const { getPluginService } = await import("../src/plugins/pluginService");
  const { unrestrictedHost } = await import("../src/plugins/unrestrictedHost");
  const [{ default: notes }, { default: plugins }, { initAuditTables }] = await Promise.all([
    import("../src/routes/notes"), import("../src/routes/plugins"), import("../src/services/audit"),
  ]);
  const db = getDb();
  initApiTokensTable(db);
  initAuditTables();
  db.exec(`INSERT INTO users (id, username, passwordHash, role) VALUES ('mcp-a','mcp-a','hash','admin'), ('mcp-b','mcp-b','hash','user');
    INSERT INTO notebooks (id, name, userId) VALUES ('mcp-book-a','Book A','mcp-a'), ('mcp-book-hidden','Hidden','mcp-a'), ('mcp-book-b','Book B','mcp-b');
    INSERT INTO notes (id, title, notebookId, userId, content, contentText) VALUES
      ('mcp-note-a','Note A','mcp-book-a','mcp-a','A','A'), ('mcp-note-hidden','Hidden note','mcp-book-hidden','mcp-a','H','H'),
      ('mcp-note-b','Note B','mcp-book-b','mcp-b','B','B');`);
  const token = "nkn_plugin-mcp-test-token-user-a-12345678";
  db.prepare(`INSERT INTO api_tokens (id,userId,name,tokenHash,scopes,resourceMode) VALUES ('t-a','mcp-a','a',?,?,'restricted')`)
    .run(hashApiToken(token), JSON.stringify(["notes:read", "notes:write", "notebooks:read"]));
  db.prepare(`INSERT INTO api_token_resources (id,tokenId,resourceType,resourceId,permission,includeDescendants) VALUES ('g-a','t-a','notebook','mcp-book-a','write',0)`).run();

  const app = new Hono();
  app.route("/mcp", createEmbeddedMcpRouter((request) => app.fetch(request)));
  app.use("/api/*", async (c, next) => {
    for (const header of ["X-User-Id", "X-Auth-Mode", "X-Api-Token-Id", "X-Api-Scopes", "X-Api-Resource-Mode"]) c.req.raw.headers.delete(header);
    const bearer = (c.req.header("Authorization") || "").slice(7);
    if (bearer === "admin-session") c.req.raw.headers.set("X-User-Id", "mcp-a");
    else {
      const resolved = resolveApiToken(db, bearer);
      if (!resolved) return c.json({ error: "Unauthorized" }, 401);
      c.req.raw.headers.set("X-User-Id", resolved.userId);
      c.req.raw.headers.set("X-Auth-Mode", "api-token");
      c.req.raw.headers.set("X-Api-Token-Id", resolved.tokenId);
      c.req.raw.headers.set("X-Api-Resource-Mode", resolved.resourceMode);
      c.req.raw.headers.set("X-Api-Scopes", resolved.scopes.join(","));
    }
    await next();
  });
  app.use("/api/*", enforceApiTokenAccess);
  app.route("/api/mcp", createMcpSettingsRouter());
  app.route("/api/plugins", plugins);
  app.route("/api/notes", notes);
  await getPluginService().startResidentPlugins((request) => app.fetch(request));

  const session = { Authorization: "Bearer admin-session" };
  const configure = async (allowWrite: boolean) => assert.equal((await app.request("http://localhost/api/mcp", {
    method: "PUT", headers: { ...session, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true, allowWrite, publicUrl: "https://note.example.com/mcp" }),
  })).status, 200);
  const rpc = async (method: string, params: unknown = {}) => {
    const response = await app.request("https://note.example.com/mcp", { method: "POST", headers: {
      Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }) });
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json() as { id: number; result?: any; error?: any };
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => (await rpc("tools/call", { name, arguments: args })).result;

  const form = new FormData();
  form.append("file", new File([await packPlugin({
    "manifest.json": JSON.stringify(v4Manifest(PLUGIN)), "server/index.mjs": SERVER,
  })], "mcp.nowen-plugin"));
  const installed = await app.request("http://localhost/api/plugins/install", { method: "POST", headers: session, body: form });
  assert.equal(installed.status, 201, await installed.clone().text());
  await configure(false);

  await test("tools/list merges plugin tools with the built-in ones", async () => {
    const listed = await rpc("tools/list");
    assert.equal(listed.id, 7);
    const names = listed.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes("nowen_list_notebooks"), "built-in tools stay");
    const own = listed.result.tools.find((tool: { name: string }) => tool.name === "plugin_read_note");
    assert.deepEqual(own, { name: "plugin_read_note", description: "test plugin_read_note", inputSchema: { type: "object", properties: { id: { type: "string" } } } });
  });

  await test("the token's notebook grants decide what a plugin tool can read", async () => {
    assert.deepEqual(JSON.parse((await call("plugin_read_note", { id: "mcp-note-a" })).content[0].text), { status: 200, title: "Note A", userId: "mcp-a" });
    const hidden = JSON.parse((await call("plugin_read_note", { id: "mcp-note-hidden" })).content[0].text);
    assert.notEqual(hidden.status, 200, "a note of the same user outside the token's grant stays out of reach");
    assert.equal(hidden.title, null);
  });

  await test("read-only MCP refuses writes, and a tool cannot act for another user", async () => {
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM notes WHERE title='From MCP'").get() as { n: number }).n;
    const refused = await call("plugin_write_note");
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /只读/);
    assert.equal(count(), 0);
    const other = await call("plugin_as_other_user");
    assert.equal(other.isError, true);
    assert.match(other.content[0].text, /调用它的用户/);

    await configure(true);
    assert.deepEqual(await call("plugin_write_note"), { content: [{ type: "text", text: "written" }] });
    assert.equal(count(), 1);
  });

  await test("failures are tool results, and a tool may answer in MCP's own format", async () => {
    assert.deepEqual(await call("plugin_fails"), { content: [{ type: "text", text: "tool failed on purpose" }], isError: true });
    assert.deepEqual(await call("plugin_rich"), { content: [{ type: "text", text: "as the plugin wrote it" }] });
  });

  await test("disabling the plugin removes its tools", async () => {
    assert.equal((await app.request(`http://localhost/api/plugins/${PLUGIN}/disable`, { method: "POST", headers: session })).status, 200);
    assert.deepEqual(unrestrictedHost.mcpTools(), []);
    const names = (await rpc("tools/list")).result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(!names.some((name: string) => name.startsWith("plugin_")));
    const gone = await rpc("tools/call", { name: "plugin_read_note", arguments: { id: "mcp-note-a" } });
    assert.ok(gone.error || gone.result?.isError, "the built-in server does not know the tool");
  });
});
