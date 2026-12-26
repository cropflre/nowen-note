import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";

const version = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

async function openSidebar(page: Page, mobile: boolean) {
  if (mobile) await page.locator("button:visible").filter({ has: page.locator("svg.lucide-menu") }).first().click();
}

test("登录前自动识别语言，手动选择刷新后保留，断网时仍可切换", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, locale: "zh-HK", viewport: { width: 360, height: 800 } });
  try {
    // Other languages are downloaded one by one, well after startup, so they also work offline.
    const packs = new Set<string>();
    page.on("requestfinished", (request) => { const pack = /\/pack-[^/]+\.js$/.exec(request.url()); if (pack) packs.add(pack[0]); });
    await page.goto("/");
    const picker = page.getByRole("combobox", { name: "介面語言" });
    await expect(picker).toHaveValue("zh-TW");
    expect(await page.evaluate(() => localStorage.getItem("i18nextLng"))).toBeNull();
    await picker.selectOption("ja");
    // The choice is remembered once its texts have arrived.
    await expect(page.getByRole("combobox", { name: "言語" })).toHaveValue("ja");
    await page.reload();
    await expect(page.getByRole("combobox", { name: "言語" })).toHaveValue("ja");
    await expect(page.getByText("ユーザー名", { exact: true })).toBeVisible();
    await expect.poll(() => packs.size, { timeout: 40_000 }).toBe(5);
    await page.context().setOffline(true);
    await page.getByRole("combobox", { name: "言語" }).selectOption("ko");
    await expect(page.getByText("사용자 이름", { exact: true })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  } finally {
    await page.context().close();
  }
});

for (const { name, width, height, mobile } of [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
]) {
  test(`${name}: template picker follows language selection and fits the viewport`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    const login = await request.post("/api/auth/login", { data: { username: "assets_qa", password: "assets-qa-only-password" } });
    expect(login.ok()).toBe(true);
    const tokens = await login.json();
    await page.addInitScript(({ tokens, version }) => {
      localStorage.setItem("nowen-token", tokens.token);
      localStorage.setItem("nowen-refresh-token", tokens.refreshToken);
      if (!localStorage.getItem("i18nextLng")) localStorage.setItem("i18nextLng", "en");
      localStorage.setItem("nowen-seen-version", version);
    }, { tokens, version });
    // 侧栏仅在存在模板时显示入口，打开弹窗时模拟最后一份模板已被移除。
    let hasTemplate = true;
    await page.route("**/api/note-templates?*", (route) => route.fulfill({
      json: { templates: hasTemplate ? [{ id: "i18n-template", name: "Test" }] : [] },
    }));
    await page.goto("/");
    await openSidebar(page, mobile);
    await expect(page.getByRole("button", { name: "Templates", exact: true }).first()).toBeVisible();
    if (!mobile) {
      const create = page.getByRole("button", { name: "Create at root", exact: true }).first();
      await create.click();
      const menu = page.getByRole("menu", { name: "Create at root" });
      await expect(menu.getByRole("menuitem", { name: "Rich text document" })).toBeVisible();
      await menu.getByRole("button", { name: "Import content" }).click();
      await expect(menu.getByText("Import Word document", { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }
    hasTemplate = false;
    await page.getByRole("button", { name: "Templates", exact: true }).first().click();
    let dialog = page.getByRole("dialog", { name: "Manage templates" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("No templates yet")).toBeVisible();
    // The dialog slides in; measure where it comes to rest.
    await expect.poll(async () => { const at = await dialog.boundingBox(); await page.waitForTimeout(100); return at!.y - (await dialog.boundingBox())!.y; }).toBe(0);
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height + 1);
    await page.screenshot({ path: test.info().outputPath(`${name}-templates-en.png`) });
    await dialog.getByRole("button", { name: "Close template picker" }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    const picker = page.locator('[data-swipe-blocker="settings-modal"] select:has(option[value="ja"])');
    await expect(picker).toHaveValue("en");
    for (const [language, label] of [["zh-TW", "介面語言"], ["ja", "言語"], ["ko", "언어"], ["zh-CN", "语言"]]) {
      await picker.selectOption(language);
      await expect(picker).toHaveAccessibleName(label);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      expect(await page.evaluate(() => localStorage.getItem("i18nextLng"))).toBe(language);
      if (!mobile && (language === "ja" || language === "ko")) {
        const japanese = language === "ja";
        await page.getByRole("button", { name: japanese ? "このアプリについて" : "앱 정보", exact: true }).first().click();
        await expect(page.getByText(japanese ? "現在のクライアント" : "현재 클라이언트", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: japanese ? "外観" : "화면 설정", exact: true }).first().click();
      }
    }
    await expect(page.getByRole("button", { name: "外观设置", exact: true }).first()).toBeVisible();
    hasTemplate = true;
    await page.reload();
    await openSidebar(page, mobile);
    await expect(page.getByRole("button", { name: "模板管理", exact: true }).first()).toBeVisible();
    hasTemplate = false;
    await page.getByRole("button", { name: "模板管理", exact: true }).first().click();
    dialog = page.getByRole("dialog", { name: "模板管理" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("暂无模板")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`${name}-templates-zh.png`) });
  });
}
