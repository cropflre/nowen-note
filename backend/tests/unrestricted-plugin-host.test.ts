/**
 * Open extension platform (API V4): flag, manifest, package, lifecycle and runtime rules. What needs the production entry,
 * a login or a restart is covered in unrestricted-plugin-process.test.ts.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { Hono } from "hono";
import JSZip from "jszip";
import { getDb, closeDb } from "../src/db/schema";
import { getPluginDevRoot } from "../src/plugins/packageInstaller";
import { getPluginService } from "../src/plugins/pluginService";
import { getExtensionPlatformFeatureFlags } from "../src/plugins/featureFlags";
import { parsePluginManifest } from "../src/plugins/manifest";
import { validatePluginPackage } from "../src/plugins/packageValidator";
import { getPluginDataRoot, unrestrictedHost } from "../src/plugins/unrestrictedHost";
import { packPlugin, v4Manifest, withOpenMode, writePlugin, type PluginFiles } from "./helpers/unrestrictedPluginFixture";

const ADMIN = "v4-admin";
const USER = "v4-user";
const EMPTY_DOC = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });
const V2 = { publisher: "dev", repository: "https://example.com/plugin", license: "MIT", engines: { nowen: ">=1.5.0 <2.0.0" }, categories: ["test"] };
process.env.NOWEN_PLUGIN_OPEN_MODE = "1";

type Json = Record<string, any>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what: string, done: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!await done()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await sleep(5);
  }
}

/** The production routes behind a stand-in for the login middleware. */
let application: Promise<Hono> | undefined;
function getApp(): Promise<Hono> {
  return application ??= (async () => {
    const [{ default: plugins }, { default: notes }, { automationEventCaptureMiddleware }, { verifyLoginToken }, { initAuditTables }] = await Promise.all([
      import("../src/routes/plugins"), import("../src/routes/notes"), import("../src/automation/eventCapture"), import("../src/lib/auth-security"), import("../src/services/audit"),
    ]);
    const db = getDb();
    initAuditTables();
    for (const [id, role] of [[ADMIN, "admin"], [USER, "user"]]) {
      db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,'fixture',?)").run(id, id, role);
      db.prepare("INSERT INTO notebooks(id,userId,name) VALUES (?,?,?)").run(`${id}-book`, id, id);
    }
    const app = new Hono();
    app.use("/api/*", async (c, next) => {
      const bearer = c.req.header("Authorization")?.slice(7); // Minted by ctx.api.fetch.
      if (bearer) c.req.raw.headers.set("X-User-Id", verifyLoginToken(bearer)!.userId);
      await next();
    });
    app.use("/api/*", automationEventCaptureMiddleware);
    app.route("/api/plugins", plugins);
    app.route("/api/notes", notes);
    app.get("/api/ext-assets/:pluginId/*", unrestrictedHost.handleAssetRequest);
    app.all("/api/ext/:pluginId/public/*", unrestrictedHost.handlePublicRequest);
    app.all("/api/ext/:pluginId/*", unrestrictedHost.handleExtRequest);
    await getPluginService().startResidentPlugins((request) => app.fetch(request));
    return app;
  })();
}

async function call(target: string, init: { as?: string; method?: string; json?: unknown; body?: BodyInit } = {}): Promise<{ status: number; body: Json; text: string }> {
  const response = await (await getApp()).request(target, {
    method: init.method || (init.json === undefined && init.body === undefined ? "GET" : "POST"),
    headers: { "X-User-Id": init.as || ADMIN, ...(init.json === undefined ? {} : { "Content-Type": "application/json" }) },
    body: init.json === undefined ? init.body : JSON.stringify(init.json),
  });
  const text = await response.text();
  return { status: response.status, text, body: (() => { try { return JSON.parse(text); } catch { return {}; } })() };
}

async function install(files: PluginFiles, as = ADMIN): Promise<{ status: number; body: Json; text: string }> {
  const form = new FormData();
  form.append("file", new File([await packPlugin(files)], "test.nowen-plugin"));
  return call("/api/plugins/install", { as, body: form });
}

