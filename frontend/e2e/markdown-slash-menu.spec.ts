import { test as base, expect, devices } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createRequire } from "node:module";
import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createServer, type ViteDevServer } from "vite";

const root = path.resolve("..");
const runtime = process.env.NOWEN_MARKDOWN_TEST_RUNTIME === "node"
  ? process.execPath
  : createRequire(import.meta.url)("electron") as string;
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const test = base.extend<{ server: string }>({
  server: async ({ browserName }, provide) => {
    void browserName;
    // Reuse the production-app fixture; it requires this temp profile prefix.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-task-composer-browser-"));
    let backend: ChildProcess | undefined, devServer: ViteDevServer | undefined, logs = "";
    try {
      // Keep this run independent of other builds in the shared checkout.
      const frontend = path.join(directory, "frontend");
      fs.cpSync(path.join(root, "frontend/dist"), frontend, { recursive: true });
      const port = await new Promise<number>(resolve => {
        const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => {
          const port = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(port));
        });
      });
      const server = `http://127.0.0.1:${port}`;
      backend = spawn(runtime, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/task-composer-browser-server.ts")], {
        cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TASK_COMPOSER_PROFILE: directory, FRONTEND_DIST: frontend, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
      });
      backend.stdout?.on("data", chunk => { logs += chunk; }); backend.stderr?.on("data", chunk => { logs += chunk; });
      await expect.poll(() => fetch(`${server}/api/health`).then(r => r.ok).catch(() => false), { timeout: 20000 }).toBe(true);
      if (process.env.SLASH_TEST_DEV === "1") {
        devServer = await createServer({
          configFile: path.join(root, "frontend/vite.config.ts"),
          server: { host: "127.0.0.1", port: 0, proxy: {
            "/api": { target: server, changeOrigin: true },
            "/ws": { target: server.replace("http:", "ws:"), ws: true },
          } },
        });
        await devServer.listen();
        await provide(devServer.resolvedUrls!.local[0].replace(/\/$/, ""));
      } else {
        await provide(server);
      }
    } finally {
      await devServer?.close();
      if (backend && backend.exitCode === null) {
        const exited = new Promise<void>(resolve => backend!.once("exit", () => resolve())); backend.kill(); await exited;
      }
      fs.rmSync(directory, { recursive: true, force: true });
      if (backend?.exitCode && backend.exitCode !== 0) console.error(logs.slice(-1000));
    }
  },
});

test("registration displays a duplicate username error and allows correction", async ({ page, server }) => {
  const username = "registration_existing", password = "registration-test-password";
  const existing = await page.request.post(`${server}/api/auth/register`, { data: { username, password } });
  expect(existing.status()).toBe(201);
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "zh-CN"));
  await page.goto(server);
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.locator('input[autocomplete="username"]').fill(username);
  for (const input of await page.locator('input[autocomplete="new-password"]').all()) await input.fill(password);
  const rejected = page.waitForResponse(response => response.url().endsWith("/api/auth/register") && response.request().method() === "POST");
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  expect((await rejected).status()).toBe(409);
  await expect(page.getByText("该用户名已被占用", { exact: true })).toBeVisible();
  await expect.poll(() => page.getByText("该用户名已被占用", { exact: true })
    .evaluate(element => getComputedStyle(element.parentElement!).opacity)).toBe("1");
  await expect(page.getByText("登录后的本地会话处理失败，请重试或查看应用日志。", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("nowen-token"))).toBeNull();
  await expect(page.locator('input[autocomplete="username"]')).toHaveValue(username);
  await expect(page.locator('input[autocomplete="new-password"]').first()).toHaveValue(password);
  await page.screenshot({ path: test.info().outputPath("registration-duplicate-username.png"), fullPage: true, animations: "disabled" });
  await page.locator('input[autocomplete="username"]').fill("registration_corrected");
  const accepted = page.waitForResponse(response => response.url().endsWith("/api/auth/register") && response.request().method() === "POST");
  await page.getByRole("button", { name: "创建账号", exact: true }).click();
  expect((await accepted).status()).toBe(201);
  await expect(page.locator('input[autocomplete="username"]')).not.toBeVisible();
});

