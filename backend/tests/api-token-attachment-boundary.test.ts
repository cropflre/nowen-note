import assert from "node:assert/strict";
import dns from "node:dns";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import { Hono } from "hono";
import type Database from "better-sqlite3";

// 附件归哪些笔记本，由引用它的笔记推出。限定范围的 Token 不能自己写入一个引用，
// 把授权范围外的附件变成“自己笔记里的附件”。这里全部走真实路由。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-token-attachments-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.ATTACHMENT_LEGACY_PUBLIC_URL = "false";
process.env.ATTACHMENT_SIGNING_SECRET = "token-attachment-boundary-secret";

const SCOPES = ["notes:read", "notes:write", "notebooks:read", "notebooks:write", "attachments:write", "tasks:read", "tasks:write", "export:import"];
const RAW_TOKEN = "nkn_attachment-boundary-restricted-token";
const RAW_UNRESTRICTED = "nkn_attachment-boundary-unrestricted-token";
const GRANTED = "11111111-1111-4111-8111-111111111111";
const PRIVATE = "22222222-2222-4222-8222-222222222222";
const TEAM_GRANTED = "33333333-3333-4333-8333-333333333333";
const TEAM_OTHER = "44444444-4444-4444-8444-444444444444";

let db: Database.Database;
let closeDb: () => void;
let app: Hono;

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  const schema = await import("../src/db/schema");
  db = schema.getDb();
  closeDb = schema.closeDb;
  const { hashApiToken, initApiTokensTable } = await import("../src/lib/api-tokens");
  initApiTokensTable(db);
  const { enforceApiTokenAccess } = await import("../src/middleware/api-token-resource-scope");

  db.exec("INSERT INTO users (id, username, passwordHash) VALUES ('u', 'u', 'h')");
  db.exec("INSERT INTO workspaces (id, name, ownerId) VALUES ('team-1', '团队一', 'u'), ('team-2', '团队二', 'u')");
  db.exec("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('team-1', 'u', 'owner'), ('team-2', 'u', 'owner')");
  db.exec(`INSERT INTO notebooks (id, userId, workspaceId, name) VALUES
    ('nb-granted', 'u', NULL, '授权笔记本'), ('nb-private', 'u', NULL, '未授权笔记本'),
    ('nb-team-1', 'u', 'team-1', '团队一笔记本'), ('nb-team-2', 'u', 'team-2', '团队二笔记本')`);
  const note = db.prepare("INSERT INTO notes (id, userId, workspaceId, notebookId, title, content, contentText, contentFormat) VALUES (?, 'u', ?, ?, ?, ?, '', 'markdown')");
  note.run(GRANTED, null, "nb-granted", "授权笔记", "原文 ^blk_original\n");
  note.run(PRIVATE, null, "nb-private", "未授权笔记", "私密\n");
  note.run(TEAM_GRANTED, "team-1", "nb-team-1", "团队一笔记", "团队一\n");
  note.run(TEAM_OTHER, "team-2", "nb-team-2", "团队二笔记", "团队二\n");
  db.exec(`INSERT OR IGNORE INTO knowledge_tree_nodes
    (id, userId, workspaceId, scopeKey, parentId, nodeType, resourceType, resourceId, sortOrder, isExpanded, isDeleted)
    VALUES ('notebook:nb-granted', 'u', NULL, 'personal:u', NULL, 'folder', 'notebook', 'nb-granted', 0, 1, 0),
      ('notebook:nb-private', 'u', NULL, 'personal:u', NULL, 'folder', 'notebook', 'nb-private', 0, 1, 0)`);
  const addToken = db.prepare("INSERT INTO api_tokens (id, userId, name, tokenHash, scopes, resourceMode) VALUES (?, 'u', 'Agent', ?, ?, ?)");
  addToken.run("token", hashApiToken(RAW_TOKEN), JSON.stringify(SCOPES), "restricted");
  addToken.run("token-all", hashApiToken(RAW_UNRESTRICTED), JSON.stringify(SCOPES), "unrestricted");
  db.exec(`INSERT INTO api_token_resources (id, tokenId, resourceType, resourceId, permission, includeDescendants) VALUES
    ('grant-1', 'token', 'notebook', 'nb-granted', 'write', 1), ('grant-2', 'token', 'notebook', 'nb-team-1', 'write', 1)`);

  // 公众号导入在加载时就取走 DNS 函数，用例不访问外网。
  mock.method(dns, "resolve4", (_: string, done: (error: null, records: string[]) => void) => done(null, ["93.184.216.34"]));
  mock.method(dns, "resolve6", (_: string, done: (error: null, records: string[]) => void) => done(null, []));
  // 与生产入口一致：拆分接口在挂载笔记路由之前装上。
  (await import("../src/runtime/note-split")).installNoteSplitRoutes((await import("../src/routes/notes")).default);

  app = new Hono();
  // 与生产入口一致：下载路由挂在 Token 中间件之前。
  app.get("/api/attachments/:id", (await import("../src/routes/attachments")).handleDownloadAttachment);
  app.use("*", async (c, next) => {
    c.req.raw.headers.set("X-User-Id", "u");
    if (c.req.header("X-Test-Token") !== "yes") return next();
    c.req.raw.headers.set("X-Auth-Mode", "api-token");
    c.req.raw.headers.set("X-Api-Token-Id", "token");
    c.req.raw.headers.set("X-Api-Resource-Mode", "restricted");
    c.req.raw.headers.set("X-Api-Scopes", SCOPES.join(","));
    return enforceApiTokenAccess(c, next);
  });
  for (const name of ["files", "attachments", "mindmaps", "notes", "blocks", "tasks", "export", "knowledge-tree", "url-import"]) {
    app.route(`/api/${name}`, (await import(`../src/routes/${name}`)).default);
  }
});

