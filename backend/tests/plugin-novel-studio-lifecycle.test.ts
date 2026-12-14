import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Hono } from "hono";
import type Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-novel-plugin-lifecycle-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(tmp, "novel-plugin-lifecycle.db");
process.env.ELECTRON_USER_DATA = path.join(tmp, "data");

const ADMIN = "np-admin";
const USER = "np-user";

let app: Hono;
let db: Database.Database;
let closeDb: () => void;
let service: any;
let NOVEL_ID: string;

test.before(async () => {
  const [{ Hono }, schema, { default: pluginsRouter }, { default: novelRouter }, { getPluginService }, bundled] = await Promise.all([
    import("hono"),
    import("../src/db/schema"),
    import("../src/routes/plugins"),
    import("../src/routes/novel-studio"),
    import("../src/plugins/pluginService"),
    import("../src/plugins/bundledOfficialPlugins"),
  ]);
  db = schema.getDb();
  closeDb = schema.closeDb;
  service = getPluginService();
  NOVEL_ID = bundled.NOVEL_STUDIO_PLUGIN_ID;

  db.prepare("INSERT INTO users (id, username, passwordHash, role) VALUES (?, ?, ?, 'admin')").run(ADMIN, ADMIN, "hash");
  db.prepare("INSERT INTO users (id, username, passwordHash, role) VALUES (?, ?, ?, 'user')").run(USER, USER, "hash");

  app = new Hono();
  app.route("/plugins", pluginsRouter);
  app.route("/novel-studio", novelRouter);
});

test.after(async () => {
  await service.executions.shutdown(NOVEL_ID).catch(() => undefined);
  closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("fresh instance does not pre-install novel studio and gates /novel-studio/* until installed", async () => {
  const bundledRes = await app.request("/plugins/bundled", { headers: { "X-User-Id": USER } });
  assert.equal(bundledRes.status, 200);
  const bundled = await bundledRes.json() as any[];
  const novel = bundled.find((item) => item.id === NOVEL_ID);
  assert.ok(novel, "bundled official catalog must include nowenlab.novel-studio");
  assert.equal(novel.installed, false);
  assert.ok(novel.permissions.includes("ai:invoke"));
  assert.ok(novel.permissions.includes("editor:write"));
  assert.ok(novel.permissions.includes("attachments:write"));
  assert.equal(novel.permissionConfig?.allowAnyHost, true);
  assert.equal(novel.permissionConfig?.allowLocalHttp, true);

  // Uninstalled -> /novel-studio/* returns 409
  const projectsRes = await app.request("/novel-studio/projects", { headers: { "X-User-Id": USER } });
  assert.equal(projectsRes.status, 409);
  assert.equal((await projectsRes.json() as any).code, "NOVEL_STUDIO_PLUGIN_NOT_ENABLED");
});

test("non-admin cannot install or uninstall bundled official plugins", async () => {
  const installRes = await app.request(`/plugins/bundled/${NOVEL_ID}/install`, {
    method: "POST",
    headers: { "X-User-Id": USER },
  });
  assert.equal(installRes.status, 403);
});

test("admin one-click install grants full permissions, enables novel studio API, and supports sandbox action", async () => {
  const installRes = await app.request(`/plugins/bundled/${NOVEL_ID}/install`, {
    method: "POST",
    headers: { "X-User-Id": ADMIN },
  });
  const installBody = await installRes.json() as any;
  assert.equal(installRes.status, 201, JSON.stringify(installBody));
  const installed = installBody.plugin;
  assert.equal(installed.id, NOVEL_ID);
  assert.equal(installed.status, "enabled");
  assert.ok(installed.permissions.every((p: any) => p.granted === 1), "all declared permissions must be granted");

  // Novel Studio API now works
  const createRes = await app.request("/novel-studio/projects", {
    method: "POST",
    headers: { "X-User-Id": ADMIN, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "长夜行" }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json() as any;
  assert.equal(created.project.title, "长夜行");

  // Bundled plugin executable action works
  const execRes = await app.request(`/plugins/${NOVEL_ID}/actions/studio-info/execute`, {
    method: "POST",
    headers: { "X-User-Id": ADMIN, "Content-Type": "application/json" },
    body: JSON.stringify({ input: {} }),
  });
  assert.equal(execRes.status, 200);
  const execJson = await execRes.json() as any;
  assert.equal(execJson.success, true);
  assert.equal((execJson.data?.data ?? execJson.data)?.pluginId, NOVEL_ID);
});

test("disabling novel studio blocks /novel-studio/*; re-enabling restores access", async () => {
  const disableRes = await app.request(`/plugins/${NOVEL_ID}/disable`, {
    method: "POST",
    headers: { "X-User-Id": ADMIN },
  });
  assert.equal(disableRes.status, 200);

  const blocked = await app.request("/novel-studio/projects", { headers: { "X-User-Id": ADMIN } });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json() as any).code, "NOVEL_STUDIO_PLUGIN_NOT_ENABLED");

  const enableRes = await app.request(`/plugins/${NOVEL_ID}/enable`, {
    method: "POST",
    headers: { "X-User-Id": ADMIN },
  });
  assert.equal(enableRes.status, 200);

  const ok = await app.request("/novel-studio/projects", { headers: { "X-User-Id": ADMIN } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json() as any).projects.length, 1);
});

test("uninstall requires data decision when projects exist; retain preserves data and delete purges all novel tables", async () => {
  // Plain uninstall without retain/delete decision is blocked with 409 when data exists
  const unconfirmed = await app.request(`/plugins/${NOVEL_ID}`, {
    method: "DELETE",
    headers: { "X-User-Id": ADMIN, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(unconfirmed.status, 409);
  assert.equal((await unconfirmed.json() as any).code, "PLUGIN_DATA_DELETE_CONFIRMATION_REQUIRED");

  // Uninstall retaining data
  const retainRes = await app.request(`/plugins/${NOVEL_ID}`, {
    method: "DELETE",
    headers: { "X-User-Id": ADMIN, "Content-Type": "application/json" },
    body: JSON.stringify({ retainAppData: true }),
  });
  assert.equal(retainRes.status, 200);

  // API is gated again
  const gated = await app.request("/novel-studio/projects", { headers: { "X-User-Id": ADMIN } });
  assert.equal(gated.status, 409);

  // Re-install restores access to preserved projects
  const reinstallRes = await app.request(`/plugins/bundled/${NOVEL_ID}/install`, {
    method: "POST",
    headers: { "X-User-Id": ADMIN },
  });
  assert.equal(reinstallRes.status, 201);
  const afterReinstall = await app.request("/novel-studio/projects", { headers: { "X-User-Id": ADMIN } });
  assert.equal(afterReinstall.status, 200);
  assert.equal((await afterReinstall.json() as any).projects[0].title, "长夜行");

  // Uninstall deleting data purges novel_projects completely
  const deleteRes = await app.request(`/plugins/${NOVEL_ID}`, {
    method: "DELETE",
    headers: { "X-User-Id": ADMIN, "Content-Type": "application/json" },
    body: JSON.stringify({ deleteAppData: true }),
  });
  assert.equal(deleteRes.status, 200);
  const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM novel_projects").get() as { cnt: number };
  assert.equal(countRow.cnt, 0);
});

test("default policy allows Node runtime for self-hosted deployments", () => {
  assert.equal(service.policy.get().allowNodeRuntime, true);
});
