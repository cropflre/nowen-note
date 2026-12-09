/** V3 apps in open mode: the whole Host API through the Bridge and larger quotas, while permissions and access checks stay. */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { Hono } from "hono";
import { closeDb, getDb } from "../src/db/schema";
import { validateAppBridgeRequestV3 } from "../src/plugins/appBridgeV3";
import { buildAppDocumentV3 } from "../src/plugins/appDocumentV3";
import { getPluginService } from "../src/plugins/pluginService";
import type { PluginManifestV3 } from "../src/plugins/types";
import router, { pluginAppDocumentResponse } from "../src/routes/plugins";
import { setUserAISettings } from "../src/services/user-ai-settings";
import { packPlugin, withOpenMode, type PluginFiles } from "./helpers/unrestrictedPluginFixture";

const OWNER = "open-owner", VIEWER = "open-viewer", SPACE = "open-space";
const FULL = "dev.full-app", READER = "dev.reader-app";
const ALL_PERMISSIONS = ["notes:read", "notes:write", "notebooks:read", "notebooks:write", "tags:read", "tags:write", "tasks:read", "attachments:read",
  "diary:read", "diary:write", "mindmaps:read", "mindmaps:write", "plugin-storage:read", "plugin-storage:write", "external:fetch", "capture:write", "ai:invoke"];
process.env.NOWEN_PLUGIN_OPEN_MODE = "1";
process.env.NOWEN_EXTENSION_V3_INSPECTORS = "1";

type Json = Record<string, any>;
const db = getDb(), service = getPluginService(), app = new Hono();
app.route("/api/plugins", router);
app.get("/api/plugin-ui-v3/:ticket", pluginAppDocumentResponse);
let local: Server, localUrl = "", sequence = 0;

