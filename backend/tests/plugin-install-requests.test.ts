/** 扩展中心：普通成员申请安装、目录图片的来源校验、更新日志与更新失败回退。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { Hono } from "hono";
import JSZip from "jszip";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-install-requests-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "requests.db");
process.env.ELECTRON_USER_DATA = path.join(root, "data");

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("icon")]);
const app = new Hono();
let fixture: Awaited<ReturnType<typeof import("./helpers/signedRegistryFixture").createSignedRegistryFixture>>;
let source: Record<string, unknown>;

async function call(user: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await app.request(url, {
    method, headers: { "X-User-Id": user, "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(bytes.toString("utf8")); } catch { /* an image */ }
  return { status: response.status, headers: response.headers, bytes, json };
}
const notices = async (user: string) => (await call(user, "GET", "/notifications")).json.items
  .filter((item: any) => item.resourceType === "plugin_install_request").map((item: any) => [item.type, item.title, item.actorName]);

before(async () => {
  const [{ getDb }, { default: plugins }, { default: notifications }, { getPluginService }, { createSignedRegistryFixture }] = await Promise.all([
    import("../src/db/schema"), import("../src/routes/plugins"), import("../src/routes/notifications"),
    import("../src/plugins/pluginService"), import("./helpers/signedRegistryFixture"),
  ]);
  const add = getDb().prepare("INSERT INTO users(id,username,passwordHash,role,isDisabled) VALUES (?,?,'unused',?,?)");
  for (const [id, role, disabled] of [["admin", "admin", 0], ["admin2", "admin", 0], ["gone-admin", "admin", 1], ["ann", "user", 0], ["bob", "user", 0]] as const) add.run(id, id, role, disabled);

  fixture = await createSignedRegistryFixture();
  await fixture.addExtension({
    id: "fixture.writer", name: "Fixture Writer", icon: { path: "media/icon.png", bytes: PNG },
    screenshots: [{ path: "media/one.png", bytes: PNG }, { path: "media/page.svg", bytes: Buffer.from("<svg onload='alert(1)'/>") }, { path: "../other/two.png", bytes: PNG }],
    versions: [{ version: "1.0.0", permissions: ["notes:read"] }],
  });
  await fixture.addExtension({ id: "fixture.other", name: "Other", icon: { path: "media/big.png", bytes: Buffer.concat([PNG, Buffer.alloc(300 * 1024)]) }, versions: [{ version: "1.0.0" }] });
  fixture.publish();
  const service = getPluginService();
  service.ecosystem.transport = fixture.transport;
  app.route("/plugins", plugins);
  app.route("/notifications", notifications);
  source = { id: fixture.sourceId, name: "Fixture", indexUrl: fixture.indexUrl, registryKeyId: fixture.registryKeyId, registryPublicKey: fixture.registryPublicKey };
  assert.equal((await call("admin", "PUT", "/plugins/ecosystem/sources", source)).status, 200);
  assert.equal((await call("ann", "GET", `/plugins/ecosystem/catalog?source=${fixture.sourceId}`)).status, 200);
});

