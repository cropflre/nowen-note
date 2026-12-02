import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Hono } from "hono";
import { getDb, closeDb } from "../src/db/schema.js";
import { getPluginService } from "../src/plugins/pluginService.js";
import router, { pluginAppDocumentResponse } from "../src/routes/plugins.js";
import { examplePackage, V3_GATES } from "./application-v3-fixture.js";
import { validatePluginPackage } from "../src/plugins/packageValidator.js";
import { buildAppDocumentV3 } from "../src/plugins/appDocumentV3.js";
import taskRouter from "../src/routes/tasks.js";
import taskReminderRouter from "../src/routes/task-reminders.js";
import { ensureDevice } from "../src/sync/device.js";
import { createProfile, switchActiveProfile } from "../src/sync/profile.js";
import type { PluginManifestV3 } from "../src/plugins/types.js";

test("V3 1.5.3 HTTP lifecycle isolates users, plugins, workspace scopes and revoked credentials", async () => {
  V3_GATES.forEach(key => delete process.env[key]);
  const db = getDb(), service = getPluginService();
  for (const [id, role] of [["v3-admin", "admin"], ["v3-user", "user"]]) db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,?,?)").run(id, id, "hash", role);
  db.prepare("INSERT INTO workspaces(id,name,ownerId) VALUES ('v3-workspace','V3','v3-admin')").run();
  db.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES ('v3-workspace','v3-admin','owner'),('v3-workspace','v3-user','viewer')").run();
  // No policy/installer monkey-patches: use the real release host and default flags.
  const bytes = await examplePackage();
  await assert.rejects(() => validatePluginPackage(bytes, { currentVersion: "1.5.2" }), /当前版本为 1.5.2/);
  process.env.NOWEN_EXTENSION_V3_APP_PAGES = "0";
  await assert.rejects(() => service.install(bytes, "v3-admin"), (error: any) => error.code === "PLUGIN_V3_FEATURE_DISABLED");
  delete process.env.NOWEN_EXTENSION_V3_APP_PAGES;
  const app = new Hono(); app.route("/plugins", router); app.get("/api/plugin-ui-v3/:ticket", pluginAppDocumentResponse);
  const headers = (user = "v3-admin", token = "test-session") => ({ "X-User-Id": user, Authorization: `Bearer ${token}`, "Content-Type": "application/json" });
  async function request(route: string, body: unknown, user = "v3-admin", token = "test-session") { return app.request(`/plugins/${route}`, { method: "POST", headers: headers(user, token), body: JSON.stringify(body) }); }
  for (const id of ["nowenlab.hello-app", "nowenlab.other-app"]) {
    await service.install(await examplePackage(id), "v3-admin");
    service.grantPermissions(id, ["plugin-storage:read", "plugin-storage:write"], "v3-admin");
    await service.enable(id);
  }
  const create = async (id = "nowenlab.hello-app", workspaceId: string | null = null, user = "v3-admin") => {
    const response = await request(`apps/${id}/home/session`, { platform: "web", workspaceId }, user);
    assert.equal(response.status, 201, await response.clone().text()); return response.json() as Promise<any>;
  };
  let sequence = 0;
  const message = (session: any, method: string, params = {}) => ({ protocol: "nowen.plugin-ui.v3", kind: "request", pluginId: session.pluginId, instanceId: session.instanceId, nonce: session.nonce, requestId: "request-" + ++sequence, method, params });
  const call = (session: any, method: string, params = {}, user = "v3-admin") => request(`app-sessions/${session.instanceId}/call`, message(session, method, params), user);
  const a = await create(), otherUser = await create("nowenlab.hello-app", null, "v3-user"), otherPlugin = await create("nowenlab.other-app");
  assert.equal((await app.request("/api" + a.documentPath)).status, 403);
  const documentResponse = await app.request("/api" + a.documentPath, { headers: { "Sec-Fetch-Dest": "iframe" } });
  assert.equal(documentResponse.status, 200); assert.ok(documentResponse.headers.get("Content-Security-Policy")!.includes("sandbox allow-scripts"));
  // A web session's document is framed by the same origin only.
  assert.match(documentResponse.headers.get("Content-Security-Policy")!, /; frame-ancestors 'self'$/);
  assert.equal(documentResponse.headers.get("X-Frame-Options"), "SAMEORIGIN");
  const document = await documentResponse.text();
  assert.ok(document.includes("Content-Security-Policy")); assert.ok(document.includes("data:text/javascript;base64,")); assert.ok(!document.includes("test-session"));
  assert.equal((await app.request("/api" + a.documentPath, { headers: { "Sec-Fetch-Dest": "iframe" } })).status, 404);
  // The desktop shell loads its UI from file://; only a desktop session's document may be framed there.
  const desktop = await (await request("apps/nowenlab.hello-app/home/session", { platform: "desktop" })).json() as any;
  const desktopDocument = await app.request("/api" + desktop.documentPath, { headers: { "Sec-Fetch-Dest": "iframe" } });
  assert.equal(desktopDocument.status, 200);
  assert.match(desktopDocument.headers.get("Content-Security-Policy")!, /^sandbox allow-scripts; .*; frame-ancestors 'self' file:$/);
  assert.equal(desktopDocument.headers.get("X-Frame-Options"), null);
  assert.equal((await call(a, "storage.set", { key: "message", value: "persisted" })).status, 200);
  assert.equal((await (await call(a, "storage.get", { key: "message" })).json() as any).data, "persisted");
  assert.equal((await (await call(otherUser, "storage.get", { key: "message" }, "v3-user")).json() as any).data, null);
  assert.equal((await (await call(otherPlugin, "storage.get", { key: "message" })).json() as any).data, null);
  assert.notEqual((await call(a, "storage.get", { key: "message", scopeId: "v3-user" })).status, 200);
  assert.notEqual((await call(a, "storage.get", { key: "message" }, "v3-user")).status, 200);
  assert.notEqual((await request(`app-sessions/${a.instanceId}/call`, message(a, "context.get"), "v3-admin", "other-token")).status, 200);
  assert.notEqual((await request(`apps/nowenlab.hello-app/home/session`, { platform: "android" })).status, 201);
  assert.notEqual((await request(`apps/nowenlab.hello-app/home/session`, { workspaceId: "foreign-workspace" })).status, 201);
  assert.notEqual((await call(a, "navigation.open", { target: "https://evil.invalid" })).status, 200);
  assert.notEqual((await call(a, "action.execute", {})).status, 200);
  const shared = await create("nowenlab.hello-app", "v3-workspace"), viewer = await create("nowenlab.hello-app", "v3-workspace", "v3-user");
  await call(shared, "storage.set", { key: "message", value: "workspace only" });
  assert.equal((await (await call(viewer, "storage.get", { key: "message" }, "v3-user")).json() as any).data, "workspace only");
  assert.notEqual((await call(viewer, "storage.set", { key: "message", value: "forbidden" }, "v3-user")).status, 200);
  const replay = message(a, "storage.set", { key: "message", value: "once" });
  assert.equal((await request(`app-sessions/${a.instanceId}/call`, replay)).status, 200);
  assert.equal((await (await request(`app-sessions/${a.instanceId}/call`, replay)).json() as any).code, "PLUGIN_UI_DUPLICATE_REQUEST");
  const controller = new AbortController();
  const events = await app.request(`/plugins/app-sessions/${a.instanceId}/events`, { method: "POST", headers: headers(), body: JSON.stringify({ nonce: a.nonce }), signal: controller.signal });
  const reader = events.body!.getReader(); await reader.read();
  service.grantPermissions(a.pluginId, ["plugin-storage:read"], "v3-admin");
  assert.ok(new TextDecoder().decode((await reader.read()).value).includes("revoked")); await reader.cancel(); controller.abort();
  assert.notEqual((await call(a, "context.get")).status, 200);
  service.grantPermissions(a.pluginId, ["plugin-storage:read", "plugin-storage:write"], "v3-admin");
  const fresh = await create(); await service.disable(a.pluginId);
  assert.notEqual((await call(fresh, "storage.get", { key: "message" })).status, 200);
  await service.enable(a.pluginId); const resumed = await create();
  assert.equal((await (await call(resumed, "storage.get", { key: "message" })).json() as any).data, "once");
  const installed = service.registry.get(a.pluginId)!;
  const asset = path.join(installed.installedPath, "ui/app.js"); const original = fs.readFileSync(asset);
  fs.writeFileSync(asset, "tampered");
  assert.notEqual((await request(`apps/${a.pluginId}/home/session`, {})).status, 201);
  fs.writeFileSync(asset, original);
  const htmlFile = path.join(installed.installedPath, "ui/index.html"), originalHtml = fs.readFileSync(htmlFile);
  for (const source of ["https://evil.invalid/app.js", "//evil.invalid/app.js", "../other.js", "app.js?x=1", "app%2ejs"]) {
    const html = `<script src="${source}"></script>`;
    fs.writeFileSync(htmlFile, html);
    const manifest = JSON.parse(installed.manifestJson) as PluginManifestV3;
    manifest.contributes.uiAssets["ui/index.html"] = "sha256:" + crypto.createHash("sha256").update(html).digest("hex");
    assert.throws(() => buildAppDocumentV3(installed.installedPath, manifest, "ui/index.html", resumed), /资源/);
  }
  fs.writeFileSync(htmlFile, originalHtml);
  const shutdown = await create();
  process.env.NOWEN_EXTENSION_V3_APP_PAGES = "0";
  assert.notEqual((await call(shutdown, "storage.get", { key: "message" })).status, 200);
  assert.deepEqual(await app.request("/plugins/apps?platform=web").then(response => response.json()), []);
  delete process.env.NOWEN_EXTENSION_V3_APP_PAGES;
  await assert.rejects(() => service.uninstall(a.pluginId), (error: any) => error.code === "PLUGIN_DATA_DELETE_CONFIRMATION_REQUIRED");
  assert.ok(db.prepare("SELECT 1 FROM plugin_storage WHERE pluginId=?").get(a.pluginId));
  await service.uninstall(a.pluginId, true);
  assert.equal(db.prepare("SELECT 1 FROM plugin_storage WHERE pluginId=?").get(a.pluginId), undefined);
  assert.notEqual((await call(resumed, "context.get")).status, 200);
  assert.equal((await app.request("/plugins/apps?platform=web").then(response => response.json()) as any[]).some(page => page.pluginId === a.pluginId), false);
  V3_GATES.forEach(key => delete process.env[key]); closeDb();
});

