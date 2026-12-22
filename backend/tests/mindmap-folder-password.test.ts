import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import "../src/runtime/knowledge-tree-migration-bootstrap";
import { closeDb, getDb } from "../src/db/schema";
import { initApiTokensTable } from "../src/lib/api-tokens";
import { signFolderUnlockToken } from "../src/lib/knowledgeTreePasswordAccess";
import { enforceApiTokenAccess } from "../src/middleware/api-token-resource-scope";
import knowledgeTreeRouter from "../src/routes/knowledge-tree";
import mindmapsRouter from "../src/routes/mindmaps";
import { sharedRouter, sharesRouter } from "../src/routes/shares";
import { initAuditTables } from "../src/services/audit";
import { createKnowledgeChild } from "../src/services/knowledgeTree";

// 脑图和笔记一样受目录密码保护：拿到已登录设备、却不知道密码的人，不能从任何入口读到内容。
const app = new Hono();
app.use("/api/*", enforceApiTokenAccess);
app.route("/api/knowledge-tree", knowledgeTreeRouter);
app.route("/api/mindmaps", mindmapsRouter);
app.route("/api/shares", sharesRouter);
app.route("/api/shared", sharedRouter);

const db = getDb();
const password = "folder-secret";
type Node = { id: string; resourceId: string };