/** A package whose root route answers with its version, or whatever `register` does. */
function versioned(id: string, version: string, register = ""): PluginFiles {
  return {
    "manifest.json": JSON.stringify(v4Manifest(id, { version })),
    "server/index.mjs": `export async function register(ctx) { ctx.router.get("/", (c) => c.json({ version: ctx.version })); ${register} }`,
  };
}

const runningVersion = async (id: string) => (await call(`/api/ext/${id}/`)).body.version as string | undefined;

after(async () => {
  await unrestrictedHost.disposeAll();
  closeDb();
});

test("open mode is on unless it is switched off explicitly", async () => {
  for (const [value, expected] of [[undefined, true], ["", true], ["1", true], ["0", false], ["false", false], ["off", false]] as const) {
    await withOpenMode(value, () => assert.equal(getExtensionPlatformFeatureFlags().openMode, expected, `NOWEN_PLUGIN_OPEN_MODE=${value}`));
  }
});

test("V4 manifests need little, but what they name must stay inside the plugin", async () => {
  const minimal = parsePluginManifest(v4Manifest("dev.minimal", { entries: {} }));
  assert.equal(minimal.apiVersion, 4);
  assert.ok(parsePluginManifest(v4Manifest("my-super-plugin", {
    permissions: ["*"], publisher: "dev", engines: { nowen: ">=1.6.0" }, categories: ["tools"], keywords: ["x"], futureField: true,
    entries: { server: "server/index.mjs", frontend: "frontend/index.js", styles: ["frontend/style.css"], assetsDir: "static" },
    contributes: { settings: [{ key: "endpoint", type: "string", title: "Endpoint" }], appPages: [{ id: "main", title: "Main", entry: "pages/index.html", platforms: ["web", "desktop"] }] },
  })));
  for (const [what, overrides] of Object.entries<Json>({
    "parent directory": { entries: { server: "../outside.mjs" } }, "nested parent directory": { entries: { server: "server/../../outside.mjs" } },
    "absolute path": { entries: { server: "/etc/passwd" } }, "Windows path": { entries: { server: "C:\\server.mjs" } }, "current directory": { entries: { assetsDir: "." } },
    "misspelled entry": { entries: { servr: "server/index.mjs" } }, "missing entries": { entries: undefined }, "wrong runtime": { runtime: "sandbox-js" },
    "unknown permission": { permissions: ["everything"] }, "newer Nowen": { engines: { nowen: ">=99.0.0" } }, "ID without a separator": { id: "plugin" }, "ID with a path": { id: "../x.y" },
  })) assert.throws(() => parsePluginManifest(v4Manifest("dev.refused", overrides)), undefined, what);
  await withOpenMode("0", () => assert.throws(() => parsePluginManifest(v4Manifest("dev.refused")), { code: "PLUGIN_OPEN_MODE_REQUIRED" }));
});

test("V4 packages may carry node_modules and binaries; traversal, symlinks and other API versions gain nothing", async () => {
  const extras: PluginFiles = { "server/node_modules/dep/index.js": "export default 1", "assets/engine.wasm": Buffer.from([0, 0x61, 0x73, 0x6d]), "bin/tool.exe": Buffer.from("MZ"), "native/addon.node": Buffer.from([1]) };
  const { manifest } = await validatePluginPackage(await packPlugin({ ...versioned("dev.packed", "1.0.0"), ...extras }));
  assert.equal(manifest.id, "dev.packed");
  await assert.rejects(async () => validatePluginPackage(await packPlugin({ "manifest.json": JSON.stringify(v4Manifest("dev.packed")) })), /server\/index\.mjs/, "a named entry must be in the package");

  const v2 = { ...V2, id: "dev.v2", name: "V2", description: "V2", version: "1.0.0", apiVersion: 2, runtime: "sandbox-js", main: "main.js", permissions: [], actions: [{ id: "run", name: "Run" }] };
  await assert.rejects(async () => validatePluginPackage(await packPlugin({ "manifest.json": JSON.stringify(v2), "main.js": "export default {}", "node_modules/dep/index.js": "" })), /禁止文件/);
  await withOpenMode("0", () => assert.rejects(async () => validatePluginPackage(await packPlugin({ ...versioned("dev.packed", "1.0.0"), ...extras }))));

  const hostile = async (build: (zip: JSZip) => void) => {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(versioned("dev.packed", "1.0.0"))) zip.file(name, content);
    build(zip);
    return zip.generateAsync({ type: "nodebuffer", platform: "UNIX" });
  };
  await assert.rejects(async () => validatePluginPackage(await hostile((zip) => zip.file("../escape.mjs", "x"))), /路径|非法|不安全/);
  await assert.rejects(async () => validatePluginPackage(await hostile((zip) => zip.file("server/link", "/etc/passwd", { unixPermissions: 0o120777 }))), /符号链接/);
});

