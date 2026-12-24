/**
 * 前端性能基线：生产构建、真实后端、Playwright 自带的 Chromium。
 *
 *   node scripts/performance/browser-baseline.mjs --root <代码目录> --library <seed-library 的输出> --out result.json
 *     --parts startup,first-open,editor,switch,list   只测其中几项
 *     --cpu 4                              CPU 降速倍数，近似低端手机
 *     --network slow                       400 ms 延迟、1.6 Mbps 下行
 *
 * React 提交次数和重新渲染的组件数来自 React 提供给开发者工具的提交回调，生产构建同样有效。
 * 组件计数单独跑一遍，不和耗时混在一起。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { cloneLibrary, environment, options, signIn, startServer, stats } from "./lib.mjs";

const args = options({ root: process.cwd(), library: "", out: "", parts: "startup,first-open,editor,switch,list", cpu: "1", network: "none", runs: "7", shots: "" });
const root = path.resolve(args.root), parts = new Set(args.parts.split(",")), cpu = Number(args.cpu), runs = Number(args.runs);
// 降速后同样的内容要等更久：慢网络下万篇库的首次加载就要几分钟。
const patience = cpu * (args.network === "slow" ? 10 : 1);
const { chromium } = createRequire(path.join(root, "frontend/package.json"))("playwright");
const library = JSON.parse(fs.readFileSync(path.join(args.library, "library.json"), "utf8"));
const data = cloneLibrary(path.resolve(args.library)), server = await startServer({ root, data }), browser = await chromium.launch();
const result = { kind: "browser", cpuSlowdown: cpu, network: args.network, environment: { ...environment(root), browser: browser.version(), viewport: "1440x960" }, library: library.totals };

/** 页面里的探针：长任务、React 提交、启动时间点、按键到画面更新的耗时。 */
function install() {
  const probe = window.__perf = { commits: 0, rendered: 0, deep: false, longTasks: [], marks: {}, keys: [] };
  const component = (fiber) => [0, 1, 11, 14, 15].includes(fiber.tag);
  const mounted = (fiber) => { let total = 0; for (let node = fiber; node; node = node.sibling) total += Number(component(node)) + mounted(node.child); return total; };
  const updated = (next, previous) => {
    let total = component(next) && (next.flags & 1) ? 1 : 0;
    if (next.child === previous.child) return total;
    for (let node = next.child; node; node = node.sibling) total += node.alternate ? updated(node, node.alternate) : Number(component(node)) + mounted(node.child);
    return total;
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, fiberRoot) { probe.commits += 1; if (probe.deep) probe.rendered += fiberRoot.current.alternate ? updated(fiberRoot.current, fiberRoot.current.alternate) : 0; },
  };
  new PerformanceObserver((list) => { for (const entry of list.getEntries()) probe.longTasks.push([entry.startTime, entry.duration]); }).observe({ type: "longtask", buffered: true });
  const watch = () => {
    if (!probe.marks.splashGone && document.body && !document.querySelector("#app-boot-splash")) probe.marks.splashGone = performance.now();
    if (!probe.marks.treeReady && probe.marks.splashGone && document.querySelector("[data-knowledge-tree-icon]")) probe.marks.treeReady = performance.now();
    if (!probe.marks.treeReady) requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
  addEventListener("keydown", (event) => { if (event.key.length !== 1) return; const start = event.timeStamp; requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => probe.keys.push(performance.now() - start); channel.port2.postMessage(0); }); }, true);
}