async function request(target: string, body: unknown, as = OWNER): Promise<{ status: number; body: Json }> {
  const payload = JSON.stringify(body);
  const headers = { "X-User-Id": as, Authorization: `Bearer ${as}`, "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(payload)) };
  const response = await app.request(target, { method: "POST", headers, body: payload });
  const text = await response.text();
  return { status: response.status, body: (() => { try { return JSON.parse(text); } catch { return { text }; } })() };
}

function manifestV3(id: string, permissions: string[], assets: PluginFiles): PluginManifestV3 {
  return {
    id, name: id, description: "V3 open mode test", version: "1.0.0", apiVersion: 3, publisher: "dev", engines: { nowen: ">=1.5.3" }, runtime: "declarative",
    categories: ["productivity"], repository: "https://example.com/plugin", license: "MIT", permissions,
    contributes: {
      appPages: [{ id: "home", title: "Home", entry: "ui/index.html", platforms: ["web", "desktop"], requiredPermissions: [] }],
      ...(permissions.includes("notes:read") ? { inspectors: [{ id: "resource", title: "Resource", pageId: "home", resourceTypes: ["note"] }] } : {}),
      uiAssets: Object.fromEntries(Object.entries(assets).map(([file, content]) => [file, "sha256:" + crypto.createHash("sha256").update(content).digest("hex")])),
    },
  } as unknown as PluginManifestV3;
}

async function installApp(id: string, permissions: string[], assets: PluginFiles = { "ui/index.html": "<p>Hello</p>" }): Promise<Json> {
  return service.install(await packPlugin({ ...assets, "manifest.json": JSON.stringify(manifestV3(id, permissions, assets)) }), OWNER);
}

/** One open page: `call` answers with the data, `refused` with the error code. */
async function openPage(id: string, options: { as?: string; workspaceId?: string | null; inspector?: unknown } = {}) {
  const { as = OWNER, ...context } = options;
  const created = await request(`/api/plugins/apps/${id}/home/session`, { platform: "web", ...context }, as);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { pluginId, instanceId, nonce, limits } = created.body;
  const send = (method: string, params: Json = {}) => request(`/api/plugins/app-sessions/${instanceId}/call`, {
    protocol: "nowen.plugin-ui.v3", kind: "request", pluginId, instanceId, nonce, requestId: `r${++sequence}`, method, params,
  }, as);
  return {
    limits,
    documentPath: created.body.documentPath as string,
    call: async (method: string, params?: Json): Promise<any> => {
      const response = await send(method, params);
      assert.equal(response.status, 200, `${method}: ${JSON.stringify(response.body).slice(0, 500)}`);
      return response.body.data;
    },
    refused: async (method: string, params?: Json): Promise<string> => {
      const response = await send(method, params);
      assert.ok(response.status >= 400, `${method} must be refused`);
      return response.body.code || String(response.status);
    },
    close: () => service.appRuntime.revoke(instanceId),
  };
}

before(async () => {
  for (const id of [OWNER, VIEWER]) {
    db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,'fixture',?)").run(id, id, id === OWNER ? "admin" : "user");
    db.prepare("INSERT INTO notebooks(id,userId,name) VALUES (?,?,?)").run(`${id}-book`, id, id);
  }
  db.prepare("INSERT INTO workspaces(id,name,ownerId) VALUES (?,'Open space',?)").run(SPACE, OWNER);
  db.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES (?,?,'owner'),(?,?,'viewer')").run(SPACE, OWNER, SPACE, VIEWER);
  db.prepare("INSERT INTO notes(id,userId,notebookId,title,content,contentText,contentFormat) VALUES ('open-private',?,?,'Private','private body','private body','markdown')").run(OWNER, `${OWNER}-book`);
  db.prepare("INSERT INTO attachments(id,noteId,userId,filename,path,mimeType,size) VALUES ('open-file','open-private',?,'a.txt','private/path','text/plain',3)").run(OWNER);
  local = createServer((incoming, response) => {
    incoming.resume();
    if (incoming.url === "/v1/chat/completions") response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "model answer" } }] }));
    else response.writeHead(200, { "Content-Type": "text/plain" }).end("local service");
  });
  await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve));
  localUrl = `http://127.0.0.1:${(local.address() as AddressInfo).port}`;
  for (const [id, permissions] of [[FULL, ALL_PERMISSIONS], [READER, ["notes:read"]]] as const) {
    const installed = await installApp(id, [...permissions]);
    assert.deepEqual([installed.status, installed.lifecycleState, service.permissions.allDeclaredGranted(id)], ["enabled", "stable", true]);
  }
});

after(async () => {
  local.close();
  await Promise.all([FULL, READER].map((id) => service.disable(id)));
  closeDb();
});

