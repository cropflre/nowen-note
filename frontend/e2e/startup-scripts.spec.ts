import { test, expect, type Browser } from "@playwright/test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = path.resolve("..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
let directory = "", url = "", logs = "";
let server: ChildProcess;
let session: { token: string; refreshToken?: string };
const request = (route: string, body: unknown, method = "POST") => fetch(`${url}/api${route}`, {
  method, headers: { Authorization: `Bearer ${session?.token}`, "content-type": "application/json" }, body: JSON.stringify(body),
});

test.beforeAll(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-startup-"));
  const port = await new Promise<number>(resolve => { const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => { const value = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(value)); }); });
  url = `http://127.0.0.1:${port}`;
  server = spawn(process.env.NOWEN_QA_NODE || process.execPath, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/application-v3-browser-server.ts")], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout!.on("data", chunk => { logs += chunk; }); server.stderr!.on("data", chunk => { logs += chunk; });
  await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000, message: "Disposable backend starts" }).toBe(true);
  session = await (await request("/auth/login", { username: "v3_browser", password: "v3-browser-test-password" })).json();
  const notebook = await (await request("/notebooks", { name: "Startup" })).json();
  const note = await request("/notes", { notebookId: notebook.id, title: "Startup budget note", content: "body", contentText: "body", contentFormat: "markdown" });
  expect(note.ok).toBe(true);
});

test.afterEach(() => { const info = test.info(); if (info.status !== info.expectedStatus) console.error(logs.slice(-4000)); });

