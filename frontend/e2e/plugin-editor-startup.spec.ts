import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";

// API V4 editor extensions and the rich-text editor, with the kitchen sink example: a note opened while plugins are
// still starting gets their blocks, and the editor is rebuilt for changed extensions as soon as nothing is unsaved.
const PLUGIN = "dev.kitchen-sink";

async function packExample(root: string) {
  const directory = path.join(root, "examples/plugins/unrestricted-kitchen-sink");
  const zip = new JSZip();
  for (const file of ["manifest.json", "server/index.mjs", "frontend/index.js", "frontend/style.css"]) zip.file(file, fs.readFileSync(path.join(directory, file)));
  return zip.generateAsync({ type: "nodebuffer" });
}

test("plugin blocks render on first open, and the editor rebuilds for plugin changes without losing edits", async ({ page }) => {
  test.setTimeout(240_000);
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
    const installed = await page.request.post(`${url}/api/plugins/install`, { headers, multipart: { file: { name: `${PLUGIN}.nowen-plugin`, mimeType: "application/zip", buffer: await packExample(root) } } });
    expect(installed.status(), await installed.text()).toBe(201);
    const notebooks = await (await page.request.get(`${url}/api/notebooks`, { headers })).json();
    const create = async (title: string, content: unknown[]) => {
      const response = await page.request.post(`${url}/api/notes`, { headers, data: { notebookId: notebooks[0].id, title, contentFormat: "tiptap-json", content: JSON.stringify({ type: "doc", content }) } });
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()) as { id: string };
    };
    const paragraph = (text?: string) => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });
    const counterNote = await create("Counter note", [paragraph("Counter below"), { type: "kitchenCounter", attrs: { counterId: "e2e-counter", label: "E2E" } }, paragraph()]);
    const plainNote = await create("Plain note", [paragraph("Plain text"), paragraph()]);
    const saved = async (id: string) => String((await (await page.request.get(`${url}/api/notes/${id}`, { headers })).json()).content);
    const setEnabled = async (enabled: boolean) => {
      expect((await page.request.post(`${url}/api/plugins/${PLUGIN}/${enabled ? "enable" : "disable"}`, { headers })).ok()).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event("nowen:plugin-contributions-changed")));
    };

    const uiVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    await page.goto(url);
    await page.evaluate(version => { localStorage.setItem("i18nextLng", "en"); localStorage.setItem("nowen-seen-version", version); }, uiVersion);
    await page.reload();
    await page.getByPlaceholder("admin", { exact: true }).fill("v3_browser");
    await page.locator("input[type=password]").fill("v3-browser-test-password");
    await page.locator("button[type=submit]").click();
    await expect(page.getByPlaceholder("admin", { exact: true })).not.toBeVisible({ timeout: 30000 });

    const editor = page.locator(".tiptap[contenteditable=true]").filter({ visible: true });
    const counter = editor.locator(".kitchen-counter").getByTestId("kitchen-counter-value");
    const placeholder = editor.getByText("对应插件未加载", { exact: false });
    const banner = page.locator("[data-plugin-editor-reload]").filter({ visible: true });
    // The plugin registers its navigation item last, so once it is there everything else is registered too.
    const pluginLoaded = page.getByRole("button", { name: "Kitchen Sink", exact: true }).filter({ visible: true });

    // The plugin's frontend arrives a second late (well within the wait for starting plugins), so every note below is
    // opened before the plugin has started. Routing also turns the browser cache off, so each page load fetches it again.
    await page.route(`**/api/ext-assets/${PLUGIN}/**/frontend/index.js`, async route => {
      await new Promise(resolve => setTimeout(resolve, 1000));
      await route.continue();
    });

    // A note opened straight away, while the plugin is still starting, shows the plugin's own block every time.
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.goto(`${url}/notes/${counterNote.id}`);
      await expect(counter).toHaveText("0");
      await expect(pluginLoaded).toBeVisible();
      await page.waitForTimeout(500);
      await expect(banner).toHaveCount(0);
      await expect(placeholder).toHaveCount(0);
    }

    // The plugin's slash command works in an editor opened the same way.
    await page.goto(`${url}/notes/${plainNote.id}`);
    await expect(pluginLoaded).toBeVisible();
    await editor.locator("p").last().click();
    await page.keyboard.type("/counter");
    await page.getByRole("button", { name: /插入计数器（Kitchen Sink）/ }).click();
    await expect(counter).toHaveText("0");
    await expect.poll(() => saved(plainNote.id), { timeout: 15000 }).toContain('"type":"kitchenCounter"');
    await expect(banner).toHaveCount(0);

    // Plugin turned off while the note is open: nothing is unsaved, so the editor is rebuilt at once and keeps the block.
    await page.goto(`${url}/notes/${counterNote.id}`);
    await expect(counter).toHaveText("0");
    await setEnabled(false);
    await banner.getByRole("button", { name: "Reload editor" }).click();
    await expect(banner).toHaveCount(0);
    await expect(placeholder).toBeVisible();
    await editor.getByText("Counter below", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" edited");
    await expect.poll(() => saved(counterNote.id), { timeout: 15000 }).toContain("Counter below edited");
    expect(await saved(counterNote.id)).toContain("e2e-counter");
    // Turned on again seconds after that save: the local draft left behind does not hold the rebuild back.
    await setEnabled(true);
    await banner.getByRole("button", { name: "Reload editor" }).click();
    await expect(banner).toHaveCount(0, { timeout: 3000 });
    await expect(counter).toHaveText("0");
    await expect(editor).toContainText("Counter below edited");

    // An edit the server never got is not lost when the editor is rebuilt.
    const saves = new RegExp(`/api/notes/${counterNote.id}$`);
    await page.route(saves, route => (route.request().method() === "PUT" ? route.abort() : route.continue()));
    await editor.getByText("Counter below edited", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" offline");
    await page.waitForTimeout(1500);
    expect(await saved(counterNote.id)).not.toContain("edited offline");
    await setEnabled(false);
    await banner.getByRole("button", { name: "Reload editor" }).click();
    await expect(banner).toHaveCount(0);
    await expect(placeholder).toBeVisible();
    await expect(editor).toContainText("Counter below edited offline");
    await page.unroute(saves);

    expect(browserErrors).toEqual([]);
  } catch (error) {
    await page.screenshot({ path: test.info().outputPath("failure.png") }).catch(() => undefined);
    throw error;
  } finally {
    fs.writeFileSync(test.info().outputPath("server.log"), logs);
    server.kill("SIGTERM");
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
