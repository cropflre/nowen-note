import { test, expect } from "@playwright/test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

// `verify:bundle` only follows the static imports of the entry file, which is a few KiB. This opens the
// production build in a real browser and counts every script it downloads until the note list can be used.
test("scripts downloaded before the note list is usable stay within the budget", async ({ browser }) => {
  const root = path.resolve(".."), directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-startup-"));
  const port = await new Promise<number>(resolve => { const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => { const value = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(value)); }); });
  const url = `http://127.0.0.1:${port}`;
  let logs = "";
  const server = spawn(process.env.NOWEN_QA_NODE || process.execPath, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/application-v3-browser-server.ts")], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
  try {
    await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000, message: "Disposable backend starts" }).toBe(true);
    const signedIn = await (await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "v3_browser", password: "v3-browser-test-password" }) })).json();
    const headers = { Authorization: `Bearer ${signedIn.token}`, "content-type": "application/json" };
    const notebook = await (await fetch(`${url}/api/notebooks`, { method: "POST", headers, body: JSON.stringify({ name: "Startup" }) })).json();
    const note = await fetch(`${url}/api/notes`, { method: "POST", headers, body: JSON.stringify({ notebookId: notebook.id, title: "Startup budget note", content: "body", contentText: "body", contentFormat: "markdown" }) });
    expect(note.ok).toBe(true);

    const context = await browser.newContext({ locale: "en-US" });
    const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    await context.addInitScript(([session, seenVersion]) => {
      localStorage.setItem("nowen-token", session.token);
      if (session.refreshToken) localStorage.setItem("nowen-refresh-token", session.refreshToken);
      localStorage.setItem("nowen-seen-version", seenVersion);
    }, [signedIn, version] as const);
    const page = await context.newPage();
    const scripts = new Map<string, Promise<Buffer>>();
    page.on("response", response => {
      const { pathname } = new URL(response.url());
      if (/\.m?js$/.test(pathname) && response.ok()) scripts.set(pathname, response.body());
    });
    await page.goto(url);
    await expect(page.getByText("Startup", { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 30000 });
    // Scripts requested while the list appeared still count; wait until no new one has started for a second.
    for (let seen = -1; seen !== scripts.size;) { seen = scripts.size; await page.waitForTimeout(1000); }

    const files = (await Promise.all([...scripts].map(async ([file, body]) => {
      const content = await body;
      return { file: path.posix.basename(file), rawBytes: content.byteLength, gzipBytes: gzipSync(content, { level: 9 }).byteLength };
    }))).sort((a, b) => b.gzipBytes - a.gzipBytes);
    const total = { files: files.length, rawBytes: files.reduce((sum, item) => sum + item.rawBytes, 0), gzipBytes: files.reduce((sum, item) => sum + item.gzipBytes, 0) };
    const { baseline, max } = JSON.parse(fs.readFileSync(path.resolve("e2e/startup-scripts-budget.json"), "utf8"));
    fs.writeFileSync(path.resolve("dist/startup-scripts-report.json"), `${JSON.stringify({ total, baseline, max, files }, null, 2)}\n`);
    console.log(`[startup scripts] ${total.files} files / ${(total.rawBytes / 1024).toFixed(0)} KiB raw / ${(total.gzipBytes / 1024).toFixed(0)} KiB gzip (${((total.gzipBytes / baseline.gzipBytes - 1) * 100).toFixed(1)}% vs baseline)`);
    for (const item of files.slice(0, 15)) console.log(`  ${(item.gzipBytes / 1024).toFixed(1).padStart(7)} KiB  ${item.file}`);
    expect(total.gzipBytes, "gzip size of startup scripts").toBeLessThanOrEqual(max.gzipBytes);
    expect(total.rawBytes, "raw size of startup scripts").toBeLessThanOrEqual(max.rawBytes);
    expect(total.files, "number of startup scripts").toBeLessThanOrEqual(max.files);
    await context.close();
  } catch (error) {
    console.error(logs.slice(-4000));
    throw error;
  } finally {
    server.kill();
    await new Promise(resolve => { if (server.exitCode !== null || server.signalCode !== null) resolve(null); else server.once("exit", resolve); });
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
