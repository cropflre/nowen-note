import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { closeDb, getDb } from "../src/db/schema";
import notebooksRouter from "../src/routes/notebooks";
import { sharedRouter, sharesRouter } from "../src/routes/shares";
import "../src/runtime/notebook-publication";

// 目录有两种分享链接：公开链接（notebook_publications）和登录后加入的邀请链接（notebook_share_links）。
// 它们与单篇、脑图分享是同一件事，分享管理必须能找到并看出当前是否有效。
const app = new Hono();
app.route("/notebooks", notebooksRouter);
app.route("/shares", sharesRouter);
app.route("/shared", sharedRouter);

const db = getDb();

async function call(url: string, userId: string, method = "GET", body?: unknown) {
  const response = await app.request(url, {
    method,
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() as any };
}

async function listManaged(userId: string, query = "") {
  const { status, json } = await call(`/shares?management=1${query}`, userId);
  assert.equal(status, 200);
  return json;
}

const find = (result: any, notebookId: string, shareType: string) =>
  result.items.find((item: any) => item.notebookId === notebookId && item.shareType === shareType);

test.before(() => {
  for (const id of ["owner", "manager", "editor", "ws-admin", "ws-viewer", "guest", "outsider"]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  }
  db.exec(`
    INSERT INTO workspaces (id, name, description, icon, ownerId) VALUES ('ws', '协作空间', '', '🏢', 'owner');
    INSERT INTO workspace_members (workspaceId, userId, role)
      VALUES ('ws', 'owner', 'owner'), ('ws', 'ws-admin', 'admin'), ('ws', 'ws-viewer', 'viewer');
    INSERT INTO notebooks (id, userId, name) VALUES ('work', 'owner', '工作'), ('plain', 'owner', '没有分享');
    INSERT INTO notebooks (id, userId, parentId, name) VALUES ('manual', 'owner', 'work', '产品手册');
    INSERT INTO notebooks (id, userId, workspaceId, name) VALUES ('team', 'owner', 'ws', '团队目录');
    INSERT INTO notebook_members (id, notebookId, userId, role, status, allowDownload, allowReshare, source)
      VALUES ('m-manager', 'manual', 'manager', 'owner', 'active', 1, 1, 'manual'),
             ('m-editor', 'manual', 'editor', 'editor', 'active', 1, 1, 'manual');
  `);
});

test.after(() => closeDb());

test("分享目录后，公开链接和邀请链接都出现在分享管理里，且不带出密码", async () => {
  const publication = await call("/notebooks/manual/publication", "owner", "PUT", {
    accessMode: "password", permission: "comment", secret: "open-sesame", expiresAt: "2999-01-01T00:00:00.000Z",
  });
  assert.equal(publication.status, 201);
  const invite = await call("/notebooks/manual/share-link", "owner", "POST", { role: "editor", maxUses: 3 });
  assert.equal(invite.status, 201);

  const result = await listManaged("owner");
  assert.equal(result.total, 2);
  assert.deepEqual(result.stats, { total: 2, active: 2, disabled: 0, expired: 0, exhausted: 0 });

  const publicLink = find(result, "manual", "publication");
  assert.equal(publicLink.resourceType, "notebook");
  assert.equal(publicLink.shareToken, publication.json.token);
  assert.equal(publicLink.noteTitle, "产品手册");
  assert.equal(publicLink.notebookName, "工作", "位置显示上级目录");
  assert.equal(publicLink.permission, "comment");
  assert.equal(publicLink.hasPassword, true);
  assert.equal(publicLink.maxViews, null);
  assert.equal(publicLink.effectiveStatus, "active");
  assert.equal(publicLink.noteMissing, false);

  const inviteLink = find(result, "manual", "invite");
  assert.equal(inviteLink.resourceType, "notebook");
  assert.equal(inviteLink.shareToken, invite.json.token);
  assert.equal(inviteLink.permission, "edit_auth");
  assert.equal(inviteLink.hasPassword, false);
  assert.equal(inviteLink.maxViews, 3);
  assert.equal(inviteLink.viewCount, 0);

  const secret = (db.prepare("SELECT accessSecret FROM notebook_publications WHERE notebookId = 'manual'")
    .get() as { accessSecret: string }).accessSecret;
  assert.ok(secret);
  assert.equal(JSON.stringify(result).includes(secret), false);
  for (const item of result.items) {
    assert.equal("password" in item, false);
    assert.equal("accessSecret" in item, false);
  }

  assert.equal((await call(`/shared/notebook-public/${publicLink.shareToken}`, "")).status, 200, "列出的标识就是能打开的链接");
});

test("搜索、权限和密码筛选同样适用于目录链接，旧的数组接口保持不变", async () => {
  assert.deepEqual((await listManaged("owner", "&q=产品")).items.map((item: any) => item.shareType).sort(), ["invite", "publication"]);
  assert.equal((await listManaged("owner", "&q=不存在")).total, 0);
  assert.deepEqual((await listManaged("owner", "&permission=edit_auth")).items.map((item: any) => item.shareType), ["invite"]);
  assert.deepEqual((await listManaged("owner", "&hasPassword=1")).items.map((item: any) => item.shareType), ["publication"]);

  assert.deepEqual((await call("/shares", "owner")).json, []);
});

test("只有能管理目录的人能看到目录链接，创建者失去权限后也看不到", async () => {
  assert.equal((await listManaged("manager")).total, 2);
  for (const userId of ["editor", "ws-admin", "outsider"]) {
    const result = await listManaged(userId);
    assert.equal(result.total, 0, userId);
    assert.equal(result.stats.total, 0, userId);
  }

  const created = await call("/notebooks/team/share-link", "ws-admin", "POST", { role: "viewer" });
  assert.equal(created.status, 201);
  assert.equal(find(await listManaged("ws-admin"), "team", "invite").workspaceName, "协作空间");
  assert.equal((await listManaged("ws-viewer")).total, 0);
  db.prepare("UPDATE workspace_members SET role = 'viewer' WHERE userId = 'ws-admin'").run();
  assert.equal((await listManaged("ws-admin")).total, 0);
  assert.ok(find(await listManaged("owner"), "team", "invite"));
  assert.equal((await call("/notebooks/team/share-link", "owner", "DELETE")).status, 200);
});

test("状态与链接真实可用性一致：耗尽、过期、关闭和回收站", async () => {
  const token = find(await listManaged("owner"), "manual", "invite").shareToken;
  assert.equal((await call(`/notebooks/share/${token}/join`, "guest", "POST")).status, 200);
  await call("/notebooks/manual/share-link", "owner", "PATCH", { maxUses: 1 });
  let invite = find(await listManaged("owner"), "manual", "invite");
  assert.deepEqual([invite.viewCount, invite.maxViews, invite.effectiveStatus], [1, 1, "exhausted"]);
  assert.equal((await call(`/notebooks/share/${token}/join`, "outsider", "POST")).status, 410);

  const justExpired = new Date(Date.now() - 1000).toISOString();
  await call("/notebooks/manual/share-link", "owner", "PATCH", { maxUses: null, expiresAt: justExpired });
  invite = find(await listManaged("owner"), "manual", "invite");
  assert.equal(invite.effectiveStatus, "expired");
  assert.equal((await call(`/notebooks/share/${token}`, "outsider")).status, 404, "显示已过期的邀请链接不能再打开");
  assert.equal((await call(`/notebooks/share/${token}/join`, "outsider", "POST")).status, 404, "显示已过期的邀请链接不能再加入");

  const nextHour = new Date(Date.now() + 3_600_000).toISOString();
  await call("/notebooks/manual/share-link", "owner", "PATCH", { expiresAt: nextHour });
  assert.equal((await call(`/notebooks/share/${token}`, "outsider")).status, 200, "未到期的链接照常可用");

  const closedToken = find(await listManaged("owner"), "manual", "publication").shareToken;
  assert.equal((await call("/notebooks/manual/share-link", "owner", "DELETE")).status, 200);
  assert.equal((await call("/notebooks/manual/publication", "owner", "DELETE")).status, 200);
  assert.equal((await listManaged("owner")).stats.total, 0, "关闭后旧链接不会恢复，不留删不掉的记录");

  await call("/notebooks/manual/publication", "owner", "PUT", { accessMode: "link", permission: "read" });
  const reopened = find(await listManaged("owner"), "manual", "publication");
  assert.notEqual(reopened.shareToken, closedToken);
  assert.deepEqual([reopened.effectiveStatus, reopened.permission, reopened.hasPassword], ["active", "view", false]);

  await call("/notebooks/manual/publication", "owner", "PUT", { accessMode: "public", permission: "read", expiresAt: nextHour });
  assert.equal((await call("/shared/notebook-public/index", "")).json.length, 1);
  await call("/notebooks/manual/publication", "owner", "PUT", { accessMode: "public", permission: "read", expiresAt: justExpired });
  assert.equal(find(await listManaged("owner"), "manual", "publication").effectiveStatus, "expired");
  assert.equal((await call("/shared/notebook-public/index", "")).json.length, 0, "过期的公开目录不再出现在公共空间");

  db.prepare("UPDATE notebooks SET isDeleted = 1 WHERE id = 'manual'").run();
  assert.equal((await listManaged("owner")).total, 0, "目录在回收站时链接打不开，也不能管理");
  db.prepare("UPDATE notebooks SET isDeleted = 0 WHERE id = 'manual'").run();
  assert.equal((await listManaged("owner")).total, 1);
});

test("还没有目录发布表的数据库仍能打开分享管理", async () => {
  db.exec("DROP TABLE notebook_public_comments; DROP TABLE notebook_publications;");
  const result = await listManaged("owner");
  assert.equal(result.total, 0);
});