test.afterAll(async () => {
  server.kill();
  await new Promise(resolve => { if (server.exitCode !== null || server.signalCode !== null) resolve(null); else server.once("exit", resolve); });
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function signedIn(browser: Browser, locale = "en-US") {
  const context = await browser.newContext({ locale });
  await context.addInitScript(([account, seenVersion]) => {
    localStorage.setItem("nowen-token", account.token);
    if (account.refreshToken) localStorage.setItem("nowen-refresh-token", account.refreshToken);
    localStorage.setItem("nowen-seen-version", seenVersion);
  }, [session, version] as const);
  return context;
}

// `verify:bundle` only follows the static imports of the entry file, which is a few KiB. This opens the
// production build in a real browser and counts every script it downloads until the note list can be used.
for (const locale of ["en-US", "zh-CN"]) test(`scripts downloaded before the note list is usable stay within the budget (${locale})`, async ({ browser }) => {
  const context = await signedIn(browser, locale);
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
  fs.writeFileSync(path.resolve(locale === "en-US" ? "dist/startup-scripts-report.json" : `dist/startup-scripts-report.${locale}.json`), `${JSON.stringify({ total, baseline, max, files }, null, 2)}\n`);
  console.log(`[startup scripts ${locale}] ${total.files} files / ${(total.rawBytes / 1024).toFixed(0)} KiB raw / ${(total.gzipBytes / 1024).toFixed(0)} KiB gzip (${((total.gzipBytes / baseline.gzipBytes - 1) * 100).toFixed(1)}% vs baseline)`);
  for (const item of files.slice(0, 15)) console.log(`  ${(item.gzipBytes / 1024).toFixed(1).padStart(7)} KiB  ${item.file}`);
  // Other languages wait until the app is idle; only the dictionary on screen is part of startup.
  expect(files.filter(item => /^pack-/.test(item.file)), "language packs loaded at startup").toHaveLength(1);
  expect(total.gzipBytes, "gzip size of startup scripts").toBeLessThanOrEqual(max.gzipBytes);
  expect(total.rawBytes, "raw size of startup scripts").toBeLessThanOrEqual(max.rawBytes);
  expect(total.files, "number of startup scripts").toBeLessThanOrEqual(max.files);
  await context.close();
});

test("each built-in module opens on demand, and hidden ones neither download nor ask the server at startup", async ({ browser }) => {
  const workspace = await (await request("/workspaces", { name: "Team" })).json();
  const everyModule = ["issues", "ai-collaboration", "ai-memory", "notifications", "files", "diary", "tasks", "mindmaps", "ai-chat", "shares", "finance", "apps"];
  const context = await signedIn(browser);
  const page = await context.newPage();
  // A connected AI model, without a real one.
  const profile = { id: "p", name: "Local", provider: "ollama", apiUrl: "http://127.0.0.1:9", model: "test", apiKeySet: false, updatedAt: "2026-01-01" };
  await page.route("**/api/ai/profiles/available*", route => route.fulfill({ json: { personalProfiles: [profile], sharedProfiles: [], active: { scope: "personal", id: "p" }, unavailable: false, sharedSupported: true, isAdmin: true, aiEnabled: true } }));
  await page.route("**/api/ai/test*", route => route.fulfill({ json: { success: true } }));
  const seen: string[] = [], errors: string[] = [];
  page.on("request", value => seen.push(new URL(value.url()).pathname));
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(id => localStorage.setItem("nowen-current-workspace", id), workspace.id);

  const start = async (hidden: string[]) => {
    expect((await request("/user-preferences", { hiddenNavigationModules: hidden }, "PUT")).ok).toBe(true);
    seen.length = 0;
    await page.goto(url);
    await expect(page.getByRole("button", { name: "All Notes", exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(1500);
  };
  await start(everyModule);
  const pages = /\/(WorkspaceIssues|AICollaborationDialog|AIMemoryHub|NotificationCenter|FileManager|FileExplorer|DiaryCenter|TaskCenter|MindMapEditor|AIChatReliabilityShell|ShareManagementPage|FinancePage|PluginApps|TrashPage|SettingsModal)-/;
  expect(seen.filter(value => pages.test(value))).toEqual([]);
  expect(seen.filter(value => /^\/api\/(notifications|finance|mindmaps|files|diary|shares|plugins\/apps)/.test(value))).toEqual([]);

  await start([]);
  const failed = page.getByText(/could not be opened/), loading = page.getByRole("status").filter({ hasText: /^Loading / });
  // The diary cannot be downloaded at first; the rest of the app stays, and a retry or a reload opens it.
  let reachable = false;
  await page.route("**/assets/DiaryCenter-*.js", route => reachable ? route.continue() : route.abort());
  const rail = (name: string) => page.locator("[data-nav-rail-navigation]").getByRole("button", { name, exact: true }).filter({ visible: true });
  await rail("Daily records").click();
  await expect(failed).toBeVisible();
  await expect(rail("Tasks")).toBeVisible();
  reachable = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await page.waitForTimeout(1000);
  // Older Chromium remembers the failed download, so the retry fails too and offers a reload.
  const reload = page.getByRole("button", { name: "Reload page" });
  if (await reload.count()) {
    await reload.click();
    await rail("Daily records").click();
  }
  await expect(loading).toHaveCount(0, { timeout: 15000 });
  await expect(failed).toHaveCount(0);

  for (const name of ["Issues", "AI capture", "Chat archive", "All Notes", "Notifications", "Favorites", "Files", "Daily records", "Tasks", "Mind Maps", "AI Chat", "Share management", "Finance", "Apps", "Trash"]) {
    await rail(name).click();
    await page.waitForTimeout(400);
    await expect(loading, name).toHaveCount(0, { timeout: 15000 });
    await expect(failed, name).toHaveCount(0);
    if (process.env.NOWEN_QA_SHOTS) await page.screenshot({ path: path.join(process.env.NOWEN_QA_SHOTS, `module-${name.replace(/\W+/g, "-")}.png`) });
    if (await page.getByRole("dialog").count()) { await page.keyboard.press("Escape"); await expect(page.getByRole("dialog"), name).toHaveCount(0); }
  }
  expect(errors).toEqual([]);
  await context.close();
});

test("windows left out of startup open on the first click, and a failed download leaves the app usable", async ({ browser }) => {
  const context = await signedIn(browser);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  const row = (name: string) => page.getByText(name, { exact: true }).filter({ visible: true }).first();
  await expect(row("Startup budget note")).toBeVisible({ timeout: 30000 });
  const choose = async (name: string, ...path: string[]) => {
    await row(name).click({ button: "right" });
    for (const [index, label] of path.entries()) {
      const item = page.locator("[data-context-menu-id], [data-context-menu-submenu]").getByText(label, { exact: true }).last();
      if (index < path.length - 1) await item.hover(); else await item.click();
    }
  };

  await page.route("**/assets/ShareModal-*.js", route => route.abort());
  await choose("Startup budget note", "Share");
  await expect(page.getByText("Cannot reach the server. Check your connection and retry.")).toBeVisible();
  await expect(page.getByText("Share note", { exact: true })).toHaveCount(0);
  await expect(row("Startup budget note")).toBeVisible();
  await page.unroute("**/assets/ShareModal-*.js");
  // Older Chromium remembers a failed download until the page is reloaded.
  await page.reload();
  await expect(row("Startup budget note")).toBeVisible({ timeout: 30000 });

  await choose("Startup budget note", "Share");
  await expect(page.getByText("Share note", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Share note", { exact: true })).toHaveCount(0);
  // The folder that was clicked reaches the window although the window was still downloading.
  await choose("Startup", "Copy and move across spaces");
  await expect(page.getByText("Space transfer", { exact: true })).toBeVisible();
  await expect(page.getByText("Folders selected: 1", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});