for (const { width, platform } of [
  { width: 1440, platform: "MacIntel" },
  { width: 1440, platform: "Linux x86_64" },
  { width: 390, platform: "Linux armv8l" },
]) {
  test.describe(`Markdown chapter folding at ${width}px (${platform})`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width < 640,
      ...(width < 640 ? { isMobile: true, userAgent: devices["Pixel 7"].userAgent } : {}),
    });

    test("gutter folds chapters without changing content and search reveals hidden matches", async ({ page, server }) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(platform => Object.defineProperty(navigator, "platform", { get: () => platform }), platform);
      const password = "folding-browser-test-password";
      const registration = await page.request.post(`${server}/api/auth/register`, { data: { username: "folding_user", password } });
      expect(registration.ok()).toBe(true);
      const account = await registration.json(), headers = { Authorization: `Bearer ${account.token}` };
      const notebooks = await (await page.request.get(`${server}/api/notebooks`, { headers })).json();
      const content = "# Guide\nintro\n\n## First\nfirst body\n\n### Nested\nhidden target\n\n## Second\nsecond body\n\n# Next\nlast body";
      const created = await page.request.post(`${server}/api/notes`, { headers, data: {
        notebookId: notebooks[0].id, title: "Chapter folding", contentFormat: "markdown", content,
      } });
      expect(created.status()).toBe(201);
      const note = await created.json();
      await page.addInitScript(version => { localStorage.setItem("i18nextLng", "zh-CN"); localStorage.setItem("nowen-seen-version", version); }, version);
      await page.goto(server);
      await page.getByPlaceholder("admin", { exact: true }).fill("folding_user");
      await page.locator("input[type=password]").fill(password);
      await page.locator("button[type=submit]").click();
      await expect(page.getByPlaceholder("admin", { exact: true })).not.toBeVisible({ timeout: 20000 });
      await page.goto(`${server}/notes/${note.id}`);
      // 协同文档同步完成后，EditorPane 会换 key（md-native-y-*）重建编辑器；等 data-collab-synced 就绪标记出现再操作，
      // 否则折叠、搜索可能落在马上被替换的旧编辑器上（CI 机器较慢时会偶发失败）。
      await expect(page.locator(`[data-note-id="${note.id}"][data-collab-synced="true"]`)).toBeAttached();
      const editor = page.locator(".cm-editor").filter({ visible: true });
      const source = editor.locator(".cm-content");
      // 移动端打开可写笔记直接进入编辑，已没有单独的阅读模式和编辑切换。
      await expect(source).toHaveAttribute("contenteditable", "true");
      await expect(source).toContainText("hidden target");
      const before = await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json();
      const gutter = editor.locator(".cm-foldGutter");
      const fold = gutter.getByText("⌄", { exact: true }).filter({ visible: true }).nth(1);
      await expect(fold).toBeVisible();
      expect((await fold.boundingBox())!.width).toBeGreaterThanOrEqual(24);
      if (width < 640) await fold.tap(); else await fold.click();
      await expect(source).not.toContainText("hidden target");
      await expect(source).toContainText("## First");
      await expect(source).toContainText("## Second");
      await expect(source).toContainText("# Next");
      const unfold = gutter.getByText("›", { exact: true }).filter({ visible: true });
      if (width < 640) await unfold.tap(); else await unfold.click();
      await expect(source).toContainText("hidden target");
      if (width < 640) await fold.tap(); else await fold.click();

      if (width >= 640) {
        await page.getByRole("button", { name: "分屏", exact: true }).click();
        await expect(source).not.toContainText("hidden target");
        await expect(page.locator(".nowen-md-preview")).toContainText("hidden target");
      }
      await page.screenshot({ path: test.info().outputPath(`markdown-folding-${width}-light.png`), animations: "disabled" });
      await page.evaluate(() => {
        localStorage.setItem("nowen-note-theme", "dark");
        window.dispatchEvent(new StorageEvent("storage", { key: "nowen-note-theme", newValue: "dark" }));
      });
      await expect(page.locator("html")).toHaveClass(/dark/);
      await expect(source).not.toContainText("hidden target");
      await page.screenshot({ path: test.info().outputPath(`markdown-folding-${width}-dark.png`), animations: "disabled" });
      // Dispatch the same event as the app's search command, including the mobile entry.
      await page.evaluate(() => window.dispatchEvent(new Event("nowen:open-search")));
      const search = editor.locator('input[name="search"]');
      await search.pressSequentially("hidden target");
      await search.press("Enter");
      await expect(source).toContainText("hidden target");
      await expect(editor.locator(".cm-foldPlaceholder")).toHaveCount(0);
      if (width >= 640) {
        await search.press("Escape");
        await source.locator(".cm-line").filter({ hasText: "## First" }).click();
        await page.keyboard.press(platform.startsWith("Mac") ? "Meta+Alt+BracketLeft" : "Control+Shift+BracketLeft");
        await expect(source).not.toContainText("hidden target");
        await page.keyboard.press(platform.startsWith("Mac") ? "Meta+Alt+BracketRight" : "Control+Shift+BracketRight");
        await expect(source).toContainText("hidden target");
      }
      const after = await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json();
      expect(after.content).toBe(before.content);
      expect(after.version).toBe(before.version);
      expect(errors).toEqual([]);
    });
  });
}