test("installing starts a plugin at once, updates replace it and a broken update leaves the old version running", async () => {
  const id = "dev.lifecycle";
  assert.equal((await install(versioned(id, "1.0.0"), USER)).status, 403, "administrators only");
  assert.equal(getPluginService().registry.get(id), undefined);

  const first = await install({ ...versioned(id, "1.0.0"), "manifest.json": JSON.stringify(v4Manifest(id, { permissions: ["notes:read"] })) });
  assert.equal(first.status, 201, first.text);
  assert.deepEqual([first.body.plugin.status, first.body.plugin.lifecycleState], ["enabled", "stable"]);
  assert.deepEqual(first.body.plugin.permissions.map((item: Json) => [item.permission, Boolean(item.granted)]), [["notes:read", true]]);
  assert.equal(await runningVersion(id), "1.0.0");

  assert.equal((await install(versioned(id, "2.0.0"))).body.plugin.version, "2.0.0");
  assert.equal(await runningVersion(id), "2.0.0");

  const broken = await install(versioned(id, "3.0.0", "throw new Error('cannot start');"));
  assert.deepEqual([broken.status, broken.body.code], [400, "PLUGIN_RUNTIME_ERROR"], broken.text);
  assert.match(broken.body.error, /cannot start/);
  assert.equal(await runningVersion(id), "2.0.0");
  assert.equal(getPluginService().registry.get(id)!.status, "enabled");

  const rolledBack = await call(`/api/plugins/${id}/rollback`, { json: { version: "1.0.0" } });
  assert.equal(rolledBack.status, 200, rolledBack.text);
  assert.equal(await runningVersion(id), "1.0.0");

  // What the administrator switched off stays off, also across an update.
  assert.equal((await call(`/api/plugins/${id}/disable`, { method: "POST" })).status, 200);
  assert.equal((await call(`/api/ext/${id}/`)).body.code, "PLUGIN_NOT_ENABLED");
  assert.equal((await install(versioned(id, "4.0.0"))).body.plugin.status, "disabled");
  assert.equal(await runningVersion(id), undefined);
  assert.equal((await call(`/api/plugins/${id}/enable`, { method: "POST" })).status, 200);
  assert.equal(await runningVersion(id), "4.0.0");
});

test("a plugin that fails on its first start explains why and can be replaced by a fixed version", async () => {
  const id = "dev.first-start";
  const failed = await install(versioned(id, "1.0.0", "throw new Error('missing setting');"));
  assert.equal(failed.status, 400);
  const record = (await call(`/api/plugins/${id}`)).body;
  assert.notEqual(record.status, "enabled");
  assert.match(`${record.lastError} ${record.autoRollbackReason}`, /missing setting/);
  assert.equal((await install(versioned(id, "1.0.1"))).body.plugin?.status, "enabled");
  assert.equal(await runningVersion(id), "1.0.1");
});

test("enterprise policy stops running V4 code and blocks new installs, and open mode does not override it", async () => {
  const id = "dev.policy";
  await install(versioned(id, "1.0.0"));
  assert.equal(await runningVersion(id), "1.0.0");
  try {
    for (const policy of [{ allowNodeRuntime: false }, { allowNodeRuntime: true, blockedExtensions: [id] }, { blockedExtensions: [], allowedPublishers: ["someone-else"] }]) {
      assert.equal((await call("/api/plugins/policy", { method: "PUT", json: policy })).status, 200);
      assert.equal((await call(`/api/ext/${id}/`)).status, 404, JSON.stringify(policy));
      assert.equal(unrestrictedHost.reloadNonce(id), null, "the code is gone, not only its routes");
      assert.equal((await install(versioned(id, "2.0.0"))).status, 400);
    }
  } finally {
    await call("/api/plugins/policy", { method: "PUT", json: { allowNodeRuntime: true, blockedExtensions: [], allowedPublishers: [] } });
  }
  assert.equal(await runningVersion(id), "1.0.0", "back without reinstalling");
});

