/**
 * Chromium 中升级合成 v2 IndexedDB 缓存，读取详情、首屏及下一页。
 * 在仓库根目录运行 node scripts/performance/offline-list.mjs --notes 50000
 */
import path from "node:path";
import { createRequire } from "node:module";
import { environment, options, stats } from "./lib.mjs";

const args = options({ root: process.cwd(), notes: "50000" });
const root = path.resolve(args.root);
const count = Number(args.notes);
if (!Number.isSafeInteger(count) || count < 300) throw new Error("--notes 至少为 300");
const frontend = path.join(root, "frontend");
const require = createRequire(path.join(frontend, "package.json"));
const { chromium } = require("playwright");
const { build } = require("esbuild");
const bundle = await build({
  absWorkingDir: frontend, entryPoints: ["src/lib/localStore.ts"], bundle: true,
  format: "iife", globalName: "cache", write: false, alias: { "@": path.join(frontend, "src") },
  define: { "import.meta.env.DEV": "false" },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("https://offline.test");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async (size) => {
    const old = await new Promise((resolve, reject) => {
      const request = indexedDB.open("nowen-cache-v2-https___offline_test-alice", 2);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("notes", { keyPath: "id" });
        store.createIndex("by-notebook", "notebookId");
        store.createIndex("by-trashed", "isTrashed");
        store.createIndex("by-updated", "updatedAt");
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    const body = "文".repeat(2500);
    const template = {
      userId: "alice", notebookId: "book", title: "合成笔记", content: body, contentText: body,
      version: 1, workspaceId: null, isTrashed: 0, createdAt: "2026-12-01", updatedAt: "2026-12-02",
    };
    for (let start = 0; start < size; start += 500) {
      const tx = old.transaction("notes", "readwrite");
      const store = tx.objectStore("notes");
      for (let i = start; i < Math.min(size, start + 500); i++) {
        store.put({ ...template, id: String(i).padStart(8, "0"), isPinned: Number(i < 30) });
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
    }
    old.close();
    const start = performance.now();
    window.cache.setCurrentUser("alice");
    const note = await window.cache.getNote("00000000");
    const upgradeMs = Math.round(performance.now() - start);
    if (note?.content !== body) throw new Error("升级后正文不一致");
    const query = { workspace: "personal", sortBy: "updatedAt", sortOrder: "desc", pinnedFirst: true, size: 150 };
    const samples = [];
    let first;
    for (let i = 0; i < 20; i++) {
      const begun = performance.now();
      first = await window.cache.getCachedNotePage(query);
      samples.push(performance.now() - begun);
      if (first.items.length !== 150 || !first.nextCursor) throw new Error("首页不完整");
    }
    const second = await window.cache.getCachedNotePage(query, first.nextCursor);
    const ids = [...first.items, ...second.items].map((row) => row.id);
    if (new Set(ids).size !== 300 || first.items.slice(0, 30).some((row) => !row.isPinned)) {
      throw new Error("分页重复、漏项或置顶顺序有误");
    }
    return { upgradeMs, samples, unique: ids.length };
  }, count);
  console.log(JSON.stringify({
    kind: "offline", environment: { ...environment(root), browser: browser.version() },
    library: { notes: count }, upgradeMs: result.upgradeMs, firstPage: stats(result.samples), unique: result.unique,
  }, null, 2));
} finally {
  await browser.close();
}