test("Markdown uploaded image suffix survives save/reopen and source copy opens anonymously", async ({ page, server }) => {
  const mediaRequests: string[] = [];
  page.on("response", response => { if (/\/attachments\//.test(response.url())) mediaRequests.push(`${response.status()} ${response.url().split("?")[0]}`); });
  page.on("requestfailed", request => { if (/\/attachments\//.test(request.url())) mediaRequests.push(`${request.failure()?.errorText} ${request.url().split("?")[0]}`); });
  const password = "image-url-browser-test-password";
  const registration = await page.request.post(`${server}/api/auth/register`, { data: { username: "markdown_image_url_user", password } });
  expect(registration.ok()).toBe(true);
  const account = await registration.json();
  const headers = { Authorization: `Bearer ${account.token}` };
  const notebooks = await (await page.request.get(`${server}/api/notebooks`, { headers })).json();
  const created = await page.request.post(`${server}/api/notes`, { headers, data: {
    notebookId: notebooks[0].id, title: "图片后缀测试", contentFormat: "markdown", content: "# 图片后缀测试\n\n",
  } });
  expect(created.status()).toBe(201);
  const note = await created.json();
  await page.addInitScript(version => { localStorage.setItem("i18nextLng", "zh-CN"); localStorage.setItem("nowen-seen-version", version); }, version);
  await page.goto(server);
  await page.getByPlaceholder("admin", { exact: true }).fill("markdown_image_url_user");
  await page.locator("input[type=password]").fill(password);
  await page.locator("button[type=submit]").click();
  await expect(page.getByPlaceholder("admin", { exact: true })).not.toBeVisible({ timeout: 20000 });
  await page.goto(`${server}/notes/${note.id}`);
  const editor = page.locator(".cm-content[contenteditable=true]").filter({ visible: true });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  const chooser = page.waitForEvent("filechooser");
  await page.getByTitle("插入图片", { exact: true }).filter({ visible: true }).click();
  await page.getByRole("button", { name: /选择文件/ }).click();
  await (await chooser).setFiles({ name: "照片.jpg", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5e0AAAAASUVORK5CYII=", "base64") });
  await page.getByRole("button", { name: "插入 1 项", exact: true }).click();
  await expect(editor).toContainText(/https?:\/\/[^\s)]+\/api\/attachments\/[0-9a-f-]+\/image\.png/);
  await expect.poll(async () => (await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json()).content).toMatch(/https?:\/\/[^\s)]+\/image\.png/);
  await page.reload();
  await expect(editor).toContainText(/https?:\/\/[^\s)]+\/image\.png/);
  await page.getByRole("button", { name: "预览", exact: true }).click();
  try {
    await expect.poll(() => page.locator('img[src*="/api/attachments/"]').evaluateAll(images =>
      images.some(image => (image as HTMLImageElement).naturalWidth > 0),
    )).toBe(true);
  } catch (error) {
    console.error(mediaRequests);
    throw error;
  }
  await page.getByRole("button", { name: "源码", exact: true }).click();

  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text: string) => { (window as Window & { __imageMarkdownClipboard?: string }).__imageMarkdownClipboard = text; },
    } });
  });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  await expect.poll(() => page.evaluate(() => (window as Window & { __imageMarkdownClipboard?: string }).__imageMarkdownClipboard || "")).toContain("/api/f/");
  const copied = await page.evaluate(() => (window as Window & { __imageMarkdownClipboard?: string }).__imageMarkdownClipboard || "");
  const url = copied.match(/!\[[^\]]*\]\((https?:[^)]+)\)/)?.[1];
  expect(url).toMatch(/\/api\/f\/[^/?#]+\.png$/);
  expect(url).not.toMatch(/[?&](exp|sig|scope)=/);
  const anonymous = await page.request.get(url!);
  expect(anonymous.status()).toBe(200);
  expect(anonymous.headers()["content-type"]).toBe("image/png");
  await page.screenshot({ path: test.info().outputPath("markdown-image-suffix.png") });
});

