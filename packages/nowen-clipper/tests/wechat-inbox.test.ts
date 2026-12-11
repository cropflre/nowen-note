import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { saveToWechatInbox } from "../src/lib/api";
import { canClipWechatArticle, extractWechatArticle } from "../src/lib/wechat-article";
import { getClipDestination, type NowenClipperConfig } from "../src/lib/storage";

test("extracts only rendered WeChat article content and strips account session parameters", () => {
  const doc = new JSDOM(`
    <head>
      <title>普通标题</title>
      <style>.hidden-in-article { display: none }</style>
      <link rel="canonical" href="https://mp.weixin.qq.com/s?__biz=YWJjZA%3D%3D&amp;mid=2&amp;idx=1&amp;key=private_value">
    </head>
    <body>
      <h1 id="activity-name"> 微信文章 </h1><a id="js_name">示例公众号</a>
      <main id="js_content">
        <p id="tracking-id" onclick="handleClick()">正常打开的正文</p>
        <img src="data:image/gif;base64,placeholder" data-src="https://mmbiz.qpic.cn/example?wx_fmt=png" />
        <a href="https://example.com/doc?foo=abc&amp;pass_ticket=private_value">原始资料</a>
        <script>window.secret='private_value'</script>
        <!-- private_value -->
        <input value="private_value" /><iframe src="https://example.com/private_value"></iframe>
        <p style="display:none">private_value</p>
        <p class="hidden-in-article">private_value</p>
      </main>
      <footer>其他文章和账号设置</footer>
    </body>
  `, { url: "https://mp.weixin.qq.com/s/ShortClip?click_id=7&uin=private_value" }).window.document;
  assert.equal(canClipWechatArticle(doc), true);
  const article = extractWechatArticle(doc);
  assert.ok(article);
  assert.equal(article.title, "微信文章");
  assert.equal(article.accountName, "示例公众号");
  assert.equal(article.accountId, "YWJjZA==");
  assert.equal(article.url, "https://mp.weixin.qq.com/s?__biz=YWJjZA%3D%3D&mid=2&idx=1");
  assert.equal(article.shortUrl, "https://mp.weixin.qq.com/s/ShortClip");
  assert.match(article.html, /正常打开的正文/);
  assert.match(article.html, /src="https:\/\/mmbiz\.qpic\.cn\/example\?wx_fmt=png"/);
  assert.match(article.html, /href="https:\/\/example\.com\/doc\?foo=abc"/);
  assert.doesNotMatch(article.html, /private_value|tracking-id|onclick|iframe|其他文章和账号设置/);
});

test("declines verification pages, hidden articles and articles on other sites", () => {
  const html = '<title>文章</title><div id="js_content"><p>公众号正文</p></div>';
  const cases = [
    { url: "https://mp.weixin.qq.com/s/Short", body: html + '<form action="/mp/secitptpage"><input /></form>' },
    { url: "https://mp.weixin.qq.com/s/Short", body: `<div style="visibility:hidden">${html}</div>` },
    { url: "https://example.com/s/Short", body: html },
    { url: "https://mp.weixin.qq.com/s/Short", body: "<title>环境异常</title><p>请完成验证后继续访问</p>" },
  ];
  for (const { url, body } of cases) {
    const doc = new JSDOM(body, { url }).window.document;
    assert.equal(canClipWechatArticle(doc), false);
    assert.equal(extractWechatArticle(doc), null);
  }
});

const article = { url: "https://mp.weixin.qq.com/s/Short", title: "文章", html: "<p>正文</p>" };
const saved = { note: { id: "note-1", title: "文章", notebookId: "inbox" }, duplicate: true };

test("retains case-sensitive destination and account identity before sending article HTML", () => {
  const config = { serverUrl: "https://note.example.test/Profile/", userId: "A", username: "" };
  assert.notEqual(getClipDestination(config), getClipDestination({ ...config, serverUrl: "https://note.example.test/profile/" }));
  assert.notEqual(getClipDestination(config), getClipDestination({ ...config, userId: "a" }));
});

test("posts article HTML to the configured account's WeChat inbox", async (t) => {
  const cfg = { serverUrl: "https://note.example.test/", token: "remote-session" } as NowenClipperConfig;
  const send = t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(input, "https://note.example.test/api/wechat-capture/clip");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer remote-session");
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), article);
    return Response.json(saved);
  });
  assert.deepEqual(await saveToWechatInbox(cfg, article), saved);
  assert.equal(send.mock.callCount(), 1);
});

test("requires an active Nowen login before transmitting the article body", async (t) => {
  const cfg = { serverUrl: "", token: "" } as NowenClipperConfig;
  const send = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  await assert.rejects(() => saveToWechatInbox(cfg, article), /请登录 Nowen 服务器/);
  await assert.rejects(() => saveToWechatInbox({ ...cfg, serverUrl: "https://note.example.test" }, article), /请登录 Nowen 服务器/);
  assert.equal(send.mock.callCount(), 0);
});
