import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const electron = require("electron") as string;
const version = require("../../package.json").version as string;
const widgetQuery = "nowenWindow=tasks";

interface TaskRow { title: string; isCompleted: number; workspaceId: string | null }
interface FixtureGlobals { readWidgetTestRows: () => TaskRow[]; rejectWidgetTestCreate: boolean }

async function findWindow(app: ElectronApplication, fragment: string): Promise<Page> {
  const match = () => app.windows().find(page => page.url().includes(fragment));
  await expect.poll(() => match()?.url(), { timeout: 30_000 }).toBeDefined();
  return match()!;
}

async function submitTask(input: Locator, title: string) {
  await input.fill(title);
  await input.press("Enter");
}

test("desktop task widget shares saved tasks, survives a failed write and stays open when the main window is minimized", async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "nowen-desktop-tasks-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  for (const key of ["ELECTRON_RUN_AS_NODE", "NOWEN_DEV_BACKEND_URL", "NOWEN_LITE_ONLY", "NODE_OPTIONS"]) delete env[key];
  env.NOWEN_TASK_WIDGET_TEST_PROFILE = profile;
  let app: ElectronApplication | undefined;
  let logs = "";
  try {
    app = await _electron.launch({ executablePath: electron, args: [path.join(root, "frontend/e2e/fixtures/desktop-task-widget.cjs")], env, cwd: root, chromiumSandbox: true });
    app.context().setDefaultTimeout(10_000);
    app.process().stdout?.on("data", data => { logs += data.toString(); });
    app.process().stderr?.on("data", data => { logs += data.toString(); });
    const main = await findWindow(app, "/frontend/dist/index.html");
    const port = await fs.readFile(path.join(profile, "backend-port"), "utf8");
    expect(new URL(main.url()).searchParams.get("serverUrl")).toBe(`http://127.0.0.1:${port}`);
    await main.evaluate(appVersion => {
      localStorage.setItem("i18nextLng", "zh-CN");
      localStorage.setItem("nowen-seen-version", appVersion);
      localStorage.setItem("nowen-note-theme", "light");
    }, version);
    await main.reload();
    await app.evaluate(({ BrowserWindow }) => {
      const mainWindow = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes("/frontend/dist/index.html"));
      mainWindow?.show();
      mainWindow?.focus();
    });
    await main.getByRole("button", { name: "待办事项", exact: true }).click();
    const openWidget = async () => {
      await main.getByRole("button", { name: "更多工具", exact: true }).click();
      await main.getByTestId("open-desktop-task-widget").click();
    };
    const mainInput = main.locator("[data-task-quick-add]").getByRole("textbox");
    const firstTitle = "Main task fixture";
    await submitTask(mainInput, firstTitle);
    await expect(main.getByText(firstTitle, { exact: true })).toBeVisible();

    await openWidget();
    const widget = await findWindow(app, widgetQuery);
    const widgetRoot = widget.getByTestId("desktop-task-widget");
    const widgetTask = (title: string) => widgetRoot.getByRole("checkbox", { name: title, exact: true });
    const nativeWidget = () => app!.evaluate(({ BrowserWindow }, query) => BrowserWindow.getAllWindows()
      .filter(window => window.webContents.getURL().includes(query))
      .map(window => ({ id: window.id, pinned: window.isAlwaysOnTop(), visible: window.isVisible() })), widgetQuery);
    const readRows = () => app!.evaluate(() => (globalThis as unknown as FixtureGlobals).readWidgetTestRows());
    await expect(widgetRoot.getByRole("heading", { name: "桌面待办", exact: true })).toBeVisible();
    await expect(widgetTask(firstTitle)).toBeVisible();
    await expect.poll(nativeWidget).toEqual([{ id: expect.any(Number), pinned: true, visible: true }]);
    const [initial] = await nativeWidget();
    await openWidget();
    await expect.poll(nativeWidget).toEqual([initial]);

    await widgetTask(firstTitle).click();
    await expect(widgetTask(firstTitle)).toHaveCount(0);
    await expect(main.getByTitle(firstTitle, { exact: true })).toHaveClass(/line-through/);
    await expect.poll(readRows).toContainEqual({ title: firstTitle, isCompleted: 1, workspaceId: null });

    const widgetInput = widgetRoot.getByRole("textbox", { name: "新建待办", exact: true });
    const secondTitle = "Widget task fixture";
    await app.evaluate(() => { (globalThis as unknown as FixtureGlobals).rejectWidgetTestCreate = true; });
    await submitTask(widgetInput, secondTitle);
    await expect(widgetRoot.getByRole("alert")).toBeVisible();
    await expect(widgetInput).toHaveValue(secondTitle);
    expect(await readRows()).not.toContainEqual(expect.objectContaining({ title: secondTitle }));
    await app.evaluate(() => { (globalThis as unknown as FixtureGlobals).rejectWidgetTestCreate = false; });
    await widgetInput.press("Enter");
    await expect(widgetTask(secondTitle)).toBeVisible();
    await expect(main.getByText(secondTitle, { exact: true })).toBeVisible();
    await expect.poll(readRows).toContainEqual({ title: secondTitle, isCompleted: 0, workspaceId: null });

    const thirdTitle = "Main task while widget is open";
    await submitTask(mainInput, `${thirdTitle} 今天`);
    await expect(widgetTask(thirdTitle)).toBeVisible();
    if (process.env.NOWEN_TASK_WIDGET_CAPTURE === "1") {
      const html = widget.locator("html");
      await expect(html).toHaveClass(/\blight\b/);
      await widget.screenshot({ path: test.info().outputPath("desktop-task-widget-light.png"), animations: "disabled" });
      await main.evaluate(() => localStorage.setItem("nowen-note-theme", "dark"));
      await expect(html).toHaveClass(/\bdark\b/);
      await widget.screenshot({ path: test.info().outputPath("desktop-task-widget-dark.png"), animations: "disabled" });
    }
    await widgetRoot.getByRole("button", { name: "今天", exact: true }).click();
    await expect(widgetTask(thirdTitle)).toBeVisible();
    await expect(widgetTask(secondTitle)).toHaveCount(0);
    await widgetRoot.getByRole("button", { name: "待完成", exact: true }).click();
    await expect(widgetTask(secondTitle)).toBeVisible();

    const team = "Desktop widget team";
    await main.getByRole("button", { name: /我的笔记/ }).click();
    await main.getByRole("button", { name: "创建团队空间", exact: true }).click();
    await main.getByPlaceholder("例如：研发团队").fill(team);
    await main.getByRole("button", { name: "创建", exact: true }).click();
    await expect(main.getByRole("button", { name: new RegExp(team) })).toBeVisible();
    await expect(widgetTask(secondTitle)).toHaveCount(0);
    const teamTitle = "Widget team task fixture";
    await submitTask(widgetInput, teamTitle);
    await expect(widgetTask(teamTitle)).toBeVisible();
    await expect.poll(readRows).toContainEqual({ title: teamTitle, isCompleted: 0, workspaceId: expect.any(String) });
    await main.getByRole("button", { name: new RegExp(team) }).click();
    await main.getByText("我的笔记", { exact: true }).click();
    await expect(widgetTask(secondTitle)).toBeVisible();
    await expect(widgetTask(teamTitle)).toHaveCount(0);

    const mainWindow = await app.browserWindow(main);
    await mainWindow.evaluate(window => window.minimize());
    await expect.poll(() => mainWindow.evaluate(window => window.isMinimized())).toBe(true);
    await expect.poll(nativeWidget).toEqual([initial]);
    const pin = widgetRoot.getByTestId("desktop-task-widget-pin");
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "false");
    await expect.poll(nativeWidget).toEqual([{ ...initial, pinned: false }]);
    await widgetRoot.getByRole("button", { name: "关闭", exact: true }).click();
    await expect.poll(nativeWidget).toEqual([]);

    await mainWindow.evaluate(window => window.restore());
    await main.getByRole("button", { name: "待办事项", exact: true }).click();
    await openWidget();
    await expect.poll(nativeWidget).toEqual([{ id: expect.any(Number), pinned: false, visible: true }]);
    const reopened = await findWindow(app, widgetQuery);
    await expect(reopened.getByRole("checkbox", { name: thirdTitle })).toBeVisible();
    await expect(reopened.getByRole("checkbox", { name: firstTitle })).toHaveCount(0);
  } catch (error) {
    await test.info().attach("electron.log", { body: logs, contentType: "text/plain" });
    throw error;
  } finally {
    try { await app?.close(); }
    finally { await fs.rm(profile, { recursive: true, force: true }); }
  }
});