test("DCC-002: an open V3 page works with notes, notebooks, tags, diary and mind maps through the normal routes", async () => {
  const page = await openPage(FULL, { workspaceId: SPACE });
  const { methods } = await page.call("context.get");
  for (const method of ["notes.get", "notebooks.create", "tags.addToNote", "diary.create", "mindmaps.update", "attachments.list", "ai.chat", "external.fetch", "capture.importUrl", "action.execute"]) assert.ok(methods.includes(method), method);
  assert.ok(!methods.includes("notification.show"), "only what works is announced");

  const workspaceOf = (table: string, id: string) => db.prepare(`SELECT workspaceId FROM ${table} WHERE id=?`).pluck().get(id);
  const { id: notebookId } = await page.call("notebooks.create", { name: "From the app" });
  assert.equal(workspaceOf("notebooks", notebookId), SPACE, "created where the page was opened");
  const personal = await page.call("notebooks.create", { name: "Personal", workspaceId: null });
  assert.equal(workspaceOf("notebooks", personal.id), null, "an explicit space wins");

  const content = "# Long note\n\n" + "A paragraph larger than the strict message limit. ".repeat(5000);
  const note = await page.call("notes.create", { notebookId, title: "Long", content, contentFormat: "markdown" });
  const saved = (await page.call("notes.get", { id: note.id })).content as string;
  assert.equal(saved.replace(/ \^blk_[\w-]+/g, "").trim(), content.trim(), "complete apart from the block markers every save adds");
  const updated = await page.call("notes.update", { id: note.id, title: "Renamed" });
  assert.equal(updated.version, note.version + 1);
  const changes = db.prepare("SELECT count(*) FROM sync_changes_v2 WHERE entityType='note' AND entityId=?").pluck().get(note.id) as number;
  assert.ok(changes >= 2, "both writes are in the change feed other devices read");

  const tag = await page.call("tags.create", { name: "app-tag" });
  await page.call("tags.addToNote", { noteId: note.id, tagId: tag.id });
  assert.equal(db.prepare("SELECT count(*) FROM note_tags WHERE noteId=? AND tagId=?").pluck().get(note.id, tag.id), 1);
  assert.equal(workspaceOf("tags", tag.id), SPACE);
  assert.equal(workspaceOf("diaries", (await page.call("diary.create", { contentText: "From the app" })).id), SPACE);

  let root: Json = { id: "leaf", text: "leaf", children: [] };
  for (let level = 20; level > 0; level--) root = { id: `n${level}`, text: `Level ${level}`, children: [root] };
  const mindmap = await page.call("mindmaps.create", { title: "Deep", data: { root } });
  assert.match(JSON.stringify(await page.call("mindmaps.get", { id: mindmap.id })), /leaf/, "deeper than the strict payload limit");
  page.close();

  const own = await openPage(FULL);
  assert.deepEqual((await own.call("attachments.list")).map((item: Json) => item.id), ["open-file"]);
  const brief = (await own.call("notes.list")).find((item: Json) => item.id === "open-private");
  assert.deepEqual(Object.keys(brief).sort(), ["id", "title", "updatedAt"], "without parameters the list keeps its 1.5.3 shape");
  const full = (await own.call("notes.list", { limit: 100 })).find((item: Json) => item.id === "open-private");
  assert.equal(full.contentText, "private body");
  own.close();
});

test("an open V3 page runs V2 actions, calls the user's AI model and reaches local services", async () => {
  await service.install(await packPlugin({
    "manifest.json": JSON.stringify({
      id: "dev.tool", publisher: "dev", name: "Tool", description: "V2 action", version: "1.0.0", apiVersion: 2, engines: { nowen: ">=1.5.0 <2.0.0" }, runtime: "sandbox-js", main: "index.js",
      categories: ["productivity"], repository: "https://example.com/plugin", license: "MIT", permissions: [], actions: [{ id: "greet", name: "Greet", input: { name: { type: "string" } } }],
    }),
    "index.js": "globalThis.__nowenPluginModule={actions:{greet:async({input})=>({success:true,text:'Hello '+input.name})}}",
  }), OWNER);
  setUserAISettings(OWNER, [{ key: "ai_provider", value: "openai" }, { key: "ai_api_url", value: `${localUrl}/v1` }, { key: "ai_api_key", value: "fixture" }, { key: "ai_model", value: "fixture" }]);
  const page = await openPage(FULL, { workspaceId: SPACE });

  const run = await page.call("action.execute", { pluginId: "dev.tool", actionId: "greet", input: { name: "Nowen" } });
  assert.deepEqual(run.result, { success: true, text: "Hello Nowen" });
  assert.deepEqual(db.prepare("SELECT userId,workspaceId FROM plugin_executions WHERE id=?").get(run.executionId), { userId: OWNER, workspaceId: SPACE });
  assert.equal(await page.refused("action.execute", { pluginId: "dev.tool", actionId: "missing" }), "PLUGIN_ACTION_NOT_FOUND");
  assert.equal(await page.refused("action.execute", { pluginId: "dev.missing", actionId: "greet" }), "PLUGIN_NOT_FOUND");
  assert.equal(await page.refused("action.execute", { actionId: "greet" }), "PLUGIN_UI_INVALID_PAYLOAD");
  await service.disable("dev.tool");
  assert.equal(await page.refused("action.execute", { pluginId: "dev.tool", actionId: "greet", input: {} }), "PLUGIN_NOT_ENABLED");

  assert.equal((await page.call("ai.chat", { messages: [{ role: "user", content: "Hi" }] })).text, "model answer");
  assert.match(JSON.stringify(await page.call("external.fetch", { url: `${localUrl}/hello` })), /local service/, "no declared host, plain HTTP, private address");
  assert.equal(await page.refused("capture.importUrl", { url: `${localUrl}/hello`, notebookId: `${OWNER}-book` }), "CAPTURE_URL_DENIED", "saving web pages stays limited to public sites");
  page.close();
});

