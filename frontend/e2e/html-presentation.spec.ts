import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";

const version = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const source = `<!doctype html><html lang="zh"><head><title>几何实验</title></head>
<body><button onclick="this.textContent='答对了'">17.5 cm²</button><output>未运行</output>
<svg width="80" height="80"><path d="M0 0 L0 60 L60 0 Z"/></svg>
<script>
const output = document.querySelector('output');
requestAnimationFrame(() => {
  document.querySelector('path').setAttribute('transform', 'translate(5 5)');
  output.textContent = '动画完成';
});
fetch('/html-test-denied').catch(() => document.body.dataset.blocked = 'yes');
</script></body></html>`;

test("HTML import stays static until clicked, then runs on a second device without app access", async ({ page, browser, request, baseURL }) => {
  async function signIn(target: Page) {
    const response = await request.post("/api/auth/login", { data: { username: "assets_qa", password: "assets-qa-only-password" } });
    expect(response.ok()).toBe(true);
    const { token, refreshToken } = await response.json();
    await target.addInitScript(({ token, refreshToken, version }) => {
      if (window !== top) return;
      localStorage.setItem("nowen-token", token);
      localStorage.setItem("nowen-refresh-token", refreshToken);
      localStorage.setItem("i18nextLng", "zh-CN");
      localStorage.setItem("nowen-seen-version", version);
    }, { token, refreshToken, version });
    return { Authorization: `Bearer ${token}` };
  }
  const headers = await signIn(page);
  await page.goto("/");
  await page.locator('[data-nowen-create-scope="root"]:visible').first().click();
  await page.getByRole("menu").getByRole("button", { name: "导入内容" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "导入 HTML 文件" }).click();
  await (await chooser).setFiles({ name: "lesson.html", mimeType: "text/html", buffer: Buffer.from(source) });
  await expect(page.getByRole("button", { name: "运行交互" })).toBeVisible();
  const view = page.locator('iframe[data-inline-comment-iframe="html"]');
  await expect(view.contentFrame().locator("output")).toHaveText("未运行");
  const id = await view.getAttribute("data-inline-comment-note-id");
  const note = await (await request.get(`/api/notes/${id}`, { headers })).json();
  expect(note.content).toContain("<!--nowen-interactive-v1:");
  expect(note.contentText).not.toContain("nowen-interactive");
  expect(note.content).not.toContain("onclick");

  const tablet = await browser.newPage({ baseURL, viewport: { width: 820, height: 1024 }, hasTouch: true });
  try {
    await signIn(tablet);
    const denied: string[] = [];
    tablet.on("request", req => { if (req.url().includes("html-test-denied")) denied.push(req.url()); });
    await tablet.goto(`/notes/${id}`);
    await tablet.getByRole("button", { name: "运行交互" }).tap();
    const dialog = tablet.locator("dialog[open]");
    const lesson = dialog.frameLocator("iframe").frameLocator("iframe");
    await expect(lesson.locator("output")).toHaveText("动画完成");
    await expect(lesson.locator("path")).toHaveAttribute("transform", "translate(5 5)");
    await expect(lesson.locator("body")).toHaveAttribute("data-blocked", "yes");
    expect(denied).toEqual([]);
    expect(await lesson.locator("body").evaluate(() => {
      try { void window.top!.document; return false; } catch { /* opaque origin */ }
      try { void localStorage.length; return false; } catch { return window.origin === "null"; }
    })).toBe(true);
    await lesson.locator("button").tap();
    await dialog.getByRole("button", { name: "全屏演示" }).tap();
    await expect(dialog.getByRole("button", { name: "退出全屏" })).toBeVisible();
    await expect.poll(() => tablet.evaluate(() =>
      document.fullscreenEnabled ? !!document.fullscreenElement : document.querySelector("dialog")?.clientWidth === innerWidth
    )).toBe(true);
    await expect(lesson.locator("button")).toHaveText("答对了");
    await dialog.getByRole("button", { name: "退出全屏" }).tap();
    await expect(lesson.locator("button")).toHaveText("答对了");
    await tablet.setViewportSize({ width: 390, height: 844 });
    await tablet.evaluate(() => Object.defineProperty(document, "fullscreenEnabled", { value: false }));
    await dialog.getByRole("button", { name: "全屏演示" }).tap();
    await expect.poll(() => dialog.evaluate(el => el.clientWidth)).toBe(390);
    await expect(lesson.locator("button")).toHaveText("答对了");
    await dialog.getByRole("button", { name: "重新运行" }).tap();
    await expect(lesson.locator("button")).toHaveText("17.5 cm²");
    await dialog.getByRole("button", { name: "关闭预览" }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(tablet.frameLocator('iframe[data-inline-comment-iframe="html"]').locator("output")).toHaveText("未运行");

    // Older native shells can inject their bridge into subframes. Never deliver
    // the source to such a frame, even when the parent explicitly starts it.
    await tablet.addInitScript(() => {
      if (location.pathname.endsWith("/html-preview-v1.html")) {
        Object.defineProperty(window, "androidBridge", { value: {} });
      }
    });
    await tablet.getByRole("button", { name: "运行交互" }).tap();
    await expect(dialog.getByRole("alert")).toContainText("无法启动隔离预览");
    await expect(dialog.locator("iframe")).toHaveCount(0);
  } finally {
    await tablet.close();
  }
});
