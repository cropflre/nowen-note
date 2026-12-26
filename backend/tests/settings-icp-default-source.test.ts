import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";

test.after(async () => {
  (await import("../src/db/schema")).closeDb();
});

async function publicSettings() {
  const { handlePublicSettings } = await import("../src/routes/web-bootstrap");
  const app = new Hono();
  app.get("/api/settings", handlePublicSettings);
  return app.request("/api/settings");
}

test("public /api/settings default response includes site_icp_beian", async () => {
  const { getDb } = await import("../src/db/schema");
  getDb().prepare("DELETE FROM system_settings WHERE key = 'site_icp_beian'").run();

  const settings = await (await publicSettings()).json() as Record<string, string>;
  assert.equal(settings.site_icp_beian, "");
});

test("public /api/settings response disables cache", async () => {
  assert.equal((await publicSettings()).headers.get("Cache-Control"), "no-store");
});

test("ICP filing is sourced from docker env during startup seed", () => {
  const source = readFileSync(path.resolve("src/db/seed.ts"), "utf8");
  assert.match(source, /NOWEN_ICP_BEIAN/);
  assert.match(source, /site_icp_beian/);
});