async function open(context) {
  const page = await context.newPage(), session = await context.newCDPSession(page);
  await session.send("Performance.enable"); await session.send("HeapProfiler.enable"); await session.send("Network.enable");
  if (cpu > 1) await session.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  if (args.network === "slow") await session.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: 200_000, uploadThroughput: 90_000 });
  const traffic = { requests: 0, transferred: 0, scripts: 0, scriptBytes: 0, api: 0, apiBytes: 0, last: performance.now() };
  // 还没结束的请求。重定向沿用同一个编号，所以不能只加计数。
  const active = new Map();
  // Worker 脚本的结束事件不会发到页面；视频只读开头就停在那里。两种都不等。
  const endless = new Set();
  session.on("Network.requestWillBeSent", ({ requestId, request, type }) => {
    const file = new URL(request.url).pathname; active.set(requestId, file); if (type === "Media" || /\.worker-[\w-]+\.js$/.test(file)) endless.add(requestId);
    traffic.requests += 1; traffic.last = performance.now();
  });
  const done = ({ requestId, encodedDataLength = 0 }) => {
    if (!active.has(requestId)) return;
    const file = active.get(requestId); active.delete(requestId); traffic.last = performance.now(); traffic.transferred += encodedDataLength;
    if (/\.m?js$/.test(file)) { traffic.scripts += 1; traffic.scriptBytes += encodedDataLength; }
    if (file.startsWith("/api")) { traffic.api += 1; traffic.apiBytes += encodedDataLength; }
  };
  session.on("Network.loadingFinished", done); session.on("Network.loadingFailed", done);
  const metrics = async () => Object.fromEntries((await session.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
  const quiet = async (gap = 1000, limit = 60_000 * Math.max(1, patience / 2)) => {
    const until = performance.now() + limit, pending = () => [...active].filter(([id]) => !endless.has(id)).map(([, file]) => file);
    const waiting = () => pending().length > 0 || performance.now() - traffic.last < gap;
    while (performance.now() < until && waiting()) await page.waitForTimeout(50);
    if (waiting()) console.log(`等了 ${limit / 1000} 秒仍有请求没结束：${pending().slice(0, 5).join("、")}`);
    return performance.now() - gap;
  };
  /** 请求停了以后页面还可能在写本机缓存。等主线程真正空下来再测编辑器，否则量到的是启动。 */
  const rest = async (limit = 60_000 * patience) => {
    const until = performance.now() + limit;
    for (let before = (await metrics()).TaskDuration, now; performance.now() < until; before = now) {
      await page.waitForTimeout(1000); now = (await metrics()).TaskDuration;
      if (now - before < 0.1) return;
    }
    console.log(`等了 ${limit / 1000} 秒主线程仍没空下来`);
  };
  const heap = async () => { await session.send("HeapProfiler.collectGarbage"); await session.send("HeapProfiler.collectGarbage"); return Number(((await session.send("Runtime.getHeapUsage")).usedSize / 2 ** 20).toFixed(1)); };
  return { page, session, traffic, metrics, quiet, rest, heap };
}
const show = (name, value) => console.log(`${name.padEnd(22)} ${JSON.stringify(value)}`);

try {
  const { session: login } = await signIn(server.url, library.account);
  const newContext = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: "zh-CN" });
    await context.addInitScript(([token, refresh, version]) => { localStorage.setItem("nowen-token", token); if (refresh) localStorage.setItem("nowen-refresh-token", refresh); localStorage.setItem("i18nextLng", "zh-CN"); localStorage.setItem("nowen-seen-version", version); }, [login.token, login.refreshToken, result.environment.version]);
    await context.addInitScript(install);
    return context;
  };
  let main; // 编辑器、切换和列表共用的页面
  const openNote = (page, noteId) => page.evaluate(([id]) => window.dispatchEvent(new CustomEvent("nowen:open-note-link", { detail: { noteId: id, blockId: null, href: `note:${id}` } })), [noteId]);

  const text = async (id) => { const note = await (await fetch(`${server.url}/api/notes/${id}`, { headers: { authorization: `Bearer ${login.token}` } })).json(); return note.contentText.split("\n").at(-1).slice(-12); };
  /** 打开笔记，直到编辑器显示目标内容并完成一次绘制。 */
  const show_note = async (id, marker, target = main, limit = 60_000 * patience) => {
    const started = await target.evaluate(() => performance.now());
    await openNote(target, id);
    return await target.evaluate(([marker, started, timeout]) => new Promise((resolve, reject) => {
      const limit = performance.now() + timeout;
      const check = () => {
        const editor = [...document.querySelectorAll(".tiptap,.cm-content")].find((element) => element.offsetParent && element.textContent.includes(marker));
        if (editor) return requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - started)));
        if (performance.now() > limit) return reject(new Error(`没有打开：${marker}`));
        requestAnimationFrame(check);
      };
      check();
    }), [marker, started, limit]);
  };

  if (parts.has("startup")) {
    const collect = { cold: [], warm: [] };
    for (let index = 0; index < runs; index += 1) {
      const context = await newContext();
      for (const kind of ["cold", "warm"]) {
        const { page, traffic, metrics, quiet, heap } = await open(context), started = performance.now();
        await page.goto(server.url, { waitUntil: "commit" });
        await page.waitForFunction(() => window.__perf?.marks.treeReady, null, { timeout: 30_000 * patience });
        const usable = { ...traffic }, settled = (await quiet()) - started, all = await metrics();
        collect[kind].push(await page.evaluate(([usable, settled, all, total, heapMB]) => ({
          fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0, splashGone: window.__perf.marks.splashGone, treeReady: window.__perf.marks.treeReady, settled,
          blocking: window.__perf.longTasks.reduce((sum, [, duration]) => sum + Math.max(0, duration - 50), 0), longest: Math.max(0, ...window.__perf.longTasks.map(([, duration]) => duration)),
          script: all.ScriptDuration * 1000, scripts: usable.scripts, scriptKB: usable.scriptBytes / 1024, requests: total.requests, api: total.api, apiKB: total.apiBytes / 1024, commits: window.__perf.commits, nodes: document.querySelectorAll("*").length, heapMB,
        }), [usable, settled, all, traffic, await heap()]));
        if (args.shots && !index) await page.screenshot({ path: path.join(args.shots, `startup-${kind}.png`) });
        await page.close();
      }
      await context.close();
    }
    result.startup = Object.fromEntries(Object.entries(collect).map(([kind, list]) => [kind, Object.fromEntries(Object.keys(list[0]).map((key) => [key, stats(list.map((item) => item[key]))]))]));
    for (const kind of ["cold", "warm"]) show(`startup ${kind}`, Object.fromEntries(Object.entries(result.startup[kind]).map(([key, value]) => [key, value.p50])));
  }

  // 目录树一出现就接连打开没看过的笔记：这几秒后台正在把整份列表写进本机缓存。产品自己在 10 秒后报“加载超时”，算失败。
  if (parts.has("first-open")) {
    const picked = []; for (const id of library.sampleNotes.slice(0, 40)) { const marker = await text(id); if (marker.length >= 10 && !picked.some((item) => item.marker === marker)) picked.push({ id, marker }); if (picked.length === 10) break; }
    const times = [], worst = []; let timedOut = 0;
    for (let index = 0; index < runs; index += 1) {
      const fresh = await newContext(), { page: target } = await open(fresh), mine = [];
      await target.goto(server.url, { waitUntil: "commit" });
      await target.waitForFunction(() => window.__perf?.marks.treeReady, null, { timeout: 30_000 * patience });
      for (const { id, marker } of picked) { try { mine.push(await show_note(id, marker, target, 12_000)); } catch { timedOut += 1; mine.push(12_000); } await target.waitForTimeout(300); }
      times.push(...mine); worst.push(Math.max(...mine)); await fresh.close();
    }
    result.firstOpen = { ms: stats(times), worstPerStart: stats(worst), timedOut }; show("first open", result.firstOpen);
  }

  const context = await newContext(), tab = await open(context), { page, metrics, quiet, rest, heap } = tab;
  main = page;
  const pageErrors = []; page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(server.url); await page.waitForFunction(() => window.__perf?.marks.treeReady, null, { timeout: 30_000 * patience }); await quiet(); await rest();
  const plain = {}; for (const key of ["plainA", "plainB", "plainC"]) plain[key] = await text(library[key]);

  if (parts.has("editor")) {
    result.editor = {};
    for (const key of ["rich10k", "rich100k", "markdown100k", "complexRich"]) {
      const id = library[key], note = await (await fetch(`${server.url}/api/notes/${id}`, { headers: { authorization: `Bearer ${login.token}` } })).json();
      // 富文本和 Markdown 都用正文第一段认出笔记；富文本的标题行太短，几篇之间会重名。
      const marker = key === "complexRich" ? "混排 1" : (key === "markdown100k" ? note.content : note.contentText).split("\n").find((line) => line.length >= 12 && !line.startsWith("#")).slice(0, 12);
      const opened = [];
      for (let index = 0; index < 5; index += 1) { await show_note(library.plainA, plain.plainA); await quiet(300, 5_000); opened.push(await show_note(id, marker)); await quiet(300, 5_000); }
      const editor = page.locator(".tiptap[contenteditable=true],.cm-content[contenteditable=true]").filter({ visible: true }).first();
      await editor.focus(); await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End"); await page.waitForTimeout(400);
      const type = async (count) => {
        await page.evaluate(() => { window.__perf.keys = []; window.__perf.longTasks = []; window.__perf.commits = 0; window.__perf.rendered = 0; });
        const before = await metrics();
        for (let index = 0; index < count; index += 1) { await page.keyboard.press("a"); await page.waitForTimeout(60); }
        await page.waitForTimeout(100);
        const after = await metrics(), seen = await page.evaluate(() => ({ keys: window.__perf.keys, commits: window.__perf.commits, rendered: window.__perf.rendered, longTasks: window.__perf.longTasks.map(([, duration]) => duration) }));
        const each = (name) => Number(((after[name] - before[name]) * 1000 / count).toFixed(2));
        return { ...seen, cost: { taskMs: each("TaskDuration"), scriptMs: each("ScriptDuration"), layoutMs: each("LayoutDuration"), styleMs: each("RecalcStyleDuration") } };
      };
      await type(10); // 预热
      const timed = await type(60);
      await page.evaluate(() => { window.__perf.deep = true; }); const counted = await type(20); await page.evaluate(() => { window.__perf.deep = false; });
      const typed = await page.evaluate(() => [...document.querySelectorAll(".tiptap,.cm-content")].find((element) => element.offsetParent)?.textContent.match(/a{20,}/)?.[0].length ?? 0);
      result.editor[key] = { openMs: stats(opened), keyToPaintMs: stats(timed.keys), perKey: timed.cost, longTasks: timed.longTasks.length, commitsPerKey: Number((counted.commits / 20).toFixed(1)), componentsPerKey: Number((counted.rendered / 20).toFixed(1)), typed: typed === 90, nodes: await page.evaluate(() => document.querySelectorAll("*").length) };
      show(key, result.editor[key]);
      if (args.shots) await page.screenshot({ path: path.join(args.shots, `${key}.png`) });
      await quiet(1500, 15_000);
    }
  }

  if (parts.has("switch")) {
    const keys = ["plainA", "plainB", "plainC"], times = [], heaps = []; await show_note(library.plainA, plain.plainA); await quiet(500); heaps.push(await heap());
    await page.evaluate(() => { window.__perf.commits = 0; window.__perf.rendered = 0; }); tab.traffic.api = 0;
    for (let index = 1; index <= 100; index += 1) { const key = keys[index % 3]; times.push(await show_note(library[key], plain[key])); if (index % 25 === 0) { await quiet(300); heaps.push(await heap()); } }
    const requests = tab.traffic.api;
    await page.evaluate(() => { window.__perf.deep = true; window.__perf.commits = 0; window.__perf.rendered = 0; });
    for (let index = 101; index <= 112; index += 1) { const key = keys[index % 3]; await show_note(library[key], plain[key]); await page.waitForTimeout(250); }
    const seen = await page.evaluate(() => ({ commits: window.__perf.commits, rendered: window.__perf.rendered })); await page.evaluate(() => { window.__perf.deep = false; });
    result.switch = { openMs: stats(times), heapMB: heaps, apiPerSwitch: Number((requests / 100).toFixed(1)), commitsPerSwitch: Number((seen.commits / 12).toFixed(1)), componentsPerSwitch: Number((seen.rendered / 12).toFixed(0)) };
    show("switch x100", result.switch);
    await quiet(500);
    await page.evaluate(() => { window.__perf.deep = true; window.__perf.commits = 0; window.__perf.rendered = 0; }); tab.traffic.api = 0; await page.waitForTimeout(5000);
    result.idle = { seconds: 5, api: tab.traffic.api, ...(await page.evaluate(() => { window.__perf.deep = false; return { commits: window.__perf.commits, rendered: window.__perf.rendered }; })) };
    show("idle 5s", result.idle);
  }

  if (parts.has("list")) {
    const scrolled = await page.evaluate(async () => {
      const area = [...document.querySelectorAll("*")].filter((element) => element.scrollHeight > element.clientHeight + 200 && element.clientHeight > 200 && getComputedStyle(element).overflowY !== "visible" && element.querySelector("[data-knowledge-tree-icon]")).at(-1);
      if (!area) return null;
      const frames = []; let last = performance.now();
      for (let index = 0; index < 120; index += 1) { area.scrollTop += 120; await new Promise((resolve) => requestAnimationFrame(resolve)); const now = performance.now(); frames.push(now - last); last = now; }
      return { frames, height: area.scrollHeight, rows: area.querySelectorAll("[data-knowledge-tree-icon]").length };
    });
    if (scrolled) { result.treeScroll = { frameMs: stats(scrolled.frames), slowFrames: scrolled.frames.filter((frame) => frame > 25).length, scrollHeight: scrolled.height, mountedRows: scrolled.rows }; show("tree scroll", result.treeScroll); }
  }
  result.pageErrors = pageErrors; if (pageErrors.length) show("page errors", pageErrors);
} finally {
  await browser.close(); await server.stop(); fs.rmSync(data, { recursive: true, force: true });
}
if (args.out) fs.writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`);
