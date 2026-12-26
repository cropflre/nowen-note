// Small-screen regression for the task calendar view: the month comes first, quick add
// opens on demand, and every week of a six-week month stays reachable.
// Runs against the built app (frontend/dist) and a disposable backend profile with fake tasks.
import { test as base, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createRequire } from "node:module";
import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = path.resolve("..");
const electron = createRequire(import.meta.url)("electron") as string;
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const password = "task-calendar-test-password";

type Account = { server: string; username: string; headers: Record<string, string> };

const test = base.extend<{ server: string }>({
  server: async ({ browserName }, provide) => {
    void browserName;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-task-composer-browser-calendar-compact-"));
    let backend: ChildProcess | undefined, logs = "";
    try {
      const port = await new Promise<number>(resolve => {
        const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => {
          const port = (socket.address() as net.AddressInfo).port;
          socket.close(() => resolve(port));
        });
      });
      const server = `http://127.0.0.1:${port}`;
      backend = spawn(electron, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/task-composer-browser-server.ts")], {
        cwd: root,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TASK_COMPOSER_PROFILE: directory, FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port), TZ: "Asia/Shanghai" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      backend.stdout?.on("data", chunk => { logs += chunk; });
      backend.stderr?.on("data", chunk => { logs += chunk; });
      await expect.poll(() => fetch(`${server}/api/health`).then(r => r.ok).catch(() => false), { timeout: 20000 }).toBe(true);
      await provide(server);
    } finally {
      if (backend && backend.exitCode === null) {
        const exited = new Promise<void>(resolve => backend!.once("exit", () => resolve()));
        backend.kill(); await exited;
      }
      fs.rmSync(directory, { recursive: true, force: true });
      if (backend?.exitCode && backend.exitCode !== 0) console.error(logs.slice(-1000));
    }
  },
});

/** Registers a fake account with a busy day and tasks in the last week of November 2026. */
async function seedAccount(page: Page, server: string, username: string): Promise<Account> {
  const registration = await page.request.post(`${server}/api/auth/register`, { data: { username, password } });
  expect(registration.ok()).toBe(true);
  const headers = { Authorization: `Bearer ${(await registration.json()).token}` };
  const tasks = [
    ...Array.from({ length: 5 }, (_, index) => ({ title: `十一月密集 ${index + 1}`, dueDate: "2026-11-18" })),
    { title: "十一月最后一周", dueDate: "2026-11-30" },
    { title: "最后一行的十二月任务", dueDate: "2026-12-05" },
  ];
  for (const data of tasks) expect((await page.request.post(`${server}/api/tasks`, { headers, data })).ok()).toBe(true);
  return { server, username, headers };
}

/** Logs in through the real form on 10 Nov 2026 (a six-week month) and opens the tasks. */
async function openCalendar(page: Page, account: Account) {
  await page.addInitScript(version => {
    localStorage.setItem("i18nextLng", "zh-CN");
    localStorage.setItem("nowen-seen-version", version);
    localStorage.setItem("nowen.taskCenter.viewMode.v1", "calendar");
  }, version);
  await page.clock.setFixedTime(new Date("2026-11-10T04:00:00Z"));
  await page.goto(`${account.server}/login`);
  await page.getByPlaceholder("admin", { exact: true }).fill(account.username);
  await page.locator("input[type=password]").fill(password);
  await page.locator("button[type=submit]").click();
  await expect(page.getByText("欢迎使用 Nowen Note").first()).toBeVisible({ timeout: 30000 });
  const tasksEntry = page.getByRole("button", { name: "待办事项", exact: true }).first();
  // Phones open the welcome note first: go back to the list, then open the drawer.
  await expect(async () => {
    if (await tasksEntry.isVisible()) return;
    const back = page.getByRole("button", { name: "返回", exact: true });
    if (await back.isVisible()) await back.click();
    else await page.getByRole("banner").getByRole("button").first().click();
    await expect(tasksEntry).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20000 });
  await tasksEntry.click();
  await expect(page.locator("[data-calendar-date='2026-11-18']")).toBeAttached();
  await expect(page.getByRole("heading", { name: "2026年11月", exact: true })).toBeVisible();
}

