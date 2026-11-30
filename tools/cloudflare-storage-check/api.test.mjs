import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const here = fileURLToPath(new URL(".", import.meta.url));

test("真实路由在 workerd DO 中：登录、建笔记、搜索、重启后仍可读", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nowen-api-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = join(dir, "worker.mjs");
  execFileSync(join(here, "build-fixture.sh"), ["api-fixture.ts", bundle]);
  const contents = await readFile(bundle, "utf8");
  const create = () => new Miniflare({
    modules: [{ type: "ESModule", path: "worker.mjs", contents }],
    compatibilityDate: "2026-07-30", compatibilityFlags: ["nodejs_compat"],
    bindings: { JWT_SECRET: "test-only-secret-at-least-16-chars" },
    durableObjects: { A: { className: "ApiFixture", useSQLite: true } },
    durableObjectsPersist: join(dir, "p"),
  });
  const stubOf = async mf => { const ns = await mf.getDurableObjectNamespace("A"); return ns.get(ns.idFromName("main")); };
  const call = async (stub, path, init) => {
    const r = await stub.fetch("http://x" + path, init);
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const json = (headers, body) => ({ method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });

  let mf = create();
  try {
    let s = await stubOf(mf);
    const bad = await call(s, "/api/auth/login", json({}, { username: "admin", password: "wrong" }));
    assert.equal(bad.status, 401);
    assert.equal((await call(s, "/api/notebooks")).status, 401);
    assert.equal((await call(s, "/api/health", { method: "HEAD" })).status, 200);
    assert.equal((await call(s, "/api/settings")).body.site_title, "nowen-note");
    assert.equal((await call(s, "/api/version")).status, 200);

    const login = await call(s, "/api/auth/login", json({}, { username: "admin", password: "admin123" }));
    assert.equal(login.status, 200);
    const auth = { authorization: `Bearer ${login.body.token}` };
    const privateReads = [
      "/api/me", "/api/tags", "/api/knowledge-tree/?workspaceId=personal",
      "/api/knowledge-tree/shared-with-me?workspaceId=personal", "/api/note-templates?workspaceId=personal",
      "/api/workspaces", "/api/notifications?unread=false&offset=0&limit=1", "/api/user-preferences",
      "/api/user-preferences/ai-profiles", "/api/ai/profiles/available?activeOnly=1",
      "/api/shares/status/batch", "/api/plugins/features", "/api/plugins/contributions", "/api/wechat-capture",
    ];
    for (const path of privateReads) {
      const denied = await call(s, path, { headers: { "X-User-Id": login.body.user.id } });
      assert.equal(denied.status, 401, path);
      const result = await call(s, path, { headers: auth });
      assert.equal(result.status, 200, `${path}: ${JSON.stringify(result.body)}`);
    }
    const me = await call(s, "/api/me", { headers: { ...auth, "X-User-Id": "other-user" } });
    assert.equal(me.body.id, login.body.user.id);
    assert.equal((await call(s, "/api/tags?workspaceId=other-workspace", { headers: auth })).status, 403);
    const welcomePath = "/api/onboarding/welcome";
    assert.equal((await call(s, welcomePath, json({}, { language: "zh-CN" }))).status, 401);
    const welcome = await call(s, welcomePath, json(auth, { language: "zh-CN" }));
    assert.equal(welcome.status, 200, JSON.stringify(welcome.body));
    const notebooks = (await call(s, "/api/notebooks", { headers: auth })).body;
    const notebookId = notebooks[0].id;
    const tag = await call(s, "/api/tags", json(auth, { name: "Cloudflare 标签回归" }));
    assert.equal(tag.status, 201, JSON.stringify(tag.body));

    const created = await call(s, "/api/notes", json(auth, {
      notebookId, title: "云端 Ｎｏｗｅｎ 笔记", content: "{\"type\":\"doc\",\"content\":[]}", contentText: "测试正文",
    }));
    assert.equal(created.status, 201);
    const found = await call(s, "/api/search?q=nowen", { headers: auth });
    assert.equal(found.status, 200);
    assert.ok(found.body.some(r => r.id === created.body.id), "全角标题应被半角关键词搜到");

    await mf.dispose();
    mf = create();
    s = await stubOf(mf);
    const again = await call(s, "/api/auth/login", json({}, { username: "admin", password: "admin123" }));
    assert.equal(again.status, 200);
    const auth2 = { authorization: `Bearer ${again.body.token}` };
    const tags = await call(s, "/api/tags?includeEmpty=true", { headers: auth2 });
    assert.ok(tags.body.some(t => t.id === tag.body.id));
    const read = await call(s, `/api/notes/${created.body.id}`, { headers: auth2 });
    assert.equal(read.status, 200);
    assert.equal(read.body.title, "云端 Ｎｏｗｅｎ 笔记");
    const foundAgain = await call(s, "/api/search?q=nowen", { headers: auth2 });
    assert.ok(foundAgain.body.some(r => r.id === created.body.id));
  } finally { await mf.dispose(); }
});
