import "./setup-db-isolation";
import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";
import { Hono } from "hono";

import { closeDb, getDb } from "../src/db/schema";

/**
 * 网文工坊的 API Token 边界（MCP 走的就是这条路）：
 * scope、restricted 的笔记本授权、unrestricted 不得改团队作品，
 * 以及任何 Token 都不能调用宿主 AI 或删除整部作品。
 */

const USER = "novel-token-user";
const OTHER = "novel-token-other";
const TOKEN = "novel-token";
const BASE = "/api/novel-studio";
const READ = ["notes:read"];
const WRITE = ["notes:read", "notes:write"];
const BUNDLE = { format: "nowen-novel-bible", version: 1, project: { title: "导入的书" } };

type Mode = "restricted" | "unrestricted";
let app: Hono;

const db = () => getDb();

async function call(mode: Mode, scopes: string[], method: string, url: string, body?: unknown) {
  const response = await app.request(`${BASE}${url}`, {
    method,
    headers: {
      "X-Auth-Mode": "api-token",
      "X-Api-Token-Id": TOKEN,
      "X-Api-Resource-Mode": mode,
      "X-Api-Scopes": scopes.join(","),
      "X-User-Id": USER,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

async function denied(response: ReturnType<typeof call>, code: string, label = code): Promise<void> {
  const { status, body } = await response;
  assert.equal(status, 403, `${label}: ${JSON.stringify(body)}`);
  assert.equal(body.code, code, label);
}

function grant(notebookId: string, permission: "read" | "write", includeDescendants = true): void {
  db().prepare(`
    INSERT INTO api_token_resources(id, tokenId, resourceType, resourceId, permission, includeDescendants)
    VALUES (?, ?, 'notebook', ?, ?, ?)
  `).run(`grant-${notebookId}`, TOKEN, notebookId, permission, includeDescendants ? 1 : 0);
}

function project(id: string, options: { userId?: string; workspaceId?: string; notebookId?: string } = {}): void {
  db().prepare("INSERT INTO novel_projects(id, userId, workspaceId, notebookId, title) VALUES (?, ?, ?, ?, ?)")
    .run(id, options.userId ?? USER, options.workspaceId ?? null, options.notebookId ?? null, id);
}

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { initApiTokensTable } = await import("../src/lib/api-tokens.js");
  const { enforceApiTokenAccess } = await import("../src/middleware/api-token-resource-scope.js");
  const { default: novelStudio } = await import("../src/routes/novel-studio.js");
  const { getPluginService } = await import("../src/plugins/pluginService.js");
  const { NOVEL_STUDIO_PLUGIN_ID } = await import("../src/plugins/bundledOfficialPlugins.js");
  initApiTokensTable(db());
  await getPluginService().installBundledPlugin(NOVEL_STUDIO_PLUGIN_ID, USER);
  db().exec(`
    INSERT INTO users(id, username, passwordHash) VALUES ('${USER}', '${USER}', 'x'), ('${OTHER}', '${OTHER}', 'x');
    INSERT INTO workspaces(id, name, ownerId) VALUES ('token-ws', '团队', '${OTHER}');
    INSERT INTO workspace_members(workspaceId, userId, role) VALUES ('token-ws', '${OTHER}', 'owner'), ('token-ws', '${USER}', 'editor');
    INSERT INTO notebooks(id, userId, name) VALUES ('nb-allowed', '${USER}', '授权'), ('nb-denied', '${USER}', '未授权');
    INSERT INTO notebooks(id, userId, name, parentId) VALUES ('nb-allowed-child', '${USER}', '第一卷', 'nb-allowed');
    INSERT INTO notebooks(id, userId, name, workspaceId) VALUES ('nb-team', '${OTHER}', '团队稿件', 'token-ws');
    INSERT INTO notes(id, userId, notebookId, title, content, contentText, contentFormat) VALUES
      ('note-allowed', '${USER}', 'nb-allowed-child', '第一章', '他嘴角勾起。', '', 'markdown'),
      ('note-denied', '${USER}', 'nb-denied', '别处', '他嘴角勾起。', '', 'markdown');
    INSERT INTO api_tokens(id, userId, name, tokenHash, scopes, resourceMode) VALUES ('${TOKEN}', '${USER}', 'MCP', 'hash', '[]', 'restricted');
  `);
  app = new Hono();
  app.use("/api/*", enforceApiTokenAccess);
  app.route(BASE, novelStudio);
});

beforeEach(() => {
  db().exec("DELETE FROM api_token_resources; DELETE FROM novel_projects;");
  project("p-allowed", { notebookId: "nb-allowed" });
  project("p-child", { notebookId: "nb-allowed-child" });
  project("p-denied", { notebookId: "nb-denied" });
  project("p-unbound");
  project("p-team", { userId: OTHER, workspaceId: "token-ws", notebookId: "nb-team" });
});

after(() => closeDb());

test("reading, linting and context packs need notes:read; every change needs notes:write", async () => {
  grant("nb-allowed", "write");
  for (const mode of ["restricted", "unrestricted"] as const) {
    const reads: Array<[string, string, unknown?]> = [
      ["GET", "/projects"], ["GET", "/projects/p-allowed"], ["GET", "/projects/p-allowed/export"],
      ["POST", "/projects/p-allowed/context-pack", {}], ["POST", "/lint", { markdown: "他嘴角勾起。" }],
    ];
    for (const [method, url, body] of reads) {
      assert.equal((await call(mode, READ, method, url, body)).status, 200, `${mode} ${method} ${url}`);
      await denied(call(mode, ["tasks:read", "notebooks:read"], method, url, body), "API_TOKEN_SCOPE_REQUIRED", `${mode} ${method} ${url}`);
    }
    const writes: Array<[string, string, unknown?]> = [
      ["POST", "/projects", { title: "新书", notebookId: "nb-allowed" }],
      ["POST", "/projects/import", { bundle: BUNDLE, notebookId: "nb-allowed" }],
      ["PUT", "/projects/p-allowed", { title: "改名" }],
      ["POST", "/projects/p-allowed/import", { bundle: BUNDLE }],
      ["POST", "/projects/p-allowed/characters", { name: `角色${mode}` }],
      ["POST", "/projects/p-allowed/foreshadowings", { title: `伏笔${mode}` }],
      ["POST", "/projects/p-allowed/state-diff/apply", { confirmed: true, diff: { chapter: 2 } }],
    ];
    for (const [method, url, body] of writes) {
      await denied(call(mode, READ, method, url, body), "API_TOKEN_SCOPE_REQUIRED", `${mode} ${method} ${url}`);
      const { status, body: result } = await call(mode, WRITE, method, url, body);
      assert.ok(status === 200 || status === 201, `${mode} ${method} ${url}: ${JSON.stringify(result)}`);
    }
  }
});

test("a restricted token sees and changes only projects bound to granted notebooks", async () => {
  grant("nb-allowed", "write");
  const list = await call("restricted", WRITE, "GET", "/projects");
  assert.deepEqual(list.body.projects.map((item: any) => item.id).sort(), ["p-allowed", "p-child"]);
  for (const id of ["p-denied", "p-unbound", "p-team", "missing"]) {
    await denied(call("restricted", WRITE, "GET", `/projects/${id}`), "API_TOKEN_RESOURCE_DENIED", id);
    await denied(call("restricted", WRITE, "GET", `/projects/${id}/export`), "API_TOKEN_RESOURCE_DENIED", id);
    await denied(call("restricted", WRITE, "POST", `/projects/${id}/characters`, { name: "越权" }), "API_TOKEN_RESOURCE_DENIED", id);
    await denied(call("restricted", WRITE, "POST", "/lint", { markdown: "正文", projectId: id }), "API_TOKEN_RESOURCE_DENIED", id);
  }

  await denied(call("restricted", WRITE, "POST", "/projects", { title: "没绑定" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("restricted", WRITE, "POST", "/projects", { title: "绑到别处", notebookId: "nb-denied" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("restricted", WRITE, "POST", "/projects/import", { bundle: BUNDLE }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("restricted", WRITE, "PUT", "/projects/p-allowed", { notebookId: "nb-denied" }), "API_TOKEN_RESOURCE_DENIED", "改绑到未授权笔记本");
  await denied(call("restricted", WRITE, "PUT", "/projects/p-allowed", { notebookId: null }), "API_TOKEN_RESOURCE_DENIED", "解绑会让作品脱离授权范围");

  const lint = await call("restricted", READ, "POST", "/lint", { noteId: "note-allowed" });
  assert.equal(lint.status, 200, JSON.stringify(lint.body));
  assert.equal(lint.body.project.id, "p-child");
  await denied(call("restricted", READ, "POST", "/lint", { noteId: "note-denied" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("restricted", READ, "GET", "/projects?noteId=note-denied"), "API_TOKEN_RESOURCE_DENIED");
});

test("a read grant cannot write, and a grant without descendants does not reach child notebooks", async () => {
  grant("nb-allowed", "read", false);
  assert.deepEqual((await call("restricted", WRITE, "GET", "/projects")).body.projects.map((item: any) => item.id), ["p-allowed"]);
  assert.equal((await call("restricted", WRITE, "POST", "/projects/p-allowed/context-pack", {})).status, 200);
  await denied(call("restricted", WRITE, "PUT", "/projects/p-allowed", { title: "改名" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("restricted", WRITE, "POST", "/projects", { title: "新书", notebookId: "nb-allowed" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("restricted", READ, "GET", "/projects/p-child"), "API_TOKEN_RESOURCE_DENIED");
  // 自动匹配也不能把授权范围外的作品带出来
  db().prepare("UPDATE api_token_resources SET resourceId = 'nb-allowed-child' WHERE tokenId = ?").run(TOKEN);
  db().prepare("DELETE FROM novel_projects WHERE id = 'p-child'").run();
  const lint = await call("restricted", READ, "POST", "/lint", { noteId: "note-allowed" });
  assert.equal(lint.status, 200, JSON.stringify(lint.body));
  assert.equal(lint.body.project, null);
});

test("a team notebook granted to a restricted token works until the member loses access", async () => {
  grant("nb-team", "write");
  assert.deepEqual((await call("restricted", READ, "GET", "/projects")).body.projects.map((item: any) => item.id), ["p-team"]);
  assert.equal((await call("restricted", WRITE, "POST", "/projects/p-team/characters", { name: "沈砚" })).status, 201);
  db().prepare("UPDATE workspace_members SET role = 'viewer' WHERE workspaceId = 'token-ws' AND userId = ?").run(USER);
  await denied(call("restricted", WRITE, "POST", "/projects/p-team/characters", { name: "陆九" }), "API_TOKEN_RESOURCE_DENIED");
  db().prepare("UPDATE workspace_members SET role = 'editor' WHERE workspaceId = 'token-ws' AND userId = ?").run(USER);
});

test("an unrestricted token manages personal projects but cannot change team ones", async () => {
  assert.equal((await call("unrestricted", WRITE, "GET", "/projects")).body.projects.length, 4);
  assert.equal((await call("unrestricted", WRITE, "POST", "/projects", { title: "个人新书" })).status, 201);
  assert.equal((await call("unrestricted", READ, "GET", "/projects/p-team")).status, 200);
  await denied(call("unrestricted", WRITE, "PUT", "/projects/p-team", { title: "改名" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("unrestricted", WRITE, "POST", "/projects", { title: "团队新书", workspaceId: "token-ws" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("unrestricted", WRITE, "POST", "/projects?workspaceId=token-ws", { title: "团队新书" }), "API_TOKEN_RESOURCE_DENIED");
  await denied(call("unrestricted", WRITE, "POST", "/projects/import?workspaceId=token-ws", { bundle: BUNDLE }), "API_TOKEN_RESOURCE_DENIED");
});

test("no token can call the host AI, delete a whole project or reach unknown endpoints", async () => {
  grant("nb-allowed", "write");
  for (const mode of ["restricted", "unrestricted"] as const) {
    await denied(call(mode, WRITE, "POST", "/ai/stream", { action: "draft", instruction: "写" }), "API_TOKEN_SELF_MANAGEMENT_DENIED", mode);
    await denied(call(mode, WRITE, "DELETE", "/projects/p-allowed"), "API_TOKEN_ENDPOINT_DENIED", mode);
    await denied(call(mode, WRITE, "DELETE", "/projects/p-allowed/"), "API_TOKEN_ENDPOINT_DENIED", `${mode} 结尾斜杠`);
    await denied(call(mode, WRITE, "GET", "/unknown"), "API_TOKEN_ENDPOINT_DENIED", mode);
  }
  assert.ok(db().prepare("SELECT 1 FROM novel_projects WHERE id = 'p-allowed'").get());
});