test("V3 task writes use authorized host sessions and the canonical task routes", async (t) => {
  const owner = "v3-task-owner", viewer = "v3-task-viewer", editor = "v3-task-editor";
  const workspaceId = "v3-task-team", otherWorkspaceId = "v3-task-other-team";
  const writerPlugin = "nowenlab.task-writer", readerPlugin = "nowenlab.task-reader";
  const basePermissions = ["plugin-storage:read", "plugin-storage:write"];
  const service = getPluginService(), db = getDb();
  t.after(() => closeDb());
  const insertUser = db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,?,?)");
  insertUser.run(owner, owner, "hash", "admin");
  insertUser.run(viewer, viewer, "hash", "user");
  insertUser.run(editor, editor, "hash", "user");
  const insertWorkspace = db.prepare("INSERT INTO workspaces(id,name,ownerId) VALUES (?,?,?)");
  insertWorkspace.run(workspaceId, "Task team", owner);
  insertWorkspace.run(otherWorkspaceId, "Other team", owner);
  db.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES (?,?,'owner'),(?,?,'owner'),(?,?,'viewer'),(?,?,'editor')")
    .run(workspaceId, owner, otherWorkspaceId, owner, workspaceId, viewer, workspaceId, editor);
  db.prepare("INSERT INTO task_projects(id,userId,name,workspaceId) VALUES ('v3-other-project',?,'Other project',?)")
    .run(owner, otherWorkspaceId);

  await service.install(await examplePackage(writerPlugin, ["tasks:write"]), owner);
  service.grantPermissions(writerPlugin, basePermissions, owner);
  await assert.rejects(() => service.enable(writerPlugin), /权限/);
  service.grantPermissions(writerPlugin, [...basePermissions, "tasks:write"], owner);
  await service.enable(writerPlugin);
  await service.install(await examplePackage(readerPlugin, ["tasks:read"]), owner);
  assert.throws(() => service.grantPermissions(readerPlugin, [...basePermissions, "tasks:read", "tasks:write"], owner), /未声明/);
  service.grantPermissions(readerPlugin, [...basePermissions, "tasks:read"], owner);
  await service.enable(readerPlugin);

  const app = new Hono();
  app.route("/plugins", router);
  app.route("/tasks", taskRouter);
  app.route("/task-reminders", taskReminderRouter);
  const headers = (user = owner) => ({ "X-User-Id": user, Authorization: `Bearer test-${user}`, "Content-Type": "application/json" });
  const post = (path: string, body: unknown, user = owner) =>
    app.request(path, { method: "POST", headers: headers(user), body: JSON.stringify(body) });
  type Session = { pluginId: string; instanceId: string; nonce: string };
  const createSession = async (plugin = writerPlugin, space: string | null = null, user = owner) => {
    const response = await post(`/plugins/apps/${plugin}/home/session`, { platform: "web", workspaceId: space }, user);
    assert.equal(response.status, 201, await response.clone().text());
    const { pluginId, instanceId, nonce } = await response.json() as Session;
    return { pluginId, instanceId, nonce };
  };
  let sequence = 0;
  const call = (session: Session, method: string, params: Record<string, unknown> = {}, user = owner) =>
    post(`/plugins/app-sessions/${session.instanceId}/call`, {
      protocol: "nowen.plugin-ui.v3", kind: "request", ...session, requestId: `write-${++sequence}`, method, params,
    }, user);
  const write = async (session: Session, method: "tasks.create" | "tasks.update", params: Record<string, unknown>, user = owner) => {
    const response = await call(session, method, params, user);
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json() as { data: { id: string } };
    assert.deepEqual(Object.keys(body.data), ["id"]);
    return body.data.id;
  };
  const reject = async (response: Response, code: string) => {
    assert.ok(response.status >= 400);
    assert.equal((await response.json() as { code: string }).code, code);
  };
  const readTasks = db.prepare("SELECT id,userId,workspaceId,title,description,dueDate,dueAt,repeatRule,repeatRuleJson FROM tasks ORDER BY id");
  const personal = await createSession();
  let personalTask: string;
  await t.test("DCC-002: V3 task writes persist and enter the task Outbox", async () => {
    const profile = createProfile(db, { name: "V3 task sync", serverUrl: "https://task-sync.test" });
    switchActiveProfile(db, profile.id);
    db.prepare("UPDATE sync_profiles SET bootstrapStatus='ready' WHERE id=?").run(profile.id);
    ensureDevice(db, { profileId: profile.id, platform: "test" });
    const context = await (await call(personal, "context.get")).json() as { data: { methods: string[] } };
    assert.ok(context.data.methods.includes("tasks.create"));
    assert.ok(context.data.methods.includes("tasks.update"));
    const repeatRuleJson = { calendar: "lunar", frequency: "year", interval: 1, lunarMonth: 10, lunarDay: 24 };
    personalTask = await write(personal, "tasks.create", { title: "Birthday", dueDate: "2026-12-02", repeatRule: "custom", repeatRuleJson });
    assert.equal(await write(personal, "tasks.update", { taskId: personalTask, description: "Prepare gift", dueAt: "2026-12-02T09:00" }), personalTask);
    const tasks = await (await app.request("/tasks", { headers: headers() })).json() as Array<Record<string, unknown>>;
    const task = tasks.find(item => item.id === personalTask);
    assert.equal(task?.description, "Prepare gift");
    assert.equal(task?.dueAt, "2026-12-02T09:00");
    assert.deepEqual(JSON.parse(String(task.repeatRuleJson)), repeatRuleJson);
    const captured = db.prepare("SELECT payload FROM sync_outbox WHERE profileId=? AND entityId=? AND entityType='task' AND operation='upsert' ORDER BY rowid DESC LIMIT 1")
      .get(profile.id, personalTask) as { payload: string };
    const payload = JSON.parse(captured.payload);
    assert.equal(payload.description, "Prepare gift");
    assert.equal(payload.dueAt, "2026-12-02T09:00");
    const reminder = await post(`/task-reminders/${personalTask}`, { offsetMinutes: 60, timezoneOffsetMinutes: -480 });
    assert.equal(reminder.status, 201);
    assert.deepEqual(db.prepare("SELECT taskId,userId,offsetMinutes FROM task_reminders WHERE taskId=?").get(personalTask), {
      taskId: personalTask, userId: owner, offsetMinutes: 60,
    });
    assert.equal(await write(personal, "tasks.update", { taskId: personalTask, status: "done" }), personalTask);
    const next = db.prepare("SELECT id,dueAt FROM tasks WHERE repeatGeneratedFromId=?").get(personalTask) as { id: string; dueAt: string };
    assert.equal(next.dueAt, "2027-11-21T09:00");
    assert.deepEqual(db.prepare("SELECT userId,offsetMinutes,timezoneOffsetMinutes FROM task_reminders WHERE taskId=?").get(next.id), {
      userId: owner, offsetMinutes: 60, timezoneOffsetMinutes: -480,
    });
  });

  await t.test("DCC-006: V3 task writes reject missing grants and stay inside account and workspace ACLs", async () => {
    const team = await createSession(writerPlugin, workspaceId);
    const teamViewer = await createSession(writerPlugin, workspaceId, viewer);
    const teamEditor = await createSession(writerPlugin, workspaceId, editor);
    const readOnly = await createSession(readerPlugin);
    const teamTask = await write(team, "tasks.create", { title: "Team event" });
    const editorTask = await write(teamEditor, "tasks.create", { title: "Editor event" }, editor);
    assert.equal(await write(teamEditor, "tasks.update", { taskId: editorTask, description: "Editor change" }, editor), editorTask);
    const archiveTask = await write(team, "tasks.create", { title: "Archived event", status: "done" });
    const archived = await app.request(`/tasks/${archiveTask}/archive?workspaceId=${workspaceId}`, {
      method: "PATCH", headers: headers(), body: JSON.stringify({ archived: true }),
    });
    assert.equal(archived.status, 200, await archived.clone().text());
    const viewerPersonal = await createSession(writerPlugin, null, viewer);
    const otherTask = await write(viewerPersonal, "tasks.create", { title: "Another person's task" }, viewer);
    assert.equal(db.prepare("SELECT workspaceId FROM tasks WHERE id=?").pluck().get(teamTask), workspaceId);
    const before = readTasks.all();
    await reject(await call(readOnly, "tasks.create", { title: "Denied" }), "PLUGIN_PERMISSION_DENIED");
    await reject(await call(readOnly, "tasks.update", { taskId: personalTask, title: "Denied" }), "PLUGIN_PERMISSION_DENIED");
    await reject(await call(personal, "tasks.update", { taskId: otherTask, title: "Denied" }), "RESOURCE_FORBIDDEN");
    await reject(await call(personal, "tasks.update", { taskId: teamTask, title: "Denied" }), "RESOURCE_FORBIDDEN");
    await reject(await call(team, "tasks.update", { taskId: personalTask, title: "Denied" }), "RESOURCE_FORBIDDEN");
    await reject(await call(personal, "tasks.create", { title: "Denied" }, viewer), "PLUGIN_UI_SESSION_REVOKED");
    await reject(await call(teamViewer, "tasks.create", { title: "Denied" }, viewer), "RESOURCE_FORBIDDEN");
    await reject(await call(teamViewer, "tasks.update", { taskId: teamTask, title: "Denied" }, viewer), "RESOURCE_FORBIDDEN");
    await reject(await call(teamEditor, "tasks.update", { taskId: teamTask, title: "Denied" }, editor), "FORBIDDEN");
    await reject(await call(team, "tasks.create", { title: "Denied", projectId: "v3-other-project" }), "PROJECT_SCOPE_MISMATCH");
    await reject(await call(team, "tasks.update", { taskId: teamTask, projectId: "v3-other-project" }), "PROJECT_SCOPE_MISMATCH");
    await reject(await call(team, "tasks.create", { title: "Denied", workspaceId: otherWorkspaceId }), "PLUGIN_UI_INVALID_PAYLOAD");
    await reject(await call(team, "tasks.update", { taskId: teamTask, userId: viewer }), "PLUGIN_UI_INVALID_PAYLOAD");
    await reject(await call(team, "tasks.update", { taskId: teamTask }), "PLUGIN_UI_INVALID_PAYLOAD");
    await reject(await call(team, "tasks.update", { taskId: teamTask, dueDate: "invalid" }), "INVALID_TASK_DATE");
    await reject(await call(team, "tasks.update", { taskId: archiveTask, title: "Denied" }), "TASK_ARCHIVED");
    db.prepare("UPDATE workspaces SET enabledFeatures=? WHERE id=?").run('{"tasks":false}', workspaceId);
    await reject(await call(team, "tasks.create", { title: "Denied" }), "FEATURE_DISABLED");
    await reject(await call(team, "tasks.update", { taskId: teamTask, title: "Denied" }), "FEATURE_DISABLED");
    service.grantPermissions(writerPlugin, basePermissions, owner);
    await reject(await call(personal, "tasks.update", { taskId: personalTask, title: "Revoked" }), "PLUGIN_UI_SESSION_REVOKED");
    assert.deepEqual(readTasks.all(), before);
  });
});