test("DCC-007: uninstalling keeps the plugin's own data unless its deletion is requested", async () => {
  const id = "dev.own-data";
  const files = versioned(id, "1.0.0", `
    ctx.db.exec("CREATE TABLE IF NOT EXISTS items(value TEXT)");
    ctx.router.post("/items", async (c) => { const { writeFileSync } = await import("node:fs"); writeFileSync(ctx.dataDir + "/big.bin", Buffer.alloc(1000)); ctx.db.prepare("INSERT INTO items VALUES (?)").run(await c.req.text()); return c.body(null, 204); });
    ctx.router.get("/items", (c) => c.json(ctx.db.prepare("SELECT value FROM items").pluck().all()));`);
  const dataDirectory = path.join(getPluginDataRoot(), id);
  await install(files);
  assert.equal((await call(`/api/ext/${id}/items`, { body: "first" })).status, 204);
  assert.equal((await call(`/api/plugins/${id}`, { method: "DELETE", as: USER, json: { deleteAppData: true } })).status, 403);
  assert.equal((await call(`/api/plugins/${id}`, { method: "DELETE" })).status, 200);
  assert.equal((await call(`/api/ext/${id}/items`)).status, 404);
  assert.deepEqual([fs.existsSync(path.join(dataDirectory, "plugin.db")), fs.existsSync(path.join(dataDirectory, "files", "big.bin"))], [true, true]);

  await install(files);
  assert.deepEqual((await call(`/api/ext/${id}/items`)).body, ["first"], "a reinstall finds its data again");
  assert.equal((await call(`/api/plugins/${id}`, { method: "DELETE", json: { deleteAppData: true } })).status, 200);
  assert.equal(fs.existsSync(dataDirectory), false);
  assert.ok(fs.existsSync(getPluginDataRoot()), "only this plugin's directory is removed");
});