for (const width of [1440, 390]) {
  test.describe(`Rich-text / commands at ${width}px`, () => {
    test.use({ hasTouch: width < 640, viewport: { width, height: 900 },
      ...(width < 640 ? { isMobile: true, userAgent: devices["Pixel 7"].userAgent } : {}),
    });

    test("menu preserves the input cursor, supports selection and repeated sessions", async ({ page, server }) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "error" && /Maximum update depth exceeded/.test(message.text())) errors.push(message.text());
      });
      const password = "slash-browser-test-password";
      const registration = await page.request.post(`${server}/api/auth/register`, { data: { username: "rich_slash_user", password } });
      expect(registration.ok()).toBe(true);
      const account = await registration.json(), headers = { Authorization: `Bearer ${account.token}` };
      const notebooks = await (await page.request.get(`${server}/api/notebooks`, { headers })).json();
      const created = await page.request.post(`${server}/api/notes`, { headers, data: {
        notebookId: notebooks[0].id, title: "Rich slash commands", contentFormat: "tiptap-json",
        content: JSON.stringify({ type: "doc", content: [
          ...Array.from({ length: 20 }, (_, index) => ({ type: "paragraph", content: [{ type: "text", text: `Original paragraph ${index}` }] })),
          { type: "paragraph" },
        ] }),
      } });
      expect(created.status(), await created.text()).toBe(201);
      const note = await created.json();
      await page.addInitScript(version => { localStorage.setItem("i18nextLng", "zh-CN"); localStorage.setItem("nowen-seen-version", version); }, version);
      await page.goto(server);
      await page.getByPlaceholder("admin", { exact: true }).fill("rich_slash_user");
      await page.locator("input[type=password]").fill(password);
      await page.locator("button[type=submit]").click();
      // Onboarding is gated on the server now (no local marker), so wait for the signed-in shell instead.
      await expect(page.getByPlaceholder("admin", { exact: true })).not.toBeVisible({ timeout: 20000 });
      await page.goto(`${server}/notes/${note.id}`);
      const editor = page.locator(".tiptap[contenteditable=true]").filter({ visible: true });
      await expect(editor).toBeVisible();
      await editor.locator("p").last().click();
      await page.keyboard.type("/");
      const first = page.getByRole("button", { name: /录音.*录制并保存/ });
      await expect(first).toBeVisible();
      // Keep the menu open across derived UI updates and the autosave response.
      await page.waitForTimeout(1800);
      await expect(first).toBeVisible();
      const menu = first.locator("../..");
      await expect(menu).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`rich-slash-${width}.png`) });
      if (width >= 640) {
        await first.hover();
        await page.mouse.wheel(0, 200);
        await expect(menu).toBeVisible();
      }
      if (width < 640) {
        await menu.getByRole("button", { name: /思维导图.*选择已有脑图/ }).tap();
      } else {
        await first.hover();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
      }
      const mindmapPicker = page.getByRole("dialog", { name: "插入思维导图", exact: true });
      await expect(mindmapPicker).toBeVisible();
      await expect(editor).not.toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
      await mindmapPicker.getByRole("textbox", { name: "新脑图名称", exact: true }).fill("Slash command mind map");
      await mindmapPicker.getByRole("button", { name: "新建并插入", exact: true }).click();
      await expect(mindmapPicker).not.toBeVisible();
      const embed = editor.locator('[data-nowen-block-embed^="mindmap:"]');
      await expect(embed).toHaveCount(1);
      await editor.locator("p").last().click();
      await page.keyboard.type("/");
      await expect(first).toBeVisible();
      await page.keyboard.type("h1");
      const heading = page.getByRole("button", { name: /标题 1.*大标题/ });
      await expect(heading).toBeVisible();
      if (width < 640) await heading.tap();
      else { await heading.hover(); await heading.click(); }
      await page.keyboard.type("Continued heading");
      await expect(editor.locator("h1")).toHaveText("Continued heading");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/h2");
      const heading2 = page.getByRole("button", { name: /标题 2.*中标题/ });
      await expect(heading2).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(heading2).not.toBeVisible();
      await expect(editor).toContainText("/h2");
      for (let index = 0; index < 3; index += 1) await page.keyboard.press("Backspace");
      await page.keyboard.type("/h2");
      await expect(heading2).toBeVisible();
      await page.keyboard.press("Enter");
      await page.keyboard.type("Repeated heading");
      await expect(editor.locator("h2")).toHaveText("Repeated heading");
      await expect.poll(async () => (await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json()).content)
        .toContain("Repeated heading");
      await page.reload();
      await expect(editor.locator("h1")).toHaveText("Continued heading");
      await expect(editor.locator("h2")).toHaveText("Repeated heading");
      await expect(editor.locator("p").first()).toHaveText("Original paragraph 0");
      await expect(embed).toHaveCount(1);
      for (const [query, label, text] of [
        ["code", /^代码块.*插入代码块/, "code remains editable"],
        ["mermaid", /^流程图.*Mermaid/, "graph TD"],
        ["脑图代码", /^Mermaid 脑图/, "mindmap"],
      ] as const) {
        await editor.locator(":scope > p").last().click();
        await page.keyboard.type(`/${query}`);
        const command = page.getByRole("button", { name: label });
        await expect(command).toBeVisible();
        if (width < 640) await command.tap();
        else await command.click();
        const block = editor.locator(".code-block-wrapper").last();
        await expect(block).toBeVisible();
        if (query === "code") await page.keyboard.type(text);
        await expect.poll(async () => {
          const saved = await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json();
          const nodes = JSON.parse(saved.content).content as Array<{ type: string; content?: Array<{ text?: string }> }>;
          return nodes.some(node => node.type === "codeBlock" && node.content?.map(child => child.text || "").join("").includes(text));
        }).toBe(true);
        // An unresponsive editor cannot deliver animation-frame heartbeats.
        expect(await page.evaluate(() => new Promise<boolean>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))).toBe(true);
      }
      await expect(editor.locator(".mermaid-view-svg > svg")).toHaveCount(2);
      if (width >= 640) {
        const lastDiagram = editor.locator(".code-block-wrapper").last();
        // Inline previews hide the toolbar; double-click the diagram to edit its source.
        await lastDiagram.locator(".mermaid-preview-host").dblclick({ position: { x: 100, y: 70 } });
        await expect(lastDiagram.locator(".code-block-content")).toBeVisible();
        await lastDiagram.locator('button[title="切换到预览"]').click();
        await expect(editor.locator(".mermaid-view-svg > svg")).toHaveCount(2);
      }
      await page.reload();
      await expect(editor.locator(".code-block-wrapper")).toHaveCount(3);
      await expect(embed).toHaveCount(1);
      expect(errors).toEqual([]);
    });
  });
}

