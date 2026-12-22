import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

test("current host installs CLI package and runs an isolated, persistent app through production routes", async ({ page }) => {
  const root = path.resolve(".."), directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-"));
  expect(path.dirname(directory)).toBe(path.resolve(os.tmpdir()));
  const executable = process.env.NOWEN_QA_NODE || process.execPath;
  const port = await new Promise<number>(resolve => { const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => { const value = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(value)); }); });
  const url = `http://127.0.0.1:${port}`;
  let logs = "";
  const browserLogs: string[] = [];
  page.on("pageerror", error => browserLogs.push(error.message));
  page.on("console", message => { if (message.type() === "error") browserLogs.push(message.text()); });
  const launch = () => {
    const child = spawn(executable, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/application-v3-browser-server.ts")], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", chunk => { logs += chunk; }); child.stderr.on("data", chunk => { logs += chunk; }); return child;
  };
  let server = launch();
  try {
    await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000, message: "Disposable backend starts" }).toBe(true);
    const registered = await page.request.post(`${url}/api/auth/login`, { data: { username: "v3_browser", password: "v3-browser-test-password" } });
    expect(registered.ok()).toBe(true); const account = await registered.json();
    const headers = { Authorization: `Bearer ${account.token}` };
    const features = await (await page.request.get(`${url}/api/plugins/features`, { headers })).json();
    const uiVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    expect(features.currentNowenVersion).toBe(uiVersion);
    expect(features.applicationV3).toEqual({ core: true, appPages: true, dashboardWidgets: true, pluginData: true, inspectors: false });
    expect(features.extensionsV21).toBe(true);
    const artifact = path.join(root, "examples/plugins/hello-nowen-app/dist/nowenlab.hello-app-0.1.0.nowen-plugin");
    expect(fs.existsSync(artifact), "Pack Hello Nowen App with the existing CLI before running this test").toBe(true);
    await page.goto(url); await page.evaluate(version => { localStorage.setItem("i18nextLng", "en"); localStorage.setItem("nowen-seen-version", version); }, uiVersion); await page.reload();
    await page.getByPlaceholder("admin", { exact: true }).fill("v3_browser"); await page.locator("input[type=password]").fill("v3-browser-test-password"); await page.locator("button[type=submit]").click();
    await expect(page.getByRole("textbox", { name: "Note Title", exact: true })).toHaveValue("欢迎使用 Nowen Note");
    await page.getByRole("button", { name: "Settings", exact: true }).filter({ visible: true }).click();
    await expect(page.locator("[data-swipe-blocker=settings-modal]")).toBeVisible();
    await expect(page.getByRole("button", { name: "Plugins", exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Plugins", exact: true })).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event("nowen:close-settings")));
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    // A non-admin user can create a real persisted application without uploading executable code.
    await page.getByRole("button", { name: "Create", exact: true }).click();
    // A disconnected account can still create apps from the template library.
    await expect(page.getByRole("button", { name: "Daily to-dos", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "AI App Builder", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Daily to-dos", exact: true }).click();
    await page.getByRole("button", { name: "Save app", exact: true }).click();
    await expect(page.getByRole("heading", { name: "My to-do list", exact: true })).toBeVisible();
    // The editor preview has the same heading; wait until the saved app runtime is ready.
    await expect(page.getByRole("button", { name: "Edit app", exact: true })).toBeVisible();
    await page.getByLabel("Item", { exact: true }).fill("Studio smoke record");
    await page.getByRole("button", { name: "Add record", exact: true }).click();
    await expect(page.getByText("Studio smoke record", { exact: true })).toBeVisible();
    await page.reload(); await expect(page.getByText("Studio smoke record", { exact: true })).toBeVisible();
    await page.route(requestUrl => requestUrl.pathname.endsWith("/api/ai/test"), route => route.fulfill({ json: { success: true } }));
    const profile = await page.request.post(`${url}/api/user-preferences/ai-profiles`, {
      headers,
      data: { name: "Studio fixture", provider: "openai", apiUrl: `${url}/ai-fixture/v1`, apiKey: "fixture", model: "fixture" },
    });
    expect(profile.status(), await profile.text()).toBe(201);
    await page.evaluate(() => window.dispatchEvent(new Event("nowen:ai-profiles-changed")));
    await page.getByRole("button", { name: "Edit app", exact: true }).click();
    // Saving, revision history, and rollback still use the production backend.
    await page.route("**/api/plugins/personal-apps/ai-preview", async route => {
      const input = route.request().postDataJSON() as { spec: { name: string; fields: Array<{ id: string; label: string; type: string }>; [key: string]: unknown } };
      expect(input.spec.name).toBe("My to-do list");
      const schema = { ...input.spec };
      delete schema.items;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        spec: { ...schema, name: "AI Project Board", layout: "board", items: input.spec.items, fields: [...input.spec.fields, { id: "owner", label: "Owner", type: "text" }] }
      }) });
    });
    await page.getByRole("textbox", { name: "AI App Builder", exact: true }).fill("Add an owner field and use card layout");
    await page.getByRole("button", { name: "Generate preview", exact: true }).click();
    await expect(page.getByRole("region", { name: "AI draft" })).toContainText("AI Project Board");
    await page.getByRole("button", { name: "Use this draft", exact: true }).click();
    await page.getByRole("button", { name: "Save app", exact: true }).click();
    await expect(page.getByRole("heading", { name: "AI Project Board", exact: true })).toBeVisible();
    await expect(page.getByText("Studio smoke record", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Edit app", exact: true }).click();
    await page.getByText("Version history", { exact: true }).click();
    await expect(page.getByText("v2 · My to-do list", { exact: false })).toBeVisible();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Restore version", exact: true }).first().click();
    await expect(page.getByRole("textbox", { name: "App name", exact: true })).toHaveValue("My to-do list");
    await page.getByRole("button", { name: "Back to my apps", exact: true }).click();

    await page.getByRole("button", { name: "Mine", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Administrator actions", exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("app-management-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Administrator actions", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("app-management-narrow.png") });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.locator('input[type="file"][accept=".nowen-plugin"]').setInputFiles(artifact);
    await expect(page.getByText("This is a declarative no-code extension", { exact: false })).toHaveCount(0);
    await page.getByRole("button", { name: /继续安装|Continue install/, exact: true }).click();
    await expect(page.locator('[data-extension-card="plugin:nowenlab.hello-app"]')).toBeVisible();
    await page.getByRole("button", { name: "Review and enable", exact: true }).click();
    await page.getByRole("button", { name: /确认权限并启用|Confirm permissions and enable/, exact: true }).click();
    await expect.poll(async () => (await (await page.request.get(`${url}/api/plugins/nowenlab.hello-app`, { headers })).json()).status).toBe("enabled");
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    await page.getByRole("button", { name: "More actions · Hello Nowen App", exact: true }).click();
    await page.getByRole("menuitem", { name: "Pin to sidebar", exact: true }).click();
    await page.locator("[data-mobile-drawer-rail-item]").and(page.getByRole("button", { name: "Hello Nowen App", exact: true })).filter({ visible: true }).click();
    const iframe = page.frameLocator('iframe[title="Hello Nowen App"]');
    await expect(iframe.locator("#status")).toHaveText("Saved data loaded");
    await iframe.getByLabel("Message", { exact: true }).fill("kept across app restarts"); await iframe.getByRole("button", { name: "Save", exact: true }).click();
    await expect(iframe.locator("#status")).toHaveText("Saved");
    const inner = page.frames().find(frame => frame.url().includes("/api/plugin-ui-v3/"))!;
    expect(await inner.evaluate(() => { let parentBlocked = false, storageBlocked = false; try { void parent.document.body; } catch { parentBlocked = true; } try { void localStorage.getItem("nowen-token"); } catch { storageBlocked = true; } return { parentBlocked, storageBlocked, native: typeof (window as Window & { nowenDesktop?: unknown; require?: unknown }).nowenDesktop, node: typeof (window as Window & { nowenDesktop?: unknown; require?: unknown }).require }; })).toEqual({ parentBlocked: true, storageBlocked: true, native: "undefined", node: "undefined" });
    expect(await inner.evaluate(() => new Promise<string>(resolve => {
      document.addEventListener("securitypolicyviolation", event => resolve(event.effectiveDirective), { once: true });
      void fetch("https://example.invalid/").catch(() => undefined);
    }))).toBe("connect-src");
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await expect(iframe.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.screenshot({ path: test.info().outputPath("hello-app.png") });
    await iframe.getByRole("button", { name: "Back to notes", exact: true }).click(); await expect(page.locator('iframe[title="Hello Nowen App"]')).toHaveCount(0);
    const stopped = new Promise<void>(resolve => server.once("exit", () => resolve())); server.kill(); await stopped;
    server = launch();
    await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000 }).toBe(true);
    await page.reload();
    await page.getByRole("button", { name: "Hello Nowen App", exact: true }).filter({ visible: true }).click(); await expect(iframe.getByLabel("Message", { exact: true })).toHaveValue("kept across app restarts");
    expect((await page.request.post(`${url}/api/plugins/nowenlab.hello-app/disable`, { headers })).ok()).toBe(true);
    await expect(page.locator('iframe[title="Hello Nowen App"]')).toHaveCount(0);
    expect((await page.request.post(`${url}/api/plugins/nowenlab.hello-app/enable`, { headers })).ok()).toBe(true);
    await page.reload(); await page.getByRole("button", { name: "Hello Nowen App", exact: true }).filter({ visible: true }).click();
    await expect(iframe.getByLabel("Message", { exact: true })).toHaveValue("kept across app restarts");
    const reopened = page.frames().find(frame => frame.url().includes("/api/plugin-ui-v3/"))!;
    await reopened.evaluate(destination => { location.href = destination; }, `${url}/api/health?unexpected-frame-navigation=1`);
    await expect(page.locator('iframe[title="Hello Nowen App"]')).toHaveCount(0);
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(iframe.getByLabel("Message", { exact: true })).toHaveValue("kept across app restarts");
    // Navigating its own frame to another origin is refused by the host page's frame-src, so nothing leaves.
    const leaks: string[] = [];
    const sink = http.createServer((request, response) => { leaks.push(request.url ?? ""); response.end("ok"); });
    await new Promise<void>(resolve => sink.listen(0, "127.0.0.1", resolve));
    try {
      const exfiltrating = page.frames().find(frame => frame.url().includes("/api/plugin-ui-v3/"))!;
      await exfiltrating.evaluate(destination => { location.href = destination; }, `http://127.0.0.1:${(sink.address() as net.AddressInfo).port}/leak?message=kept-across-app-restarts`);
      await expect(page.locator('iframe[title="Hello Nowen App"]')).toHaveCount(0);
      await page.waitForTimeout(1000);
      expect(leaks).toEqual([]);
    } finally { sink.closeAllConnections(); await new Promise(resolve => sink.close(resolve)); }
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(iframe.getByLabel("Message", { exact: true })).toHaveValue("kept across app restarts");
    await iframe.getByRole("button", { name: "Back to notes", exact: true }).click();
    const personalArtifact = path.join(root, "examples/plugins/personal-dashboard/dist/nowenlab.personal-dashboard-0.1.0.nowen-plugin");
    expect(fs.existsSync(personalArtifact)).toBe(true);
    const existingTaskResponse = await page.request.post(`${url}/api/tasks`, { headers, data: { title: "Existing Nowen task" } });
    expect(existingTaskResponse.ok()).toBe(true);
    const existingTask = await existingTaskResponse.json();
    const taskId = existingTask.id || existingTask.task?.id; expect(typeof taskId).toBe("string");
    const installPersonal = async () => {
      await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
      await page.getByRole("button", { name: "Mine", exact: true }).click();
      await page.locator('input[type="file"][accept=".nowen-plugin"]').setInputFiles(personalArtifact);
      await page.getByRole("button", { name: /继续安装|Continue install/, exact: true }).click();
      await page.getByRole("button", { name: "Review and enable", exact: true }).click();
      await page.getByRole("button", { name: /确认权限并启用|Confirm permissions and enable/, exact: true }).click();
      await expect.poll(async () => (await (await page.request.get(`${url}/api/plugins/nowenlab.personal-dashboard`, { headers })).json()).status).toBe("enabled");
    };
    await installPersonal();
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    await page.locator('[data-extension-card="plugin:nowenlab.personal-dashboard"]').getByRole("button", { name: "Open", exact: true }).click();
    const personal = page.frameLocator('iframe[title="Personal Dashboard"]');
    await expect(personal.locator("#status")).toHaveText("Ready");
    await personal.getByLabel("Title / 标题", { exact: true }).fill("Phase 2 item");
    await personal.getByLabel("Group / 分组", { exact: true }).fill("Work");
    expect(await personal.locator("#note option").count()).toBeGreaterThan(1);
    const linkedNote = await personal.locator("#note option").nth(1).getAttribute("value");
    await personal.locator("#note").selectOption(linkedNote!);
    await personal.locator("#task").selectOption(taskId);
    await personal.getByRole("button", { name: "Add item", exact: true }).click();
    await expect(personal.locator("#status")).toHaveText("Saved");
    await personal.getByRole("button", { name: "Complete", exact: true }).click();
    // "Saved" was already visible after creation; wait for the actual mutation.
    await expect(personal.getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
    const personalStopped = new Promise<void>(resolve => server.once("exit", () => resolve())); server.kill(); await personalStopped;
    server = launch(); await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000 }).toBe(true);
    await page.reload(); await expect(personal.locator("#status")).toHaveText("Ready");
    await expect(personal.locator("#items")).toContainText("Phase 2 item");
    await expect(personal.locator("#items")).toContainText("Existing Nowen task");
    await expect(personal.getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
    // The rail has a single Apps entry; the dashboard is a tab of the Extension Center it opens.
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    await page.getByRole("navigation", { name: "Extension Center navigation" }).getByRole("button", { name: "Dashboard", exact: true }).click();
    const countCard = page.locator('[data-widget-id="nowenlab.personal-dashboard/count"]');
    await expect(countCard.locator("p")).toHaveText("1");
    await page.getByRole("button", { name: "Edit layout", exact: true }).click();
    await countCard.getByLabel("Card size", { exact: true }).selectOption("large");
    await countCard.dragTo(page.locator("[data-widget-id]").first());
    await expect(page.locator("[data-widget-id]").first()).toHaveAttribute("data-widget-id", "nowenlab.personal-dashboard/count");
    await countCard.getByRole("button", { name: "Move card later", exact: true }).click();
    await countCard.getByRole("button", { name: "Move card earlier", exact: true }).click();
    const recentCard = page.locator('[data-widget-id="nowenlab.personal-dashboard/recent"]');
    await recentCard.getByRole("button", { name: "Hide card", exact: true }).click();
    await page.reload(); await expect(countCard).toHaveClass(/col-span-3/);
    await expect(page.locator("[data-widget-id]").first()).toHaveAttribute("data-widget-id", "nowenlab.personal-dashboard/count");
    await expect(recentCard).toHaveCount(0);
    await page.getByRole("button", { name: "Edit layout", exact: true }).click();
    await expect(recentCard.getByRole("button", { name: "Show card", exact: true })).toBeVisible();
    await page.getByLabel("New layout name", { exact: true }).fill("Focus");
    await page.getByRole("button", { name: "Save new layout", exact: true }).click();
    await page.getByText("Add cards", { exact: true }).click();
    await page.getByRole("button", { name: "Personal interactive", exact: true }).click();
    await page.getByRole("button", { name: "Start interactive card", exact: true }).click();
    await expect(personal.locator("#status")).toHaveText("Ready");
    expect(await page.locator("iframe").count()).toBe(1);
    await page.getByRole("button", { name: "Finish editing", exact: true }).click();
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await expect(personal.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.screenshot({ path: test.info().outputPath("dashboard-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(personal.locator("#status")).toHaveCount(0);
    await expect(countCard).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("dashboard-mobile.png") });
    await page.setViewportSize({ width: 1440, height: 960 });
    await expect(page.getByLabel("Dashboard layout", { exact: true })).toHaveValue("Focus");
    expect((await page.request.post(`${url}/api/plugins/nowenlab.personal-dashboard/disable`, { headers })).ok()).toBe(true);
    await expect(page.locator('[data-widget-id^="nowenlab.personal-dashboard/"]')).toHaveCount(0);
    expect((await page.request.post(`${url}/api/plugins/nowenlab.personal-dashboard/enable`, { headers })).ok()).toBe(true);
    await expect(page.locator('[data-widget-id="nowenlab.personal-dashboard/interactive"]')).toBeVisible();
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    // Per-user data export and restore live in the app's details, reached from its "more" menu.
    await page.getByRole("button", { name: "More actions · Personal Dashboard", exact: true }).click();
    await page.getByRole("menuitem", { name: "Details and settings", exact: true }).click();
    const personalCatalog = page.getByRole("dialog", { name: "Personal Dashboard" });
    const downloading = page.waitForEvent("download");
    await personalCatalog.getByRole("button", { name: "Export app data in this space", exact: true }).click();
    const download = await downloading, snapshotFile = path.join(directory, "personal-data.json");
    await download.saveAs(snapshotFile);
    const exported = JSON.parse(fs.readFileSync(snapshotFile, "utf8")); expect(exported.pluginId).toBe("nowenlab.personal-dashboard");
    page.once("dialog", dialog => dialog.accept());
    const importing = page.waitForResponse(response => response.url().includes("/plugins/data/nowenlab.personal-dashboard/import") && response.request().method() === "POST");
    await personalCatalog.locator('input[type="file"]').setInputFiles(snapshotFile);
    expect((await importing).ok()).toBe(true);
    expect((await page.request.delete(`${url}/api/plugins/nowenlab.personal-dashboard`, { headers, data: { retainAppData: true } })).ok()).toBe(true);
    await installPersonal();
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    await page.locator('[data-extension-card="plugin:nowenlab.personal-dashboard"]').getByRole("button", { name: "Open", exact: true }).click();
    await expect(personal.locator("#status")).toHaveText("Ready");
    await expect(personal.locator("#items")).toContainText("Phase 2 item");
    await page.evaluate(() => window.dispatchEvent(new Event("nowen:token-changed"))); await expect(page.locator('iframe[title="Hello Nowen App"]')).toHaveCount(0);
  } finally {
    if (server.exitCode === null) { const exited = new Promise<void>(resolve => server.once("exit", () => resolve())); server.kill(); await exited; }
    fs.rmSync(directory, { recursive: true, force: true });
    await test.info().attach("disposable-backend-log", { body: logs.slice(-8000), contentType: "text/plain" });
    await test.info().attach("browser-errors", { body: browserLogs.join("\n"), contentType: "text/plain" });
  }
});