after(() => {
  mock.restoreAll();
  closeDb?.();
  fs.rmSync(directory, { recursive: true, force: true });
});

function send(asToken: boolean, url: string, method = "GET", body?: unknown): Promise<Response> {
  return Promise.resolve(app.request(url, {
    method,
    headers: { "Content-Type": "application/json", ...(asToken ? { "X-Test-Token": "yes" } : {}) },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  }));
}
const token = (url: string, method?: string, body?: unknown) => send(true, url, method, body);
const owner = (url: string, method?: string, body?: unknown) => send(false, url, method, body);

let uploads = 0;
async function upload(noteId: string): Promise<string> {
  uploads += 1;
  const form = new FormData();
  form.set("noteId", noteId);
  form.set("file", new File([`内容 ${uploads}`], `file-${uploads}.txt`, { type: "text/plain" }));
  const response = await app.request("/api/attachments", { method: "POST", body: form });
  const payload = await response.json() as { id: string };
  assert.equal(response.status, 201, JSON.stringify(payload));
  return payload.id;
}

const version = (noteId: string) => db.prepare("SELECT version FROM notes WHERE id = ?").pluck().get(noteId) as number;
const content = (noteId: string) => db.prepare("SELECT content FROM notes WHERE id = ?").pluck().get(noteId) as string;
const link = (id: string) => `![图](/api/attachments/${id})`;
const save = (noteId: string, text: string, contentFormat = "markdown") =>
  ({ content: text, contentText: "", contentFormat, version: version(noteId) });
/** 知识树写接口要求带上预览时看到的状态。 */
async function preview(nodeId: string) {
  const { nodes } = await (await owner("/api/knowledge-tree")).json() as
    { nodes: Array<{ id: string; updatedAt: string; title: string; parentId: string | null; childCount: number }> };
  const node = nodes.find((item) => item.id === nodeId)!;
  return { expectedUpdatedAt: node.updatedAt, expectedTitle: node.title, expectedParentId: node.parentId, expectedChildCount: node.childCount };
}

