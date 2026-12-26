import { test, expect } from "@playwright/test";
import fs from "node:fs";

const version = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

test("精简模式在当前工作区浏览、收藏、搜索与新建，重开后保留选择", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", {
    data: { username: "assets_qa", password: "assets-qa-only-password" },
  });
  expect(login.ok()).toBe(true);
  const { token, refreshToken } = await login.json();
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: object) => {
    const result = await request.post(`/api/${path}`, { headers, data });
    expect(result.ok(), path).toBe(true);
    return result.json();
  };
  await post("onboarding/welcome", {});
  const team = await post("workspaces", { name: "研发团队" });
  const folder = await post("notebooks", { name: "研发文档", workspaceId: team.id });
  const star = await post("notes", { notebookId: folder.id, title: "团队收藏", contentFormat: "markdown", content: "alphaword" });
  await post("notes", { notebookId: folder.id, title: "团队普通笔记", contentFormat: "markdown", content: "betaword" });
  const personal = await post("notes", { notebookId: "assets-qa-notebook", title: "个人收藏", contentFormat: "markdown", content: "alphaword" });
  for (const note of [star, personal]) {
    expect((await request.put(`/api/notes/${note.id}`, { headers, data: { isFavorite: 1 } })).ok()).toBe(true);
  }

  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(({ token, refreshToken, version }) => {
    localStorage.setItem("nowen-token", token);
    localStorage.setItem("nowen-refresh-token", refreshToken);
    localStorage.setItem("nowen-seen-version", version);
    localStorage.setItem("i18nextLng", "zh-CN");
    localStorage.setItem("nowen.mobileLiteMode.enabled.v1", "true");
  }, { token, refreshToken, version });
  await page.goto("/");
  const trigger = page.locator("[data-mobile-lite-workspace-trigger]");
  const list = page.getByTestId("note-workspace-list-pane");
  const sheet = page.getByRole("dialog", { name: "切换工作区" });
  const tab = (name: string) => page.locator(`[data-mobile-lite-tab="${name}"]`);
  await expect(trigger).toContainText("个人空间");
  await expect(list).toContainText("个人收藏");
  await trigger.click();
  await page.screenshot({ path: test.info().outputPath("workspace-sheet.png") });
  await expect(sheet.getByRole("button", { name: "个人空间" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await trigger.click();
  await sheet.getByRole("button", { name: team.name, exact: true }).click();
  await expect(trigger).toContainText(team.name);
  await expect(list).toContainText("团队普通笔记");
  await expect(list).not.toContainText("个人收藏");
  await page.screenshot({ path: test.info().outputPath("workspace-list.png") });
  await page.locator("[data-mobile-lite-favorites-toggle]").click();
  const favorites = page.getByRole("main", { name: "收藏", exact: true });
  await expect(favorites).toContainText("团队收藏");
  await expect(favorites).not.toContainText("团队普通笔记");
  await expect(favorites).not.toContainText("个人收藏");
  await page.getByRole("button", { name: "返回笔记", exact: true }).click();
  await expect(list).toContainText("团队普通笔记");

  await tab("more").click();
  await page.locator("[data-mobile-lite-switch-full]").click();
  await list.locator("header button").filter({ has: page.locator("svg.lucide-menu") }).click();
  const sidebar = page.locator('[data-sidebar-variant="mobile"]:visible');
  await sidebar.getByRole("button", { name: "展开目录工具区" }).click();
  await expect(sidebar).toContainText(team.name);
  await sidebar.locator("[data-mobile-enter-lite-mode]").click();
  await expect(trigger).toContainText(team.name);

  await page.evaluate(() => localStorage.setItem("nowen-note-theme", "dark"));
  await page.reload();
  await expect(trigger).toContainText(team.name);
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await trigger.click();
  await expect(sheet.getByRole("button", { name: team.name })).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => document.documentElement.style.setProperty("--safe-area-bottom", "24px", "important"));
  await expect(sheet.getByRole("button", { name: team.name })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("workspace-dark.png") });
  await sheet.getByRole("button", { name: "关闭" }).click();
  await tab("search").click();
  const input = page.locator("[data-mobile-lite-search-input]");
  const searched = page.waitForResponse(r => r.url().includes("/api/search?") && r.url().includes("alphaword"));
  await input.fill("alphaword");
  expect(new URL((await searched).url()).searchParams.get("workspaceId")).toBe(team.id);
  await expect(list).toContainText("团队收藏");
  await expect(list).not.toContainText("团队普通笔记");
  await expect(list).not.toContainText("个人收藏");
  await input.press("Escape");
  await tab("directory").click();
  const directory = page.locator("[data-mobile-lite-directory-sheet]");
  await expect(directory).toContainText("研发文档");
  await expect(directory).not.toContainText("QA notes");
  await page.keyboard.press("Escape");
  await expect(directory).toBeHidden();
  const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/notes" && r.request().method() === "POST");
  await tab("create").click({ delay: 620 });
  const note = await (await created).json();
  expect(note).toMatchObject({ workspaceId: team.id, notebookId: folder.id });
  expect(JSON.parse(note.content)).toMatchObject({ type: "doc" });
});
