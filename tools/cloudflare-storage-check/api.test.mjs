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
    return { status: r.status, body: text && r.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text || null };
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
    const financeOverview = "/api/finance/overview?month=2026-11&includeAssets=true&today=2026-11-30";
    const privateReads = [
      "/api/me", "/api/tags", "/api/knowledge-tree/?workspaceId=personal",
      "/api/knowledge-tree/shared-with-me?workspaceId=personal", "/api/note-templates?workspaceId=personal",
      "/api/workspaces", "/api/notifications?unread=false&offset=0&limit=1", "/api/user-preferences",
      "/api/user-preferences/ai-profiles", "/api/ai/profiles/available?activeOnly=1",
      "/api/shares/status/batch", "/api/plugins/features", "/api/plugins/contributions", "/api/wechat-capture",
      "/api/shares?management=1&sort=updatedAt&order=desc&page=1&pageSize=20",
      "/api/mindmaps", "/api/mindmap-folders", "/api/task-calendar/feed", "/api/task-projects",
      "/api/task-dependencies", "/api/task-templates", "/api/tasks/stats/summary?timezone=America%2FLos_Angeles",
      "/api/task-reminders/overview?days=7", "/api/tasks?filter=history&timezone=America%2FLos_Angeles",
      "/api/habits?includeArchived=1&checkinDate=2026-11-30",
      "/api/habits/stats?includeArchived=1&checkinDate=2026-11-30",
      "/api/diary/timeline?limit=20", "/api/diary/stats", "/api/attachment-folders",
      "/api/finance/categories", financeOverview, "/api/finance/accounts",
    ];
    for (const path of privateReads) {
      const denied = await call(s, path, { headers: { "X-User-Id": login.body.user.id } });
      assert.equal(denied.status, 401, path);
      const result = await call(s, path, { headers: auth });
      assert.equal(result.status, 200, `${path}: ${JSON.stringify(result.body)}`);
    }
    const me = await call(s, "/api/me", { headers: { ...auth, "X-User-Id": "other-user" } });
    assert.equal(me.body.id, login.body.user.id);
    const profiles = await call(s, "/api/ai/profiles/available", { headers: auth });
    assert.equal(profiles.body.aiEnabled, false);
    for (const [path, code] of [
      ["/api/user-preferences/ai-reliable/ask", "AI_DISABLED"],
      ["/api/user-preferences/ai-profiles/synthetic/test", "AI_DISABLED"],
      ["/api/files/ai/search", "AI_DISABLED"],
      ["/api/tasks/synthetic/ai-breakdown", "AI_DISABLED"],
      ["/api/task-calendar/export-targets/synthetic/export-now", "STORAGE_EXTERNAL_EXPORT_DISABLED"],
    ]) {
      assert.equal((await call(s, path, json({}, {}))).status, 401);
      const disabled = await call(s, path, json(auth, {}));
      assert.equal(disabled.status, 503, path);
      assert.equal(disabled.body.code, code);
    }
    assert.equal((await call(s, "/api/tags?workspaceId=other-workspace", { headers: auth })).status, 403);
    for (const path of ["/api/mindmaps", "/api/tasks", "/api/habits", "/api/diary/timeline"]) {
      assert.equal((await call(s, path + "?workspaceId=other-workspace", { headers: auth })).status, 403, path);
    }
    assert.equal((await call(s, "/api/calendar/ics/invalid-calendar-token")).status, 404);
    const feed = await call(s, "/api/task-calendar/feed", json(auth, {}));
    assert.equal(feed.status, 200);
    const ics = await call(s, "/api/calendar/ics/" + feed.body.feed.token);
    assert.equal(ics.status, 200);
    assert.match(ics.body, /^BEGIN:VCALENDAR/);
    const attachmentFolder = await call(s, "/api/attachment-folders", json(auth, { name: "Cloudflare fixture folder" }));
    assert.equal(attachmentFolder.status, 201);
    const otherUser = await call(s, "/api/auth/register", json({}, { username: "cloudflare-reader", password: "synthetic-cloudflare-reader" }));
    assert.equal(otherUser.status, 201);
    const other = { headers: { authorization: `Bearer ${otherUser.body.token}`, "X-User-Id": login.body.user.id } };
    const otherFolders = await call(s, "/api/attachment-folders", other);
    assert.deepEqual(otherFolders.body.folders, []);
    const categories = await call(s, "/api/finance/categories", { headers: auth });
    assert.ok(categories.body.some(category => category.kind === "expense"));
    const account = await call(s, "/api/finance/accounts", json(auth, {
      name: "测试账户", type: "cash", initialBalanceCents: 5000,
    }));
    assert.equal(account.status, 201);
    const expense = await call(s, "/api/finance/transactions", json(auth, {
      type: "expense", accountId: account.body.id, amountCents: 125, occurredOn: "2026-11-30",
    }));
    assert.equal(expense.status, 201);
    const expensePath = "/api/finance/transactions/" + expense.body.transaction.id;
    assert.deepEqual((await call(s, "/api/finance/accounts", other)).body, []);
    assert.equal((await call(s, financeOverview, other)).body.netWorthCents, 0);
    assert.equal((await call(s, expensePath, { ...other, method: "DELETE" })).status, 404);
    assert.equal((await call(s, financeOverview, { headers: auth })).body.netWorthCents, 4875);
    const task = await call(s, "/api/tasks", json(auth, { title: "Cloudflare fixture task" }));
    assert.equal(task.status, 201);
    const map = await call(s, "/api/mindmaps", json(auth, { title: "Cloudflare fixture map" }));
    assert.equal(map.status, 201);
    const diary = await call(s, "/api/diary", json(auth, { contentText: "Cloudflare fixture diary" }));
    assert.equal(diary.status, 201);
    assert.equal((await call(s, "/api/tasks/" + task.body.id, other)).status, 404);
    assert.equal((await call(s, "/api/mindmaps/" + map.body.id, other)).status, 403);
    assert.deepEqual((await call(s, "/api/diary/timeline", other)).body.items, []);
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
    const persistedOverview = await call(s, financeOverview, { headers: auth2 });
    assert.equal(persistedOverview.body.netWorthCents, 4875);
    assert.equal(persistedOverview.body.monthSummary.expenseCents, 125);
    assert.equal((await call(s, expensePath, { method: "DELETE", headers: auth2 })).status, 200);
    assert.equal((await call(s, financeOverview, { headers: auth2 })).body.netWorthCents, 5000);
    const timeline = await call(s, "/api/diary/timeline", { headers: auth2 });
    assert.ok(timeline.body.items.some(item => item.id === diary.body.id));
    const tags = await call(s, "/api/tags?includeEmpty=true", { headers: auth2 });
    assert.ok(tags.body.some(t => t.id === tag.body.id));
    const read = await call(s, `/api/notes/${created.body.id}`, { headers: auth2 });
    assert.equal(read.status, 200);
    assert.equal(read.body.title, "云端 Ｎｏｗｅｎ 笔记");
    const foundAgain = await call(s, "/api/search?q=nowen", { headers: auth2 });
    assert.ok(foundAgain.body.some(r => r.id === created.body.id));
  } finally { await mf.dispose(); }
});