for (const width of [1440, 320, 390]) {
  test(`Markdown / commands preserve content and persist at ${width}px`, async ({ page, server }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error" && /Reading the editor layout|CodeMirror plugin crashed/.test(message.text())) errors.push(message.text()); });
    const password = "slash-browser-test-password";
    const registration = await page.request.post(`${server}/api/auth/register`, { data: { username: "slash_user", password } });
    expect(registration.ok()).toBe(true);
    const account = await registration.json(), headers = { Authorization: `Bearer ${account.token}` };
    const notebooks = await (await page.request.get(`${server}/api/notebooks`, { headers })).json();
    const created = await page.request.post(`${server}/api/notes`, { headers, data: {
      notebookId: notebooks[0].id, title: "Slash commands", contentFormat: "markdown", content: "original text\n\n",
    } });
    expect(created.status(), await created.text()).toBe(201);
    const note = await created.json();
    await page.addInitScript(version => { localStorage.setItem("i18nextLng", "zh-CN"); localStorage.setItem("nowen-seen-version", version); }, version);
    await page.goto(server);
    await page.getByPlaceholder("admin", { exact: true }).fill("slash_user");
    await page.locator("input[type=password]").fill(password);
    await page.locator("button[type=submit]").click();
    await expect(page.getByPlaceholder("admin", { exact: true })).not.toBeVisible({ timeout: 20000 });
    await page.goto(`${server}/notes/${note.id}`);
    await page.setViewportSize({ width, height: 852 });
    const editor = page.locator(".cm-editor .cm-content").filter({ visible: true });
    await expect(editor).toBeVisible();
    await editor.click(); await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("/H1");
    const menu = page.getByRole("listbox", { name: "Markdown /" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.keyboard.type("heading");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/code");
    await expect(menu).toBeVisible();
    if (width < 640) await menu.getByRole("option").tap();
    else await page.keyboard.press("Tab");
    await page.keyboard.type("const answer = 42;");
    const expected = "original text\n\n# heading\n\n```\nconst answer = 42;\n```\n";
    // Existing Markdown commands separate a fenced block from preceding text.
    await expect.poll(async () => (await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json()).content)
      .toContain("const answer = 42;");
    const saved = (await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json()).content;
    expect(saved).toBe(expected);
    await page.reload();
    await expect(editor).toContainText("const answer = 42;");
    await editor.click(); await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("/tab");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(editor).toContainText("| 列1 | 列2 | 列3 |");
    await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
    expect(box.y).toBeGreaterThanOrEqual(8);
    expect(box.y + box.height).toBeLessThanOrEqual(852 - 8);
    await page.screenshot({ path: test.info().outputPath(`markdown-slash-${width}.png`) });
    await page.keyboard.press("Escape"); await expect(menu).not.toBeVisible();
    expect(errors).toEqual([]);
  });
}

for (const width of [1440, 390]) {
  test.describe(`Code-block wrapping at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width < 640,
      ...(width < 640 ? { isMobile: true, userAgent: devices["Pixel 7"].userAgent } : {}),
    });

    test("keeps source lines horizontally scrollable when wrapping is disabled", async ({ page, server }) => {
      const password = "code-wrap-browser-test-password";
      const username = "code_wrap_user";
      const registration = await page.request.post(`${server}/api/auth/register`, { data: { username, password } });
      expect(registration.ok()).toBe(true);
      const account = await registration.json(), headers = { Authorization: `Bearer ${account.token}` };
      const notebooks = await (await page.request.get(`${server}/api/notebooks`, { headers })).json();
      const code = `const endpoint = "https://example.test/${"long_path_segment_".repeat(24)}";\nconst label = "second source line";`;
      const notes = [];
      for (const contentFormat of ["tiptap-json", "markdown"]) {
        const content = contentFormat === "markdown" ? `\`\`\`javascript\n${code}\n\`\`\`\n` : JSON.stringify({
          type: "doc", content: [{ type: "codeBlock", attrs: { language: "javascript" }, content: [{ type: "text", text: code }] }],
        });
        const created = await page.request.post(`${server}/api/notes`, { headers, data: {
          notebookId: notebooks[0].id, title: `Code wrapping ${contentFormat}`, contentFormat, content,
        } });
        expect(created.status(), await created.text()).toBe(201);
        notes.push({ ...(await created.json()), contentFormat });
      }
      await page.addInitScript(version => {
        localStorage.setItem("i18nextLng", "zh-CN");
        localStorage.setItem("nowen-seen-version", version);
      }, version);
      await page.goto(server);
      await page.getByPlaceholder("admin", { exact: true }).fill(username);
      await page.locator("input[type=password]").fill(password);
      await page.locator("button[type=submit]").click();
      await expect(page.getByPlaceholder("admin", { exact: true })).not.toBeVisible({ timeout: 20_000 });

      async function setWrapping(enabled: boolean) {
        await page.evaluate(() => window.dispatchEvent(new CustomEvent("nowen:open-settings")));
        const settings = page.locator('[data-swipe-blocker="settings-modal"]');
        await expect(settings).toBeVisible();
        await settings.getByRole("button", { name: "使用偏好", exact: true }).filter({ visible: true }).click();
        const search = settings.getByRole("searchbox", { name: "搜索使用偏好" });
        await search.fill("代码块自动换行");
        await search.press("Enter");
        const checkbox = settings.getByRole("switch", { name: "代码块自动换行", exact: true });
        // The drawn switch covers the real checkbox inside the same label; people click the drawing.
        await checkbox.setChecked(enabled, { force: true });
        await expect.poll(async () => (await (await page.request.get(`${server}/api/user-preferences`, { headers })).json()).codeBlockWordWrap).toBe(enabled);
        await page.evaluate(() => window.dispatchEvent(new CustomEvent("nowen:close-settings")));
        await expect(settings).not.toBeVisible();
      }

      for (const note of notes) {
        await page.goto(`${server}/notes/${note.id}`);
        const block = page.locator(note.contentFormat === "markdown" ? ".nowen-md-preview .code-block-wrapper" : ".ProseMirror .code-block-wrapper").first();
        async function showCode() {
          if (note.contentFormat === "markdown" && !await block.isVisible()) {
            await page.getByRole("button", { name: "预览", exact: true }).filter({ visible: true }).click();
          }
          await expect(block.locator("code")).toHaveText(code);
          await expect(block.locator("code span").first()).toBeVisible();
        }
        await showCode();
        const before = await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json();
        const layout = () => block.locator("pre").evaluate(pre => {
          const code = pre.querySelector("code")!;
          const styles = getComputedStyle(code);
          const range = document.createRange(); range.selectNodeContents(code);
          return {
            whiteSpace: styles.whiteSpace,
            height: range.getBoundingClientRect().height,
            lineHeight: Number.parseFloat(styles.lineHeight),
            scrollWidth: pre.scrollWidth,
            clientWidth: pre.clientWidth,
            pageWidth: document.documentElement.scrollWidth,
            viewportWidth: window.innerWidth,
          };
        });
        await expect.poll(async () => (await layout()).whiteSpace).toBe("pre-wrap");
        const wrapped = await layout();
        expect(wrapped.height).toBeGreaterThan(wrapped.lineHeight * 2.5);
        expect(wrapped.scrollWidth).toBeLessThanOrEqual(wrapped.clientWidth + 1);

        await setWrapping(false);
        await expect.poll(async () => (await layout()).whiteSpace).toBe("pre");
        const unwrapped = await layout();
        expect(unwrapped.height).toBeLessThanOrEqual(unwrapped.lineHeight * 2.1);
        expect(unwrapped.scrollWidth).toBeGreaterThan(unwrapped.clientWidth);
        expect(unwrapped.pageWidth).toBeLessThanOrEqual(unwrapped.viewportWidth);
        if (width < 640) {
          await block.locator("pre").scrollIntoViewIfNeeded();
          const bounds = (await block.locator("pre").boundingBox())!;
          const touch = await page.context().newCDPSession(page);
          const startX = bounds.x + bounds.width - 24, endX = bounds.x + 24;
          const y = bounds.y + bounds.height / 2;
          await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y }] });
          for (let step = 1; step <= 8; step += 1) {
            await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: startX + (endX - startX) * step / 8, y }] });
            await page.waitForTimeout(16);
          }
          await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await touch.detach();
        } else {
          await block.locator("pre").evaluate(pre => { pre.scrollLeft = 160; });
        }
        await expect.poll(() => block.locator("pre").evaluate(pre => pre.scrollLeft)).toBeGreaterThan(0);
        await page.screenshot({ path: test.info().outputPath(`code-no-wrap-${note.contentFormat}-${width}.png`) });

        await page.reload();
        await showCode();
        await expect.poll(async () => (await layout()).whiteSpace).toBe("pre");
        await setWrapping(true);
        await expect.poll(async () => (await layout()).whiteSpace).toBe("pre-wrap");
        expect((await layout()).scrollWidth).toBeLessThanOrEqual((await layout()).clientWidth + 1);
        const after = await (await page.request.get(`${server}/api/notes/${note.id}`, { headers })).json();
        expect(after.content).toBe(before.content);
        expect(after.version).toBe(before.version);
      }
    });
  });
}
