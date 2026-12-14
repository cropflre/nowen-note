import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-flowchart-mindmap-data-"));
process.env.DB_PATH = path.join(tempDir, "flowchart.db");

const OWNER = "flow-owner";
const VIEWER = "flow-viewer";
const STRANGER = "flow-stranger";
const WORKSPACE = "flow-workspace";
const FLOW_ID = "11111111-1111-4111-8111-111111111111";
const TREE_ID = "22222222-2222-4222-8222-222222222222";
const TEAM_FLOW_ID = "33333333-3333-4333-8333-333333333333";
const BROKEN_ID = "44444444-4444-4444-8444-444444444444";

const flowchart = (text = "投料") => ({
  kind: "flowchart",
  root: {
    id: "root",
    text: "工艺流程",
    children: [{ id: "flow-upgrade-hint", text: "这是一张流程图，请升级到最新版本查看", children: [] }],
  },
  flow: {
    version: 1,
    nodes: [
      { id: "a", shape: "process", x: 0, y: 0, width: 140, height: 56, text },
      { id: "b", shape: "decision", x: 240, y: 0, width: 160, height: 88, text: "是否合格" },
    ],
    edges: [{ id: "e", from: { nodeId: "a", side: "right" }, to: { nodeId: "b", side: "left" }, label: "送检" }],
  },
});
// 旧脚本、插件或 AI 工具只认识 root 时会拼出的数据。
const rootOnly = { root: { id: "root", text: "只剩标题", children: [] } };

let app: Hono;
let db: any;
let closeDb: () => void;

const put = async (id: string, userId: string, body: unknown) => {
  const response = await app.request(`http://localhost/api/mindmaps/${id}`, {
    method: "PUT",
    headers: { "X-User-Id": userId, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() as any };
};
const stored = (id: string) => db.prepare("SELECT title, data, updatedAt FROM mindmaps WHERE id = ?").get(id) as { title: string; data: string; updatedAt: string };

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const schema = await import("../src/db/schema.js");
  const mindmaps = (await import("../src/routes/mindmaps.js")).default;
  db = schema.getDb();
  closeDb = schema.closeDb;
  app = new Hono();
  app.route("/api/mindmaps", mindmaps);

  for (const id of [OWNER, VIEWER, STRANGER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(id, id, "hash");
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, ?, ?)").run(WORKSPACE, "车间", OWNER);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(WORKSPACE, OWNER, "owner");
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(WORKSPACE, VIEWER, "viewer");
});

test.beforeEach(() => {
  db.prepare("DELETE FROM mindmaps").run();
  const insert = db.prepare("INSERT INTO mindmaps (id, userId, workspaceId, title, data, updatedAt) VALUES (?, ?, ?, ?, ?, ?)");
  insert.run(FLOW_ID, OWNER, null, "工艺流程", JSON.stringify(flowchart()), "2026-12-12 10:00:00");
  insert.run(TREE_ID, OWNER, null, "普通脑图", JSON.stringify({ root: { id: "root", text: "讨论 \"kind\":\"flowchart\" 字段", children: [] } }), "2026-12-12 09:00:00");
  insert.run(BROKEN_ID, OWNER, null, "数据损坏", '{"kind":"flowchart"', "2026-12-12 08:00:00");
  insert.run(TEAM_FLOW_ID, OWNER, WORKSPACE, "团队流程", JSON.stringify(flowchart()), "2026-12-12 10:00:00");
});

test.after(() => {
  closeDb?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
});

test("DCC-004: a save that would drop the flowchart body is refused and leaves the map untouched", async () => {
  const before = stored(FLOW_ID);
  const { kind: _kind, ...withoutKind } = flowchart();
  const { flow: _flow, ...withoutFlow } = flowchart();
  const { root: _root, ...withoutRoot } = flowchart();
  const payloads: unknown[] = [
    rootOnly,
    withoutKind,
    withoutFlow,
    withoutRoot,
    { ...flowchart(), kind: "mindmap" },
    { ...flowchart(), flow: {} },
    { ...flowchart(), flow: "已省略" },
    null,
  ];
  for (const data of payloads) {
    for (const form of [data, JSON.stringify(data)]) {
      const response = await put(FLOW_ID, OWNER, { title: "新标题", data: form, expectedUpdatedAt: before.updatedAt });
      assert.equal(response.status, 400, JSON.stringify(form));
      assert.equal(response.json.code, "FLOWCHART_DATA_REQUIRED");
      assert.match(response.json.error, /kind/);
      assert.match(response.json.error, /flow/);
      assert.deepEqual(stored(FLOW_ID), before);
    }
  }
  const broken = await put(FLOW_ID, OWNER, { data: "{not json" });
  assert.equal(broken.status, 400);
  assert.deepEqual(stored(FLOW_ID), before);
});

test("complete flowcharts, title changes and ordinary mind maps save as before", async () => {
  const asObject = await put(FLOW_ID, OWNER, { data: flowchart("新投料") });
  assert.equal(asObject.status, 200);
  assert.deepEqual(JSON.parse(stored(FLOW_ID).data), flowchart("新投料"));

  const asString = await put(FLOW_ID, OWNER, { data: JSON.stringify(flowchart("再改")), expectedUpdatedAt: asObject.json.updatedAt });
  assert.equal(asString.status, 200);
  assert.equal(stored(FLOW_ID).data, JSON.stringify(flowchart("再改")));

  // 清空画布是正常编辑，不能拦。
  const cleared = await put(FLOW_ID, OWNER, { data: { ...flowchart(), flow: { version: 1, nodes: [], edges: [] } } });
  assert.equal(cleared.status, 200);

  const renamed = await put(FLOW_ID, OWNER, { title: "改名" });
  assert.equal(renamed.status, 200);
  assert.equal(stored(FLOW_ID).title, "改名");

  assert.equal((await put(TREE_ID, OWNER, { data: rootOnly })).status, 200);
  assert.equal((await put(BROKEN_ID, OWNER, { data: rootOnly })).status, 200);
});

test("permission and version checks still come first", async () => {
  const before = stored(TEAM_FLOW_ID);
  for (const userId of [VIEWER, STRANGER]) {
    const denied = await put(TEAM_FLOW_ID, userId, { data: rootOnly });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, "FORBIDDEN");
  }
  const stale = await put(TEAM_FLOW_ID, OWNER, { data: rootOnly, expectedUpdatedAt: "2020-01-01 00:00:00" });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, "MINDMAP_CONFLICT");
  assert.deepEqual(stored(TEAM_FLOW_ID), before);
});

test("the list tells flowcharts from mind maps and survives damaged rows", async () => {
  const list = async (userId: string, workspaceId = "") => {
    const response = await app.request(`http://localhost/api/mindmaps?workspaceId=${workspaceId}`, { headers: { "X-User-Id": userId } });
    return { status: response.status, json: await response.json() as any };
  };
  const personal = await list(OWNER);
  assert.equal(personal.status, 200);
  const kinds = Object.fromEntries(personal.json.map((item: any) => [item.id, item.kind]));
  assert.deepEqual(kinds, { [FLOW_ID]: "flowchart", [TREE_ID]: null, [BROKEN_ID]: null });
  assert.equal(personal.json.some((item: any) => "data" in item), false);

  const team = await list(VIEWER, WORKSPACE);
  assert.deepEqual(team.json.map((item: any) => item.kind), ["flowchart"]);
  assert.equal((await list(STRANGER, WORKSPACE)).status, 403);
});
