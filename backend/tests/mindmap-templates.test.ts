import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-mindmap-templates-"));
process.env.DB_PATH = path.join(tempDir, "templates.db");

const OWNER = "template-owner";
const VIEWER = "template-viewer";
const STRANGER = "template-stranger";
const WORKSPACE = "template-workspace";

const root = (text = "目标") => ({ id: "root", text, children: [] });
const template = { root: root(), isTemplate: true };
const flowTemplate = { kind: "flowchart", root: root("流程"), flow: { version: 1, nodes: [], edges: [] }, isTemplate: true };

let app: Hono;
let db: any;
let closeDb: () => void;

const request = async (userId: string, method: string, url: string, body?: unknown) => {
  const response = await app.request(`http://localhost/api${url}`, {
    method,
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() as any };
};
const create = async (userId: string, data: unknown, workspaceId = "") => {
  const created = await request(userId, "POST", `/mindmaps?workspaceId=${workspaceId}`, { title: "图", data: JSON.stringify(data) });
  assert.equal(created.status, 201);
  return created.json.id as string;
};
const templateIds = async (userId: string, workspaceId = "") => {
  const list = await request(userId, "GET", `/mindmaps?workspaceId=${workspaceId}`);
  assert.equal(list.status, 200);
  return list.json.filter((item: any) => item.isTemplate === 1).map((item: any) => item.id) as string[];
};
const stored = (id: string) => (db.prepare("SELECT data FROM mindmaps WHERE id = ?").get(id) as { data: string }).data;

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  await import("../src/runtime/knowledge-tree.js");
  const schema = await import("../src/db/schema.js");
  const mindmaps = (await import("../src/routes/mindmaps.js")).default;
  const tree = (await import("../src/routes/knowledge-tree.js")).default;
  db = schema.getDb();
  closeDb = schema.closeDb;
  app = new Hono();
  app.route("/api/mindmaps", mindmaps);
  app.route("/api/knowledge-tree/", tree);

  for (const id of [OWNER, VIEWER, STRANGER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(id, id, "hash");
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, ?, ?)").run(WORKSPACE, "车间", OWNER);
  for (const [userId, role] of [[OWNER, "owner"], [VIEWER, "viewer"]]) {
    db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(WORKSPACE, userId, role);
  }
});

test.after(() => {
  closeDb?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
});

test("the list marks only maps whose own data says they are templates", async () => {
  const marked = [await create(OWNER, template), await create(OWNER, flowTemplate)];
  for (const data of [
    { root: root() },
    { root: root(), isTemplate: false },
    { root: root(), isTemplate: "true" },
    { root: { ...root(), isTemplate: true } },
    { root: root('"isTemplate": true') },
  ]) await create(OWNER, data);
  const broken = await create(OWNER, template);
  db.prepare("UPDATE mindmaps SET data = ? WHERE id = ?").run('{"isTemplate":true', broken);

  assert.deepEqual(new Set(await templateIds(OWNER)), new Set(marked));
  const list = await request(OWNER, "GET", "/mindmaps");
  assert.equal(list.json.length, 8);
  assert.ok(list.json.every((item: any) => item.isTemplate === 0 || item.isTemplate === 1));
  assert.equal(list.json.find((item: any) => item.id === marked[1]).kind, "flowchart");
});

test("templates can only be seen, changed, deleted or used with the permissions of ordinary mind maps", async () => {
  const personal = await create(OWNER, template);
  const team = await create(OWNER, template, WORKSPACE);

  // 读不到源图或别人的模板，也就没有内容可以复制。
  for (const userId of [VIEWER, STRANGER]) {
    assert.equal((await request(userId, "GET", `/mindmaps/${personal}`)).status, 403);
    assert.deepEqual(await templateIds(userId), []);
  }
  assert.equal((await request(STRANGER, "GET", `/mindmaps/${team}`)).status, 403);
  assert.equal((await request(STRANGER, "GET", `/mindmaps?workspaceId=${WORKSPACE}`)).status, 403);

  // 团队里的只读成员看得到模板，但不能改、不能删，也不能在团队里用它新建。
  assert.deepEqual(await templateIds(VIEWER, WORKSPACE), [team]);
  for (const userId of [VIEWER, STRANGER]) {
    assert.equal((await request(userId, "PUT", `/mindmaps/${team}`, { data: { root: root("被改了") } })).status, 403);
    assert.equal((await request(userId, "DELETE", `/mindmaps/${team}`)).status, 403);
    const created = await request(userId, "POST", `/knowledge-tree/nodes?workspaceId=${WORKSPACE}`, { parentId: null, nodeType: "mindmap", title: "新图" });
    assert.equal(created.status, 403, JSON.stringify(created.json));
  }
  assert.deepEqual(JSON.parse(stored(team)), template);

  assert.equal((await request(OWNER, "DELETE", `/mindmaps/${team}`)).status, 200);
  assert.deepEqual(await templateIds(OWNER, WORKSPACE), []);
  assert.equal(
    (db.prepare("SELECT isDeleted FROM knowledge_tree_nodes WHERE resourceType = 'mindmap' AND resourceId = ?").get(team) as any).isDeleted,
    1,
    "删除模板走回收站",
  );
});
