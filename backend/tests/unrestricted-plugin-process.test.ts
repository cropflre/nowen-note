/**
 * API V4 plugins against the production entry in a real process: login, API tokens, Sync V2, crash isolation and restarts
 * only exist there. Rules that need no process are covered in unrestricted-plugin-host.test.ts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import jwt from "jsonwebtoken";
import { packPlugin, v4Manifest, writePlugin } from "./helpers/unrestrictedPluginFixture";

const PLUGIN = "dev.process-test";
const DEV_PLUGIN = "dev.hot-reload";
const SECRET = "isolated-unrestricted-plugin-fixture-secret";

const SERVER = `
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { shout } from "bundled-dependency";

let dispose = () => {};
export async function register(ctx) {
  ctx.db.exec("CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, kind TEXT, detail TEXT)");
  const log = (kind, detail = "") => ctx.db.prepare("INSERT INTO log(kind,detail) VALUES (?,?)").run(kind, String(detail));
  log("start", ctx.version);
  dispose = () => log("stop");
  const { router } = ctx;
  router.get("/", (c) => c.json({ root: true }));
  router.get("/hello", (c) => c.json({ text: shout("hello"), userId: c.req.header("X-User-Id"), query: c.req.query("q") }));
  router.get("/log", (c) => c.json(ctx.db.prepare("SELECT kind,detail FROM log ORDER BY id").all()));
  router.post("/echo", async (c) => c.json({ body: await c.req.json() }, 201));
  router.get("/stream", () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("data: first\\n\\n")); },
  }), { headers: { "Content-Type": "text/event-stream" } }));

  router.post("/notes", async (c) => {
    const response = await ctx.api.fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(await c.req.json()) });
    return c.json(await response.json(), response.status);
  });
  router.put("/notes/:id", async (c) => {
    const response = await ctx.api.fetch("/api/notes/" + c.req.param("id"), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(await c.req.json()) });
    return c.json(await response.json(), response.status);
  });
  router.get("/public/whoami", (c) => c.json({ userId: c.req.header("X-User-Id") ?? null, session: c.req.header("X-Session-Id") ?? null }));
  router.get("/public/me", async (c) => c.json(await (await ctx.api.fetch("/api/me", { userId: c.req.query("as") })).json()));

  router.get("/throw", () => { throw new Error("route failed on purpose"); });
  router.get("/stray", (c) => {
    void Promise.reject(new Error("stray rejection"));
    setTimeout(() => { throw new Error("stray exception"); }, 5);
    return c.json({ ok: true });
  });

  ctx.events.on("note.*", async (event) => {
    log(event.type, event.resource.id);
    // Background work for an event acts for the user who caused it.
    log("event-user", (await (await ctx.api.fetch("/api/me")).json()).id);
  });
  ctx.scheduler.setInterval(() => { log("tick"); }, 50);
}
export function closeLog() { dispose(); }
export { closeLog as dispose };
`;

const FILES = {
  "manifest.json": JSON.stringify(v4Manifest(PLUGIN, { entries: { server: "server/index.mjs", frontend: "frontend/index.js", styles: ["frontend/style.css"] } })),
  "server/index.mjs": SERVER,
  "server/node_modules/bundled-dependency/package.json": JSON.stringify({ name: "bundled-dependency", version: "1.0.0", type: "module", exports: "./index.js" }),
  "server/node_modules/bundled-dependency/index.js": "export const shout = (text) => text.toUpperCase();",
  "frontend/index.js": "import { name } from './name.js'; export function onload() { return name; }",
  "frontend/name.js": "export const name = 'process test';",
  "frontend/style.css": ".process-test { color: red }",
  "assets/module.wasm": Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
};

/** Below the ephemeral range, where an outgoing connection could take the port before Nowen does. */
async function freePort(): Promise<number> {
  while (true) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    const server = net.createServer();
    try {
      server.listen(port);
      await once(server, "listening");
      server.close();
      await once(server, "close");
      return port;
    } catch { /* taken */ }
  }
}

