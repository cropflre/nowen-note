import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import "../src/runtime/knowledge-tree-migration-bootstrap";
import { closeDb, getDb } from "../src/db/schema";
import knowledgeTreeRouter from "../src/routes/knowledge-tree";
import notebooksRouter from "../src/routes/notebooks";
import { sharedRouter } from "../src/routes/shares";
import { ensureNotebookPublicationTables } from "../src/runtime/notebook-publication";
import { createKnowledgeChild } from "../src/services/knowledgeTree";

// 公开链接不要求目录密码。发布前如果不检查解锁，拿到已登录设备的人不用知道密码，
// 就能把目录发布出去，再从公开链接读到正文。
const app = new Hono();
app.route("/api/notebooks", notebooksRouter);
app.route("/api/knowledge-tree", knowledgeTreeRouter);
app.route("/api/shared", sharedRouter);

const db = getDb();
const password = "folder-secret";
type Folder = { id: string; resourceId: string };

const headers = (userId: string, tokens: string[] = []) => ({
  "X-User-Id": userId,
  "Content-Type": "application/json",
  ...(tokens.length ? { "X-Folder-Unlock-Tokens": tokens.join(",") } : {}),
});

function createFolder(title: string, parentId: string | null = null): Folder {
  return createKnowledgeChild({ actorUserId: "owner", workspaceId: null, parentId, nodeType: "folder", title, db });
}

function createNote(title: string, parentId: string): Folder {
  const note = createKnowledgeChild({ actorUserId: "owner", workspaceId: null, parentId, nodeType: "note", title, db });
  db.prepare("UPDATE notes SET content = ? WHERE id = ?").run(`${title}的正文`, note.resourceId);
  return note;
}

async function setPassword(folder: Folder, newPassword = password, currentPassword?: string) {
  const response = await app.request(`/api/knowledge-tree/nodes/${folder.id}/password`, {
    method: "PUT", headers: headers("owner"), body: JSON.stringify({ newPassword, currentPassword }),
  });
  assert.equal(response.status, 200, await response.text());
}

async function unlock(folder: Folder, userId = "owner", value = password): Promise<string> {
  const response = await app.request(`/api/knowledge-tree/nodes/${folder.id}/unlock`, {
    method: "POST", headers: headers(userId), body: JSON.stringify({ password: value }),
  });
  assert.equal(response.status, 200);
  return (await response.json() as { unlockToken: string }).unlockToken;
}

async function publish(folder: Folder, tokens: string[] = [], accessMode = "link", userId = "owner") {
  const response = await app.request(`/api/notebooks/${folder.resourceId}/publication`, {
    method: "PUT", headers: headers(userId, tokens), body: JSON.stringify({ accessMode, permission: "read" }),
  });
  return { status: response.status, body: await response.json() as any };
}

const publicationOf = (folder: Folder) =>
  db.prepare("SELECT token, accessMode, isActive FROM notebook_publications WHERE notebookId = ?").get(folder.resourceId) as
    { token: string; accessMode: string; isActive: number } | undefined;
const readPublicly = (token: string, note: Folder) =>
  app.request(`/api/shared/notebook-public/${token}/notes/${note.resourceId}`);

test.before(() => {
  ensureNotebookPublicationTables();
  const insertUser = db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')");
  for (const id of ["owner", "manager", "outsider"]) insertUser.run(id, id);
});

test.after(() => closeDb());

test("带密码的目录没解锁时不能发布，解锁后可以", async () => {
  const folder = createFolder("内部资料");
  const note = createNote("合同", folder.id);
  await setPassword(folder);

  const denied = await publish(folder);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "FOLDER_UNLOCK_REQUIRED");
  assert.deepEqual(denied.body.folder, { id: folder.id, title: "内部资料" }, "前端要知道该解锁哪个目录");
  assert.equal(publicationOf(folder), undefined, "被拒绝时不能留下任何公开链接");

  const allowed = await publish(folder, [await unlock(folder)]);
  assert.equal(allowed.status, 201);
  const opened = await readPublicly(allowed.body.token, note);
  assert.equal(opened.status, 200);
  assert.equal((await opened.json() as { content: string }).content, "合同的正文");
});