async function call(method: string, path: string, options: { body?: unknown; tokens?: string[]; headers?: Record<string, string> } = {}) {
  const response = await app.request(path, {
    method,
    headers: {
      "X-User-Id": "owner",
      "Content-Type": "application/json",
      ...(options.tokens?.length ? { "X-Folder-Unlock-Tokens": options.tokens.join(",") } : {}),
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as any };
}

const create = (nodeType: "folder" | "markdown" | "mindmap", title: string, parentId: string | null = null): Node =>
  createKnowledgeChild({ actorUserId: "owner", workspaceId: null, parentId, nodeType, title, db });

const mapData = (text: string) => JSON.stringify({ root: { id: "root", text, children: [] } });

function createMap(title: string, parentId: string | null, content: string): Node {
  const map = create("mindmap", title, parentId);
  db.prepare("UPDATE mindmaps SET data = ? WHERE id = ?").run(mapData(content), map.resourceId);
  return map;
}

async function setPassword(folder: Node, newPassword = password, currentPassword?: string) {
  const response = await call("PUT", `/api/knowledge-tree/nodes/${folder.id}/password`, { body: { newPassword, currentPassword } });
  assert.equal(response.status, 200, response.text);
}

async function unlock(folder: Node, value = password): Promise<string> {
  const response = await call("POST", `/api/knowledge-tree/nodes/${folder.id}/unlock`, { body: { password: value } });
  assert.equal(response.status, 200, response.text);
  return response.body.unlockToken;
}

const read = (map: Node, tokens: string[] = []) => call("GET", `/api/mindmaps/${map.resourceId}`, { tokens });
const listedIds = async (tokens: string[] = [], headers: Record<string, string> = {}) =>
  ((await call("GET", "/api/mindmaps", { tokens, headers })).body as Array<{ id: string }>).map((row) => row.id);

test.before(() => {
  initApiTokensTable(db);
  initAuditTables();
  const insertUser = db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')");
  for (const id of ["owner", "other"]) insertUser.run(id, id);
});

test.after(() => closeDb());

test("没解锁时列表里没有、按编号也读不到，解锁后恢复", async () => {
  const folder = create("folder", "战略规划");
  const locked = createMap("机密导图", folder.id, "机密内容");
  const plain = createMap("普通导图", create("folder", "普通目录").id, "普通内容");
  await setPassword(folder);

  const ids = await listedIds();
  assert.ok(!ids.includes(locked.resourceId));
  assert.ok(ids.includes(plain.resourceId), "普通目录里的脑图不受影响");
  assert.equal((await read(plain)).status, 200);

  const hidden = await read(locked);
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden.body, (await call("GET", "/api/mindmaps/00000000-0000-4000-8000-000000000000")).body, "和真的不存在时一样");

  const token = await unlock(folder);
  assert.ok((await listedIds([token])).includes(locked.resourceId));
  assert.equal((await read(locked, [token])).body.data, mapData("机密内容"));
});

test("每一级密码目录都要解锁，别人的令牌和改密码前的令牌无效", async () => {
  const outer = create("folder", "外层");
  const inner = create("folder", "内层", create("folder", "中层", outer.id).id);
  const map = createMap("嵌套导图", inner.id, "嵌套内容");
  await setPassword(outer);
  await setPassword(inner);
  const outerToken = await unlock(outer);
  const innerToken = await unlock(inner);

  assert.equal((await read(map, [outerToken])).status, 404);
  assert.equal((await read(map, [innerToken])).status, 404);
  assert.equal((await read(map, [outerToken, innerToken])).status, 200);

  const othersToken = signFolderUnlockToken({ userId: "other", nodeId: inner.id, notebookId: inner.resourceId, passwordVersion: 1 });
  assert.equal((await read(map, [outerToken, othersToken])).status, 404);

  await setPassword(inner, "changed-secret", password);
  assert.equal((await read(map, [outerToken, innerToken])).status, 404);
  assert.ok(!(await listedIds([outerToken, innerToken])).includes(map.resourceId));
  assert.equal((await read(map, [outerToken, await unlock(inner, "changed-secret")])).status, 200);
});

test("重新锁上后没存完的修改仍能存进去，但响应不带内容", async () => {
  const folder = create("folder", "正在编辑");
  const map = createMap("编辑中的导图", folder.id, "原来的内容");
  await setPassword(folder);
  const path = `/api/mindmaps/${map.resourceId}`;

  const saved = await call("PUT", path, { body: { data: mapData("锁上前最后的修改") } });
  assert.equal(saved.status, 200, "拒绝就会丢掉这次修改");
  assert.equal(saved.body.data, undefined);
  assert.ok(saved.body.updatedAt, "编辑器靠它判断下一次保存有没有冲突");
  const renamed = await call("PUT", path, { body: { title: "改个标题" } });
  assert.doesNotMatch(renamed.text, /锁上前最后的修改/, "只改标题也不能把内容带出来");

  const token = await unlock(folder);
  assert.equal((await read(map, [token])).body.data, mapData("锁上前最后的修改"));
  assert.equal((await call("PUT", path, { body: { title: "解锁后改" }, tokens: [token] })).body.data, mapData("锁上前最后的修改"));
});

test("没解锁时收藏和旧的移动接口按不存在处理，删除不受影响", async () => {
  const folder = create("folder", "收藏与移动");
  const map = createMap("收藏导图", folder.id, "收藏内容");
  await setPassword(folder);
  const path = `/api/mindmaps/${map.resourceId}`;

  assert.equal((await call("PATCH", `${path}/star`, { body: {} })).status, 404);
  assert.equal((await call("PATCH", `${path}/move`, { body: { folderId: null } })).status, 404);
  assert.deepEqual(db.prepare("SELECT starred FROM mindmaps WHERE id = ?").get(map.resourceId), { starred: 0 });

  const token = await unlock(folder);
  assert.equal((await call("PATCH", `${path}/star`, { body: {}, tokens: [token] })).body.starred, 1);
  assert.equal((await call("DELETE", path)).status, 200);
});

test("受限令牌的脑图列表也不返回没解锁的脑图", async () => {
  const root = create("folder", "授权给助手的目录");
  const lockedFolder = create("folder", "授权范围内的密码目录", root.id);
  const plain = createMap("助手可见", root.id, "可见内容");
  const locked = createMap("助手不可见", lockedFolder.id, "不可见内容");
  await setPassword(lockedFolder);
  db.prepare("INSERT INTO api_tokens (id, userId, name, tokenHash, scopes, resourceMode) VALUES ('tok', 'owner', 'AI', 'hash', '[]', 'restricted')").run();
  db.prepare(`INSERT INTO api_token_resources (id, tokenId, resourceType, resourceId, permission, includeDescendants)
    VALUES ('grant', 'tok', 'notebook', ?, 'read', 1)`).run(root.resourceId);
  const asAssistant = {
    "X-Auth-Mode": "api-token", "X-Api-Token-Id": "tok", "X-Api-Resource-Mode": "restricted",
    "X-Api-Scopes": "notes:read,notebooks:read",
  };

  assert.deepEqual(await listedIds([], asAssistant), [plain.resourceId]);
  assert.equal((await call("GET", `/api/mindmaps/${locked.resourceId}`, { headers: asAssistant })).status, 404);
});

test("没解锁不能创建或查看脑图分享，解锁后可以", async () => {
  const folder = create("folder", "分享脑图");
  const map = createMap("要分享的导图", folder.id, "分享内容");
  await setPassword(folder);

  const denied = await call("POST", "/api/shares", { body: { mindmapId: map.resourceId } });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "FOLDER_UNLOCK_REQUIRED");
  assert.deepEqual(denied.body.folder, { id: folder.id, title: "分享脑图" }, "前端要知道该解锁哪个目录");
  assert.equal((await call("GET", `/api/shares/mindmap/${map.resourceId}`)).status, 403);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM mindmap_shares").get() as { count: number }).count, 0);

  const token = await unlock(folder);
  const created = await call("POST", "/api/shares", { body: { mindmapId: map.resourceId }, tokens: [token] });
  assert.equal(created.status, 201);
  assert.equal((await call("GET", `/api/shares/mindmap/${map.resourceId}`, { tokens: [token] })).body.length, 1);
  assert.match((await call("GET", `/api/shared/${created.body.shareToken}/content`)).text, /分享内容/);
});

test("公开的笔记嵌入密码目录里的脑图时不带出内容，同在这个目录里的照常显示", async () => {
  const folder = create("folder", "嵌入脑图");
  const map = createMap("被嵌入的导图", folder.id, "嵌入的机密内容");
  const inside = create("markdown", "目录里的笔记", folder.id);
  const outside = create("markdown", "目录外的笔记", create("folder", "对外资料").id);
  for (const note of [inside, outside]) {
    db.prepare("UPDATE notes SET content = ?, contentFormat = 'markdown' WHERE id = ?").run(`![[mindmap:${map.resourceId}]]`, note.resourceId);
  }
  await setPassword(folder);
  const token = await unlock(folder);
  const publish = async (note: Node) => {
    const share = await call("POST", "/api/shares", { body: { noteId: note.resourceId }, tokens: [token] });
    assert.equal(share.status, 201, share.text);
    return call("GET", `/api/shared/${share.body.shareToken}/content`);
  };

  const fromOutside = await publish(outside);
  assert.equal(fromOutside.status, 200);
  assert.doesNotMatch(fromOutside.text, /嵌入的机密内容|被嵌入的导图/);
  assert.match((await publish(inside)).text, /嵌入的机密内容/);
});