after(async () => {
  (await import("../src/db/schema")).closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

test("a member asks once, administrators are told, and only a finished authorization approves it", async () => {
  assert.equal((await call("ann", "GET", "/plugins/features")).json.installRequests, true);
  const asked = await call("ann", "POST", "/plugins/install-requests", { pluginId: "fixture.writer", pluginName: "Fake name", status: "approved" });
  assert.equal(asked.status, 201, JSON.stringify(asked.json));
  assert.deepEqual([asked.json.pluginName, asked.json.status, asked.json.requesterName], ["Fixture Writer", "pending", "ann"], "name and state come from the server");

  const again = await call("ann", "POST", "/plugins/install-requests", { pluginId: "fixture.writer" });
  assert.deepEqual([again.status, again.json.code], [409, "PLUGIN_INSTALL_REQUEST_EXISTS"]);
  assert.equal((await call("bob", "POST", "/plugins/install-requests", { pluginId: "fixture.writer" })).status, 201, "someone else may ask for the same plugin");

  assert.equal((await call("admin", "GET", "/plugins/install-requests")).json.length, 2);
  assert.deepEqual((await notices("admin")).sort(), [["plugin_install_requested", "Fixture Writer", "ann"], ["plugin_install_requested", "Fixture Writer", "bob"]]);
  assert.equal((await notices("admin2")).length, 2);
  const { getDb } = await import("../src/db/schema");
  assert.equal((getDb().prepare("SELECT COUNT(*) AS n FROM notifications WHERE userId='gone-admin'").get() as { n: number }).n, 0);
  assert.deepEqual(await notices("ann"), []);

  // Installing leaves the plugin quarantined: nothing is approved before the permission review.
  const installed = await call("admin", "POST", "/plugins/ecosystem/install", { sourceId: fixture.sourceId, pluginId: "fixture.writer" });
  assert.equal(installed.json.plugin.status, "quarantined", JSON.stringify(installed.json));
  assert.deepEqual((await call("ann", "GET", "/plugins/install-requests")).json.map((row: any) => row.status), ["pending"]);
  assert.equal((await call("admin", "POST", "/plugins/fixture.writer/enable")).status, 400);
  assert.deepEqual((await call("ann", "GET", "/plugins/install-requests")).json.map((row: any) => row.status), ["pending"]);

  assert.equal((await call("admin", "PUT", "/plugins/fixture.writer/permissions", { granted: ["notes:read"] })).status, 200);
  assert.equal((await call("admin", "POST", "/plugins/fixture.writer/enable")).status, 200);
  for (const user of ["ann", "bob"]) {
    assert.deepEqual((await call(user, "GET", "/plugins/install-requests")).json.map((row: any) => [row.requestedBy, row.status]), [[user, "approved"]]);
    assert.deepEqual(await notices(user), [["plugin_install_approved", "Fixture Writer", "admin"]]);
  }
  assert.deepEqual((await call("admin", "GET", "/plugins/install-requests")).json, []);
  assert.equal((await call("ann", "POST", "/plugins/install-requests", { pluginId: "fixture.writer" })).json.code, "PLUGIN_ALREADY_ENABLED");
});

test("members cannot decide or read each other's requests, and refused people may ask again", async () => {
  const asked = await call("ann", "POST", "/plugins/install-requests", { pluginId: "fixture.other" });
  assert.equal(asked.status, 201);
  assert.equal((await call("ann", "POST", `/plugins/install-requests/${asked.json.id}/reject`)).status, 403);
  assert.equal((await call("bob", "POST", `/plugins/install-requests/${asked.json.id}/reject`)).status, 403);
  assert.equal((await call("ann", "POST", `/plugins/install-requests/${asked.json.id}/approve`)).status, 404, "there is no approve shortcut");
  assert.ok((await call("bob", "GET", "/plugins/install-requests")).json.every((row: any) => row.requestedBy === "bob"));

  for (const [method, url] of [["GET", ""], ["POST", ""], ["POST", `/${asked.json.id}/reject`]]) {
    assert.equal((await call("admin", method, `/plugins/install-requests${url}`, method === "GET" ? undefined : { pluginId: "fixture.other" }, { "X-Auth-Mode": "api-token" })).status, 403);
    assert.equal((await call("", method, `/plugins/install-requests${url}`, method === "GET" ? undefined : {})).status, 403);
  }
  assert.equal((await call("admin", "POST", "/plugins/install-requests", { pluginId: "fixture.other" })).json.code, "PLUGIN_INSTALL_REQUEST_ADMIN");
  for (const pluginId of ["fixture.unknown", "", null, { a: 1 }]) assert.equal((await call("ann", "POST", "/plugins/install-requests", { pluginId })).status, 404);

  assert.equal((await call("admin", "POST", `/plugins/install-requests/${asked.json.id}/reject`)).status, 200);
  assert.equal((await call("admin", "POST", `/plugins/install-requests/${asked.json.id}/reject`)).status, 404, "decided once");
  assert.deepEqual((await notices("ann"))[0], ["plugin_install_rejected", "Other", "admin"]);
  assert.equal((await call("ann", "POST", "/plugins/install-requests", { pluginId: "fixture.other" })).status, 201);

  // Someone who is no longer an administrator stops seeing who asked for what.
  const { getDb } = await import("../src/db/schema");
  getDb().prepare("UPDATE users SET role='user' WHERE id='admin2'").run();
  assert.deepEqual(await notices("admin2"), []);
});

test("catalogue pictures come from the official source with the signed digest, size and type", async () => {
  const image = (slot: string, id = "fixture.writer") => call("ann", "GET", `/plugins/ecosystem/images/${fixture.sourceId}/${id}/${slot}`);
  assert.equal((await image("0")).json.code, "PLUGIN_IMAGE_NOT_FOUND", "a custom source gets no pictures");

  const { getPluginService } = await import("../src/plugins/pluginService");
  const ecosystem = getPluginService().ecosystem;
  const listSources = ecosystem.listSources.bind(ecosystem);
  ecosystem.listSources = () => listSources().map((item) => item.id === fixture.sourceId ? { ...item, official: true } : item);
  const transport = ecosystem.transport;
  try {
    const icon = await image("0");
    assert.deepEqual([icon.status, icon.headers.get("content-type"), icon.headers.get("x-content-type-options")], [200, "image/png", "nosniff"]);
    assert.ok(icon.bytes.equals(PNG));
    assert.equal((await image("2")).json.code, "PLUGIN_IMAGE_TYPE_DENIED", "SVG can carry scripts");
    assert.equal((await image("3")).json.code, "PLUGIN_IMAGE_SOURCE_DENIED", "outside the index directory");
    for (const slot of ["4", "7", "-1", "x"]) assert.equal((await image(slot)).status, 404);
    assert.notEqual((await image("0", "fixture.other")).status, 200, "larger than an icon may be");

    const { getDb } = await import("../src/db/schema");
    const row = getDb().prepare("SELECT metadataJson FROM marketplace_cache WHERE extensionId='fixture.writer'").get() as { metadataJson: string };
    const listed = JSON.parse(row.metadataJson);
    const store = (url: string, sha256: string) => getDb().prepare("UPDATE marketplace_cache SET metadataJson=? WHERE extensionId='fixture.writer'").run(JSON.stringify({ ...listed, icon: { url, sha256 } }));
    store("https://elsewhere.example/icon.png", listed.icon.sha256);
    assert.equal((await image("0")).json.code, "PLUGIN_IMAGE_SOURCE_DENIED");
    store("media/icon.png", "0".repeat(64));
    assert.equal((await image("0")).json.code, "REGISTRY_CHECKSUM_MISMATCH");
    getDb().prepare("UPDATE marketplace_cache SET metadataJson=? WHERE extensionId='fixture.writer'").run(row.metadataJson);
  } finally { ecosystem.listSources = listSources; ecosystem.transport = transport; }
});

test("pictures of an installed package are read from the package only", async () => {
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify({
    id: "fixture.pictures", publisher: "fixture", name: "Pictures", description: "d", version: "1.0.0", apiVersion: 2, runtime: "sandbox-js", main: "index.js",
    engines: { nowen: ">=1.5.0 <2.0.0" }, categories: ["productivity"], repository: "https://github.com/nowen-fixtures/registry", license: "MIT", permissions: [], icon: "icon.png", screenshots: ["fake.png"], actions: [{ id: "hello", name: "Hello" }],
  }));
  zip.file("index.js", "globalThis.__nowenPluginModule={actions:{hello:async()=>({text:'ok'})}};");
  zip.file("icon.png", PNG);
  zip.file("fake.png", "<html><script>alert(1)</script>");
  const { getPluginService } = await import("../src/plugins/pluginService");
  await getPluginService().install(await zip.generateAsync({ type: "nodebuffer" }), "admin");
  const icon = await call("admin", "GET", "/plugins/fixture.pictures/images/0");
  assert.deepEqual([icon.status, icon.headers.get("content-type")], [200, "image/png"]);
  assert.equal((await call("admin", "GET", "/plugins/fixture.pictures/images/1")).json.code, "PLUGIN_IMAGE_TYPE_DENIED");
  assert.equal((await call("ann", "GET", "/plugins/fixture.pictures/images/0")).status, 404, "not enabled yet, so members cannot see it");
});

test("an update shows its changelog and permission changes, and a broken version falls back by itself", async () => {
  const update = async () => (await call("admin", "GET", `/plugins/ecosystem/updates?source=${fixture.sourceId}`)).json.find((item: any) => item.pluginId === "fixture.writer");
  await fixture.addVersion("fixture.writer", { version: "1.1.0", permissions: ["notes:read"], changelog: "修复了换行" });
  await fixture.addVersion("fixture.writer", { version: "1.2.0", permissions: ["tasks:read"], changelog: "新增任务", code: "throw new Error('broken build');" });
  fixture.publish();
  const offered = await update();
  assert.deepEqual(offered.changelog, [{ version: "1.2.0", text: "新增任务" }, { version: "1.1.0", text: "修复了换行" }]);
  assert.deepEqual([offered.permissionDiff.added, offered.permissionDiff.removed, offered.confirmationRequired], [["tasks:read"], ["notes:read"], true]);
  assert.equal((await call("admin", "POST", "/plugins/ecosystem/update", { sourceId: fixture.sourceId, pluginId: "fixture.writer", version: "1.2.0" })).json.code, "PLUGIN_UPDATE_CONFIRMATION_REQUIRED");

  const failed = await call("admin", "POST", "/plugins/ecosystem/update", { sourceId: fixture.sourceId, pluginId: "fixture.writer", version: "1.2.0", confirmed: true });
  assert.notEqual(failed.status, 200);
  const current = (await call("admin", "GET", "/plugins/fixture.writer")).json;
  assert.deepEqual([current.version, current.status, current.permissions.map((row: any) => [row.permission, row.granted])], ["1.0.0", "enabled", [["notes:read", 1]]]);
  assert.equal((await call("admin", "POST", "/plugins/fixture.writer/actions/hello/execute", { input: {} })).status, 200, "the old version keeps working");

  // Starts, but fails on first use while the previous version was itself still on probation.
  await fixture.addVersion("fixture.writer", { version: "1.3.0", permissions: ["notes:read"], code: "globalThis.__nowenPluginModule={actions:{hello:async()=>{throw new Error('boom')}}};" });
  fixture.publish();
  const applied = await call("admin", "POST", "/plugins/ecosystem/update", { sourceId: fixture.sourceId, pluginId: "fixture.writer", version: "1.3.0" });
  assert.equal(applied.json?.plugin?.version, "1.3.0", JSON.stringify(applied.json));
  assert.notEqual((await call("admin", "POST", "/plugins/fixture.writer/actions/hello/execute", { input: {} })).status, 200);
  const back = (await call("admin", "GET", "/plugins/fixture.writer")).json;
  assert.deepEqual([back.version, back.status], ["1.0.0", "enabled"]);
});
