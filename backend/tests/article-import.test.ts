import assert from "node:assert/strict";
import test from "node:test";
import dns from "node:dns/promises";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { extractArticle, importArticleUrl, prepareWechatArticleSnapshot, saveWechatArticleSnapshot } from "../src/services/article-import.js";
import { securePublicFetch } from "../src/plugins/secureRegistryFetch.js";
import { getDb, closeDb } from "../src/db/schema.js";
import { HostApiBroker } from "../src/plugins/hostApiBroker.js";
import { PluginRegistry } from "../src/plugins/registry.js";
import { PluginPermissions } from "../src/plugins/permissions.js";
import { parsePluginManifest } from "../src/plugins/manifest.js";

test.after(() => closeDb());
test.afterEach(() => test.mock.restoreAll());
const html = `<html><head><title>Public article</title></head><body><article><h1>Public article</h1><p>${"Readable article text. ".repeat(50)}</p><img src="/photo.png" onerror="alert(1)"><script>evil()</script><a href="javascript:evil()">link</a></article></body></html>`;

function transport(responses: Array<{ status?: number; body?: string | Buffer; headers?: Record<string, string> }>) {
  test.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }] as any);
  const requests: Array<{ url: string; options: any }> = [];
  test.mock.method(https, "request", ((url: URL, options: any, callback: any) => {
    requests.push({ url: url.href, options });
    const fixture = responses.shift()!;
    const outgoing = new EventEmitter() as any;
    outgoing.end = () => queueMicrotask(() => {
      const incoming = Readable.from([Buffer.from(fixture.body ?? "")]) as any;
      incoming.statusCode = fixture.status ?? 200;
      incoming.headers = fixture.headers ?? { "content-type": "text/html" };
      callback(incoming);
    });
    outgoing.destroy = (error: Error) => outgoing.emit("error", error);
    return outgoing;
  }) as any);
  return requests;
}

