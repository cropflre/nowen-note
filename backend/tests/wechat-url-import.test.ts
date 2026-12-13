import assert from "node:assert/strict";
import dns from "node:dns";
import test from "node:test";
import { closeDb, getDb } from "../src/db/schema";
import { createKnowledgeChild } from "../src/services/knowledgeTree";
import { createProfile, switchActiveProfile } from "../src/sync/profile";
import { ensureDevice } from "../src/sync/device";
import { listPendingMutations } from "../src/sync/outbox";

test("公众号文章 URL 导入", async (t) => {
  const db = getDb();
  t.after(() => closeDb());
  for (const user of ["alice", "bob"]) {
    db.prepare("INSERT INTO users(id, username, passwordHash) VALUES (?, ?, 'unused')").run(user, user);
  }
  // 路由在模块初始化时捕获 DNS 函数，测试不依赖外网。
  t.mock.method(dns, "resolve4", (_: string, done: Function) => done(null, ["93.184.216.34"]));
  t.mock.method(dns, "resolve6", (_: string, done: Function) => done(null, []));
  const { default: app } = await import("../src/routes/url-import");
  const url = "https://mp.weixin.qq.com/s/public";
  const post = (body: object, user = "alice") => app.request("/", {
    method: "POST", headers: { "X-User-Id": user, "Content-Type": "application/json" },
    body: JSON.stringify({ url, ...body }),
  });
  const page = '<h1 id="activity-name">示例</h1><div id="js_content"><p>文章正文</p></div>';
  let html = page;
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response(html));
  const count = () => db.prepare("SELECT count(*) FROM notes").pluck().get();

  await t.test("公众号导入识别微信验证页且不写空笔记 (DCC-002)", async () => {
    const before = count();
    html = '<h1>环境异常</h1><a id="js_verify">去验证</a><div id="js_content"></div>';
    const result = await post({ parentId: null });
    assert.equal(result.status, 400);
    assert.equal((await result.json()).code, "WECHAT_ARTICLE_UNAVAILABLE");
    assert.equal(count(), before);
  });

  await t.test("公众号长页面可直接导入根目录和根笔记下并保留正文 (DCC-002)", async () => {
    const profile = createProfile(db, { name: "测试", serverUrl: "http://sync.test" });
    switchActiveProfile(db, profile.id);
    db.prepare("UPDATE sync_profiles SET bootstrapStatus='ready', bootstrapReadyAt=datetime('now') WHERE id=?").run(profile.id);
    ensureDevice(db, { profileId: profile.id, platform: "win32" });
    html = "<script>" + " ".repeat(5 * 1024 * 1024) + "</script>" + page;
    const root = await post({ parentId: null, url: url + "?key=private&scene=3" });
    assert.equal(root.status, 201);
    const { noteId } = await root.json();
    assert.equal(fetchMock.mock.calls.at(-1)?.arguments[0], url);
    html = page;
    const child = await post({ parentId: "note:" + noteId });
    assert.equal(child.status, 201);
    const childId = (await child.json()).noteId;
    for (const id of [noteId, childId]) {
      const row = db.prepare(`SELECT n.content,n.contentFormat,k.parentId FROM notes n
        JOIN knowledge_tree_nodes k ON k.id='note:' || n.id WHERE n.id=?`).get(id) as any;
      assert.equal(row.parentId, id === noteId ? null : "note:" + noteId);
      assert.equal(row.contentFormat, "html");
      assert.match(row.content, /文章正文/);
      assert.doesNotMatch(row.content, /private|script/);
      const queued = listPendingMutations(db, 100, profile.id).filter((item) => item.entityId === id && item.entityType === "note");
      assert.equal(JSON.parse(queued.at(-1)!.payload as string).content, row.content);
    }
  });

  await t.test("公众号导入拒绝无权目录和混用目标且不留笔记 (DCC-006)", async () => {
    html = page;
    const folder = createKnowledgeChild({ actorUserId: "bob", parentId: null, workspaceId: null, nodeType: "folder", title: "个人" });
    const before = count();
    assert.equal((await post({ parentId: folder.id })).status, 403);
    assert.equal((await post({ notebookId: folder.resourceId })).status, 403);
    assert.equal((await post({ notebookId: folder.resourceId, parentId: null })).status, 400);
    db.prepare("INSERT INTO notebook_passwords(notebookId, passwordHash) VALUES (?, 'unused')").run(folder.resourceId);
    assert.equal((await post({ parentId: folder.id }, "bob")).status, 403);
    assert.equal(count(), before);
  });

  await t.test("旧版按笔记本和自动建目录的导入仍保存 HTML，图片失败保留正文", async () => {
    html = page.replace("</div>", '<img data-src="https://mmbiz.qpic.cn/image"></div>');
    fetchMock.mock.mockImplementation(async (input: string) => input === url ? new Response(html) : new Response(null, { status: 404 }));
    const first = await post({});
    assert.equal(first.status, 201);
    const { notebookId, images } = await first.json();
    assert.ok(notebookId);
    assert.deepEqual(images, { downloaded: 0, failed: 1 });
    const second = await post({ notebookId });
    assert.equal(second.status, 201);
    const note = db.prepare("SELECT notebookId, contentFormat, content FROM notes WHERE id=?").get((await second.json()).noteId) as any;
    assert.equal(note.notebookId, notebookId);
    assert.equal(note.contentFormat, "html");
    assert.match(note.content, /文章正文/);
  });
});