test("DCC-006: a scoped token cannot reach files outside its notebooks by writing their IDs into a note", async () => {
  const secret = await upload(PRIVATE);
  assert.equal((await token(`/api/files/${secret}`)).status, 403);

  db.exec("INSERT INTO tasks (id, userId, title, description) VALUES ('task', 'u', '待办', '说明')");
  const taskUpdatedAt = db.prepare("SELECT updatedAt FROM tasks WHERE id = 'task'").pluck().get();
  const hidden = (escape: string) => link(secret).replaceAll("-", escape);
  const attempts: Array<[string, () => Promise<Response>]> = [
    ["改写笔记", () => token(`/api/notes/${GRANTED}`, "PUT", save(GRANTED, link(secret)))],
    ["请求体转义", () => token(`/api/notes/${GRANTED}`, "PUT", JSON.stringify(save(GRANTED, link(secret))).replaceAll(secret, secret.replaceAll("-", "\\u002d")))],
    ["正文 JSON 转义", () => token(`/api/notes/${GRANTED}`, "PUT", save(GRANTED, hidden("\\u002d"), "tiptap-json"))],
    ["嵌套转义", () => token(`/api/notes/${GRANTED}`, "PUT",
      JSON.stringify(save(GRANTED, hidden("\\u002d"), "tiptap-json")).replaceAll("\\\\u002d", "\\u005cu002d"))],
    ["HTML 实体", () => token(`/api/notes/${GRANTED}`, "PUT", save(GRANTED, hidden("&#45;"), "html"))],
    ["HTML 十六进制实体", () => token(`/api/notes/${GRANTED}`, "PUT", save(GRANTED, hidden("&#x2d;"), "html"))],
    ["URL 编码", () => token(`/api/notes/${GRANTED}`, "PUT", save(GRANTED, hidden("%2D")))],
    ["伪装成上传", () => Promise.resolve(app.request(`/api/notes/${GRANTED}`, {
      method: "PUT",
      headers: { "X-Test-Token": "yes", "Content-Type": "multipart/form-data; boundary=x" },
      body: JSON.stringify(save(GRANTED, link(secret))),
    }))],
    ["新建笔记", () => token("/api/notes", "POST", { notebookId: "nb-granted", title: "新", content: link(secret), contentFormat: "markdown" })],
    ["新建块", () => token(`/api/blocks/${GRANTED}`, "POST", { text: link(secret), operationId: "operation-create", expectedNoteVersion: version(GRANTED) })],
    ["改写块", () => token(`/api/blocks/${GRANTED}/blk_original`, "PUT", { text: link(secret), operationId: "operation-update", expectedNoteVersion: version(GRANTED) })],
    ["待办转笔记", () => token("/api/tasks/task/note", "POST", {
      requestId: "55555555-5555-4555-8555-555555555555", notebookId: "nb-granted", title: "待办", description: link(secret),
      expectedTaskUpdatedAt: taskUpdatedAt, expectedTaskTitle: "待办", expectedTaskDescription: "说明",
    })],
    // 新建 Markdown 时标题会写进正文；文章正文由外部网页决定。两处都不经过正文检查，之后再原样保存一次就会登记引用。
    ["知识树新建", async () => token("/api/knowledge-tree/nodes", "POST",
      { parentId: "notebook:nb-granted", nodeType: "markdown", title: link(secret), ...await preview("notebook:nb-granted") })],
    ["知识树改名", async () => token(`/api/knowledge-tree/nodes/note:${GRANTED}`, "PATCH", { title: link(secret), ...await preview(`note:${GRANTED}`) })],
    ["公众号文章", async () => {
      const article = mock.method(globalThis, "fetch", async () =>
        new Response(`<h1 id="activity-name">文章</h1><div id="js_content"><p>${link(secret)}</p></div>`));
      try {
        return await token("/api/url-import", "POST", { url: "https://mp.weixin.qq.com/s/article", notebookId: "nb-granted" });
      } finally {
        article.mock.restore();
      }
    }],
    ["导入笔记", () => token("/api/export/import", "POST", { notebookId: "nb-granted", notes: [{ title: "导入", content: link(secret), contentText: "", contentFormat: "markdown" }] })],
  ];
  const attachmentsBefore = db.prepare("SELECT COUNT(*) FROM attachments").pluck().get();
  const notesBefore = db.prepare("SELECT COUNT(*) FROM notes").pluck().get();
  for (const [name, attempt] of attempts) {
    const response = await attempt();
    assert.equal(response.status, 403, `${name}: ${await response.clone().text()}`);
    assert.equal((await response.json() as { code: string }).code, "API_TOKEN_RESOURCE_DENIED", name);
    assert.equal(content(GRANTED), "原文 ^blk_original\n", `${name}: 正文不能被改动`);
    assert.equal((await token(`/api/files/${secret}`)).status, 403, `${name}: 附件仍不可读`);
  }
  assert.equal(db.prepare("SELECT COUNT(*) FROM attachments").pluck().get(), attachmentsBefore, "不能复制出新的附件");
  assert.equal(db.prepare("SELECT COUNT(*) FROM notes").pluck().get(), notesBefore, "不能留下新笔记");
  assert.equal(db.prepare("SELECT COUNT(*) FROM attachment_references WHERE attachmentId = ?").pluck().get(secret), 0);

  // 协同增量是二进制，无法核对内容，直接拒绝。
  const binary = await token(`/api/notes/${GRANTED}/yjs/subdocuments/section`, "POST", { updateBase64: "AAA=", generation: 1 });
  assert.equal((await binary.json() as { code: string }).code, "API_TOKEN_ENDPOINT_DENIED");
});

