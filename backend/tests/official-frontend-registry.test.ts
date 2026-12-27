import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";
import { Hono } from "hono";

test("only an explicitly confirmed official frontend-only V4 package may enter through the market", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v4-market-"));
  process.env.DB_PATH = path.join(dir, "test.db");
  process.env.ELECTRON_USER_DATA = dir;
  process.env.NOWEN_PLUGIN_OPEN_MODE = "1";
  const [{ getDb, closeDb }, { default: router }, { getPluginService }, { unrestrictedHost }] = await Promise.all([
    import("../src/db/schema"), import("../src/routes/plugins"), import("../src/plugins/pluginService"), import("../src/plugins/unrestrictedHost"),
  ]);
  const service = getPluginService();
  const app = new Hono();
  app.route("/plugins", router);
  try {
    getDb().prepare("INSERT INTO users(id,username,passwordHash,role) VALUES ('owner','owner','unused','admin')").run();
    await service.startResidentPlugins(request => app.fetch(request));
    const manifest = { id: "nowenlab.ui", name: "Official UI", description: "Fixture", publisher: "nowenlab", version: "1.0.0", apiVersion: 4, runtime: "unrestricted" };
    let server = false, trusted = true, mismatch = false;
    // Stub only the already-verified download. The real installer, manifest, policy, routes and host still run.
    t.mock.method(service.ecosystem, "download", async () => {
      const zip = new JSZip();
      zip.file("manifest.json", JSON.stringify({ ...manifest, entries: { frontend: "ui/index.js", server: server ? "server/index.mjs" : undefined } }));
      zip.file("ui/index.js", "export function onload() {}");
      if (server) zip.file("server/index.mjs", "export function register() {}");
      return {
        bytes: await zip.generateAsync({ type: "nodebuffer" }),
        extension: { ...manifest, trustLevel: trusted ? "official" : "community" },
        version: { ...manifest, apiVersion: mismatch ? 2 : 4, publisherKeyId: "fixture", signature: "fixture" },
      };
    });
    async function install(sourceId = "official-v2", confirmed = true, version = "1.0.0") {
      const res = await app.request("/plugins/ecosystem/install", {
        method: "POST", headers: { "X-User-Id": "owner", "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId, pluginId: manifest.id, version, confirmed }),
      });
      return await res.json() as { code?: string; plugin?: { status: string; signatureState: string } };
    }
    assert.equal((await install("third-party")).code, "PLUGIN_POLICY_DENIED");
    assert.equal((await install("official-v2", false)).code, "PLUGIN_NODE_RUNTIME_CONFIRMATION_REQUIRED");
    assert.equal((await install("official-v2", true, "")).code, "PLUGIN_NODE_RUNTIME_CONFIRMATION_REQUIRED");
    trusted = false;
    assert.equal((await install()).code, "PLUGIN_POLICY_DENIED");
    trusted = true;
    server = true;
    assert.equal((await install()).code, "PLUGIN_POLICY_DENIED");
    server = false;
    mismatch = true;
    assert.equal((await install()).code, "REGISTRY_MANIFEST_MISMATCH");
    mismatch = false;
    process.env.NOWEN_PLUGIN_OPEN_MODE = "0";
    assert.equal((await install()).code, "PLUGIN_OPEN_MODE_REQUIRED");
    process.env.NOWEN_PLUGIN_OPEN_MODE = "1";
    assert.equal(service.registry.get(manifest.id), undefined);
    const installed = await install();
    assert.equal(installed.plugin?.status, "enabled", JSON.stringify(installed));
    assert.equal(installed.plugin?.signatureState, "verified");
  } finally {
    await unrestrictedHost.disposeAll();
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