async function tasksTitled(page: Page, account: Account, title: string) {
  const response = await page.request.get(`${account.server}/api/tasks?timezone=Asia%2FShanghai`, { headers: account.headers });
  return ((await response.json()) as Array<{ title: string; dueDate: string | null; dueAt: string | null }>).filter(task => task.title === title);
}

/** Scrolls the calendar with the mouse wheel and checks the six-week month's last week fits. */
async function expectLastWeekReachable(page: Page) {
  const scroller = page.locator("[data-task-calendar-scroll]");
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let step = 0; step < 8; step++) await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => {
    const view = document.querySelector("[data-task-calendar-scroll]")!.getBoundingClientRect();
    const last = document.querySelector("[data-calendar-date='2026-12-06']")!.getBoundingClientRect();
    return last.top >= view.top - 1 && last.bottom <= view.bottom + 1;
  })).toBe(true);
}

const noHorizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const viewport of [{ width: 1366, height: 768 }, { width: 1280, height: 720 }, { width: 1280, height: 600 }]) {
  test(`calendar comes first at ${viewport.width}x${viewport.height}`, async ({ page, server }) => {
    await page.setViewportSize(viewport);
    const account = await seedAccount(page, server, `calendar_${viewport.width}_${viewport.height}`);
    await openCalendar(page, account);

    // The month comes first: no expanded create card, weeks start in the upper third and
    // several whole weeks show without scrolling. (Written against markup that older
    // builds share, so they fail here on the symptom itself.)
    await expect(page.locator("[data-task-quick-add]")).toBeHidden();
    const firstWeekTop = (await page.locator("[data-calendar-date]").first().boundingBox())!.y;
    expect(firstWeekTop).toBeLessThan(viewport.height / 3);
    const fullyVisibleWeeks = await page.evaluate(() => {
      const cells = [...document.querySelectorAll<HTMLElement>("[data-calendar-date]")];
      const view = cells[0].closest("[data-task-calendar-scroll], .overflow-y-auto")!.getBoundingClientRect();
      const weekBottoms = new Set(cells.filter((_, index) => index % 7 === 0).map(cell => cell.getBoundingClientRect().bottom));
      return [...weekBottoms].filter(bottom => bottom <= view.bottom + 1).length;
    });
    expect(fullyVisibleWeeks).toBeGreaterThanOrEqual(3);

    // One compact toolbar holds search and tools; no separate 「更多工具」 row.
    const toolbar = page.locator("[data-task-calendar-toolbar]");
    const toolbarBox = (await toolbar.boundingBox())!;
    expect(toolbarBox.height).toBeLessThanOrEqual(56);
    // A toolbar without room for the box shows a search button that opens it, and Escape folds it back.
    const search = toolbar.getByRole("textbox", { name: "搜索任务" });
    const searchButton = toolbar.getByRole("button", { name: "搜索任务" });
    if (await searchButton.isVisible()) {
      await searchButton.click();
      await expect(search).toBeFocused();
      expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(56);
      await page.keyboard.press("Escape");
      await expect(searchButton).toBeFocused();
    } else {
      await expect(search).toBeVisible();
    }
    await expect(page.locator("details > summary", { hasText: "更多工具" })).toHaveCount(0);
    // Month navigation sits right under it.
    const headerBox = (await page.locator("[data-task-calendar-header]").boundingBox())!;
    expect(headerBox.y).toBeLessThanOrEqual(toolbarBox.y + toolbarBox.height + 1);
    await page.screenshot({ path: test.info().outputPath(`calendar-${viewport.width}x${viewport.height}.png`) });

    // A busy day keeps three cards and a 「+2」 that opens the whole day.
    const busy = page.locator("[data-calendar-date='2026-11-18']");
    await expect(busy.locator("[data-task-context-id]")).toHaveCount(3);
    await busy.getByRole("button", { name: "查看这天全部 5 个任务" }).click();
    const day = page.locator("[data-task-calendar-day-panel]").filter({ visible: true });
    await expect(day.locator("[data-task-context-id]")).toHaveCount(5);
    const closeDay = day.getByRole("button", { name: "收起当天任务" });
    if (await closeDay.count()) await closeDay.click();

    await expectLastWeekReachable(page);
    await expect(page.locator("[data-task-calendar-header] h2")).toBeInViewport();
    expect(await noHorizontalOverflow(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`last-week-${viewport.width}x${viewport.height}.png`) });
  });
}

