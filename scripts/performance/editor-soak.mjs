/**
 * 三个页面同时编辑合成库中的长文。只对隔离副本操作，退出前从服务端逐个读回插入的标记。
 * node scripts/performance/editor-soak.mjs --root <生产构建目录> --library <seed-library 输出目录> --out <结果.json> [--minutes 30] [--seed 20261227]
 */
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { cloneLibrary, environment, options, random, signIn, startServer, stats } from "./lib.mjs";

const args = options({ root: process.cwd(), library: "", out: "", minutes: "30", seed: "20261227" });
const root = path.resolve(args.root),
  minutes = Number(args.minutes),
  seed = Number(args.seed);
if (!args.library || !args.out || !Number.isFinite(minutes) || minutes <= 0 || !Number.isSafeInteger(seed))
  throw new Error("请指定合成库、结果文件、正数分钟和整数种子");
const kinds = ["rich100k", "markdown100k", "complexRich"];
const library = JSON.parse(fs.readFileSync(path.resolve(args.library, "library.json"), "utf8"));
if (library.account?.username !== "perf_synthetic" || !kinds.every((key) => library[key]))
  throw new Error("需要包含三种长文的 seed-library 合成库");
const { chromium } = createRequire(path.join(root, "frontend/package.json"))("playwright");
const mac = process.platform === "darwin";
const endKey = mac ? "Meta+ArrowDown" : "Control+End",
  lineEndKey = mac ? "Meta+ArrowRight" : "End",
  mod = mac ? "Meta" : "Control";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const result = { environment: environment(root), minutes, seed, documents: {} };