test("DCC-006: a scoped token can only upload and download files in its notebooks", async () => {
  const secret = await upload(PRIVATE);
  const own = await upload(GRANTED);
  const download = async (id: string, bearer: string) =>
    (await app.request(`/api/attachments/${id}`, { headers: { Authorization: `Bearer ${bearer}` } })).status;
  assert.equal(await download(secret, RAW_TOKEN), 404);
  assert.equal(await download(own, RAW_TOKEN), 200);
  assert.equal(await download(secret, RAW_UNRESTRICTED), 200, "不限范围的 Token 不受影响");

  // 列表附带的临时地址不用登录就能下载，不能比列表本身多。
  const list = await (await token("/api/files")).json() as { items: Array<{ id: string }>; accessUrls: Record<string, string> };
  const listed = list.items.map((item) => item.id);
  assert.ok(listed.includes(own) && !listed.includes(secret));
  assert.deepEqual(Object.keys(list.accessUrls).sort(), listed.sort());
  assert.equal((await app.request(list.accessUrls[own])).status, 200);

  const uploadAsToken = async (url: string, noteId?: string) => {
    const form = new FormData();
    if (noteId) form.set("noteId", noteId);
    form.set("file", new File(["令牌上传"], "token.txt", { type: "text/plain" }));
    return (await app.request(url, { method: "POST", headers: { "X-Test-Token": "yes" }, body: form })).status;
  };
  assert.equal(await uploadAsToken("/api/attachments", PRIVATE), 403);
  assert.equal(await uploadAsToken("/api/files/upload"), 403, "不能上传没有绑定笔记的文件");
  assert.equal(await uploadAsToken("/api/attachments", GRANTED), 201);
});

test("DCC-006: a token scoped to one team cannot pull in another team's file", async () => {
  const other = await upload(TEAM_OTHER);
  const own = await upload(TEAM_GRANTED);
  assert.equal((await token(`/api/notes/${TEAM_GRANTED}`, "PUT", save(TEAM_GRANTED, link(other)))).status, 403);
  assert.equal((await token(`/api/files/${other}`)).status, 403);
  assert.equal((await token(`/api/notes/${TEAM_GRANTED}`, "PUT", save(TEAM_GRANTED, link(own)))).status, 200);
  assert.equal((await token(`/api/files/${own}`)).status, 200);
});

test("files the owner already placed in an authorized note stay usable for the token", async () => {
  const shared = await upload(PRIVATE);
  const own = await upload(GRANTED);
  const text = `${link(shared)}\n\n${link(own)}\n`;
  assert.equal((await owner(`/api/notes/${GRANTED}`, "PUT", save(GRANTED, text))).status, 200);
  assert.equal((await token(`/api/files/${shared}`)).status, 200, "授权笔记引用的附件可读");
  assert.equal((await token("/api/notes", "POST", { notebookId: "nb-granted", title: "引用同一张图", content: link(shared), contentFormat: "markdown" })).status, 201);

  // 块级保存不登记引用：原样写回不能因此被拒。
  db.prepare("DELETE FROM attachment_references WHERE attachmentId = ?").run(shared);
  assert.equal((await token(`/api/files/${shared}`)).status, 403);
  const rewritten = await token(`/api/notes/${GRANTED}`, "PUT", save(GRANTED, `${content(GRANTED)}\n补充一段\n`));
  assert.equal(rewritten.status, 200, await rewritten.clone().text());
  assert.match(content(GRANTED), /补充一段/);
});

test("DCC-006: file details hide diagrams outside the token's notebooks", async () => {
  const file = await upload(GRANTED);
  const data = JSON.stringify({ root: { id: "root", text: "根", children: [{ id: "a", text: "节点", children: [], attachments: [{ id: file, name: "f", mimeType: "text/plain", size: 1 }] }] } });
  const create = async (title: string, notebookId?: string) => {
    const response = await owner("/api/mindmaps", "POST", { title, data, ...(notebookId ? { notebookId } : {}) });
    const payload = await response.json() as { id: string };
    assert.equal(response.status, 201, JSON.stringify(payload));
    return payload.id;
  };
  const hidden = await create("未授权的导图标题");
  const visible = await create("授权的导图", "nb-granted");
  assert.equal((await token(`/api/mindmaps/${hidden}`)).status, 403);

  const references = async (send: typeof token) =>
    ((await (await send(`/api/files/${file}`)).json()) as { diagramReferences: Array<{ id: string }> }).diagramReferences.map((item) => item.id).sort();
  assert.deepEqual(await references(owner), [hidden, visible].sort());
  assert.deepEqual(await references(token), [visible]);
});