test("a scan of plugins-dev loads what it can, reports the rest and respects what is switched off", async () => {
  const root = getPluginDevRoot();
  const scan = async () => Object.fromEntries((await call("/api/plugins/dev/scan", { method: "POST" })).body.plugins.map((item: Json) => [item.directory, item]));
  await install(versioned("dev.taken", "1.0.0"));
  writePlugin(path.join(root, "good"), versioned("dev.scan-good", "1.0.0"));
  writePlugin(path.join(root, "taken"), versioned("dev.taken", "2.0.0"));
  writePlugin(path.join(root, "broken-json"), { "manifest.json": "{" });
  writePlugin(path.join(root, "broken-start"), versioned("dev.scan-broken", "1.0.0", "throw new Error('no luck');"));
  writePlugin(path.join(root, "not-a-plugin"), { "readme.txt": "x" });

  assert.equal((await call("/api/plugins/dev/scan", { method: "POST", as: USER })).status, 403);
  const first = await scan();
  assert.deepEqual(Object.keys(first).sort(), ["broken-json", "broken-start", "good", "taken"]);
  assert.deepEqual([first.good.status, first.taken.code, first["broken-json"].status, first["broken-start"].code], ["enabled", "PLUGIN_DEV_RELOAD_REQUIRES_UNINSTALL", "error", "PLUGIN_RUNTIME_ERROR"]);
  assert.deepEqual([await runningVersion("dev.scan-good"), await runningVersion("dev.taken")], ["1.0.0", "1.0.0"], "an installed plugin is not taken over");

  // Edits apply on the next scan, including a new version number and a permission nobody approved by hand.
  writePlugin(path.join(root, "good"), { ...versioned("dev.scan-good", "1.1.0"), "manifest.json": JSON.stringify(v4Manifest("dev.scan-good", { version: "1.1.0", permissions: ["tags:read"] })) });
  writePlugin(path.join(root, "broken-start"), versioned("dev.scan-broken", "1.0.0"));
  const second = await scan();
  assert.deepEqual([second.good.version, second["broken-start"].status], ["1.1.0", "enabled"]);
  assert.deepEqual([await runningVersion("dev.scan-good"), await runningVersion("dev.scan-broken")], ["1.1.0", "1.0.0"]);
  assert.ok(getPluginService().permissions.allDeclaredGranted("dev.scan-good"));
  assert.equal(getPluginService().listVersions("dev.scan-good").length, 1, "a directory has no history to roll back to");

  await call("/api/plugins/dev.scan-good/disable", { method: "POST" });
  assert.equal((await scan()).good.status, "disabled");
  assert.equal(await runningVersion("dev.scan-good"), undefined);

  // A typo must not stop the version that works.
  fs.writeFileSync(path.join(root, "broken-start", "manifest.json"), "{");
  assert.equal((await call("/api/plugins/dev.scan-broken/reload", { method: "POST" })).status, 400);
  assert.equal(await runningVersion("dev.scan-broken"), "1.0.0");
  // Code that no longer starts does: there is nothing left to run, and a reload after the fix brings it back.
  writePlugin(path.join(root, "broken-start"), versioned("dev.scan-broken", "1.0.0", "throw new Error('worse');"));
  assert.equal((await call("/api/plugins/dev.scan-broken/reload", { method: "POST" })).body.code, "PLUGIN_RUNTIME_ERROR");
  assert.equal((await call("/api/plugins/dev.scan-broken")).body.status, "error");
  writePlugin(path.join(root, "broken-start"), versioned("dev.scan-broken", "1.0.0"));
  assert.equal((await call("/api/plugins/dev.scan-broken/reload", { method: "POST" })).body.plugin.status, "enabled");
  assert.equal(await runningVersion("dev.scan-broken"), "1.0.0");
  // The Extension Center offers "enable" for a plugin in error state.
  getPluginService().registry.setStatus("dev.scan-broken", "error", "worse");
  assert.equal((await call("/api/plugins/dev.scan-broken/enable", { method: "POST" })).body.plugin.status, "enabled");
  assert.equal(await runningVersion("dev.scan-broken"), "1.0.0");
});