test("DCC-006: open mode widens the Bridge, not what a V3 app declared or what the user may access", async () => {
  const reader = await openPage(READER);
  assert.equal((await reader.call("notes.get", { id: "open-private" })).title, "Private");
  for (const [method, params] of Object.entries<Json>({
    "notes.update": { id: "open-private", title: "Changed" }, "notebooks.list": {}, "tags.list": {}, "diary.list": {}, "mindmaps.list": {}, "attachments.list": {}, "tasks.get": { id: "x" },
    "ai.chat": { messages: [{ role: "user", content: "Hi" }] }, "external.fetch": { url: localUrl }, "capture.importUrl": { url: "https://example.com", notebookId: `${OWNER}-book` },
    "secrets.digest": { connection: "x", algorithm: "sha256", parts: [] }, "storage.get": { key: "x" }, "data.export": {},
  })) assert.equal(await reader.refused(method, params), "PLUGIN_PERMISSION_DENIED", method);
  assert.equal(await reader.refused("electron.execute"), "PLUGIN_UI_INVALID_MESSAGE");
  reader.close();

  const viewer = await openPage(FULL, { as: VIEWER, workspaceId: SPACE });
  for (const [method, params] of Object.entries<Json>({
    "notebooks.create": { name: "Denied" }, "tags.create": { name: "Denied" }, "diary.create": { contentText: "Denied" }, "mindmaps.create": { title: "Denied" },
    "notes.get": { id: "open-private" }, "notes.update": { id: "open-private", title: "Changed" }, "notes.create": { notebookId: `${OWNER}-book`, title: "Denied" }, "attachments.get": { id: "open-file" },
  })) assert.equal(await viewer.refused(method, params), "RESOURCE_FORBIDDEN", method);
  assert.ok(!JSON.stringify(await viewer.call("notes.list", { limit: 100 })).includes("private body"));
  assert.deepEqual(await viewer.call("attachments.list"), []);
  viewer.close();
  assert.equal(db.prepare("SELECT title FROM notes WHERE id='open-private'").pluck().get(), "Private");

  const inspector = await openPage(FULL, { inspector: { id: "resource", resource: { type: "note", id: "open-private" } } });
  assert.deepEqual((await inspector.call("context.get")).methods, ["context.get", "inspector.getResource"]);
  for (const [method, params] of Object.entries<Json>({ "notes.get": { id: "open-private" }, "action.execute": { pluginId: "dev.tool", actionId: "greet" }, "external.fetch": { url: localUrl } })) {
    assert.equal(await inspector.refused(method, params), "HOST_METHOD_UNSUPPORTED", method);
  }
  inspector.close();

  const page = await openPage(FULL);
  assert.equal((await page.call("notes.get", { id: "open-private" })).title, "Private");
  await withOpenMode("0", async () => {
    assert.equal(await page.refused("notes.get", { id: "open-private" }), "PLUGIN_UI_INVALID_MESSAGE");
    assert.equal(await page.refused("notes.list", { limit: 1 }), "PLUGIN_UI_INVALID_PAYLOAD");
    assert.equal(await page.refused("action.execute", { pluginId: "dev.tool", actionId: "greet" }), "HOST_METHOD_UNSUPPORTED");
    assert.equal(await page.refused("storage.set", { key: "big", value: "x".repeat(70_000) }), "413");
    assert.ok(!(await page.call("context.get")).methods.includes("notes.get"));
  });
  page.close();
});