test("发布后再加密码：没解锁不能改设置或重新开启，但随时可以关闭", async () => {
  const folder = createFolder("先发布后加密码");
  const note = createNote("公开过的笔记", folder.id);
  const first = await publish(folder);
  assert.equal(first.status, 201);
  await setPassword(folder);

  assert.equal((await publish(folder, [], "public")).status, 403);
  assert.deepEqual(publicationOf(folder), { token: first.body.token, accessMode: "link", isActive: 1 });
  assert.equal((await readPublicly(first.body.token, note)).status, 200, "已经公开的链接不自动撤销");

  const closed = await app.request(`/api/notebooks/${folder.resourceId}/publication`, {
    method: "DELETE", headers: headers("owner"),
  });
  assert.equal(closed.status, 200);
  assert.equal((await readPublicly(first.body.token, note)).status, 410);

  assert.equal((await publish(folder)).status, 403);
  assert.equal(publicationOf(folder)?.isActive, 0);
  assert.equal((await publish(folder, [await unlock(folder)])).status, 200);
});

test("上级目录带密码时也要解锁，下级目录带密码不影响发布", async () => {
  const outer = createFolder("外层");
  const middle = createFolder("中层", outer.id);
  const inner = createFolder("内层", middle.id);
  await setPassword(outer);
  await setPassword(inner);
  const outerToken = await unlock(outer);
  const innerToken = await unlock(inner);

  assert.deepEqual((await publish(middle)).body.folder, { id: outer.id, title: "外层" });
  assert.equal((await publish(middle, [outerToken])).status, 201);

  assert.deepEqual((await publish(inner, [innerToken])).body.folder, { id: outer.id, title: "外层" });
  assert.deepEqual((await publish(inner, [outerToken])).body.folder, { id: inner.id, title: "内层" });
  assert.equal((await publish(inner, [outerToken, innerToken])).status, 201);

  const plain = createFolder("普通目录");
  await setPassword(createFolder("带密码的下级", plain.id));
  assert.equal((await publish(plain)).status, 201);
});

test("别的目录、别的用户或改密码前的令牌都不能用来发布", async () => {
  const folder = createFolder("令牌校验");
  const other = createFolder("另一个目录");
  await setPassword(folder);
  await setPassword(other);
  db.prepare("INSERT INTO notebook_acl_overrides (notebookId, userId, permission, createdBy) VALUES (?, 'manager', 'manage', 'owner')")
    .run(folder.resourceId);
  const staleToken = await unlock(folder);

  assert.equal((await publish(folder, [await unlock(other)])).status, 403);
  assert.equal((await publish(folder, [await unlock(folder, "manager")])).status, 403);
  assert.equal((await publish(folder, ["not-a-token"])).status, 403);
  await setPassword(folder, "changed-secret", password);
  assert.equal((await publish(folder, [staleToken])).status, 403);
  assert.equal(publicationOf(folder), undefined);
  assert.equal((await publish(folder, [await unlock(folder, "owner", "changed-secret")])).status, 201);
});

test("看不到上级目录的管理者得不到它的名字，没有管理权的人仍是无权", async () => {
  const outer = createFolder("机密上级目录");
  const shared = createFolder("共享给同事", outer.id);
  await setPassword(outer);
  db.prepare("INSERT INTO notebook_acl_overrides (notebookId, userId, permission, createdBy) VALUES (?, 'manager', 'manage', 'owner')")
    .run(shared.resourceId);

  const denied = await publish(shared, [], "link", "manager");
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "FOLDER_UNLOCK_REQUIRED");
  assert.equal(denied.body.folder, undefined);
  assert.doesNotMatch(JSON.stringify(denied.body), /机密上级目录/);
  assert.ok(!JSON.stringify(denied.body).includes(outer.id));

  const outsider = await publish(shared, [], "link", "outsider");
  assert.equal(outsider.status, 403);
  assert.equal(outsider.body.code, "FORBIDDEN");
  assert.equal(publicationOf(shared), undefined);
});
