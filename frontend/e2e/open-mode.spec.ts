import { test, expect } from "@playwright/test";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";

const metadata = { publisher: "dev", version: "1.0.0", description: "Open mode browser test", categories: ["productivity"], repository: "https://example.com/plugin", license: "MIT" };

async function pack(manifest: Record<string, unknown>, files: Record<string, string>) {
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify({ ...metadata, ...manifest }));
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return { name: `${manifest.id}.nowen-plugin`, mimeType: "application/zip", buffer: await zip.generateAsync({ type: "nodebuffer" }) };
}

// The other specs use this disposable backend with open mode off; this one runs the product default.
test("open mode starts uploaded plugins at once, and a V3 page works with notes and actions", async ({ page }) => {
  const root = path.resolve(".."), directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-"));
  const port = await new Promise<number>(resolve => { const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => { const value = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(value)); }); });
  const url = `http://127.0.0.1:${port}`;
  let logs = "";
  const browserErrors: string[] = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  const server = spawn(process.env.NOWEN_QA_NODE || process.execPath, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/application-v3-browser-server.ts")], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, NOWEN_PLUGIN_OPEN_MODE: "1", FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
  try {
    await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000, message: "Disposable backend starts" }).toBe(true);
    const { token } = await (await page.request.post(`${url}/api/auth/login`, { data: { username: "v3_browser", password: "v3-browser-test-password" } })).json();
    const headers = { Authorization: `Bearer ${token}` };
    const uiVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    await page.goto(url);
    await page.evaluate(version => { localStorage.setItem("i18nextLng", "en"); localStorage.setItem("nowen-seen-version", version); }, uiVersion);
    await page.reload();
    await page.getByPlaceholder("admin", { exact: true }).fill("v3_browser");
    await page.locator("input[type=password]").fill("v3-browser-test-password");
    await page.locator("button[type=submit]").click();
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click({ timeout: 30000 });
    const install = async (file: Awaited<ReturnType<typeof pack>>, name: string) => {
      const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: `Install “${name}”?`, exact: true }) });
      await page.locator('input[type="file"][accept=".nowen-plugin"]').setInputFiles(file);
      await expect(dialog).toContainText("the plugin starts right after installing, without a separate permission approval");
      const text = await dialog.innerText();
      await page.screenshot({ path: test.info().outputPath(`install-${name.toLowerCase().replace(/\W+/g, "-")}.png`) });
      await dialog.getByRole("button", { name: "Continue install", exact: true }).click();
      await expect(page.getByText(`“${name}” is enabled`, { exact: true })).toBeVisible();
      return text;
    };

    // API V4: the dialog says what it is, and its routes answer as soon as the upload is done.
    const v4Dialog = await install(await pack(
      { id: "dev.open-v4", name: "Open V4", apiVersion: 4, runtime: "unrestricted", entries: { server: "server/index.mjs" } },
      { "server/index.mjs": "export async function register(ctx) { ctx.router.get('/me', async (c) => c.json({ user: (await (await ctx.api.fetch('/api/me')).json()).username })); }" },
    ), "Open V4");
    expect(v4Dialog).toContain("An open plugin runs directly inside Nowen without a sandbox");
    expect(v4Dialog).not.toMatch(/QuickJS|Requests no permissions/);
    expect(await (await page.request.get(`${url}/api/ext/dev.open-v4/me`, { headers })).json()).toEqual({ user: "v3_browser" });

    await install(await pack(
      { id: "dev.open-tool", name: "Open Tool", apiVersion: 2, runtime: "sandbox-js", main: "index.js", engines: { nowen: ">=1.5.0 <2.0.0" }, permissions: [], actions: [{ id: "greet", name: "Greet", input: { name: { type: "string" } } }] },
      { "index.js": "globalThis.__nowenPluginModule={actions:{greet:async({input})=>({success:true,text:'Hello '+input.name})}}" },
    ), "Open Tool");

    // A V3 page sends far more than the strict 64 KiB message and 16 parallel calls, through the real iframe and port.
    const ui = {
      "ui/index.html": '<!doctype html><pre id="result">working</pre><script src="app.js"></script>',
      "ui/app.js": `(async () => {
        const result = document.getElementById("result"), call = window.NowenApp.call;
        try {
          await window.NowenApp.ready;
          const notebook = await call("notebooks.create", { name: "From a V3 page" });
          const note = await call("notes.create", { notebookId: notebook.id, title: "Written by a V3 page", content: "A long paragraph. ".repeat(20000), contentFormat: "markdown" });
          const reads = await Promise.all(Array.from({ length: 40 }, () => call("notes.get", { id: note.id })));
          const run = await call("action.execute", { pluginId: "dev.open-tool", actionId: "greet", input: { name: "browser" } });
          result.textContent = JSON.stringify({ complete: reads.every((item) => item.content.length > 350000), text: run.result.text });
        } catch (error) { result.textContent = "failed: " + (error.code || error.message); }
      })();`,
    };
    await install(await pack({
      id: "dev.open-page", name: "Open Page", apiVersion: 3, runtime: "declarative", engines: { nowen: ">=1.5.3" }, permissions: ["notes:read", "notes:write", "notebooks:write"],
      contributes: {
        appPages: [{ id: "home", title: "Open Page", entry: "ui/index.html", platforms: ["web", "desktop"], requiredPermissions: [] }],
        uiAssets: Object.fromEntries(Object.entries(ui).map(([file, content]) => [file, "sha256:" + crypto.createHash("sha256").update(content).digest("hex")])),
      },
    }, ui), "Open Page");
    await page.locator('[data-extension-card="plugin:dev.open-page"]').getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.frameLocator('iframe[title="Open Page"]').locator("#result")).toHaveText(JSON.stringify({ complete: true, text: "Hello browser" }), { timeout: 30000 });
    const notes = await (await page.request.get(`${url}/api/notes`, { headers })).json() as Array<{ title: string }>;
    expect(notes.map(note => note.title)).toContain("Written by a V3 page");
    expect(browserErrors).toEqual([]);
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.stack : error}\n--- browser ---\n${browserErrors.join("\n")}\n--- server ---\n${logs.slice(-4000)}`);
  } finally {
    const exited = new Promise(resolve => server.once("exit", resolve));
    server.kill(); await exited;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