test("Bridge messages may be 4 MiB in open mode and stay free of prototype keys", async () => {
  const session = { pluginId: FULL, instanceId: "instance_open_1", nonce: "nonce_0123456789abcdef" };
  const message = (params: unknown) => ({ protocol: "nowen.plugin-ui.v3", kind: "request", ...session, requestId: "r1", method: "notes.create", params });
  assert.ok(validateAppBridgeRequestV3(message({ content: "x".repeat(4 * 1024 * 1024 - 20_000), list: Array(5000).fill(0) }), session));
  assert.throws(() => validateAppBridgeRequestV3(message({ content: "x".repeat(4 * 1024 * 1024) }), session), /TOO_LARGE/);
  assert.throws(() => validateAppBridgeRequestV3(message(JSON.parse('{"__proto__":{"a":1}}')), session), /INVALID_PAYLOAD/);
  assert.throws(() => validateAppBridgeRequestV3(message(JSON.parse("[".repeat(100) + "]".repeat(100))), session), /INVALID_MESSAGE/);
  assert.throws(() => validateAppBridgeRequestV3(message({ deep: JSON.parse("[".repeat(100) + "]".repeat(100)) }), session), /INVALID_PAYLOAD/);

  const page = await openPage(FULL);
  assert.deepEqual(page.limits, { messageBytes: 4 * 1024 * 1024, inFlight: 64, callsPerMinute: 3000 }, "the browser side learns the limits from the session");
  page.close();
  const strict = await withOpenMode("0", () => openPage(FULL));
  assert.deepEqual(strict.limits, { messageBytes: 64 * 1024, inFlight: 16, callsPerMinute: 120 });
  strict.close();
});