test("events, timers and MCP tools belong to the loaded plugin and end with it", async () => {
  const id = "dev.runtime";
  const seen: string[] = (globalThis as Json).v4Seen = [];
  await install(versioned(id, "1.0.0", `
    const seen = globalThis.v4Seen;
    ctx.events.on("note.created", (event) => { seen.push("exact:" + event.resource.id); });
    ctx.events.on("note.*", (event) => { seen.push("prefix:" + event.type); throw new Error("handlers are guarded"); });
    const off = ctx.events.on("*", () => { seen.push("never"); });
    off();
    ctx.events.on("custom.ping", (event) => { seen.push("ping:" + event.data.value + ":" + event.actor.userId); });
    ctx.router.post("/ping", (c) => { ctx.events.emit("custom.ping", { value: 7 }); return c.body(null, 204); });
    let running = 0;
    ctx.scheduler.setInterval(async () => { running += 1; seen.push("interval:" + running); await new Promise((r) => setTimeout(r, 30)); running -= 1; }, 5);
    ctx.scheduler.cron("* * * * * *", () => { seen.push("cron"); });
    ctx.mcp.registerTool({ name: "runtime_tool", description: "x", inputSchema: { type: "object" }, handler: async (args, meta) => ({ args, meta }) });
    ctx.router.get("/refusals", (c) => {
      const attempt = (fn) => { try { fn(); return "accepted"; } catch (error) { return error.code || error.name; } };
      return c.json([
        attempt(() => ctx.mcp.registerTool({ name: "nowen_search", description: "", inputSchema: {}, handler: async () => 1 })),
        attempt(() => ctx.mcp.registerTool({ name: "runtime_tool", description: "", inputSchema: {}, handler: async () => 1 })),
        attempt(() => ctx.scheduler.setInterval(() => {}, 2 ** 31)),
        attempt(() => ctx.scheduler.cron("not a cron", () => {})),
      ]);
    });
    ctx.onDispose(() => { seen.push("disposed"); });`));

  const note = await call("/api/notes", { as: USER, json: { notebookId: `${USER}-book`, title: "Event", content: EMPTY_DOC, contentText: "" } });
  assert.equal(note.status, 201, note.text);
  await waitFor("both subscriptions", () => seen.includes(`exact:${note.body.id}`) && seen.includes("prefix:note.created"));
  assert.equal((await call(`/api/ext/${id}/ping`, { as: USER, method: "POST" })).status, 204);
  await waitFor("the plugin's own event", () => seen.includes(`ping:7:${USER}`));
  assert.equal((getDb().prepare("SELECT COUNT(*) AS count FROM automation_events WHERE type='custom.ping'").get() as Json).count, 0, "plugin events are not stored");
  await waitFor("cron", () => seen.includes("cron"));
  assert.ok(seen.includes("interval:1") && !seen.includes("interval:2"), "a run still in progress is not started again");
  assert.deepEqual(unrestrictedHost.mcpTools().map((tool) => [tool.name, tool.pluginId]), [["runtime_tool", id]]);
  const [reserved, duplicate, range, cron] = (await call(`/api/ext/${id}/refusals`)).body as unknown as string[];
  assert.deepEqual([reserved, duplicate, range], ["PLUGIN_MCP_TOOL_INVALID", "PLUGIN_MCP_TOOL_CONFLICT", "RangeError"]);
  assert.notEqual(cron, "accepted");

  await call(`/api/plugins/${id}/disable`, { method: "POST" });
  assert.equal(seen.at(-1), "disposed");
  assert.deepEqual(unrestrictedHost.mcpTools(), []);
  await call("/api/notes", { as: USER, json: { notebookId: `${USER}-book`, title: "Unseen", content: EMPTY_DOC, contentText: "" } });
  await sleep(1100);
  assert.equal(seen.at(-1), "disposed", "no timer, cron or subscription survives");
});

test("DCC-006: ctx.api.fetch acts for the right user and stops a plugin that keeps triggering itself", async () => {
  const id = "dev.api";
  const depths: number[] = (globalThis as Json).v4Depths = [];
  await install(versioned(id, "1.0.0", `
    const create = (title, init = {}) => ctx.api.fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notebookId: init.notebookId, title, content: ${JSON.stringify(EMPTY_DOC)}, contentText: "" }), ...(init.userId ? { userId: init.userId } : {}) });
    let background;
    ctx.scheduler.setInterval(() => { background ??= create("background", { notebookId: "${ADMIN}-book" }).then((r) => r.status); }, 1);
    ctx.router.get("/background", async (c) => { while (!background) await new Promise((r) => setTimeout(r, 2)); return c.json(await background); });
    ctx.router.post("/as", async (c) => { const { notebookId, userId } = await c.req.json(); return c.json((await create("as", { notebookId, userId })).status); });
    ctx.router.get("/targets", async (c) => {
      const results = [];
      for (const target of ["https://example.com/", "//example.com/", "api/notes", "/\\\\example.com/"]) results.push(await ctx.api.fetch(target).then(() => "accepted", (error) => error.code || error.name));
      return c.json(results);
    });
    ctx.events.on("note.created", async (event) => {
      if (!globalThis.v4Loop || event.actor.userId !== "${USER}") return;
      globalThis.v4Depths.push(event.metadata.depth);
      await create("loop", { notebookId: "${USER}-book" });
    });`));

  assert.equal((await call(`/api/ext/${id}/background`)).text, "201", "background work acts for whoever installed the plugin");
  assert.equal((await call(`/api/ext/${id}/as`, { as: USER, json: { notebookId: `${ADMIN}-book` } })).text, "403");
  assert.equal((await call(`/api/ext/${id}/as`, { as: USER, json: { notebookId: `${ADMIN}-book`, userId: ADMIN } })).text, "201", "unless the plugin names the user");
  assert.equal((await call(`/api/ext/${id}/as`, { as: USER, json: { notebookId: `${ADMIN}-book`, userId: "nobody" } })).body.code, "PLUGIN_RUNTIME_ERROR");
  getDb().prepare("UPDATE users SET isDisabled=1 WHERE id=?").run(USER);
  assert.equal((await call(`/api/ext/${id}/as`, { json: { notebookId: `${USER}-book`, userId: USER } })).body.code, "PLUGIN_RUNTIME_ERROR", "a disabled account cannot be used");
  getDb().prepare("UPDATE users SET isDisabled=0 WHERE id=?").run(USER);
  assert.deepEqual((await call(`/api/ext/${id}/targets`)).body, Array(4).fill("PLUGIN_API_PATH_INVALID"), "the login it mints never leaves Nowen");

  (globalThis as Json).v4Loop = true;
  const count = () => (getDb().prepare("SELECT COUNT(*) AS count FROM notes WHERE title='loop'").get() as Json).count as number;
  await call("/api/notes", { as: USER, json: { notebookId: `${USER}-book`, title: "start", content: EMPTY_DOC, contentText: "" } });
  let last = -1;
  await waitFor("the chain to stop", async () => { const now = count(); const still = now === last; last = now; await sleep(60); return still && now > 0; });
  (globalThis as Json).v4Loop = false;
  const { MAX_EVENT_DEPTH } = await import("../src/automation/eventPublisher");
  assert.equal(count(), MAX_EVENT_DEPTH);
  assert.deepEqual(depths, Array.from({ length: MAX_EVENT_DEPTH + 1 }, (_, depth) => depth));
});

