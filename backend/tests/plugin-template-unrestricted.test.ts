/**
 * `npm create nowen-plugin -- --template unrestricted` produces an API V4 plugin that the CLI packs and Nowen installs
 * and runs as generated.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { Hono } from "hono";
import JSZip from "jszip";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v4-template-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.ELECTRON_USER_DATA = dir;
process.env.NOWEN_PLUGIN_OPEN_MODE = "1";

const packages = path.resolve(__dirname, "../../packages");
const PLUGIN = "dev.template-check";

after(async () => {
  const { unrestrictedHost } = await import("../src/plugins/unrestrictedHost");
  const { closeDb } = await import("../src/db/schema");
  await unrestrictedHost.disposeAll();
  closeDb();
});

function run(script: string, args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", input: "" });
  assert.equal(result.status, 0, `${path.basename(script)} ${args.join(" ")}\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

test("the unrestricted template is packed, installed and runs as generated", async (t) => {
  const project = path.join(dir, "template-check");
  run(path.join(packages, "create-nowen-plugin/bin/create-nowen-plugin.mjs"),
    ["template-check", "--name", "Template Check", "--id", PLUGIN, "--description", "generated", "--author", "test", "--template", "unrestricted"], dir);
  const manifest = JSON.parse(fs.readFileSync(path.join(project, "manifest.json"), "utf8"));
  assert.deepEqual([manifest.apiVersion, manifest.runtime, manifest.entries], [4, "unrestricted", { server: "server/index.mjs", frontend: "frontend/index.js", styles: ["frontend/style.css"] }]);

  // What `npm run pack` would produce; without the CLI's dependencies the same files are zipped here.
  let archive: Buffer;
  const cli = path.join(packages, "nowen-plugin-cli/bin/nowen-plugin.mjs");
  if (fs.existsSync(path.join(packages, "nowen-plugin-cli/node_modules/archiver"))) {
    fs.mkdirSync(path.join(project, "server/node_modules/helper"), { recursive: true });
    fs.writeFileSync(path.join(project, "server/node_modules/helper/index.js"), "export const helper = 1;");
    fs.writeFileSync(path.join(project, "server/.env"), "SECRET=1");
    assert.match(run(cli, ["validate"], project), /valid dev\.template-check@0\.1\.0/);
    assert.match(run(cli, ["doctor"], project), /doctor ok \(API V4/);
    assert.match(run(cli, ["build"], project), /need no build/);
    run(cli, ["pack"], project);
    archive = fs.readFileSync(path.join(project, "dist", `${PLUGIN}-0.1.0.nowen-plugin`));
    const files = Object.keys((await JSZip.loadAsync(archive)).files).filter((name) => !name.endsWith("/")).sort();
    assert.deepEqual(files, ["README.md", "frontend/index.js", "frontend/style.css", "manifest.json", "server/index.mjs", "server/node_modules/helper/index.js"],
      "entry folders with their dependencies; no dotfiles, no project files");
  } else {
    t.diagnostic("packages/nowen-plugin-cli has no node_modules: `nowen-plugin pack` not exercised");
    const zip = new JSZip();
    for (const file of ["manifest.json", "README.md", "server/index.mjs", "frontend/index.js", "frontend/style.css"]) zip.file(file, fs.readFileSync(path.join(project, file)));
    archive = await zip.generateAsync({ type: "nodebuffer" });
  }

  const { getDb } = await import("../src/db/schema");
  const { getPluginService } = await import("../src/plugins/pluginService");
  const { unrestrictedHost } = await import("../src/plugins/unrestrictedHost");
  const [{ default: plugins }, { initAuditTables }] = await Promise.all([import("../src/routes/plugins"), import("../src/services/audit")]);
  initAuditTables();
  getDb().prepare("INSERT INTO users (id, username, passwordHash, role) VALUES ('t-admin','t-admin','hash','admin')").run();
  const app = new Hono();
  app.use("/api/*", async (c, next) => { c.req.raw.headers.set("X-User-Id", "t-admin"); await next(); });
  app.route("/api/plugins", plugins);
  app.all("/api/ext/:pluginId/*", unrestrictedHost.handleExtRequest);
  await getPluginService().startResidentPlugins((request) => app.fetch(request));

  const form = new FormData();
  form.append("file", new File([archive], "template.nowen-plugin"));
  const installed = await app.request("http://localhost/api/plugins/install", { method: "POST", body: form });
  assert.equal(installed.status, 201, await installed.clone().text());
  assert.equal((await installed.json() as { plugin: { status: string } }).plugin.status, "enabled");

  const added = await app.request(`http://localhost/api/ext/${PLUGIN}/memos`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "hello" }) });
  assert.equal(added.status, 201, await added.clone().text());
  assert.equal((await app.request(`http://localhost/api/ext/${PLUGIN}/memos`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400);
  assert.deepEqual((await (await app.request(`http://localhost/api/ext/${PLUGIN}/memos`)).json() as Array<{ text: string }>).map((memo) => memo.text), ["hello"]);
  assert.deepEqual(unrestrictedHost.mcpTools().map((tool) => tool.name), ["dev_template_check_memos"]);
});