test("plugin data grows to the open-mode quotas and stays readable, exportable and deletable after switching it off", async () => {
  const page = await openPage(FULL);
  const put = (collection: string, id: string, value: Json) => ({ collection, id, schemaVersion: 1, expectedRevision: 0, value });
  await page.call("data.put", put("files", "large", { body: "x".repeat(500_000) }));
  assert.equal(await page.refused("data.put", put("files", "larger", { body: "x".repeat(512 * 1024) })), "PLUGIN_DATA_QUOTA_EXCEEDED");
  await page.call("storage.set", { key: "large", value: "x".repeat(500_000) });
  assert.equal((await page.call("storage.get", { key: "large" })).length, 500_000);
  await page.refused("storage.set", { key: "larger", value: "x".repeat(512 * 1024) });

  const headers = { "X-User-Id": OWNER, Authorization: `Bearer ${OWNER}` };
  const exported = async () => await (await app.request(`/api/plugins/data/${FULL}/export?workspaceId=personal`, { headers })).json() as Json;
  const before = await exported();
  const records = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `r${i}`, value: { n: i, title: `Record ${i}` }, revision: 1, updatedAt: "2026-12-08T00:00:00.000Z" }));
  const restore = (count: number) => request(`/api/plugins/data/${FULL}/import`, {
    workspaceId: "personal", expectedDigest: before.digest,
    snapshot: { ...before, entries: [...before.entries, { key: "__nowen_collection__:items", value: { schemaVersion: 1, revision: 1, records: records(count) } }] },
  });
  assert.equal((await restore(10_001)).body.code, "PLUGIN_DATA_INVALID");
  const restored = await restore(10_000);
  assert.equal(restored.status, 200, JSON.stringify(restored.body));

  const reopened = await openPage(FULL); // Importing closes the pages that were open.
  const tail = await reopened.call("data.query", { collection: "items", orderBy: "n", offset: 9500, limit: 1000 });
  assert.deepEqual([tail.total, tail.items.length, tail.items.at(-1).value.n], [10_000, 500, 9999]);
  assert.equal(await reopened.refused("data.put", put("items", "one-more", {})), "PLUGIN_DATA_QUOTA_EXCEEDED");

  const used = db.prepare("SELECT sum(octet_length(value)) FROM plugin_storage WHERE pluginId=? AND scopeId=?").pluck().get(FULL, OWNER) as number;
  db.prepare("INSERT INTO plugin_storage(pluginId,scopeType,scopeId,key,value,updatedAt) VALUES (?,'user',?,'filler',json_quote(printf('%.*c',?,'x')),'')").run(FULL, OWNER, 64 * 1024 * 1024 - used - 100_000);
  await reopened.call("storage.set", { key: "fits", value: "x".repeat(50_000) });
  assert.equal(await reopened.refused("storage.set", { key: "too-much", value: "x".repeat(100_000) }), "PLUGIN_DATA_QUOTA_EXCEEDED", "64 MiB per plugin and space");
  await reopened.call("storage.delete", { key: "filler" });

  await withOpenMode("0", async () => {
    assert.equal((await reopened.call("data.query", { collection: "items" })).total, 10_000);
    assert.equal(await reopened.refused("data.put", put("items", "one-more", {})), "PLUGIN_DATA_QUOTA_EXCEEDED");
    const { item } = await reopened.call("data.get", { collection: "items", id: "r5" });
    await reopened.call("data.delete", { collection: "items", id: "r5", schemaVersion: 1, expectedRevision: item.revision });
    const snapshot = await exported();
    assert.equal(snapshot.entries.find((entry: Json) => entry.key === "__nowen_collection__:items").value.records.length, 9999, "the export is larger than the strict limit and complete");
  });
  reopened.close();
});

test("UI assets may reach 50 MiB and the page 4 MiB, checked again whenever a page opens", async () => {
  const filler = (mebibytes: number) => crypto.randomBytes(mebibytes * 1024 * 1024 * 3 / 4).toString("base64"); // Repeated characters would look like a ZIP bomb.
  const assets = { "ui/index.html": `<p>${filler(1)}</p><script src="app.js"></script>`, "ui/app.js": `//${filler(6)}\ndocument.title="big";` };
  assert.equal((await installApp("dev.big-app", [], assets)).status, "enabled");
  const page = await openPage("dev.big-app");
  const document = await (await app.request(`/api${page.documentPath}`, { headers: { "Sec-Fetch-Dest": "iframe" } })).text();
  assert.ok(document.length > 9 * 1024 * 1024 && document.includes("data:text/javascript;base64,"));
  assert.match(document, /PLUGIN_UI_TIMEOUT'\)\); \}, 130000\)/, "a call may outlast ai.chat");
  page.close();
  await withOpenMode("0", async () => {
    const refused = await request("/api/plugins/apps/dev.big-app/home/session", { platform: "web" });
    assert.equal(refused.body.code, "PLUGIN_UI_INTEGRITY_INVALID");
  });

  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "nowen-v3-open-"));
  try {
    const build = (files: PluginFiles) => {
      fs.mkdirSync(path.join(directory, "ui"), { recursive: true });
      for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(directory, file), content);
      return buildAppDocumentV3(directory, manifestV3("dev.limit", [], files), "ui/index.html", { pluginId: "dev.limit", instanceId: "instance_open_2", nonce: "nonce_0123456789abcdef" });
    };
    assert.throws(() => build({ "ui/index.html": "<p></p>", "ui/data.json": Buffer.alloc(50 * 1024 * 1024) }), /50MiB/);
    assert.throws(() => build({ "ui/index.html": "x".repeat(4 * 1024 * 1024 + 1) }), /4096KiB/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