test("DCC-006: a scoped token exports and imports only within its notebooks", async () => {
  const exported = await token("/api/export/notes");
  assert.equal(exported.status, 200);
  const notebooks = new Set((await exported.json() as Array<{ notebookId: string }>).map((item) => item.notebookId));
  assert.deepEqual([...notebooks], ["nb-granted"]);
  assert.ok((await (await owner("/api/export/notes")).json() as Array<{ notebookId: string }>).some((item) => item.notebookId === "nb-private"));

  for (const [url, method] of [
    ["/api/export/nowen-package", "GET"], ["/api/export/nowen-package/jobs", "POST"], ["/api/export/nowen-package/jobs/any", "GET"],
    ["/api/export/markdown-package/jobs", "POST"], ["/api/export/import/origins/resolve", "POST"], ["/api/export/import/nowen-package", "POST"],
  ]) {
    const response = await token(url, method, method === "POST" ? {} : undefined);
    assert.equal(response.status, 403, url);
    assert.equal((await response.json() as { code: string }).code, "API_TOKEN_ENDPOINT_DENIED", url);
  }

  const notes = [{ title: "剪藏", content: "正文", contentText: "正文", contentFormat: "markdown" }];
  const before = db.prepare("SELECT COUNT(*) FROM notebooks").pluck().get();
  for (const target of [
    {}, { notebookId: "nb-private" }, { notebookId: ["nb-private"], notebookName: "授权笔记本" }, { notebookName: "未授权笔记本" },
    { notebookName: "还不存在的笔记本" }, { notebookName: "  " },
  ]) {
    assert.equal((await token("/api/export/import", "POST", { notes, ...target })).status, 403, JSON.stringify(target));
  }
  assert.equal(db.prepare("SELECT COUNT(*) FROM notebooks").pluck().get(), before, "被拒的导入不能新建笔记本");
  for (const target of [{ notebookId: "nb-granted" }, { notebookName: "授权笔记本" }]) {
    const response = await token("/api/export/import", "POST", { notes, ...target });
    assert.ok(response.ok, `${JSON.stringify(target)}: ${await response.clone().text()}`);
  }
  assert.equal(db.prepare("SELECT COUNT(*) FROM notes WHERE title = '剪藏' AND notebookId = 'nb-granted'").pluck().get(), 2);
});

test("DCC-006: a scoped token cannot place split or encrypted notes in another notebook", async () => {
  const count = (notebookId: string) => db.prepare("SELECT COUNT(*) FROM notes WHERE notebookId = ?").pluck().get(notebookId) as number;
  const long = "66666666-6666-4666-8666-666666666666";
  db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat) VALUES (?, 'u', 'nb-granted', '长文', ?, '', 'markdown')")
    .run(long, "# 一\n\n甲\n\n# 二\n\n乙\n");
  const bytes = (length: number, fill: number) => Buffer.alloc(length, fill).toString("base64");
  const encrypted = (treeParentId?: string) => ({
    notebookId: "nb-granted", treeParentId, title: "加密", contentFormat: "encrypted-note-v1",
    content: JSON.stringify({
      version: 1, algorithm: "AES-256-GCM", objectId: "77777777-7777-4777-8777-777777777777", kind: "note", originalFormat: "markdown",
      kdf: { algorithm: "argon2id", version: 19, memoryKiB: 65536, iterations: 3, parallelism: 4, salt: bytes(16, 1) },
      wrappedKey: { iv: bytes(12, 2), ciphertext: bytes(48, 3) }, payload: { iv: bytes(12, 4), ciphertext: bytes(32, 5) },
    }),
  });
  const total = () => db.prepare("SELECT COUNT(*) FROM notes").pluck().get();

  const before = total();
  assert.equal((await token(`/api/notes/${long}/split`, "POST", { headingLevel: 1, version: 1, targetNotebookId: "nb-private" })).status, 403);
  assert.equal((await token("/api/notes", "POST", encrypted("notebook:nb-private"))).status, 403);
  assert.equal((await token("/api/notes", "POST", encrypted())).status, 403, "没给位置会放到根目录");
  assert.equal(total(), before, "被拒的请求不能留下笔记");

  // 放在授权笔记本里照常可用。
  const granted = count("nb-granted");
  const split = await token(`/api/notes/${long}/split`, "POST", { headingLevel: 1, version: 1, targetNotebookId: "nb-granted" });
  assert.equal(split.status, 201, await split.clone().text());
  const created = await token("/api/notes", "POST", encrypted("notebook:nb-granted"));
  assert.equal(created.status, 201, await created.clone().text());
  assert.equal(count("nb-granted"), granted + 3);
});