async function startNowen(directory: string, env: Record<string, string> = {}) {
  const port = await freePort();
  const environment: NodeJS.ProcessEnv = {
    ...process.env, NODE_ENV: "test", DB_PATH: path.join(directory, "test.db"), ELECTRON_USER_DATA: directory, BACKUP_DIR: path.join(directory, "backups"),
    JWT_SECRET: SECRET, PORT: String(port), DISABLE_MDNS: "1", ...env,
  };
  delete environment.NODE_TEST_CONTEXT;
  // Nothing is set here: open mode must be what a plain installation gets.
  if (!("NOWEN_PLUGIN_OPEN_MODE" in env)) delete environment.NOWEN_PLUGIN_OPEN_MODE;
  const child = spawn(process.execPath, ["--import", "tsx", path.resolve(__dirname, "../src/index.hardened.ts")], { env: environment, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const exited = once(child, "exit") as Promise<[number | null, string | null]>;
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { output += data; });
  const base = `http://127.0.0.1:${port}`;
  const ready = (async () => {
    const deadline = Date.now() + 40_000;
    while (true) {
      try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* starting */ }
      assert.ok(Date.now() < deadline && child.exitCode === null, `Nowen did not start:\n${output.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  })();
  return {
    base, port, exited, ready,
    output: () => output,
    running: () => child.exitCode === null && child.signalCode === null,
    async stop() {
      const started = Date.now();
      // Windows cannot deliver SIGTERM to a child; the desktop app asks over IPC instead, so that path is tested there.
      if (process.platform === "win32") child.send({ type: "nowen:shutdown" });
      else child.kill("SIGTERM");
      const [code] = await exited;
      return { code, ms: Date.now() - started };
    },
    kill: () => { child.kill("SIGKILL"); },
  };
}

const login = (userId: string) => jwt.sign({ userId, username: userId, tver: 0 }, SECRET, { expiresIn: "1h" });

async function waitFor<T>(what: string, read: () => Promise<T | undefined | null | false>): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (true) {
    const value = await read();
    if (value) return value;
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

test("a V4 plugin runs end to end in the production entry and cannot take Nowen down", { timeout: 110_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v4-process-"));
  Object.assign(process.env, { DB_PATH: path.join(directory, "test.db"), ELECTRON_USER_DATA: directory, JWT_SECRET: SECRET });
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  const schema = await import("../src/db/schema"), tokens = await import("../src/lib/api-tokens");
  const seed = schema.getDb();
  tokens.initApiTokensTable(seed);
  for (const [id, role] of [["v4-admin", "admin"], ["v4-member", "user"]]) seed.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,'fixture',?)").run(id, id, role);
  for (const id of ["v4-admin", "v4-member"]) seed.prepare("INSERT INTO notebooks(id,userId,name) VALUES (?,?,?)").run(`${id}-book`, id, id);
  const apiToken = tokens.generateApiTokenRaw();
  seed.prepare("INSERT INTO api_tokens(id,userId,name,tokenHash,scopes,resourceMode) VALUES ('v4-token','v4-admin','fixture',?,?,'unrestricted')").run(tokens.hashApiToken(apiToken), JSON.stringify(["notes:read"]));
  schema.closeDb();

  let nowen = await startNowen(directory);
  const call = async (target: string, init: RequestInit & { as?: string; json?: unknown } = {}) => {
    const { as, json, ...rest } = init;
    const headers = { ...(as ? { Authorization: `Bearer ${as.startsWith("nkn_") ? as : login(as)}` } : {}), ...(json === undefined ? {} : { "Content-Type": "application/json" }), ...rest.headers as Record<string, string> };
    const response = await fetch(nowen.base + target, { ...rest, headers, ...(json === undefined ? {} : { method: rest.method || "POST", body: JSON.stringify(json) }) });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  /** fetch() resolves ".." before sending; an attacker would not. */
  const rawGet = (target: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: nowen.port, path: target }, (response) => {
      let text = "";
      response.on("data", (data) => { text += data; }).on("end", () => resolve({ status: response.statusCode!, text }));
    }).on("error", reject);
  });
  const ext = `/api/ext/${PLUGIN}`;
  const log = async () => (await call(`${ext}/log`, { as: "v4-admin" })).body as Array<{ kind: string; detail: string }>;

  try {
    await nowen.ready;

    await t.test("only an administrator installs; the plugin then runs without any approval", async () => {
      const upload = async (as: string) => {
        const form = new FormData();
        form.append("file", new File([await packPlugin(FILES)], "process-test.nowen-plugin"));
        return call("/api/plugins/install", { method: "POST", as, body: form });
      };
      assert.equal((await upload("v4-member")).status, 403);
      const installed = await upload("v4-admin");
      assert.equal(installed.status, 201, installed.text);
      assert.deepEqual([installed.body.plugin.status, installed.body.plugin.lifecycleState, installed.body.plugin.executionMode], ["enabled", "stable", "unrestricted"]);
    });

    await t.test("DCC-006: plugin routes see the verified user, never a forged one, and API tokens stay out", async () => {
      assert.deepEqual((await call(ext, { as: "v4-member" })).body, { root: true }, "exact path");
      const hello = await call(`${ext}/hello?q=1`, { as: "v4-member", headers: { "X-User-Id": "v4-admin" } });
      assert.deepEqual(hello.body, { text: "HELLO", userId: "v4-member", query: "1" });
      assert.deepEqual((await call(`${ext}/echo`, { as: "v4-member", json: { a: [1] } })).body, { body: { a: [1] } });
      assert.equal((await call(`${ext}/hello`)).status, 401);
      assert.equal((await call(`${ext}/hello`, { headers: { "X-User-Id": "v4-admin" } })).status, 401);
      const byToken = await call(`${ext}/hello`, { as: apiToken });
      assert.equal(byToken.status, 403, "a token limited to notes:read must not gain everything a plugin can do");
      assert.equal((await call("/api/ext/dev.missing/hello", { as: "v4-member" })).body.code, "PLUGIN_NOT_ENABLED");
    });

    await t.test("DCC-006: public routes work without login but carry no identity and are no way around it", async () => {
      const whoami = await call(`${ext}/public/whoami`, { as: "v4-admin", headers: { "X-User-Id": "v4-admin", "X-Session-Id": "forged" } });
      assert.deepEqual(whoami.body, { userId: null, session: null });
      for (const target of [`${ext}/public/../hello`, `${ext}/public/%2e%2e/hello`, `${ext}/public/..%2fhello`, `${ext}/public/x/../../hello`]) {
        const { status, text } = await rawGet(target);
        assert.ok(status === 401 || status === 404, `${target} answered ${status}`);
        assert.doesNotMatch(text, /HELLO/);
      }
      const refused = await call(`${ext}/public/me`);
      assert.equal(refused.status, 500);
      assert.deepEqual(refused.body, { success: false, code: "PLUGIN_RUNTIME_ERROR", error: "插件运行出错" }, "strangers get no details, and no request without a user acts for the installer");
      assert.equal((await call(`${ext}/public/me?as=v4-member`)).body.id, "v4-member", "naming the user is the plugin's own decision");
    });

    await t.test("DCC-002: ctx.api.fetch writes through the normal route, with ACL, version, change feed and events", async () => {
      const created = await call(`${ext}/notes`, { as: "v4-member", json: { notebookId: "v4-member-book", title: "From a plugin", content: "{}", contentText: "searchable plugin text" } });
      assert.equal(created.status, 201, created.text);
      const changed = await call(`${ext}/notes/${created.body.id}`, { as: "v4-member", method: "PUT", json: { title: "Renamed by a plugin", version: created.body.version } });
      assert.equal(changed.status, 200, changed.text);
      assert.equal(changed.body.version, created.body.version + 1);
      const stale = await call(`${ext}/notes/${created.body.id}`, { as: "v4-member", method: "PUT", json: { title: "Stale", content: "{}", version: created.body.version } });
      assert.equal(stale.status, 409, "optimistic locking still applies");
      const foreign = await call(`${ext}/notes`, { as: "v4-member", json: { notebookId: "v4-admin-book", title: "Not mine", content: "{}", contentText: "" } });
      assert.equal(foreign.status, 403, "the plugin gains no rights its caller does not have");
      const foreignUpdate = await call(`${ext}/notes/${created.body.id}`, { as: "v4-admin", method: "PUT", json: { title: "Hijacked", version: changed.body.version } });
      assert.ok([403, 404].includes(foreignUpdate.status), `${foreignUpdate.status}`);

      const db = new Database(path.join(directory, "test.db"), { readonly: true });
      try {
        assert.deepEqual(db.prepare("SELECT title,userId,version FROM notes WHERE id=?").get(created.body.id), { title: "Renamed by a plugin", userId: "v4-member", version: changed.body.version });
        assert.equal((db.prepare("SELECT COUNT(*) AS count FROM notes WHERE title IN ('Not mine','Hijacked','Stale')").get() as { count: number }).count, 0);
        const feed = db.prepare("SELECT operation,version,userId FROM sync_changes_v2 WHERE entityType='note' AND entityId=? ORDER BY sequence").all(created.body.id) as Array<{ operation: string; version: number; userId: string }>;
        assert.ok(feed.length >= 2 && feed.every((change) => change.operation === "upsert" && change.userId === "v4-member"), JSON.stringify(feed));
        assert.equal(feed.at(-1)!.version, changed.body.version, "other devices see the last change");
        assert.deepEqual(db.prepare("SELECT userId,source,sourceId,depth FROM automation_events WHERE type='note.created' AND resourceId=?").get(created.body.id),
          { userId: "v4-member", source: "plugin", sourceId: PLUGIN, depth: 1 }, "workflows see the change and where it came from");
      } finally { db.close(); }
      await waitFor("the plugin's own event handler", async () => {
        const entries = await log();
        return entries.some((entry) => entry.kind === "note.created" && entry.detail === created.body.id)
          && entries.some((entry) => entry.kind === "note.updated" && entry.detail === created.body.id)
          && entries.some((entry) => entry.kind === "event-user" && entry.detail === "v4-member");
      });
    });

    await t.test("assets are served with their type and validators; server code and everything else is not", async () => {
      const [entry] = (await call("/api/plugins/frontend-manifest", { as: "v4-member" })).body;
      assert.deepEqual([entry.id, entry.version, entry.assetsBaseUrl], [PLUGIN, "1.0.0", `/api/ext-assets/${PLUGIN}/`]);
      const script = await call(entry.frontendUrl);
      assert.equal(script.status, 200);
      assert.match(script.headers.get("content-type")!, /^text\/javascript/);
      assert.match((await call(new URL("./name.js", nowen.base + entry.frontendUrl).pathname)).text, /process test/, "relative imports resolve");
      assert.match((await call(entry.styleUrls[0])).headers.get("content-type")!, /^text\/css/);
      const wasm = await call(`${entry.assetsBaseUrl}module.wasm`);
      assert.deepEqual([wasm.status, wasm.headers.get("content-type"), wasm.headers.get("cache-control")], [200, "application/wasm", "no-cache"]);
      assert.equal((await call(`${entry.assetsBaseUrl}module.wasm`, { headers: { "If-None-Match": wasm.headers.get("etag")! } })).status, 304);
      for (const target of ["server/index.mjs", "manifest.json", ".nowen-package.json", "frontend/../server/index.mjs", "frontend/%2e%2e/server/index.mjs", "frontend/..%2fserver%2findex.mjs", "assets/../../../../test.db", "%2e%2e/%2e%2e/test.db", "frontend"]) {
        const { status } = await rawGet(`/api/ext-assets/${PLUGIN}/${target}`);
        assert.ok(status === 404 || status === 401, `${target} answered ${status}`); // 401: ".." already left the public prefix
      }
    });

    await t.test("a failing route answers 500 and stray errors of a plugin do not end the process", async () => {
      const failed = await call(`${ext}/throw`, { as: "v4-member" });
      assert.equal(failed.status, 500);
      assert.deepEqual(failed.body, { success: false, code: "PLUGIN_RUNTIME_ERROR", error: "route failed on purpose" });
      assert.equal((await call(`${ext}/stray`, { as: "v4-member" })).status, 200);
      await waitFor("both stray errors in the log", async () => nowen.output().includes("stray rejection") && nowen.output().includes("stray exception"));
      assert.ok(nowen.running());
      assert.equal((await call("/api/health")).status, 200);
      for (const message of ["stray rejection", "stray exception"]) assert.match(nowen.output(), new RegExp(`\\[plugin:${PLUGIN}\\] .*${message}`), "traced back to the plugin");
    });

    await t.test("a directory in plugins-dev is found by a scan; a reload picks up edits and ends old streams", async () => {
      const devDirectory = path.join(directory, "plugins-dev", "hot-reload");
      const files = (text: string, version: string) => ({
        "manifest.json": JSON.stringify(v4Manifest(DEV_PLUGIN, { version, entries: { server: "server/index.mjs", frontend: "frontend/index.js" } })),
        "server/index.mjs": `import { text } from "./text.mjs"; import { createRequire } from "node:module"; const { legacy } = createRequire(import.meta.url)("./legacy.cjs");
          export function register(ctx) {
            ctx.router.get("/text", (c) => c.json({ text, legacy, version: ctx.version }));
            ctx.router.get("/stream", () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("data: " + text + "\\n\\n")); } }), { headers: { "Content-Type": "text/event-stream" } }));
          }`,
        "server/text.mjs": `export const text = ${JSON.stringify(text)};`,
        "server/legacy.cjs": `exports.legacy = ${JSON.stringify(text)};`,
        "frontend/index.js": "export function onload() {}",
      });
      writePlugin(devDirectory, files("before", "0.1.0"));
      assert.equal((await call("/api/plugins/dev/scan", { method: "POST", as: "v4-member" })).status, 403);
      const scan = await call("/api/plugins/dev/scan", { method: "POST", as: "v4-admin" });
      assert.deepEqual(scan.body.plugins, [{ directory: "hot-reload", id: DEV_PLUGIN, version: "0.1.0", status: "enabled" }], scan.text);
      assert.deepEqual((await call(`/api/ext/${DEV_PLUGIN}/text`, { as: "v4-member" })).body, { text: "before", legacy: "before", version: "0.1.0" });
      const nonce = async () => (await call("/api/plugins/frontend-manifest", { as: "v4-member" })).body.find((item: any) => item.id === DEV_PLUGIN).reloadNonce as number;
      const before = await nonce();

      const stream = await fetch(`${nowen.base}/api/ext/${DEV_PLUGIN}/stream`, { headers: { Authorization: `Bearer ${login("v4-member")}` } });
      const reader = stream.body!.getReader();
      assert.equal(new TextDecoder().decode((await reader.read()).value), "data: before\n\n", "events arrive while the stream is open");
      const ended = reader.read();

      writePlugin(devDirectory, files("after", "0.2.0"));
      assert.equal((await call(`/api/plugins/${DEV_PLUGIN}/reload`, { method: "POST", as: "v4-member" })).status, 403);
      const reloaded = await call(`/api/plugins/${DEV_PLUGIN}/reload`, { method: "POST", as: "v4-admin" });
      assert.equal(reloaded.status, 200, reloaded.text);
      assert.deepEqual((await call(`/api/ext/${DEV_PLUGIN}/text`, { as: "v4-member" })).body, { text: "after", legacy: "after", version: "0.2.0" });
      assert.ok(await nonce() > before);
      assert.equal((await ended).done, true, "clients of the old code reconnect");
    });

    await t.test("SIGTERM (IPC on Windows) disposes plugins; after a restart both plugins and their data are back without any action", async () => {
      assert.ok((await log()).some((entry) => entry.kind === "tick"), "the scheduler runs");
      const { code, ms } = await nowen.stop();
      assert.equal(code, 0, nowen.output().slice(-2000));
      assert.ok(ms < 3000, `shutdown took ${ms} ms`);
      const pluginDb = new Database(path.join(directory, "plugins-data", PLUGIN, "plugin.db"), { readonly: true });
      assert.equal((pluginDb.prepare("SELECT kind FROM log ORDER BY id DESC LIMIT 1").get() as { kind: string }).kind, "stop", "dispose() ran and nothing was written after it");
      pluginDb.close();

      nowen = await startNowen(directory);
      await nowen.ready;
      const ids = (await call("/api/plugins/frontend-manifest", { as: "v4-member" })).body.map((item: any) => item.id).sort();
      assert.deepEqual(ids, [DEV_PLUGIN, PLUGIN]);
      assert.equal((await call(`/api/ext/${DEV_PLUGIN}/text`, { as: "v4-member" })).body.text, "after");
      assert.equal((await log()).filter((entry) => entry.kind === "start").length, 2, "the plugin's own database survived");
    });

    await t.test("with NOWEN_PLUGIN_OPEN_MODE=0 no V4 code runs and development plugins need approval again", async () => {
      await nowen.stop();
      nowen = await startNowen(directory, { NOWEN_PLUGIN_OPEN_MODE: "0" });
      await nowen.ready;
      assert.equal((await call(`${ext}/hello`, { as: "v4-member" })).status, 404);
      assert.equal((await call(`/api/ext-assets/${PLUGIN}/module.wasm`)).status, 404);
      assert.deepEqual((await call("/api/plugins/frontend-manifest", { as: "v4-member" })).body, []);
      assert.equal((await call(`/api/plugins/${DEV_PLUGIN}`, { as: "v4-admin" })).body.status, "quarantined");
    });

    await t.test("a plugin that kills the process while loading is left out of the next start", async () => {
      await nowen.stop();
      fs.writeFileSync(path.join(directory, "plugins-dev", "hot-reload", "server", "text.mjs"), "export const text = 'deadly'; process.exit(3);");
      const db = new Database(path.join(directory, "test.db"));
      db.prepare("UPDATE plugin_registry SET status='enabled',lastError=NULL WHERE id=?").run(DEV_PLUGIN);
      db.close();
      nowen = await startNowen(directory);
      nowen.ready.catch(() => undefined);
      assert.equal((await nowen.exited)[0], 3);
      nowen = await startNowen(directory);
      await nowen.ready;
      assert.equal((await call(`${ext}/hello`, { as: "v4-member" })).body.text, "HELLO", "the other plugin is unaffected");
      const broken = (await call(`/api/plugins/${DEV_PLUGIN}`, { as: "v4-admin" })).body;
      assert.deepEqual([broken.status, /异常退出/.test(broken.lastError)], ["error", true]);
      fs.writeFileSync(path.join(directory, "plugins-dev", "hot-reload", "server", "text.mjs"), "export const text = 'repaired';");
      assert.equal((await call(`/api/plugins/${DEV_PLUGIN}/reload`, { method: "POST", as: "v4-admin" })).status, 200);
      assert.equal((await call(`/api/ext/${DEV_PLUGIN}/text`, { as: "v4-member" })).body.text, "repaired");
    });
  } catch (error) {
    t.diagnostic(nowen.output().slice(-4000));
    throw error;
  } finally {
    nowen.kill();
    await nowen.exited;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
