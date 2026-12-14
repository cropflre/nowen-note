import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-mindmap-share-"));
process.env.DB_PATH = path.join(dir, "test.db");
process.env.ELECTRON_USER_DATA = dir;
process.env.JWT_SECRET = "test-mindmap-share-secret-2026";

test("mindmap share supports creation, password protection, public read-only content, management list and revocation", async (t) => {
  const [{ sharesRouter, sharedRouter }, schema, { ensureMindmapSchema }] = await Promise.all([
    import("../src/routes/shares"),
    import("../src/db/schema"),
    import("../src/lib/mindmap-schema"),
  ]);

  t.after(() => {
    schema.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const db = schema.getDb();
  ensureMindmapSchema(db);
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES ('owner', 'owner', 'hash')").run();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES ('stranger', 'stranger', 'hash')").run();

  const mapData = JSON.stringify({
    root: { id: "root", text: "产品规划", children: [{ id: "c1", text: "Q1 目标", children: [] }] },
  });
  db.prepare(`
    INSERT INTO mindmaps (id, userId, workspaceId, title, data, updatedAt)
    VALUES ('map-1', 'owner', NULL, '产品规划导图', ?, '2026-12-14 00:00:00')
  `).run(mapData);

  const app = new Hono();
  app.route("/shares", sharesRouter);
  app.route("/shared", sharedRouter);

  // 非作者无权创建分享
  const forbiddenCreate = await app.request("/shares", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "stranger" },
    body: JSON.stringify({ mindmapId: "map-1", permission: "view" }),
  });
  assert.equal(forbiddenCreate.status, 403);

  // 思维导图分享仅支持只读权限
  const editCreate = await app.request("/shares", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "owner" },
    body: JSON.stringify({ mindmapId: "map-1", permission: "edit" }),
  });
  assert.equal(editCreate.status, 400);

  // 作者创建带密码与最大访问次数的导图分享
  const createdRes = await app.request("/shares", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "owner" },
    body: JSON.stringify({ mindmapId: "map-1", permission: "view", password: "secret", maxViews: 1 }),
  });
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json() as any;
  assert.equal(created.resourceType, "mindmap");
  assert.equal(created.mindmapId, "map-1");
  assert.equal(created.hasPassword, true);
  assert.equal(created.password, undefined);

  // 按导图查询分享列表
  const byMapRes = await app.request("/shares/mindmap/map-1", {
    headers: { "X-User-Id": "owner" },
  });
  assert.equal(byMapRes.status, 200);
  const byMap = await byMapRes.json() as any[];
  assert.equal(byMap.length, 1);
  assert.equal(byMap[0].id, created.id);

  // 分享管理中心可见
  const mgmtRes = await app.request("/shares?management=1", {
    headers: { "X-User-Id": "owner" },
  });
  assert.equal(mgmtRes.status, 200);
  const mgmt = await mgmtRes.json() as any;
  assert.equal(mgmt.total, 1);
  assert.equal(mgmt.items[0].resourceType, "mindmap");
  assert.equal(mgmt.items[0].noteTitle, "产品规划导图");

  // 公开元数据不泄露正文，且标明 needPassword=true
  const infoRes = await app.request(`/shared/${created.shareToken}`);
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json() as any;
  assert.equal(info.resourceType, "mindmap");
  assert.equal(info.needPassword, true);
  assert.equal(info.noteTitle, "产品规划导图");

  // 未带密码令牌拒绝访问正文
  const unauthContent = await app.request(`/shared/${created.shareToken}/content`);
  assert.equal(unauthContent.status, 401);

  // 验证错误密码失败，正确密码返回 accessToken
  const badVerify = await app.request(`/shared/${created.shareToken}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "wrong" }),
  });
  assert.equal(badVerify.status, 403);

  const okVerify = await app.request(`/shared/${created.shareToken}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "secret" }),
  });
  assert.equal(okVerify.status, 200);
  const { accessToken } = await okVerify.json() as { accessToken: string };
  assert.ok(accessToken);

  // 携带 accessToken 读取正文，并校验会话计数上限
  const contentRes = await app.request(`/shared/${created.shareToken}/content`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-Share-Session": "visitor-session-1",
    },
  });
  assert.equal(contentRes.status, 200);
  const content = await contentRes.json() as any;
  assert.equal(content.resourceType, "mindmap");
  assert.equal(content.title, "产品规划导图");
  assert.ok(content.mindmapData.includes("产品规划"));

  // 第二位访客被 maxViews=1 拦截
  const secondVisitor = await app.request(`/shared/${created.shareToken}/content`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-Share-Session": "visitor-session-2",
    },
  });
  assert.equal(secondVisitor.status, 410);

  // 非作者无法撤销，作者可撤销
  const forbiddenDel = await app.request(`/shares/${created.id}`, {
    method: "DELETE",
    headers: { "X-User-Id": "stranger" },
  });
  assert.equal(forbiddenDel.status, 403);

  const okDel = await app.request(`/shares/${created.id}`, {
    method: "DELETE",
    headers: { "X-User-Id": "owner" },
  });
  assert.equal(okDel.status, 200);

  const afterDel = await app.request(`/shared/${created.shareToken}`);
  assert.equal(afterDel.status, 404);
});
