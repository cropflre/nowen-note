import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import type { PluginAppClient } from "../../packages/nowen-plugin-sdk/src/appUi";

type AppFrameWindow = Window & { NowenApp: PluginAppClient };

// Extension Center acceptance through production routes. The disposable backend serves a
// signed Registry in-process (only the byte transport is replaced) and seeds one member.
test("Extension Center installs Registry and local plugin packages for admins and refuses members", async ({ page, browser }) => {
  const root = path.resolve(".."), directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-"));
  const executable = process.env.NOWEN_QA_NODE || process.execPath;
  const port = await new Promise<number>(resolve => { const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => { const value = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(value)); }); });
  const url = `http://127.0.0.1:${port}`;
  let logs = "";
  const browserErrors: string[] = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  const server = spawn(executable, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/application-v3-browser-server.ts")], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, V3_BROWSER_REGISTRY_FIXTURE: "1", FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
  const uiVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const signIn = async (target: Page, username: string, password: string) => {
    await target.goto(url);
    await target.evaluate(version => { localStorage.setItem("i18nextLng", "en"); localStorage.setItem("nowen-seen-version", version); }, uiVersion);
    await target.reload();
    await target.getByPlaceholder("admin", { exact: true }).fill(username);
    await target.locator("input[type=password]").fill(password);
    await target.locator("button[type=submit]").click();
    await expect(target.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true })).toBeVisible({ timeout: 30000 });
  };
  const openDiscover = async (target: Page) => {
    await target.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    await target.getByRole("navigation", { name: "Extension Center navigation" }).getByRole("button", { name: "Discover", exact: true }).click();
    await expect(target.locator('[data-extension-card="plugin:fixture.writer"]')).toBeVisible();
  };
  try {
    await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000, message: "Disposable backend starts" }).toBe(true);
    const login = async (username: string, password: string) => (await (await page.request.post(`${url}/api/auth/login`, { data: { username, password } })).json()).token as string;
    const adminHeaders = { Authorization: `Bearer ${await login("v3_browser", "v3-browser-test-password")}` };
    const pluginStatus = async (id: string) => (await page.request.get(`${url}/api/plugins/${id}`, { headers: adminHeaders })).json().then(body => body.status as string | undefined);
    const localPluginId = "nowenlab.hello-app";
    const artifact = path.join(root, "examples/plugins/hello-nowen-app/dist", `${localPluginId}-0.1.0.nowen-plugin`);
    const packageZip = await JSZip.loadAsync(fs.readFileSync(artifact));
    const manifest = JSON.parse(await packageZip.file("manifest.json")!.async("string"));
    manifest.contributes.appPages[0].platforms.push("android", "ios");
    manifest.permissions.push("tasks:write");
    packageZip.file("manifest.json", JSON.stringify(manifest));
    const packageFile = { name: path.basename(artifact), mimeType: "application/zip", buffer: await packageZip.generateAsync({ type: "nodebuffer" }) };
    const platformWarning = "This package declares Android or iOS, but native apps do not run V3 pages.";
    const packageTransfer = (target: Page) => target.evaluateHandle(({ bytes, name, mimeType }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
      return transfer;
    }, { bytes: [...packageFile.buffer], name: packageFile.name, mimeType: packageFile.mimeType });

    await signIn(page, "v3_browser", "v3-browser-test-password");
    await openDiscover(page);
    // The default navigation and creation action are still visible alongside local package upload.
    const nav = page.getByRole("navigation", { name: "Extension Center navigation" });
    await expect(nav.getByRole("button")).toHaveText(["Discover", "Mine", "Dashboard"]);
    await expect(page.getByRole("button", { name: "Create", exact: true })).toBeVisible();
    const upload = page.getByRole("button", { name: "Upload plugin package", exact: true });
    await expect(upload).toBeVisible();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), upload.press("Enter")]);
    expect(chooser.isMultiple()).toBe(false);
    await chooser.setFiles(artifact);
    const packageDialog = (target: Page) => target.getByRole("dialog").filter({ has: target.getByRole("heading", { name: "Install “Hello Nowen App”?", exact: true }) });
    await expect(packageDialog(page)).toBeVisible();
    await expect(packageDialog(page)).not.toContainText(platformWarning);
    await page.keyboard.press("Escape");
    await expect(packageDialog(page)).toHaveCount(0);
    expect((await page.request.get(`${url}/api/plugins/${localPluginId}`, { headers: adminHeaders })).status()).toBe(404);

    await expect(page.locator('[data-extension-card="plugin:fixture.writer"]')).not.toContainText(/runtime|sandbox|declarative/i);
    // The official source cannot be reached from the in-process transport: it fails visibly without hiding the fixture source.
    await expect(page.getByRole("alert").filter({ hasText: "Nowen Official Registry" })).toBeVisible();
    await page.getByRole("searchbox", { name: "Search extensions" }).fill("markdown");
    const writer = page.locator('[data-extension-card="plugin:fixture.writer"]');
    await expect(page.locator("[data-extension-card]")).toHaveCount(1);
    await expect(writer).toContainText("Custom source");
    await page.getByRole("searchbox", { name: "Search extensions" }).fill("");

    // Install: the dialog lists the real declared permission and the server keeps the plugin quarantined.
    await writer.getByRole("button", { name: "Install", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Read notes");
    await page.getByRole("dialog").getByRole("button", { name: "Continue install", exact: true }).click();
    await expect(writer.getByRole("button", { name: "Review and enable", exact: true })).toBeVisible();
    expect(await pluginStatus("fixture.writer")).toBe("quarantined");
    await writer.getByRole("button", { name: "Review and enable", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm permissions and enable", exact: true }).click();
    await expect.poll(() => pluginStatus("fixture.writer")).toBe("enabled");
    await expect(writer).toContainText("Enabled");

    // A package whose bytes do not match the signed digest is refused and never registered.
    const tampered = page.locator('[data-extension-card="plugin:fixture.tampered"]');
    await tampered.getByRole("button", { name: "Install", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Continue install", exact: true }).click();
    await expect(page.getByText("Signature or checksum verification failed; the install was refused.")).toBeVisible();
    expect((await page.request.get(`${url}/api/plugins/fixture.tampered`, { headers: adminHeaders })).status()).toBe(404);

    // Details drawer: keyboard dismissible, granted permissions shown from server state.
    await writer.getByRole("button", { name: "Manage", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Fixture Writer" });
    await expect(drawer).toContainText("Granted");
    await expect(drawer.getByText("fixture.writer", { exact: true })).toBeHidden();
    await drawer.getByText("Technical details", { exact: true }).click();
    await expect(drawer.getByText("fixture.writer", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);

    // "Mine" is one list. The legacy /apps/manage deep link still lands on it, and history works.
    await nav.getByRole("button", { name: "Mine", exact: true }).click();
    await expect(page).toHaveURL(/\/apps$/);
    await expect(writer).toBeVisible();
    await expect(upload).toBeVisible();
    const dataTransfer = await packageTransfer(page);
    try {
      await nav.dispatchEvent("dragenter", { dataTransfer });
      await nav.dispatchEvent("dragover", { dataTransfer });
      await expect(page.getByText("Release to upload the plugin package", { exact: true })).toBeVisible();
      await nav.dispatchEvent("drop", { dataTransfer });
    } finally { await dataTransfer.dispose(); }
    await expect(packageDialog(page)).toBeVisible();
    await expect(packageDialog(page)).toContainText(platformWarning);
    expect((await page.request.get(`${url}/api/plugins/${localPluginId}`, { headers: adminHeaders })).status()).toBe(404);
    await packageDialog(page).getByRole("button", { name: "Continue install", exact: true }).click();
    await expect(page.getByText("Installed “Hello Nowen App”. Approve its permissions to enable it.", { exact: true })).toBeVisible();
    await expect(page.locator(`[data-extension-card="plugin:${localPluginId}"]`).getByRole("button", { name: "Review and enable", exact: true })).toBeVisible();
    expect(await pluginStatus(localPluginId)).toBe("quarantined");
    await expect(page.locator('[data-extension-card="plugin:fixture.tampered"]')).toHaveCount(0);
    await page.goto(`${url}/apps/manage`);
    await expect(nav.getByRole("button", { name: "Mine", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(writer).toBeVisible();
    expect(await nav.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0);
    await page.screenshot({ path: test.info().outputPath("extension-center-mine.png") });
    // Administrator tooling moved to Settings; it is still reachable and no longer repeats the marketplace.
    await page.getByRole("button", { name: "Administrator actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Advanced settings", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Advanced settings", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(市场|Market|Marketplace)$/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Sources & developers", exact: true }).click();
    await expect(page.getByText("Registry sources and mirrors", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Updates & security", exact: true }).click();
    await expect(page.getByRole("button", { name: "Check for updates", exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("extension-center-advanced-settings.png") });
    await page.evaluate(() => window.dispatchEvent(new Event("nowen:close-settings")));
    await page.goBack();
    await expect(nav.getByRole("button", { name: "Mine", exact: true })).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(nav.getByRole("button", { name: "Discover", exact: true })).toHaveAttribute("aria-current", "page");

    // Deep-link refresh keeps the page and the server state; then the real dark theme preference and 390px.
    await page.reload();
    await expect(writer).toContainText("Enabled");
    await page.screenshot({ path: test.info().outputPath("extension-center-light.png") });
    await page.evaluate(() => localStorage.setItem("nowen-note-theme", "dark"));
    await page.reload();
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await expect(writer).toContainText("Enabled");
    // Let the note sidebar finish its exit transition after the deep-link reload before capturing.
    await expect(page.getByText("No tags", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("extension-center-dark.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(upload).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await nav.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0);
    await page.screenshot({ path: test.info().outputPath("extension-center-narrow-list.png") });
    await writer.getByRole("button", { name: "Manage", exact: true }).click();
    const narrowDrawer = page.getByRole("dialog", { name: "Fixture Writer" });
    await expect.poll(async () => Math.round((await narrowDrawer.boundingBox())?.x ?? -1)).toBe(0);
    const box = await narrowDrawer.boundingBox();
    expect(box && box.width <= 390 && Math.round(box.y) === 0 && Math.round(box.height) === 844).toBe(true);
    await page.screenshot({ path: test.info().outputPath("extension-center-narrow-drawer.png") });
    await page.keyboard.press("Escape");
    // A phone browser uses the web declaration and opens the installed V3 page from its drawer.
    await page.locator("button:visible").filter({ has: page.locator("svg.lucide-menu") }).first().click();
    await page.getByRole("button", { name: "Apps", exact: true }).filter({ visible: true }).click();
    const mobileApp = page.locator(`[data-extension-card="plugin:${localPluginId}"]`);
    await mobileApp.getByRole("button", { name: "Review and enable", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Create and edit tasks");
    await page.getByRole("dialog").getByRole("button", { name: "Confirm permissions and enable", exact: true }).click();
    await mobileApp.getByRole("button", { name: "Open", exact: true }).click();
    const sampleApp = page.frameLocator('iframe[title="Hello Nowen App"]');
    await expect(sampleApp.locator("#status")).toHaveText("Saved data loaded");
    const frame = page.frames().find(frame => frame.url().includes("/api/plugin-ui-v3/"))!;
    const { id: taskId } = await frame.evaluate(() =>
      (window as AppFrameWindow).NowenApp.call("tasks.create", {
        title: "Lunar birthday", dueAt: "2026-12-02T09:00:00", repeatRule: "custom",
        repeatRuleJson: { calendar: "lunar", frequency: "year", interval: 1, lunarMonth: 10, lunarDay: 24 },
      }));
    const reminder = await page.request.post(`${url}/api/task-reminders/${taskId}`, {
      headers: adminHeaders, data: { offsetMinutes: 60, timezoneOffsetMinutes: -480 },
    });
    expect(reminder.status()).toBe(201);
    await frame.evaluate(taskId => (window as AppFrameWindow).NowenApp.call("tasks.update", { taskId, status: "done" }), taskId);
    const completed = await page.request.get(`${url}/api/tasks/${taskId}`, { headers: adminHeaders });
    expect(completed.ok()).toBe(true);
    const completedTask = await completed.json();
    expect(completedTask.status).toBe("done");
    const successor = await page.request.get(`${url}/api/tasks/${completedTask.repeatNextGeneratedId}`, { headers: adminHeaders });
    expect(successor.ok()).toBe(true);
    expect(await successor.json()).toMatchObject({ title: "Lunar birthday", dueAt: "2027-11-21T09:00:00", status: "todo" });
    const nextReminders = await page.request.get(`${url}/api/task-reminders/${completedTask.repeatNextGeneratedId}`, { headers: adminHeaders });
    expect(nextReminders.ok()).toBe(true);
    expect(await nextReminders.json()).toMatchObject([{ offsetMinutes: 60, timezoneOffsetMinutes: -480 }]);
    await page.evaluate(() => { localStorage.setItem("nowen-note-theme", "light"); localStorage.setItem("i18nextLng", "zh-CN"); });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(`${url}/apps/discover`);
    await expect(page.getByRole("heading", { name: "扩展中心", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "上传插件包", exact: true })).toBeVisible();
    await expect(writer).toContainText("已启用");
    // The installed package brings its own icon, served by Nowen; a custom source's catalogue picture is never used.
    await expect(writer.locator("img")).toHaveJSProperty("naturalWidth", 1);
    await expect(page.getByText("暂无标签", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("extension-center-zh.png") });
    await page.evaluate(() => localStorage.setItem("i18nextLng", "en"));

    // Members can browse but get an honest "admin required" explanation, and the server refuses bypasses.
    const memberContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const member = await memberContext.newPage();
    try {
      await signIn(member, "v3_member", "v3-member-test-password");
      await openDiscover(member);
      const memberUpload = member.getByRole("button", { name: "Upload plugin package", exact: true });
      await expect(memberUpload).toHaveCount(0);
      const memberTampered = member.locator('[data-extension-card="plugin:fixture.tampered"]');
      await memberTampered.getByRole("button", { name: "Admin required", exact: true }).click();
      await expect(member.getByRole("dialog", { name: "Tampered Package" })).toContainText("Only administrators can install");
      await member.getByRole("dialog", { name: "Tampered Package" }).getByRole("button", { name: "Request install", exact: true }).click();
      await expect(member.getByRole("dialog", { name: "Tampered Package" })).toContainText("Waiting for an administrator");
      await member.screenshot({ path: test.info().outputPath("install-request-member.png") });
      await member.keyboard.press("Escape");
      // The administrator accepts through the ordinary confirmation, which still refuses tampered bytes.
      await page.evaluate(() => localStorage.setItem("i18nextLng", "en"));
      await page.goto(`${url}/apps/discover`);
      const requests = page.getByRole("region", { name: "Install requests (1)" });
      await expect(requests).toContainText("Tampered Package");
      await page.screenshot({ path: test.info().outputPath("install-request-admin.png") });
      await requests.getByRole("button", { name: "Review and install", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Continue install", exact: true }).click();
      await expect.poll(() => pluginStatus("fixture.tampered")).toBeUndefined();
      await expect(requests).toBeVisible();
      await requests.getByRole("button", { name: "Decline", exact: true }).click();
      await expect(requests).toHaveCount(0);
      const outcome = await member.request.get(`${url}/api/notifications`, { headers: { Authorization: `Bearer ${await login("v3_member", "v3-member-test-password")}` } });
      expect((await outcome.json()).items.map((item: { type: string }) => item.type)).toContain("plugin_install_rejected");
      const memberHeaders = { Authorization: `Bearer ${await login("v3_member", "v3-member-test-password")}` };
      expect((await member.request.post(`${url}/api/plugins/ecosystem/install`, { headers: memberHeaders, data: { sourceId: "fixture-registry", pluginId: "fixture.tampered" } })).status()).toBe(403);
      expect((await member.request.post(`${url}/api/plugins/install`, { headers: memberHeaders, multipart: { file: packageFile } })).status()).toBe(403);
      expect((await member.request.post(`${url}/api/plugins/fixture.writer/disable`, { headers: memberHeaders })).status()).toBe(403);
      const memberNav = member.getByRole("navigation", { name: "Extension Center navigation" });
      await memberNav.getByRole("button", { name: "Mine", exact: true }).click();
      await expect(memberUpload).toHaveCount(0);
      const memberTransfer = await packageTransfer(member);
      try {
        await memberNav.dispatchEvent("dragenter", { dataTransfer: memberTransfer });
        await expect(member.getByText("Release to upload the plugin package", { exact: true })).toHaveCount(0);
        await memberNav.dispatchEvent("drop", { dataTransfer: memberTransfer });
      } finally { await memberTransfer.dispose(); }
      await expect(packageDialog(member)).toHaveCount(0);
      await expect(member.getByRole("button", { name: "Administrator actions", exact: true })).toHaveCount(0);
      await member.getByRole("button", { name: "More actions · Fixture Writer", exact: true }).click();
      await expect(member.getByRole("menuitem")).toHaveText(["Details and settings"]);
      await member.keyboard.press("Escape");
      await expect(member.getByText("Administrators handle installs, approvals and enabling", { exact: false })).toBeVisible();
      await expect(member.locator('input[type="file"][accept=".nowen-plugin"]')).toHaveCount(0);
    } finally { await memberContext.close(); }
    expect(await pluginStatus("fixture.writer")).toBe("enabled");
  } finally {
    if (server.exitCode === null) { const exited = new Promise<void>(resolve => server.once("exit", () => resolve())); server.kill(); await exited; }
    fs.rmSync(directory, { recursive: true, force: true });
    await test.info().attach("disposable-backend-log", { body: logs.slice(-8000), contentType: "text/plain" });
    await test.info().attach("browser-errors", { body: browserErrors.join("\n"), contentType: "text/plain" });
  }
});
