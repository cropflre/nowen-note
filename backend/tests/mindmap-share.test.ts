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

  // 思维导图分享支持 comment / edit / edit_auth 权限，并支持评论与协作编辑
  const editShareRes = await app.request("/shares", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "owner" },
    body: JSON.stringify({ mindmapId: "map-1", permission: "edit" }),
  });
  assert.equal(editShareRes.status, 201);
  const editShare = await editShareRes.json() as any;
  assert.equal(editShare.permission, "edit");

  // 公开评论
  const addCommentRes = await app.request(`/shared/${editShare.shareToken}/comments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: "节点结构很清晰", guestName: "访客甲" }),
  });
  assert.equal(addCommentRes.status, 201);
  const listCommentRes = await app.request(`/shared/${editShare.shareToken}/comments`);
  assert.equal(listCommentRes.status, 200);
  const comments = await listCommentRes.json() as any[];
  assert.equal(comments.length, 1);
  assert.equal(comments[0].content, "节点结构很清晰");

  // 访客编辑保存导图
  const updatedMapData = JSON.stringify({
    root: { id: "root", text: "产品规划（已协作更新）", children: [{ id: "c1", text: "Q1 目标", children: [] }] },
  });
  const guestEditRes = await app.request(`/shared/${editShare.shareToken}/content`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "产品规划导图 V2", mindmapData: updatedMapData, guestName: "访客甲" }),
  });
  assert.equal(guestEditRes.status, 200);
  const edited = await guestEditRes.json() as any;
  assert.equal(edited.title, "产品规划导图 V2");
  assert.ok(edited.mindmapData.includes("已协作更新"));

  // 切换为 edit_auth 后未登录禁止编辑；路由单独挂载、外层没有删除身份头时，自带的身份头也不算登录
  const toEditAuthRes = await app.request(`/shares/${editShare.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "owner" },
    body: JSON.stringify({ permission: "edit_auth" }),
  });
  assert.equal(toEditAuthRes.status, 200);
  const unauthEditRes = await app.request(`/shared/${editShare.shareToken}/content`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "owner" },
    body: JSON.stringify({ mindmapData: updatedMapData, guestName: "匿名人" }),
  });
  assert.equal(unauthEditRes.status, 401);

  // 清理该测试分享，恢复导图标题供后续只读分享断言使用
  await app.request(`/shares/${editShare.id}`, { method: "DELETE", headers: { "X-User-Id": "owner" } });
  db.prepare("UPDATE mindmaps SET title = '产品规划导图' WHERE id = 'map-1'").run();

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

  // 工作区思维导图：仅所有者与工作区 owner/admin 可创建分享，
  // editor/viewer 等普通成员创建任何权限的公开链接都应被拒
  for (const id of ["ws-admin", "ws-editor", "ws-viewer"]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('ws-1', '团队空间', 'owner')").run();
  db.prepare(`
    INSERT INTO workspace_members (workspaceId, userId, role) VALUES
      ('ws-1', 'owner', 'owner'),
      ('ws-1', 'ws-admin', 'admin'),
      ('ws-1', 'ws-editor', 'editor'),
      ('ws-1', 'ws-viewer', 'viewer')
  `).run();
  db.prepare(`
    INSERT INTO mindmaps (id, userId, workspaceId, title, data, updatedAt)
    VALUES ('map-ws', 'owner', 'ws-1', '团队导图', ?, '2026-12-14 00:00:00')
  `).run(mapData);

  const createWsShare = (userId: string, permission: string) => app.request("/shares", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": userId },
    body: JSON.stringify({ mindmapId: "map-ws", permission }),
  });

  assert.equal((await createWsShare("ws-viewer", "edit")).status, 403);
  assert.equal((await createWsShare("ws-viewer", "view")).status, 403);
  assert.equal((await createWsShare("ws-editor", "edit")).status, 403);
  assert.equal((await createWsShare("ws-editor", "view")).status, 403);
  const deniedCount = db.prepare("SELECT COUNT(*) AS c FROM mindmap_shares WHERE mindmapId = 'map-ws'").get() as any;
  assert.equal(deniedCount.c, 0);

  assert.equal((await createWsShare("owner", "edit")).status, 201);
  assert.equal((await createWsShare("ws-admin", "view")).status, 201);
});