test("generic Readability and WeChat extraction remove executable markup and resolve images", () => {
  const result = extractArticle(html, "https://example.com/path");
  assert.equal(result.title, "Public article");
  assert.match(result.content, /https:\/\/example.com\/photo.png/);
  assert.doesNotMatch(result.content, /evil|onerror|javascript:/);
  const wechat = extractArticle('<h1 id="activity-name">微信标题</h1><div id="js_content"><div><p>微信正文</p></div><img data-src="https://mmbiz.qpic.cn/a.png"></div>', "https://mp.weixin.qq.com/s/123");
  assert.equal(wechat.title, "微信标题");
  assert.match(wechat.content, /微信正文/);
  assert.match(wechat.content, /src="https:\/\/mmbiz/);
});

test("WeChat verification and unavailable pages never fall back to generic article extraction", () => {
  const verification = '<html><body><h1>环境异常</h1><a id="js_verify">去验证</a></body></html>';
  for (const url of ["https://mp.weixin.qq.com/s/public", "https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha"]) {
    assert.throws(() => extractArticle(verification, url), (error: any) => error.code === "CAPTURE_EXTRACTION_FAILED" && error.message.includes("完成访问验证"));
  }
  assert.throws(() => extractArticle(html, "https://mp.weixin.qq.com/s/deleted"), { code: "CAPTURE_EXTRACTION_FAILED" });
  assert.throws(() => extractArticle('<script>var selector="js_content";</script>', "https://mp.weixin.qq.com/s/unavailable"), { code: "CAPTURE_EXTRACTION_FAILED" });
});

test("capture transport rejects private addresses and credential/non-HTTPS URLs", async () => {
  for (const url of ["http://example.com", "https://127.0.0.1", "https://[::1]", "https://169.254.169.254", "https://u:p@example.com", "file:///tmp/a"]) await assert.rejects(securePublicFetch(url, 1024), { code: "REGISTRY_URL_DENIED" });
  test.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.2", family: 4 }] as any);
  await assert.rejects(securePublicFetch("https://public.example", 1024), { code: "REGISTRY_URL_DENIED" });
});

test("transport pins DNS to the socket and rechecks every redirect", async () => {
  const requests = transport([{ status: 302, headers: { location: "https://127.0.0.1/private" } }]);
  await assert.rejects(securePublicFetch("https://example.com/article", 1024), { code: "REGISTRY_URL_DENIED" });
  assert.equal(requests.length, 1);
  let pinned: any;
  requests[0].options.lookup("changed.example", {}, (_error: any, address: string) => { pinned = address; });
  assert.equal(pinned, "93.184.216.34");
  assert.equal(requests[0].options.rejectUnauthorized, true);
});

test("transport rejects streamed responses over budget", async () => {
  transport([{ body: "x".repeat(1025) }]);
  await assert.rejects(securePublicFetch("https://example.com/article", 1024), { code: "REGISTRY_PAYLOAD_TOO_LARGE" });
});

test("capture requires permission and destination ACL before any network access", async () => {
  const db = getDb();
  db.prepare("INSERT INTO users(id,username,passwordHash) VALUES ('capture-user','capture-user','unused')").run();
  db.prepare("INSERT INTO users(id,username,passwordHash) VALUES ('other-user','other-user','unused')").run();
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('private-book','other-user','Private')").run();
  const context = { executionId: "test", pluginId: "test.capture", actionId: "capture", userId: "capture-user", workspaceId: null };
  await assert.rejects(importArticleUrl(context, { url: "https://example.com", notebookId: "private-book" }), { code: "RESOURCE_FORBIDDEN" });
  const manifest = parsePluginManifest({ id: "test.capture", publisher: "test", name: "Capture", description: "", version: "1.0.0", apiVersion: 2, engines: { nowen: ">=1.5.0" }, categories: ["capture"], repository: "https://example.com/repo", license: "MIT", runtime: "sandbox-js", main: "index.js", permissions: ["capture:write"], actions: [{ id: "capture", name: "Capture" }] });
  new PluginRegistry().upsert({ manifest, source: "package", trustLevel: "community", status: "enabled", checksum: "test", installedPath: "/tmp", installedBy: "capture-user" });
  const permissions = new PluginPermissions(); permissions.initialize(manifest);
  await assert.rejects(new HostApiBroker().call(context, { callId: "test", method: "capture.importUrl", args: { url: "https://example.com", notebookId: "private-book" } }), { code: "PLUGIN_PERMISSION_DENIED" });
});

test("capture uses canonical note/tag writes and stores local images without remote media", async () => {
  const db = getDb();
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('capture-book','capture-user','Capture')").run();
  const image = Buffer.from("89504e470d0a1a0a00000000", "hex");
  transport([{ body: html }, { body: image, headers: { "content-type": "image/png" } }]);
  const note = await importArticleUrl({ executionId: "capture", pluginId: "test.capture", actionId: "capture", userId: "capture-user", workspaceId: null }, { url: "https://example.com/article", notebookId: "capture-book", tags: ["微信"], comment: "<script>comment</script>" });
  assert.equal(note.imagesImported, 1);
  const stored = db.prepare("SELECT content,version FROM notes WHERE id=?").get(note.id) as any;
  assert.match(stored.content, /src="\/api\/attachments\//);
  assert.doesNotMatch(stored.content, /src="https:|<script>/);
  assert.match(stored.content, /&lt;script&gt;comment/);
  assert.ok(db.prepare("SELECT id FROM knowledge_tree_nodes WHERE resourceId=?").get(note.id));
  assert.equal((db.prepare("SELECT count(*) n FROM note_tags WHERE noteId=?").get(note.id) as any).n, 1);
});

test("a redirected WeChat verification page writes no note, tree node, tag, or attachment", async () => {
  const db = getDb(), count = (table: string) => (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
  const tables = ["notes", "knowledge_tree_nodes", "tags", "attachments"];
  const before = tables.map(count);
  transport([
    { status: 302, headers: { location: "/mp/wappoc_appmsgcaptcha?challenge=private-challenge" } },
    { body: '<html><body><div id="tips">环境异常</div><a id="js_verify">去验证</a></body></html>' },
  ]);
  await assert.rejects(importArticleUrl({ executionId: "capture-verification", pluginId: "test.capture", actionId: "capture", userId: "capture-user", workspaceId: null }, { url: "https://mp.weixin.qq.com/s/public", notebookId: "capture-book", tags: ["verification-not-imported"] }), (error: any) => error.code === "CAPTURE_EXTRACTION_FAILED" && error.message.includes("完成访问验证") && !error.message.includes("private-challenge"));
  assert.deepEqual(tables.map(count), before);
});

test("WeChat URL capture reports the public account and strips reading-session parameters", async () => {
  const page = '<h1 id="activity-name">标题</h1><span id="js_name">公众号示例</span><div id="js_content"><p>微信正文</p>'
    + '<a href="https://mp.weixin.qq.com/s/other?key=hidden">相关阅读</a></div>'
    + '<script>var biz = "MzA2ODQ1MDc1Mw==";</script>';
  transport([{ body: page }]);
  const result = await importArticleUrl(
    { executionId: "weixin-source", pluginId: "test.capture", actionId: "capture", userId: "capture-user", workspaceId: null },
    { url: "https://mp.weixin.qq.com/s/link?key=private", notebookId: "capture-book" },
  );
  assert.equal(result.accountName, "公众号示例");
  assert.equal(result.accountId, "MzA2ODQ1MDc1Mw==");
  const row = getDb().prepare("SELECT content FROM notes WHERE id=?").get(result.id) as { content: string };
  assert.match(row.content, /https:\/\/mp\.weixin\.qq\.com\/s\/link/);
  assert.doesNotMatch(row.content, /key=|hidden|private/);
});

const directContext = { executionId: "wechat-snapshot", pluginId: "test.capture", actionId: "capture", userId: "capture-user", workspaceId: null };
const directUrl = "https://mp.weixin.qq.com/s?__biz=MzA2ODQ1MDc1Mw%3D%3D&mid=123&idx=1&key=private#fragment";

test("WeChat browser snapshots reject verification and invalid pages while removing active markup", () => {
  const snapshot = prepareWechatArticleSnapshot({
    url: directUrl, title: "浏览器剪藏", accountName: " 公众号示例 ", accountId: "unrelated-account",
    html: '<p onload="executeMarkup()">文章正文</p><script>executeMarkup()</script>'
      + '<a href="javascript:executeMarkup()">链接</a><a href="/mp/profile_ext?key=secret">其他内容</a>',
  });
  assert.equal(snapshot.url, "https://mp.weixin.qq.com/s?__biz=MzA2ODQ1MDc1Mw%3D%3D&mid=123&idx=1");
  assert.equal(snapshot.accountName, "公众号示例");
  assert.equal(snapshot.accountId, "MzA2ODQ1MDc1Mw==");
  assert.match(snapshot.content, /文章正文/);
  assert.doesNotMatch(snapshot.content, /executeMarkup|onload|javascript:|key=|secret/);

  for (const html of ["", "<script>hidden()</script>", '<a id="js_verify">去验证</a>']) {
    assert.throws(() => prepareWechatArticleSnapshot({ url: directUrl, title: "标题", html }), { code: "CAPTURE_EXTRACTION_FAILED" });
  }
  assert.throws(() => prepareWechatArticleSnapshot({ url: "https://example.com/s/test", title: "标题", html: "<p>正文</p>" }), { code: "INVALID_ARTICLE_URL" });
  assert.throws(() => prepareWechatArticleSnapshot({ url: directUrl, title: "标题", html: "文".repeat(200_000) }), { code: "CAPTURE_TOO_LARGE" });
});

test("WeChat browser snapshots write exact note identity and keep text when an image fails (DCC-002)", async () => {
  const snapshot = prepareWechatArticleSnapshot({
    url: directUrl, title: "来自当前网页",
    html: '<p>浏览器可见正文</p><img data-src="https://mmbiz.qpic.cn/a.png"><img src="https://mmbiz.qpic.cn/unavailable.png">',
  });
  const requests = transport([
    { body: Buffer.from("89504e470d0a1a0a00000000", "hex"), headers: { "content-type": "image/png" } },
    { status: 404 },
  ]);
  const noteId = "24ea2cb1-3071-41eb-a67a-8eb28c7450c1";
  const created = await saveWechatArticleSnapshot(directContext, snapshot, "capture-book", noteId);
  assert.equal(created.id, noteId);
  assert.equal(created.notebookId, "capture-book");
  assert.equal(created.imagesImported, 1);
  assert.equal(created.imagesSkipped, 1);
  assert.deepEqual(requests.map((entry) => entry.url).sort(), ["https://mmbiz.qpic.cn/a.png", "https://mmbiz.qpic.cn/unavailable.png"]);
  const row = getDb().prepare("SELECT content FROM notes WHERE id=?").get(noteId) as { content: string };
  assert.match(row.content, /浏览器可见正文/);
  assert.match(row.content, /src="\/api\/attachments\//);
  assert.match(row.content, /mp\.weixin\.qq\.com\/s\?__biz=/);
  assert.doesNotMatch(row.content, /key=|unavailable|mmbiz\.qpic\.cn/);
  assert.ok(getDb().prepare("SELECT id FROM knowledge_tree_nodes WHERE resourceId=?").get(noteId));
  const repeated = prepareWechatArticleSnapshot({ url: directUrl, title: "再次请求", html: "<p>不覆盖正文</p>" });
  await assert.rejects(saveWechatArticleSnapshot(directContext, repeated, "capture-book", noteId), { code: "NOTE_ID_CONFLICT" });
  assert.deepEqual(getDb().prepare("SELECT content FROM notes WHERE id=?").get(noteId), row);
});

test("WeChat browser snapshots deny foreign destinations and recheck authorization after downloading media (DCC-006)", async () => {
  const noteId = "a64b44ab-10c3-4b42-9c1a-a1b4df9cacd0";
  const snapshot = prepareWechatArticleSnapshot({ url: directUrl, title: "标题", html: '<p>正文</p><img src="https://mmbiz.qpic.cn/denied.png">' });
  const requests = transport([{ status: 404 }]);
  await assert.rejects(saveWechatArticleSnapshot(directContext, snapshot, "private-book", noteId), { code: "RESOURCE_FORBIDDEN" });
  assert.equal(requests.length, 0);
  await assert.rejects(saveWechatArticleSnapshot(directContext, snapshot, "capture-book", noteId, () => {
    assert.equal(requests.length, 1);
    throw new Error("账号授权已变更");
  }), /账号授权已变更/);
  assert.equal(getDb().prepare("SELECT id FROM notes WHERE id=?").get(noteId), undefined);
});

test("WeChat browser snapshots save the images of an image-only article or report the failure before creating a note", async () => {
  const noteId = "abedbe17-4012-47b1-a387-7a72f399e1ae";
  const snapshot = prepareWechatArticleSnapshot({
    url: directUrl, title: "图片文章",
    html: '<img src="https://mmbiz.qpic.cn/image-only.png">',
  });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aGkAAAAASUVORK5CYII=";
  transport([{ status: 404 }, { body: Buffer.from(png, "base64"), headers: { "content-type": "image/png" } }]);
  await assert.rejects(saveWechatArticleSnapshot(directContext, snapshot, "capture-book", noteId), /当前文章的图片无法读取/);
  assert.equal(getDb().prepare("SELECT id FROM notes WHERE id=?").get(noteId), undefined);
  const result = await saveWechatArticleSnapshot(directContext, snapshot, "capture-book", noteId);
  assert.equal(result.imagesImported, 1);
  const saved = getDb().prepare("SELECT content FROM notes WHERE id=?").get(noteId) as { content: string };
  assert.match(saved.content, /src="(?:\/api\/attachments\/|data:image\/png;base64,)/);
});
