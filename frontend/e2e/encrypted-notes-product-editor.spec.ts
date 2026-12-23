import { expect, test, encryptedFixtureUrl } from "./encrypted-notes-test";
const password = "test-only-m3-password";
const plaintext = "PRIVATE_ENCRYPTED_M3_SENTINEL actual editor";
for (const format of ["Markdown", "富文本"]) {
  for (const width of [1440, 390]) {
    test(`actual ${format} keeps encrypted insertion in the existing toolbar at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(encryptedFixtureUrl("encrypted-notes-product-editor.html"));
      await page.getByRole("button", { name: format === "Markdown" ? "打开实际 Markdown 编辑器" : "打开实际富文本编辑器", exact: true }).click();
      const main = page.locator(format === "Markdown" ? ".cm-content" : ".tiptap").first();
      await expect(main).toBeVisible();
      await main.click();
      const toolbar = page.locator(format === "Markdown" ? '[data-markdown-mobile-toolbar="expanded"]' : '[data-mobile-editor-toolbar="expanded"]');
      const insert = page.getByRole("button", { name: "插入加密内容（局部加密）", exact: true });
      if (width < 768) {
        await expect(insert).not.toBeVisible();
        await page.getByRole("button", { name: "更多", exact: true }).click();
      }
      await expect(toolbar.getByRole("button", { name: "插入加密内容（局部加密）", exact: true })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`encrypted-toolbar-${width}.png`) });
      await insert.click();
      const dialog = page.getByRole("dialog", { name: "局部加密区域", exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel("区域临时正文", { exact: true })).toHaveValue("");
      await dialog.getByRole("button", { name: "关闭", exact: true }).click();
      expect(await page.evaluate(() => window.productEditorDocument())).not.toContain("nowen-encrypted-v1");
    });
  }
}
for (const format of ["Markdown", "富文本", "Markdown 协作"]) {
  test(`actual ${format} encrypts an existing selection and restores it after confirmed removal and reload`, async ({ page }) => {
    // This text intentionally existed before encryption; old history/backups remain outside this feature's protection.
    const selected = "existing selected text"; const before = "Public before "; const after = " Public after";
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(encryptedFixtureUrl("encrypted-notes-product-editor.html"));
    await page.getByRole("button", { name: format === "富文本" ? "打开实际富文本编辑器" : format === "Markdown 协作" ? "打开实际 Markdown 协作编辑器" : "打开实际 Markdown 编辑器", exact: true }).click();
    const main = page.locator(format === "富文本" ? ".tiptap" : ".cm-content").first();
    await main.click(); await page.keyboard.insertText(`${before}${selected}${after}`);
    await expect.poll(() => page.evaluate(() => window.productEditorDocument())).toContain(selected);
    if (format !== "Markdown 协作") {
      await page.getByRole("button", { name: "手动保存编辑器", exact: true }).click();
      await expect(page.getByRole("status")).toHaveText("实际编辑器保存已确认");
    }
    // 富文本编辑器获得焦点后会用一个 20ms 的定时器把自己记录的选区写回页面，合成按键比它快就会被改掉几格；
    // 不带点击的聚焦还会在光标到达开头时恢复旧选区。所以先点进去，等那个定时器跑完再用键盘选择。
    await main.click(); await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await main.press("ControlOrMeta+a"); await main.press("ArrowLeft");
    for (let i = 0; i < before.length; i++) await main.press("ArrowRight");
    for (let i = 0; i < selected.length; i++) await main.press("Shift+ArrowRight");
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(selected);
    if (format === "Markdown") await page.getByRole("button", { name: "插入加密内容（局部加密）", exact: true }).click();
    else await page.locator('[title="加密选中文字"]').click();
    const dialog = page.getByRole("dialog", { name: "局部加密区域", exact: true });
    await expect(dialog).toContainText("历史记录和旧备份中可能仍存在旧内容");
    await expect(dialog.getByLabel("区域临时正文", { exact: true })).toHaveCount(0);
    await dialog.getByLabel("密码", { exact: true }).fill(password);
    await dialog.getByLabel("确认密码", { exact: true }).fill(password);
    await dialog.getByRole("button", { name: "加密", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.productEditorDocument())).toContain("nowen-encrypted-v1");
    expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(selected);
    await main.focus(); await main.press("ControlOrMeta+z");
    expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(selected);
    await page.getByRole("button", { name: "手动保存编辑器", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际编辑器保存已确认");
    const id = await page.evaluate(() => window.productEditorNoteId());
    await expect.poll(async () => (await (await page.request.get(`http://127.0.0.1:5177/api/notes/${id}`)).json()).content).toContain("nowen-encrypted-v1");
    const saved = await (await page.request.get(`http://127.0.0.1:5177/api/notes/${id}`)).json();
    expect(saved.content).not.toContain(selected); expect(saved.contentText).not.toContain(selected);
    expect(saved.content).toContain(before.trim()); expect(saved.content).toContain(after.trim());
    await page.getByRole("button", { name: "重新载入实际笔记", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际笔记已重载");
    if (format.startsWith("Markdown")) await page.getByRole("button", { name: "预览", exact: true }).filter({ visible: true }).first().click();
    await page.getByRole("button", { name: "解锁加密内容", exact: true }).first().click();
    await dialog.getByLabel("密码", { exact: true }).fill(password);
    await dialog.getByLabel("密码", { exact: true }).press("Enter");
    if (format.startsWith("Markdown")) await expect(dialog.getByLabel("区域临时正文", { exact: true })).toHaveValue(selected);
    else await expect(dialog.getByLabel("加密富文本正文", { exact: true })).toHaveText(selected);
    const remove = dialog.getByRole("button", { name: "解除加密", exact: true });
    if (format === "Markdown 协作") {
      await page.setViewportSize({ width: 390, height: 740 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.evaluate(() => document.documentElement.classList.add("dark"));
    }
    await expect(remove).toBeInViewport();
    await dialog.screenshot({ path: test.info().outputPath("remove-encryption.png") });
    await remove.click();
    await expect(dialog.getByRole("alert")).toContainText("明文");
    await expect(dialog.getByRole("button", { name: "确认解除加密", exact: true })).toBeInViewport();
    await dialog.screenshot({ path: test.info().outputPath("confirm-removal.png") });
    if (format === "富文本") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: "取消", exact: true }).click();
    expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(selected);
    await remove.click();
    await dialog.getByRole("button", { name: "确认解除加密", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.productEditorDocument())).toContain(selected);
    await page.getByRole("button", { name: "手动保存编辑器", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际编辑器保存已确认");
    await page.getByRole("button", { name: "重新载入实际笔记", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际笔记已重载");
    await expect.poll(() => page.evaluate(() => window.productEditorDocument())).toContain(selected);
    const restored = await page.evaluate(() => window.productEditorDocument());
    expect(restored).toContain(before.trim()); expect(restored).toContain(after.trim());
    expect(restored).not.toContain("nowen-encrypted-v1");
    expect(restored).not.toContain(password);
    expect(errors).toEqual([]);
  });
}
for (const format of ["Markdown", "富文本"]) {
  test(`actual ${format} editor saves, converts and unlocks an opaque region`, async ({ page }) => {
    const errors: string[] = []; const writes: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => { if (/5177\/api\/notes/.test(request.url()) && ["POST", "PUT"].includes(request.method())) writes.push(request.postData() || ""); });
    await page.goto(encryptedFixtureUrl("encrypted-notes-product-editor.html"));
    await page.getByRole("button", { name: `打开实际${format === "Markdown" ? " Markdown " : "富文本"}编辑器`, exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("编辑器就绪");
    const main = page.locator(format === "Markdown" ? ".cm-content" : ".tiptap").first();
    await expect(main).toBeVisible(); await main.focus();
    await page.getByRole("button", { name: "插入加密内容（局部加密）", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "局部加密区域", exact: true })).toBeVisible();
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByLabel("确认密码", { exact: true }).fill(password);
    await page.getByLabel("区域临时正文", { exact: true }).fill(plaintext);
    expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(plaintext);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.productEditorDocument())).toContain("nowen-encrypted-v1");
    await page.getByRole("button", { name: "手动保存编辑器", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际编辑器保存已确认");
    if (format === "Markdown") {
      // Edit from preview without switching to source or locating a ciphertext fence.
      await page.getByRole("button", { name: "预览", exact: true }).filter({ visible: true }).first().click();
      await expect(main).not.toBeVisible();
      await page.getByLabel("已锁定加密区域", { exact: true }).getByRole("button", { name: "解锁加密内容", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "局部加密区域", exact: true });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel("密码", { exact: true }).fill(password);
      await dialog.getByLabel("密码", { exact: true }).press("Enter");
      await expect(dialog.getByLabel("区域临时正文", { exact: true })).toHaveValue(plaintext);
      await expect(dialog.getByLabel("密码", { exact: true })).toHaveCount(0);
      await dialog.getByLabel("区域临时正文", { exact: true }).fill(`${plaintext} preview edit`);
      expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(plaintext);
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: "手动保存编辑器", exact: true }).click();
      await expect(page.getByRole("status")).toHaveText("实际编辑器保存已确认");
      // Restore the same text so the following format-conversion checks cover this saved envelope.
      await page.getByLabel("已锁定加密区域", { exact: true }).getByRole("button", { name: "解锁加密内容", exact: true }).click();
      await dialog.getByLabel("密码", { exact: true }).fill(password);
      await dialog.getByLabel("密码", { exact: true }).press("Enter");
      await expect(dialog.getByLabel("区域临时正文", { exact: true })).toHaveValue(`${plaintext} preview edit`);
      await dialog.getByLabel("区域临时正文", { exact: true }).fill(plaintext);
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: "手动保存编辑器", exact: true }).click();
      await expect(page.getByRole("status")).toHaveText("实际编辑器保存已确认");
    }
    await page.getByRole("button", { name: "切换实际编辑器格式", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际编辑器转换已确认");
    expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(plaintext);
    // Return to the actual rich-text editor for the protected NodeView, in both directions.
    if (format === "富文本") {
      await page.getByRole("button", { name: "切换实际编辑器格式", exact: true }).click();
      await expect(page.locator(".tiptap")).toBeVisible();
    }
    await page.getByRole("button", { name: "解锁加密内容", exact: true }).first().click();
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("dialog", { name: "局部加密区域", exact: true }).getByRole("button", { name: "解锁", exact: true }).click();
    await expect(page.getByLabel("区域临时正文", { exact: true })).toHaveValue(plaintext);
    expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(plaintext);
    let edited = `${plaintext} edited`;
    let releaseSave: (() => void) | undefined;
    let delayedVersion: Promise<number> | undefined;
    if (format === "富文本") {
      // Hold an older successful ACK while another encrypted edit is made locally.
      // The fixture must honor the same save-generation contract as EditorPane.
      const held = new Promise<void>(resolve => { releaseSave = resolve; });
      let resolveVersion!: (version: number) => void;
      delayedVersion = new Promise<number>(resolve => { resolveVersion = resolve; });
      await page.route("**/api/notes/*", async route => {
        if (route.request().method() !== "PUT") return route.continue();
        const response = await route.fetch();
        resolveVersion((await response.json()).version);
        await held;
        await route.fulfill({response});
      }, {times:1});
    }
    await page.getByLabel("区域临时正文", { exact: true }).fill(edited);
    expect(await page.evaluate(() => window.productEditorDocument())).not.toContain(plaintext);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (delayedVersion) {
      const version = await delayedVersion;
      await page.getByRole("button", { name: "解锁加密内容", exact: true }).first().click();
      await page.getByLabel("密码", { exact: true }).fill(password);
      await page.getByRole("dialog", { name: "局部加密区域", exact: true }).getByRole("button", { name: "解锁", exact: true }).click();
      await expect(page.getByLabel("区域临时正文", { exact: true })).toHaveValue(edited);
      edited += " while ACK pending";
      await page.getByLabel("区域临时正文", { exact: true }).fill(edited);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      releaseSave!();
      await expect.poll(() => page.evaluate(() => window.productEditorNoteVersion())).toBeGreaterThanOrEqual(version);
    }
    const expectedContent = await page.evaluate(() => window.productEditorDocument());
    await page.getByRole("button", { name: "手动保存编辑器", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际编辑器保存已确认");
    const id = await page.evaluate(() => window.productEditorNoteId());
    await expect.poll(async () => (await (await page.request.get(`http://127.0.0.1:5177/api/notes/${id}`)).json()).content).toBe(expectedContent);
    await page.getByRole("button", { name: "重新载入实际笔记", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("实际笔记已重载");
    await page.getByRole("button", { name: "解锁加密内容", exact: true }).first().click();
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("dialog", { name: "局部加密区域", exact: true }).getByRole("button", { name: "解锁", exact: true }).click();
    await expect(page.getByLabel("区域临时正文", { exact: true })).toHaveValue(edited);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    for (const body of writes) { expect(body).not.toContain(plaintext); expect(body).not.toContain(password); if (body.includes("nowen-encrypted")) expect(JSON.parse(body).encryptedBlocksVersion).toBe(1); }
    const scan = await page.request.get("http://127.0.0.1:5177/api/fixture/scan"); expect(await scan.json()).toEqual({ leaks: [] });
    expect(errors).toEqual([]);
  });
}