test("「＋」 creates on demand without resetting the calendar", async ({ page, server }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const account = await seedAccount(page, server, "calendar_create");
  await openCalendar(page, account);
  const createButton = page.locator("button[aria-controls='task-calendar-create-panel']");
  const panel = page.locator("#task-calendar-create-panel");
  const card = panel.locator("[data-task-quick-add]");
  const title = panel.getByRole("textbox", { name: "新建任务" });

  // Open the busy day first: the month, the chosen date and its list must survive creating.
  await page.locator("[data-calendar-date='2026-11-18']").getByRole("button", { name: "查看这天全部 5 个任务" }).click();
  await createButton.click();
  await expect(card).toBeVisible();
  expect((await card.boundingBox())!.height).toBeGreaterThan(120);
  await expect(title).toBeFocused();
  await page.keyboard.insertText("明天下午3点 回归测试任务 提前1小时");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await tasksTitled(page, account, "回归测试任务")).map(task => `${task.dueDate} ${task.dueAt}`))
    .toEqual(["2026-11-11 2026-11-11T15:00"]);
  await expect(card).toBeHidden();
  await expect(createButton).toBeFocused();
  await expect(page.locator("[data-task-calendar-header] h2")).toHaveText("2026年11月");
  await expect(page.locator("[data-calendar-date='2026-11-18'] [data-calendar-day-button]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-calendar-date='2026-11-11']").getByText("回归测试任务")).toBeVisible();

  // Escape keeps an unsent draft and the 「＋」 button says so.
  await createButton.click();
  await title.fill("还没写完的任务");
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(createButton).toBeFocused();
  await expect(createButton).toHaveAttribute("title", "有未提交的新建任务");
  await createButton.click();
  await expect(title).toHaveValue("还没写完的任务");

  // A rejected request keeps the input; retrying creates exactly one task.
  let rejected = false;
  await page.route("**/api/tasks", async route => {
    if (route.request().method() === "POST" && !rejected) {
      rejected = true;
      await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "rejected by test" }) });
      return;
    }
    await route.continue();
  });
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("alert")).toHaveText("创建任务失败，内容已保留，可直接重试。");
  await expect(title).toHaveValue("还没写完的任务");
  await page.keyboard.press("Enter");
  await expect(card).toBeHidden();
  await expect.poll(async () => (await tasksTitled(page, account, "还没写完的任务")).length).toBe(1);
  await page.unroute("**/api/tasks");

  // The list view keeps its inline quick add; the calendar hides it again.
  await page.locator("[data-task-calendar-toolbar] select").selectOption("list");
  await expect(page.locator("[data-task-quick-add]")).toBeVisible();
  await page.locator("select").first().selectOption("calendar");
  await expect(page.locator("[data-task-quick-add]")).toBeHidden();
});

test.describe("phone", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

  test("calendar comes first at 390x844", async ({ page, server }) => {
    const account = await seedAccount(page, server, "calendar_phone");
    await openCalendar(page, account);
    await expect(page.locator("[data-task-quick-add]")).toBeHidden();
    await expect(page.locator("[data-task-calendar-toolbar]")).toBeVisible();
    await page.locator("[data-calendar-date='2026-11-18']").tap();
    await expect(page.locator("[data-task-calendar-day-panel='sheet'] [data-task-context-id]")).toHaveCount(5);
    await page.getByRole("button", { name: "收起当天任务" }).tap();
    await expectLastWeekReachable(page);
    await page.locator("button[aria-controls='task-calendar-create-panel']").tap();
    const card = (await page.locator("#task-calendar-create-panel [data-task-quick-add]").boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(390);
    expect(card.height).toBeGreaterThan(120);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("phone-390x844.png") });
  });
});
