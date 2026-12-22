/** examples/plugins 下的每个示例都用官方 CLI 打包、安装并真正运行一次。需要先在 packages/nowen-plugin-cli 执行 npm ci。 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { Hono } from "hono";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-plugin-examples-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(dir, "test.db");
process.env.ELECTRON_USER_DATA = dir;
process.env.NOWEN_PLUGIN_OPEN_MODE = "1";
process.env.NOWEN_EDITOR_ACTIONS = "1";
process.env.NOWEN_PLUGIN_INSPECTORS_V3 = "1";

const root = path.resolve(__dirname, "../..");
const cli = path.join(root, "packages/nowen-plugin-cli/bin/nowen-plugin.mjs");
const examples = fs.readdirSync(path.join(root, "examples/plugins"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const app = new Hono();

/** Input for the actions that do not simply take `text`; every action of every example is run. */
const INPUTS: Record<string, unknown> = {
  "com.nowen.hello/hello": { name: "CI" },
  "nowenlab.task-digest/summary": {},
  "community-sample.text-tools/meeting-template": {},
};
/** Reaches out to WeChat: only its own input check is exercised here. */
const REJECTS_INPUT: Record<string, unknown> = {
  "nowenlab.wechat-capture/capture-article": { url: "https://example.com/not-wechat", itemId: "x", notebookId: "x" },
};

function run(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `${path.basename(cwd)}: ${args.join(" ")}\n${result.stdout}${result.stderr}`);
}
// The V3 runtime binds a page session to the login, so requests carry one.
const request = (url: string, body?: unknown) => app.request(`http://localhost${url}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer examples-test" }, body: JSON.stringify(body) });

before(async () => {
  assert.ok(fs.existsSync(path.join(root, "packages/nowen-plugin-cli/node_modules/archiver")), "run npm ci in packages/nowen-plugin-cli first");
  const [{ getDb }, { getPluginService }, { default: plugins }, { initAuditTables }, { unrestrictedHost }] = await Promise.all([
    import("../src/db/schema"), import("../src/plugins/pluginService"), import("../src/routes/plugins"), import("../src/services/audit"), import("../src/plugins/unrestrictedHost"),
  ]);
  initAuditTables();
  getDb().prepare("INSERT INTO users (id, username, passwordHash, role) VALUES ('admin','admin','hash','admin')").run();
  app.use("/api/*", async (c, next) => { c.req.raw.headers.set("X-User-Id", "admin"); await next(); });
  app.route("/api/plugins", plugins);
  app.all("/api/ext/:pluginId/*", unrestrictedHost.handleExtRequest);
  await getPluginService().startResidentPlugins((incoming) => app.fetch(incoming));
});

after(async () => {
  const [{ unrestrictedHost }, { getPluginService }, { closeDb }] = await Promise.all([import("../src/plugins/unrestrictedHost"), import("../src/plugins/pluginService"), import("../src/db/schema")]);
  await unrestrictedHost.disposeAll();
  await Promise.all(getPluginService().list().map((plugin) => getPluginService().executions.shutdown(String(plugin.id))));
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the CLI knows every permission the server knows", async () => {
  const { PLUGIN_PERMISSIONS } = await import("../src/plugins/types");
  const source = fs.readFileSync(cli, "utf8");
  assert.deepEqual(PLUGIN_PERMISSIONS.filter((permission) => !source.includes(`"${permission}"`)), []);
});

test("a project created outside the repository validates before its first build", () => {
  const created = spawnSync(process.execPath, [path.join(root, "packages/create-nowen-plugin/bin/create-nowen-plugin.mjs"), "../New Plugin", "--name", "New", "--id", "dev.new", "--description", "d", "--author", "me", "--template", "hello"],
    { cwd: fs.mkdtempSync(path.join(dir, "cwd-")), encoding: "utf8", input: "" });
  assert.equal(created.status, 0, created.stderr);
  const project = path.join(dir, "New Plugin");
  assert.equal(JSON.parse(fs.readFileSync(path.join(project, "package.json"), "utf8")).name, "new-plugin");
  run(["validate"], project);
  assert.notEqual(spawnSync(process.execPath, [cli, "pack"], { cwd: project }).status, 0, "but it cannot be packed unbuilt");
});

for (const name of examples) {
  test(`example ${name} packs, installs and runs`, async () => {
    const project = path.join(dir, "projects", name);
    fs.cpSync(path.join(root, "examples/plugins", name), project, { recursive: true, filter: (file) => !["dist", "node_modules"].includes(path.basename(file)) });
    const manifest = JSON.parse(fs.readFileSync(path.join(project, "manifest.json"), "utf8"));
    for (const command of ["validate", "doctor", "pack"]) run([command], project);

    const form = new FormData();
    form.append("file", new File([fs.readFileSync(path.join(project, "dist", `${manifest.id}-${manifest.version}.nowen-plugin`))], "example.nowen-plugin"));
    const installed = await app.request("http://localhost/api/plugins/install", { method: "POST", body: form });
    const body = await installed.json() as { plugin?: { status: string }; error?: string };
    assert.deepEqual([installed.status, body.plugin?.status], [201, "enabled"], JSON.stringify(body));

    let exercised = 0;
    for (const action of manifest.actions || []) {
      const key = `${manifest.id}/${action.id}`;
      const response = await request(`/api/plugins/${manifest.id}/actions/${action.id}/execute`, { input: REJECTS_INPUT[key] ?? INPUTS[key] ?? { text: "first line\nsecond line" } });
      const result = await response.json() as { success: boolean; error?: string; executionId?: string };
      if (key in REJECTS_INPUT) {
        const last = async () => (await (await request(`/api/plugins/${manifest.id}/executions`)).json() as Array<{ id: string; status: string; errorCode?: string; errorMessage?: string }>).find((row) => row.id === result.executionId);
        let execution = await last();
        for (let tries = 0; tries < 100 && ["queued", "running"].includes(execution!.status); tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          execution = await last();
        }
        assert.equal(execution?.status, "failed", JSON.stringify(execution));
        assert.match(String(execution?.errorMessage), /微信|网址|链接|笔记本|URL/i, "the capture service refused the address");
      } else assert.equal(result.success, true, `${key}: ${JSON.stringify(result)}`);
      exercised += 1;
    }
    for (const page of manifest.apiVersion === 3 ? manifest.contributes.appPages : []) {
      const response = await request(`/api/plugins/apps/${manifest.id}/${page.id}/session`, { platform: "web", theme: "light", workspaceId: "personal" });
      assert.equal(response.status, 201, await response.clone().text());
      const { documentPath } = await response.json() as { documentPath: string };
      const { getPluginService } = await import("../src/plugins/pluginService");
      assert.match(getPluginService().appRuntime.takeDocument(documentPath.split("/").pop()!).html, /<script/i);
      exercised += 1;
    }
    if (manifest.apiVersion === 4) {
      assert.equal((await request(`/api/ext/${manifest.id}/counters`)).status, 200);
      exercised += 1;
    } else if (manifest.contributes && manifest.apiVersion !== 3) {
      const listed = (await (await request("/api/plugins/contributions")).json() as Array<Record<string, unknown>>).find((item) => item.pluginId === manifest.id);
      assert.ok(listed, "contributions are offered to the app");
      exercised += 1;
    }
    assert.ok(exercised > 0, "nothing was run");
  });
}