test("V1/V2 code plugins and development directories start without approval, but only while open mode is on", async () => {
  const v2 = (id: string, version = "1.0.0") => ({
    "manifest.json": JSON.stringify({ ...V2, id, name: id, description: "V2", version, apiVersion: 2, runtime: "node-action", main: "main.mjs", permissions: ["notes:read"], actions: [{ id: "run", name: "Run" }] }),
    "main.mjs": "export default { actions: { run: async () => ({ text: 'ran' }) } }",
  });
  const run = (id: string) => call(`/api/plugins/${id}/actions/run/execute`, { as: USER, json: { input: {} } });
  const installed = await install(v2("dev.v2-open"));
  assert.deepEqual([installed.status, installed.body.plugin?.status, installed.body.plugin?.lifecycleState], [201, "enabled", "stable"], installed.text);
  assert.equal((await run("dev.v2-open")).body.data.text, "ran");

  writePlugin(path.join(getPluginDevRoot(), "v2-dev"), v2("dev.v2-dev"));
  const loaded = await call("/api/plugins/dev/load", { json: { directory: path.join(getPluginDevRoot(), "v2-dev") } });
  assert.equal(loaded.body.plugin?.status, "enabled", loaded.text);

  await withOpenMode("0", async () => {
    assert.equal((await run("dev.v2-open")).status, 409, "the waived confirmation is needed again");
    const refused = await install(v2("dev.v2-strict"));
    assert.deepEqual([refused.status, refused.body.code], [409, "PLUGIN_NODE_RUNTIME_CONFIRMATION_REQUIRED"]);
    assert.equal((await install(versioned("dev.v4-strict", "1.0.0"))).body.code, "PLUGIN_OPEN_MODE_REQUIRED");
    assert.equal((await call("/api/ext/dev.lifecycle/")).status, 404, "V4 routes close at once");
  });
  assert.equal((await run("dev.v2-open")).body.data.text, "ran");
});

test("a fault of Nowen itself still ends the process while V4 plugins are loaded", () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", path.resolve(__dirname, "helpers/unrestrictedHostFault.ts")], {
    encoding: "utf8", timeout: 60_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, DB_PATH: undefined, ELECTRON_USER_DATA: undefined },
  });
  assert.match(stderr, /\[plugin:dev\.fault\] .*stray plugin error/);
  assert.match(stdout, /survived the plugin/);
  assert.match(stderr, /fault in Nowen/);
  assert.equal(status, 1);
  assert.doesNotMatch(stdout, /survived Nowen/);
});