const data = cloneLibrary(path.resolve(args.library));
let server, browser;
try {
  server = await startServer({ root, data });
  browser = await chromium.launch();
  result.environment.browser = browser.version();
  const { session } = await signIn(server.url, library.account);
  // 独立观察会话只在登录过期时更新，不改变页面的登录和保存链路。
  let token = session.token;
  async function get(route) {
    const read = () =>
      fetch(server.url + "/api" + route, { headers: { Authorization: "Bearer " + token, Connection: "close" } });
    let response = await read();
    if (response.status === 401) {
      token = (await signIn(server.url, library.account)).session.token;
      response = await read();
    }
    if (!response.ok) throw new Error("观察请求失败 HTTP " + response.status);
    return response.json();
  }
  const run = async (key, index) => {
    // 每个独立浏览器自行登录，不能争用同一枚轮换的刷新令牌。
    const { session } = await signIn(server.url, library.account);
    const draw = random(seed + index);
    const unauthorized = [];
    // 记录实际刷新和同一笔保存的重试，不输出请求体、凭据或笔记正文。
    const saveEvents = [];
    const pendingAuth = new Map();
    const observedFrom = Date.now();
    const id = library[key],
      rich = key !== "markdown100k",
      context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
    await context.addInitScript(
      ([token, refresh]) => {
        if (localStorage.getItem("nowen-token")) return;
        localStorage.setItem("nowen-token", token);
        if (refresh) localStorage.setItem("nowen-refresh-token", refresh);
        localStorage.setItem("i18nextLng", "zh-CN");
        localStorage.setItem("nowen-seen-version", "1.6.7");
      },
      [session.token, session.refreshToken],
    );
    await context.addInitScript(() => {
      window.__keys = [];
      addEventListener(
        "keydown",
        (e) => {
          if (e.key.length !== 1) return;
          const s = e.timeStamp;
          requestAnimationFrame(() => {
            const c = new MessageChannel();
            c.port1.onmessage = () => window.__keys.push(performance.now() - s);
            c.port2.postMessage(0);
          });
        },
        true,
      );
    });
    const page = await context.newPage(),
      cdp = await context.newCDPSession(page);
    page.setDefaultTimeout(20_000);
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");
    const errors = [],
      failed = [];
    page.on("requestfailed", (r) => {
      if (r.url().startsWith(server.url + "/api/") && r.failure()?.errorText !== "net::ERR_ABORTED")
        failed.push(r.method() + " " + r.failure()?.errorText);
    });
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
    page.on("response", (r) => {
      const route = new URL(r.url()).pathname;
      const elapsedMs = Date.now() - observedFrom;
      if (route === "/api/auth/refresh") saveEvents.push({ elapsedMs, action: "refresh", status: r.status() });
      if (route === "/api/notes/" + id && r.request().method() === "PUT") {
        if (r.status() === 401) {
          pendingAuth.set(r.request().postData(), elapsedMs);
          saveEvents.push({ elapsedMs, action: "save", status: 401 });
        } else if (r.ok() && pendingAuth.size && pendingAuth.delete(r.request().postData())) {
          saveEvents.push({ elapsedMs, action: "same-body-retry", status: r.status() });
        }
      }
      if (r.status() === 401) unauthorized.push(r.request().method() + " " + new URL(r.url()).pathname);
      if (r.status() >= 400)
        failed.push(`${r.request().method()} ${r.status()} ${new URL(r.url()).pathname.slice(0, 60)}`);
    });
    await page.goto(server.url);
    await page.waitForFunction(() => !document.querySelector("#app-boot-splash"), null, { timeout: 60_000 });
    await sleep(1500);
    await page.evaluate(
      (noteId) => window.dispatchEvent(new CustomEvent("nowen:open-note-link", { detail: { noteId } })),
      id,
    );
    const box = page
      .locator(".tiptap[contenteditable=true],.cm-content[contenteditable=true]")
      .filter({ visible: true })
      .first();
    await box.waitFor();
    await sleep(2500);
    await box.focus();
    await page.keyboard.press(endKey);
    await page.keyboard.press("Enter");
    if (rich) await page.keyboard.press("Enter");
    const start = await get(`/notes/${id}`),
      words = [],
      wrong = [];
    let n = 0,
      versions = [start.version];
    const samples = [],
      keys = [];
    // 光标前面的文字（富文本取所在文本块，Markdown 取当前行）
    const beforeCaret = () =>
      page.evaluate(() => {
        const s = getSelection();
        if (!s || !s.anchorNode) return "";
        const holder = (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement).closest(
          ".cm-line,p,li,h1,h2,h3,h4,td,th,pre",
        );
        if (!holder) return "";
        const r = document.createRange();
        r.setStart(holder, 0);
        r.setEnd(s.anchorNode, s.anchorOffset);
        return r.toString().slice(-60);
      });
    const expect = async (label, tail) => {
      const got = (await beforeCaret()).replace(/[\u200b\u2060\ufeff]/g, "");
      if (!got.endsWith(tail)) wrong.push(`${label}：光标前应为「${tail}」，实际「${got.slice(-24)}」`);
    };
    const type = (text) => page.keyboard.type(text, { delay: 28 });
    const word = () => `〔${key.slice(0, 2)}${++n}〕`;
    const started = Date.now();
    let activeMs = 0;
    const pauses = [];
    const sample = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      await cdp.send("HeapProfiler.collectGarbage");
      const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])),
        taken = await page.evaluate(() => window.__keys.splice(0));
      keys.push(taken);
      const note = await get(`/notes/${id}`);
      versions.push(note.version);
      samples.push({
        minute: Math.round((Date.now() - started) / 60_000),
        heap: Math.round((m.JSHeapUsedSize / 2 ** 20) * 10) / 10,
        nodes: m.Nodes,
        listeners: m.JSEventListeners,
        documents: m.Documents,
        version: note.version,
        key: stats(taken).p95,
        words: words.length,
      });
    };
    await sample();
    let next = 60_000;
    while (activeMs < minutes * 60_000) {
      const tick = Date.now();
      const w = word();
      await type(w);
      words.push(w);
      await expect("输入", w);
      const dice = draw();
      if (dice < 0.16) await page.keyboard.press("Enter");
      else if (dice < 0.3) {
        await sleep(700);
        const extra = `临时${n}`;
        await type(extra);
        await expect("撤销前", extra);
        await sleep(650);
        await page.keyboard.press(mod + "+z");
        await sleep(120);
        const undone = await beforeCaret();
        if (undone.endsWith(extra)) wrong.push(`撤销没有生效：${extra}`);
        await page.keyboard.press(mod + "+Shift+z");
        await sleep(120);
        await expect("重做", extra);
        for (let i = 0; i < extra.length; i++) await page.keyboard.press("Backspace");
        await expect("删除", w);
      } else if (dice < 0.4) {
        await type("错字");
        await page.keyboard.press("Backspace");
        await page.keyboard.press("Backspace");
        await expect("退格", w);
      } else if (dice < 0.5 && rich) {
        await page.keyboard.press(mod + "+b");
        await type("粗");
        await page.keyboard.press(mod + "+b");
        await expect("加粗", `${w}粗`);
      } else if (dice < 0.6) {
        // 到上面几行去改一处，再回到末尾
        for (let i = 1 + Math.floor(draw() * 6); i > 0; i--) await page.keyboard.press("ArrowUp");
        await page.keyboard.press(lineEndKey);
        const w2 = word();
        await type(w2);
        words.push(w2);
        await expect("中间输入", w2);
        await page.keyboard.press(endKey);
      } else if (dice < 0.66) {
        await sleep(3200);
      }
      await sleep(150 + draw() * 350);
      // 系统睡眠或页面冻结的时间不计入连续操作时长，结果中单列。
      const elapsed = Date.now() - tick;
      if (elapsed > 15000 || elapsed < 0) pauses.push(elapsed);
      else activeMs += elapsed;
      if (activeMs >= next) {
        next += 60_000;
        await sleep(2600);
        await sample();
        console.log(
          `${key} 第 ${samples.at(-1).minute} 分钟：${JSON.stringify(samples.at(-1))}${wrong.length ? ` 异常 ${wrong.length}` : ""}`,
        );
      }
    }
    await sleep(6000);
    await sample();
    let final = await get(`/notes/${id}`);
    let extraWait = 0;
    while (!(rich ? final.contentText : final.content).includes(words.at(-1)) && extraWait < 24) {
      await sleep(1000);
      extraWait++;
      final = await get(`/notes/${id}`);
    }
    const text = rich ? final.contentText : final.content;
    versions.push(final.version);
    const counts = new Map();
    for (const [word] of text.matchAll(/〔(?:ri|ma|co)\d+〕/g)) counts.set(word, (counts.get(word) ?? 0) + 1);
    const missing = words.filter((word) => !counts.has(word));
    const duplicate = words.filter((word) => counts.get(word) > 1);
    const backwards = versions.some((version, i) => i && version < versions[i - 1]);
    const integrityPassed =
      words.length > 0 &&
      final.version > start.version &&
      !backwards &&
      !missing.length &&
      !duplicate.length &&
      !wrong.length;
    const passed = integrityPassed && !pauses.length && !errors.length && !failed.length;
    result.documents[key] = {
      passed,
      integrityPassed,
      saveEvents,
      activeMs,
      pauses,
      extraWait,
      unauthorized,
      words: words.length,
      missing,
      duplicate,
      wrong: wrong.length,
      errors: [...new Set(errors)],
      failed: [...new Set(failed)],
      versionFrom: start.version,
      versionTo: final.version,
      versionBackwards: backwards,
      keyToPaintMs: stats(keys.flat()),
      samples,
    };
    console.log(key, passed ? "通过" : "未通过", words.length, "个标记");
    await context.close();
  };
  await Promise.all(
    kinds.map((key, index) =>
      run(key, index).catch((error) => {
        result.documents[key] = { passed: false, error: String(error.message || error).slice(0, 240) };
      }),
    ),
  );
  fs.writeFileSync(args.out, JSON.stringify(result, null, 2) + "\n");
  if (Object.values(result.documents).some((doc) => !doc.passed)) process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.stop();
  fs.rmSync(data, { recursive: true, force: true });
}
