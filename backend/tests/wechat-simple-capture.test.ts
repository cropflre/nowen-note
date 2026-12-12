import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import dns from "node:dns/promises";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { getDb, closeDb } from "../src/db/schema.js";
import { getPluginService } from "../src/plugins/pluginService.js";
import { parsePluginManifest } from "../src/plugins/manifest.js";
import { WorkflowRunner } from "../src/automation/workflowRunner.js";
import { initAuditTables } from "../src/services/audit.js";
import { createWechatCaptureRouter } from "../src/routes/wechat-capture.js";
const directory = path.resolve("../examples/plugins/wechat-capture");
const manifest = parsePluginManifest(JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8")));
const app = createWechatCaptureRouter();
const request = (url: string, method = "GET", body?: unknown, user = "simple-alice") => app.request(url, { method, headers: { "X-User-Id": user, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test("parameter-free WeChat capture", async (t) => {
  const db = getDb(); initAuditTables(); const service = getPluginService();
  for (const id of ["simple-alice", "simple-bob"]) db.prepare("INSERT INTO users(id,username,passwordHash,role) VALUES (?,?,?,'user')").run(id, id, "unused");
  service.registry.upsert({ manifest, source: "package", trustLevel: "community", status: "enabled", checksum: "simple-fixture", installedPath: directory, installedBy: "simple-alice" });
  db.prepare("UPDATE plugin_registry SET lifecycleState='stable' WHERE id=?").run(manifest.id);
  service.permissions.initialize(manifest); db.prepare("UPDATE plugin_permissions SET granted=1 WHERE pluginId=?").run(manifest.id);
  try {
    await t.test("sandbox plugin needs no Node runtime or connection secrets", async () => {
      assert.equal(manifest.runtime, "sandbox-js"); assert.equal(manifest.connections?.length || 0, 0);
      assert.equal(manifest.actions.length, 1); assert.ok(!manifest.permissions.includes("secrets:use"));
      const status = await (await request("/")).json(); assert.equal(status.pluginReady, true); assert.equal(status.clipboardPrompt, true);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wechat_assistant_profiles").get().n, 0);
    });
    await t.test("clipboard opt-out is per-user and API tokens cannot capture", async () => {
      assert.equal((await request("/preferences", "PUT", { clipboardPrompt: false })).status, 200);
      assert.equal((await (await request("/")).json()).clipboardPrompt, false);
      assert.equal((await (await request("/", "GET", undefined, "simple-bob")).json()).clipboardPrompt, true);
      assert.equal((await app.request("/collect", { method: "POST", headers: { "X-User-Id": "simple-alice", "X-Auth-Mode": "api-token" }, body: JSON.stringify({ text: "https://mp.weixin.qq.com/s/article" }) })).status, 403);
      assert.equal((await app.request("/")).status, 401);
    });
    await t.test("rejects unsupported inputs without creating a destination or jobs", async () => {
      for (const text of ["公众号名称", "https://example.com/article", "https://mp.weixin.qq.com/mp/profile_ext?key=secret"]) assert.equal((await request("/collect", "POST", { text })).status, 400);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wechat_assistant_profiles").get().n, 0);
    });
    await t.test("canonical links queue once and sandbox imports notes without account credentials", async () => {
      test.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }] as any);
      test.mock.method(https, "request", ((_url: URL, _options: any, callback: any) => {
        const outgoing = new EventEmitter() as any;
        outgoing.end = () => queueMicrotask(() => {
          const incoming = Readable.from(['<h1 id="activity-name">测试文章</h1><span id="js_name">测试公众号</span><div id="js_content"><p>微信正文</p></div>']) as any;
          incoming.statusCode = 200; incoming.headers = { "content-type": "text/html" }; callback(incoming);
        }); outgoing.destroy = (error: Error) => outgoing.emit("error", error); return outgoing;
      }) as any);
      const response = await request("/collect", "POST", { text: "https://mp.weixin.qq.com/s/article?key=secret&scene=1" });
      assert.equal(response.status, 200); const batch = await response.json(); assert.equal(batch.accepted, 1);
      assert.equal((await (await request("/collect", "POST", { text: "https://mp.weixin.qq.com/s/article?scene=2" })).json()).duplicates, 1);
      const item = db.prepare("SELECT * FROM wechat_assistant_items WHERE id=?").get(batch.items[0].id) as any;
      assert.equal(item.url, "https://mp.weixin.qq.com/s/article");
      await new WorkflowRunner().run(item.runId);
      const run = db.prepare("SELECT status,errorMessage FROM automation_workflow_runs WHERE id=?").get(item.runId) as any;
      assert.equal(run.status, "completed", run.errorMessage);
      const status = await (await request("/")).json(); assert.ok(status.items[0].note, JSON.stringify(db.prepare("SELECT outputPreview FROM automation_workflow_steps WHERE runId=?").all(item.runId))); assert.equal(status.items[0].note.title, "测试文章");
      assert.equal(status.items[0].accountName, "测试公众号");
      assert.equal((await (await request("/collect", "POST", { text: "https://mp.weixin.qq.com/s/article" })).json()).duplicates, 1);
      db.prepare("DELETE FROM automation_workflow_runs WHERE id=?").run(item.runId);
      const archived = await (await request("/")).json();
      assert.equal(archived.items[0].status, "completed");
      assert.equal(archived.items[0].accountName, "测试公众号");
      assert.equal(archived.items[0].note.id, status.items[0].note.id);
      assert.equal((await (await request("/", "GET", undefined, "simple-bob")).json()).items.length, 0);
      test.mock.restoreAll();
    });
    const snapshot = {
      title: "浏览器已读文章", url: "https://mp.weixin.qq.com/s?__biz=Example1234&mid=2247483661&idx=1&key=secret",
      html: "<p>来自浏览器的段落</p><script>window.bad = true</script>", accountName: "浏览器公众号",
      shortUrl: "https://mp.weixin.qq.com/s/browser-article?key=secret",
    };
    await t.test("微信浏览器剪藏沿用笔记写入并防止响应重试和链接采集重复 (DCC-002)", async () => {
      const clip = await request("/clip", "POST", snapshot);
      assert.equal(clip.status, 200);
      const saved = await clip.json();
      assert.equal(saved.duplicate, false);
      const note = db.prepare("SELECT content,contentFormat,contentText,notebookId,userId FROM notes WHERE id=?").get(saved.note.id) as any;
      assert.equal(note.contentFormat, "html");
      assert.match(note.content, /来自浏览器的段落/);
      assert.match(note.content, /mp\.weixin\.qq\.com\/s/);
      assert.doesNotMatch(note.content, /script|key=secret/);
      assert.match(note.contentText, /来自浏览器的段落/);
      assert.equal(note.userId, "simple-alice");
      const retry = await request("/clip", "POST", { ...snapshot, url: snapshot.url.replace("key=secret", "scene=2") });
      assert.deepEqual(await retry.json(), { note: saved.note, duplicate: true });
      assert.equal((await (await request("/collect", "POST", { text: snapshot.url })).json()).duplicates, 1);
      assert.equal((await (await request("/collect", "POST", { text: snapshot.shortUrl })).json()).duplicates, 1);
      const status = await (await request("/")).json();
      assert.deepEqual(status.items.find((entry: any) => entry.source === "browser").note, { id: saved.note.id, title: snapshot.title });
      assert.equal(status.items.find((entry: any) => entry.source === "browser").accountName, snapshot.accountName);
      assert.equal(status.items.find((entry: any) => entry.source === "browser").accountId, "Example1234");
      const profile = db.prepare("SELECT notebookId FROM wechat_assistant_profiles WHERE userId=?").get("simple-alice") as { notebookId: string };
      assert.equal(note.notebookId, profile.notebookId);
      assert.ok(db.prepare("SELECT id FROM knowledge_tree_nodes WHERE resourceId=? AND resourceType='note'").get(saved.note.id));
    });
    await t.test("微信浏览器剪藏拒绝越权、非文章输入和无授权客户端 (DCC-006)", async () => {
      const badLink = await request("/clip", "POST", { ...snapshot, url: "https://www.example.com/article" });
      assert.equal(badLink.status, 400);
      const empty = await request("/clip", "POST", { ...snapshot, html: "<script>window.empty = true</script>" });
      assert.equal(empty.status, 400);
      const options = { method: "POST", body: JSON.stringify(snapshot), headers: { "Content-Type": "application/json" } };
      assert.equal((await app.request("/clip", options)).status, 401);
      assert.equal((await app.request("/clip", { ...options, headers: { ...options.headers, "X-User-Id": "simple-alice", "X-Auth-Mode": "api-token" } })).status, 403);
      const bob = await request("/clip", "POST", snapshot, "simple-bob");
      assert.equal(bob.status, 200);
      const bobResult = await bob.json();
      assert.equal(bobResult.duplicate, false);
      assert.equal((db.prepare("SELECT userId FROM notes WHERE id=?").get(bobResult.note.id) as any).userId, "simple-bob");
      assert.equal((await (await request("/", "GET", undefined, "simple-bob")).json()).items.length, 1);
    });
    await t.test("微信浏览器剪藏恢复中断的保留记录并复用笔记 ID (DCC-003)", async () => {
      const { articleKey } = await import("../src/services/wechatAssistant.js");
      const url = "https://mp.weixin.qq.com/s/interrupted";
      const noteId = "550e8400-e29b-41d4-a716-446655440000";
      db.prepare(`INSERT INTO wechat_assistant_items(id,userId,url,urlKey,tokenVersion,createdAt,browserNoteId,browserStartedAt)
        VALUES (?,?,?,?,0,?,?,?)`).run("browser-interrupted", "simple-alice", url, articleKey(url), new Date().toISOString(), noteId, Date.now() - 61_000);
      const before = await (await request("/")).json();
      assert.equal(before.items.find((entry: any) => entry.id === "browser-interrupted").status, "failed");
      const response = await request("/clip", "POST", { ...snapshot, url });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).note.id, noteId);
      const after = await (await request("/")).json();
      assert.equal(after.items.find((entry: any) => entry.id === "browser-interrupted").status, "completed");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wechat_assistant_items WHERE userId=? AND url=?").get("simple-alice", url).n, 1);
    });
    await t.test("微信链接遭遇访问验证后用已打开的正文恢复原记录 (DCC-002/003)", async () => {
      const url = "https://mp.weixin.qq.com/s/verification-failed";
      const queued = await (await request("/collect", "POST", { text: url })).json();
      const itemId = queued.items[0].id;
      const run = db.prepare("SELECT runId FROM wechat_assistant_items WHERE id=?").get(itemId) as { runId: string };
      const pasted = { url, title: "从微信复制的标题", html: "<p>通过微信验证后复制的正文。</p>" };
      assert.equal((await request("/clip", "POST", pasted)).status, 409, "A running or queued import owns the URL");
      test.mock.method(dns, "lookup", async () => [{ address: "93.184.216.34", family: 4 }] as any);
      test.mock.method(https, "request", ((_url: URL, _options: any, callback: any) => {
        const outgoing = new EventEmitter() as any;
        outgoing.end = () => queueMicrotask(() => {
          const incoming = Readable.from(['<div id="js_verify">请完成微信访问验证</div>']) as any;
          incoming.statusCode = 200; incoming.headers = { "content-type": "text/html" }; callback(incoming);
        }); outgoing.destroy = (error: Error) => outgoing.emit("error", error); return outgoing;
      }) as any);
      try { await new WorkflowRunner().run(run.runId); }
      finally { test.mock.restoreAll(); }
      const failed = (await (await request("/")).json()).items.find((item: any) => item.id === itemId);
      assert.equal(failed.status, "failed");
      assert.match(failed.error, /微信要求完成访问验证/);

      const response = await request("/clip", "POST", pasted);
      assert.equal(response.status, 200);
      const saved = await response.json();
      const recovered = (await (await request("/")).json()).items.filter((item: any) => item.url === url);
      assert.equal(recovered.length, 1);
      assert.equal(recovered[0].id, itemId);
      assert.equal(recovered[0].status, "completed");
      assert.equal(recovered[0].error, null);
      assert.equal(recovered[0].note.id, saved.note.id);
      assert.match((db.prepare("SELECT content FROM notes WHERE id=? AND userId=?").get(saved.note.id, "simple-alice") as { content: string }).content, /通过微信验证后复制的正文/);
      assert.equal((await (await request("/clip", "POST", pasted)).json()).duplicate, true);
      assert.equal((await request(`/items/${itemId}/retry`, "POST")).status, 409);
    });
    await t.test("disable and permission revocation stop clipboard readiness and capture", async () => {
      db.prepare("UPDATE plugin_registry SET status='disabled' WHERE id=?").run(manifest.id);
      assert.equal((await (await request("/")).json()).pluginReady, false);
      assert.equal((await request("/collect", "POST", { text: "https://mp.weixin.qq.com/s/other" })).status, 409);
      assert.equal((await request("/clip", "POST", snapshot)).status, 409);
      db.prepare("UPDATE plugin_registry SET status='enabled' WHERE id=?").run(manifest.id);
      db.prepare("UPDATE plugin_permissions SET granted=0 WHERE pluginId=? AND permission='capture:write'").run(manifest.id);
      assert.equal((await (await request("/")).json()).pluginReady, false);
      assert.notEqual((await request("/collect", "POST", { text: "https://mp.weixin.qq.com/s/other" })).status, 200);
      db.prepare("UPDATE plugin_permissions SET granted=1 WHERE pluginId=? AND permission='capture:write'").run(manifest.id);
      db.prepare("UPDATE plugin_permissions SET granted=0 WHERE pluginId=? AND permission='plugin-storage:write'").run(manifest.id);
      assert.equal((await (await request("/")).json()).pluginReady, false);
    });
  } finally { test.mock.restoreAll(); await service.executions.shutdown(manifest.id); closeDb(); }
});
