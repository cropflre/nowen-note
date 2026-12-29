import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

// Real production frontend and backend, using only a temporary SQLite fixture.
test("team dashboard and workspace selection remain accessible at desktop and phone widths", async ({ page }) => {
  const root = path.resolve("..");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-"));
  const executable = process.env.NOWEN_QA_NODE || process.execPath;
  const port = await new Promise<number>(resolve => {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1", () => { const value = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(value)); });
  });
  const url = `http://127.0.0.1:${port}`;
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const server = spawn(executable, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/application-v3-browser-server.ts")], {
    cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  server.stdout.on("data", data => { logs += data; }); server.stderr.on("data", data => { logs += data; });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await expect.poll(() => fetch(`${url}/api/health`).then(r => r.ok).catch(() => false), { timeout: 30000 }).toBe(true);
    const login = await page.request.post(`${url}/api/auth/login`, { data: { username: "v3_browser", password: "v3-browser-test-password" } });
    expect(login.ok()).toBe(true);
    const { token, refreshToken } = await login.json();
    const headers = { Authorization: `Bearer ${token}` };
    const post = async (route: string, data: object) => {
      const response = await page.request.post(`${url}/api/${route}`, { headers, data });
      expect(response.ok(), `${route}: ${await response.text()}`).toBeTruthy();
      return response.json();
    };
    await post("onboarding/welcome", {});
    const workspace = await post("workspaces", { name: "Synthetic Team" });
    const notebook = await post("notebooks", { name: "Synthetic Documents", workspaceId: workspace.id });
    await post("notes", { notebookId: notebook.id, title: "Scoped Team Document", contentFormat: "markdown", content: "synthetic only" });
    await page.addInitScript(({ token, refreshToken, version }) => {
      localStorage.setItem("nowen-token", token);
      localStorage.setItem("nowen-refresh-token", refreshToken);
      localStorage.setItem("nowen-seen-version", version);
      localStorage.setItem("i18nextLng", "en");
    }, { token, refreshToken, version });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(url);
    const desktop = page.locator('[data-sidebar-variant="desktop"]:visible');
    const trigger = desktop.locator('[data-workspace-switcher-trigger]');
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();
    await desktop.getByRole("button", { name: "Open Synthetic Team dashboard" }).click();
    const dialog = page.getByRole("dialog", { name: /Synthetic Team/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Scoped Team Document", { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(dialog.getByText("Recent workspace unread notifications")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("desktop-team-dashboard.png") });
    await dialog.getByRole("tab", { name: "Workspace activity", exact: true }).click();
    const exporter = dialog.getByRole("button", { name: "Export CSV", exact: true });
    await expect(exporter).toBeEnabled();
    const csvDownload = page.waitForEvent("download");
    await exporter.click();
    const csv = await csvDownload;
    const csvPath = await csv.path();
    expect(csvPath).toBeTruthy();
    expect(fs.readFileSync(csvPath!, "utf8")).toContain("member_joined");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    // Upload a real owner-scoped server export through the visible restore flow.
    const backup = await page.request.get(`${url}/api/workspaces/${workspace.id}/backup`, { headers });
    expect(backup.ok(), await backup.text()).toBeTruthy();
    const bundle = await backup.json();
    await trigger.click();
    await desktop.getByRole("button", { name: "Restore workspace backup", exact: true }).click();
    const recovery = page.getByRole("dialog", { name: "Restore workspace backup" });
    await recovery.getByLabel("Choose backup file").setInputFiles({ name: "synthetic-workspace.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(bundle)) });
    await expect(recovery.getByRole("button", { name: "Restore as new workspace" })).toBeDisabled();
    await recovery.getByRole("checkbox").check();
    await recovery.getByRole("button", { name: "Restore as new workspace" }).click();
    await expect(recovery).toBeHidden();
    await expect(trigger).toHaveAttribute("title", "Synthetic Team (Recovered)");
    const spaces = await (await page.request.get(`${url}/api/workspaces`, { headers })).json();
    expect(spaces.some((item: { id: string }) => item.id === workspace.id)).toBe(true);
    expect(spaces.some((item: { name: string }) => item.name === "Synthetic Team (Recovered)")).toBe(true);
    await trigger.click();
    await desktop.locator("button[title=\"Synthetic Team\"]").last().click();
    await expect(trigger).toHaveAttribute("title", "Synthetic Team");
    // Mobile lite has a genuine independent workspace picker; ensure selection and dark layout survive restore.
    await page.setViewportSize({ width: 390, height: 740 });
    await page.evaluate(() => {
      localStorage.setItem("nowen.mobileLiteMode.enabled.v1", "true");
      localStorage.setItem("nowen-note-theme", "dark");
    });
    await page.reload();
    const mobile = page.locator("[data-mobile-lite-workspace-trigger]");
    await expect(mobile).toContainText("Synthetic Team", { timeout: 15000 });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await mobile.click();
    const picker = page.getByRole("dialog");
    await expect(picker.getByRole("button", { name: "Synthetic Team", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(picker.getByRole("button", { name: "Synthetic Team", exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("mobile-dark-workspace-picker.png") });
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    if (server.exitCode === null) { server.kill(); await once(server, "exit"); }
    fs.rmSync(directory, { recursive: true, force: true });
    if (errors.length) console.error(errors.join("\n"));
    if (test.info().status !== test.info().expectedStatus) console.error(logs.slice(-12000));
  }
});
