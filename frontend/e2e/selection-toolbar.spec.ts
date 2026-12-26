import { test, expect } from "@playwright/test";
import fs from "node:fs";

const version = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

for (const format of ["markdown", "tiptap-json"]) {
  test(`${format} selection toolbar docks outside the text and remembers a dragged position`, async ({ page, request }) => {
    const login = await request.post("/api/auth/login", {
      data: { username: "assets_qa", password: "assets-qa-only-password" },
    });
    expect(login.ok()).toBe(true);
    const tokens = await login.json();
    const lines = Array.from({ length: 50 }, (_, index) => `Paragraph ${index}`);
    const markdown = format === "markdown";
    const response = await request.post("/api/notes", {
      headers: { Authorization: `Bearer ${tokens.token}` },
      data: {
        notebookId: "assets-qa-notebook", title: "Selection toolbar QA", contentFormat: format,
        content: markdown ? lines.join("\n\n") : JSON.stringify({
          type: "doc", content: lines.map(text => ({ type: "paragraph", content: [{ type: "text", text }] })),
        }),
      },
    });
    expect(response.ok()).toBe(true);
    const note = await response.json();
    await page.addInitScript(({ tokens, version }) => {
      localStorage.setItem("nowen-token", tokens.token);
      localStorage.setItem("nowen-refresh-token", tokens.refreshToken);
      localStorage.setItem("i18nextLng", "zh-CN");
      localStorage.setItem("nowen-seen-version", version);
    }, { tokens, version });
    await page.goto(`/notes/${note.id}`);
    const editor = page.locator(markdown ? ".cm-content:visible" : ".tiptap:visible").first();
    const region = page.locator(markdown ? "[data-markdown-scroll-container]" : '[data-note-reading-scroll="richtext"]').first();
    const bar = page.locator("[data-selection-toolbar]");
    const select = async (index: number) => {
      await editor.getByText(lines[index], { exact: true }).click({ position: { x: 2, y: 10 } });
      // The rich text editor reads the caret shortly after a click; a key pressed before that is lost.
      if (!markdown) await expect.poll(() => editor.evaluate((element) => (
        element as unknown as { editor: { state: { selection: { $from: { parent: { textContent: string } } } } } }
      ).editor.state.selection.$from.parent.textContent)).toBe(lines[index]);
      for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Para");
      await expect(bar.locator('[data-selection-toolbar-actions="active"]')).toBeVisible();
    };

    await select(0);
    await bar.getByRole("button", { name: "固定到顶部" }).click();
    await expect(bar).toHaveAttribute("data-selection-toolbar", "top");
    const top = (await bar.boundingBox())!;
    expect(top.y + top.height).toBeLessThanOrEqual((await region.boundingBox())!.y + 1);
    await bar.locator('button[title^="加粗"]').click();
    if (markdown) await expect(editor).toContainText("**Para**graph 0");
    else await expect(editor.locator("strong")).toHaveText("Para");
    await select(6);
    expect((await bar.boundingBox())!.y).toBe(top.y);
    await expect(bar.locator("[data-inline-comment-tooltip-proxy]")).toBeVisible();
    await expect(page.locator("[data-inline-comment-tooltip-fallback]")).toHaveCount(0);
    await bar.getByRole("button", { name: "固定到底部" }).click();
    const content = (await region.boundingBox())!;
    expect((await bar.boundingBox())!.y).toBeGreaterThanOrEqual(content.y + content.height - 1);

    const grip = bar.locator("[data-selection-toolbar-grip]");
    const handle = (await grip.boundingBox())!;
    await page.mouse.move(handle.x + 6, handle.y + 8);
    await page.mouse.down();
    await page.mouse.move(handle.x + 50, handle.y - 200, { steps: 8 });
    await page.mouse.up();
    await expect(bar).toHaveAttribute("data-selection-toolbar", "custom");
    const moved = (await grip.boundingBox())!;
    expect(moved.y).toBeCloseTo(handle.y - 208, 0);
    await select(2);
    expect((await grip.boundingBox())!.y).toBeCloseTo(moved.y, 0);
    await page.reload();
    await expect(editor).toBeVisible();
    await expect(bar).toHaveAttribute("data-selection-toolbar", "custom");
    await expect.poll(async () => (await grip.boundingBox())?.y).toBeCloseTo(moved.y, 0);
    await page.setViewportSize({ width: 1150, height: 600 });
    await expect(grip).toBeInViewport();
    await page.setViewportSize({ width: 390, height: 850 });
    await expect(grip).toBeHidden();
    await page.setViewportSize({ width: 1150, height: 600 });
    await expect(grip).toBeInViewport();
    await bar.getByRole("button", { name: "跟随选区" }).click();
    await expect(bar).toBeHidden();
    await select(1);
    await expect(bar).toHaveAttribute("data-selection-toolbar", "follow");
  });
}
