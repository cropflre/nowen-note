import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = path.resolve(here, "../..");
const { chromium } = createRequire(path.join(root, "frontend/package.json"))("playwright");
const manifest = JSON.parse(readFileSync(path.join(here, "manifest.json")));
const browser = await chromium.launch();
const directory = mkdtempSync(path.join(tmpdir(), "nowen-v3-browser-"));
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const url = "http://127.0.0.1:" + port;
const server = spawn(process.env.NOWEN_QA_NODE || process.execPath, [
  "--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href,
  path.join(root, "backend/tests/application-v3-browser-server.ts"),
], {
  cwd: root, stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, NOWEN_PLUGIN_OPEN_MODE: "1",
    FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) },
});
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
try {
  for (let i = 0; i < 150; i++) {
    if (await fetch(url + "/api/health").then(r => r.ok).catch(() => false)) break;
    if (server.exitCode !== null) throw new Error("Disposable host exited");
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const login = { username: "v3_browser", password: "v3-browser-test-password" };
  const { token } = await (await page.request.post(url + "/api/auth/login", { data: login })).json();
  const headers = { Authorization: "Bearer " + token };
  const installed = await page.request.post(url + "/api/plugins/install", {
    headers, multipart: { file: { name: manifest.id + ".nowen-plugin", mimeType: "application/zip",
      buffer: readFileSync(path.join(here, "dist", manifest.id + "-" + manifest.version + ".nowen-plugin")) } },
  });
  assert.equal(installed.status(), 201, await installed.text());
  const [book] = await (await page.request.get(url + "/api/notebooks", { headers })).json();
  async function create(title, contentFormat, content) {
    const result = await page.request.post(url + "/api/notes", { headers, data: { notebookId: book.id, title, contentFormat, content } });
    assert.equal(result.status(), 201, await result.text());
    return (await result.json()).id;
  }
  const markdown = await create("文章标题测试", "markdown",
    "# 文章标题测试\n\n开篇短句\n\n> 引用样例\n\n## 章节测试\n\n包含 **加粗** 和 [内部链接](note:abc)\n\n![插图样例](/api/attachments/test)");
  const rich = await create("富文本样例", "tiptap-json", JSON.stringify({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "富文本正文", marks: [{ type: "bold" }] }] },
  ] }));
  // Capture both clipboard formats in memory. Don't replace the user's actual clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      async write([item]) {
        window.copied = { html: await (await item.getType("text/html")).text(), text: await (await item.getType("text/plain")).text() };
      },
      async writeText(text) { window.copied = { text }; },
    } });
  });
  await page.goto(url);
  await page.evaluate(version => {
    localStorage.setItem("i18nextLng", "en");
    localStorage.setItem("nowen-seen-version", version);
  }, JSON.parse(readFileSync(path.join(root, "package.json"))).version);
  await page.reload();
  await page.getByPlaceholder("admin", { exact: true }).fill(login.username);
  await page.locator("input[type=password]").fill(login.password);
  await page.locator("button[type=submit]").click();
  await page.getByPlaceholder("admin", { exact: true }).waitFor({ state: "hidden" });
  async function open(id, selector) {
    await page.goto(url + "/notes/" + id);
    const editor = page.locator(selector).filter({ visible: true }).first();
    await editor.waitFor();
    await editor.click({ button: "right" });
    await page.getByText(manifest.name, { exact: true }).filter({ visible: true }).first().click();
    await page.locator(".nw-pub").waitFor();
  }
  await open(markdown, ".cm-content");
  await page.screenshot({ path: path.join(here, "dist/installed.png") });
  assert.equal(await page.locator(".nw-title").innerText(), "文章标题测试");
  await page.locator("[data-role=picture]").waitFor();
  await page.locator(".nw-switch input").uncheck();
  assert.equal(await page.locator("[data-role=picture]").isVisible(), false);
  await page.locator(".nw-switch input").check();
  await page.click("[data-edit]");
  await page.locator(".nw-article p").first().fill("微调后的段落");
  await page.locator('[data-role="headingText"]').fill("微调后的标题");
  await page.click("[data-theme=pine]");
  await page.click('[data-width="640"]');
  await page.click("[data-edit]");
  assert.equal((await page.locator(".nw-paper").boundingBox()).width, 640);
  await page.click("[data-export]");
  await page.waitForFunction(() => window.copied?.html);
  const { html, text } = await page.evaluate(() => window.copied);
  assert.match(html, /rgb\(15, 118, 110\)/);
  assert.match(html, /<strong[^>]*>加粗/);
  assert.match(text, /微调后的段落/);
  assert.match(text, /01 微调后的标题/);
  assert.doesNotMatch(html + text, /文章标题测试|插图样例|配图|data-role|contenteditable|note:abc|\^blk|\/api\/attachments/);
  await page.click('[data-copy="title"]');
  assert.deepEqual(await page.evaluate(() => window.copied), { text: "文章标题测试" });
  const original = await (await page.request.get(url + "/api/notes/" + markdown, { headers })).json();
  assert.match(original.content, /开篇短句/);
  assert.doesNotMatch(original.content, /微调后/);
  await open(rich, ".tiptap[contenteditable=true]");
  assert.equal(await page.locator(".nw-article strong").innerText(), "富文本正文");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator(".nw-pub").evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.keyboard.press("Escape");
  await page.locator(".nw-pub").waitFor({ state: "detached" });
  const treeNote = page.locator("[data-knowledge-tree-node-id]").filter({ hasText: "文章标题测试" }).last();
  async function fromTree() {
    await treeNote.click({ button: "right" });
    await page.getByText(manifest.name, { exact: true }).filter({ visible: true }).first().click();
  }
  await fromTree();
  assert.equal(await page.locator(".nw-title").innerText(), "文章标题测试");
  assert.match(await page.locator(".nw-article").innerText(), /开篇短句/);
  await page.keyboard.press("Escape");
  await page.locator(".nw-pub").waitFor({ state: "detached" });
  await page.route("**/api/notes/" + markdown, route => route.fulfill({ json: { ...original, isLocked: 1 } }));
  await fromTree();
  await page.getByText("锁定、加密或已删除", { exact: false }).waitFor();
  assert.equal(await page.locator(".nw-pub").count(), 0);
  const requests = [];
  await page.route("https://example.invalid/**", route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.goto(pathToFileURL(path.join(here, "dist/wechat-publisher.html")).href);
  await page.click("[data-source]");
  await page.fill("dialog input", "离线测试");
  await page.fill("dialog textarea", [
    "第一段 ^blk_11111111-2222-4333-8444-555555555555",
    "## 小标题", "<script>window.injected = true</script>",
    '<img src="https://example.invalid/private" onerror="window.injected = true" alt="图例">',
    '<p style="background:url(https://example.invalid/css)">安全段落 <a href="javascript:alert(1)">文本</a></p>',
    "[正常链接](https://example.invalid/ok)",
  ].join("\n\n"));
  await page.click("dialog [data-export]");
  await page.click("[data-theme=ink]");
  await page.evaluate(() => {
    navigator.clipboard.write = async () => { throw new Error("unavailable"); };
    document.execCommand = command => {
      if (command !== "copy") return false;
      const data = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      window.fallback = { html: data.getData("text/html"), text: data.getData("text/plain") };
      return true;
    };
  });
  await page.click(".nw-bar [data-export]");
  await page.waitForFunction(() => window.fallback);
  const fallback = await page.evaluate(() => window.fallback);
  assert.match(fallback.text, /安全段落/);
  assert.match(fallback.html, /https:\/\/example.invalid\/ok/);
  assert.doesNotMatch(fallback.html, /script|onerror|<img|private|url\(|blk_|图例/);
  assert.deepEqual(requests, []);
  assert.equal(await page.evaluate(() => window.injected), undefined);
  assert.deepEqual(errors, []);
  console.log("OK: package installation, both editor menus, formatting, clipboard, original note, narrow layout, offline demo, inert HTML and copy fallback");
} catch (error) {
  await page.screenshot({ path: path.join(here, "dist/error.png") });
  throw error;
} finally {
  await browser.close();
  if (server.exitCode === null && !server.signalCode) {
    const stopped = once(server, "exit");
    server.kill();
    await stopped;
  }
  rmSync(directory, { recursive: true, force: true });
}
