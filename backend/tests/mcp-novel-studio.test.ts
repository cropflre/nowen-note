import "./setup-db-isolation";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

/**
 * 网文工坊 MCP 端到端：真实后端 + 真实 MCP 包，同一套写作闭环分别走内置 HTTP `/mcp` 与 stdio。
 * 需要先构建 packages/nowen-mcp。
 */

const stdioEntry = path.resolve(__dirname, "../../packages/nowen-mcp/dist/scoped-entry.js");
const OWNER = "mcp-novel-owner";
const TOKENS = {
  writer: "nkn_novel-writer-token-000000000000001",
  reader: "nkn_novel-reader-token-000000000000002",
  restricted: "nkn_novel-restricted-token-0000000003",
};

const DRAFT = [
  "# 第12章 夜谈",
  "",
  "沈砚的嘴角勾起一抹冷笑，心中涌起一阵寒意。",
  "",
  "“并非我不愿意帮你，既然如此，你便听我说。”沈砚说道。",
  "",
  "他望着远方，真正的风暴即将到来。",
].join("\n");
const POLISHED = [
  "# 第12章 夜谈",
  "",
  "沈砚笑了一下，把账本合上。",
  "",
  "“帮不了。”沈砚说道。",
  "",
  "门外有人敲了三下。",
].join("\n");

interface ToolResult { content?: Array<{ text?: string }>; isError?: boolean }
type Rpc = (method: string, params: Record<string, unknown>) => Promise<any>;

const text = (result: ToolResult) => (result.content || []).map((item) => item.text || "").join("\n");

function toolkit(rpc: Rpc) {
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await rpc("tools/call", { name, arguments: args })).result as ToolResult;
  return {
    rpc,
    call,
    ok: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await call(name, args);
      assert.ok(!result.isError, `${name}: ${text(result)}`);
      return JSON.parse(text(result).replace(/^[^[{]*/, ""));
    },
    refused: async (pattern: RegExp, name: string, args: Record<string, unknown> = {}) => {
      const result = await call(name, args);
      assert.equal(result.isError, true, `${name}: ${text(result)}`);
      assert.match(text(result), pattern, name);
    },
  };
}

async function startStdio(baseUrl: string, token: string, env: Record<string, string>): Promise<{ rpc: Rpc; close: () => Promise<void> }> {
  const child = spawn(process.execPath, [stdioEntry], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NOWEN_URL: baseUrl, NOWEN_API_TOKEN: token, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pending = new Map<number, (message: unknown) => void>();
  let buffer = "";
  let nextId = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line) as { id: number };
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  const rpc: Rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`stdio MCP timed out on ${method}`)), 20_000);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "novel-e2e", version: "1" } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  return {
    rpc,
    close: async () => {
      child.kill();
      if (child.exitCode === null) await once(child, "exit");
    },
  };
}

/** 设定 → 装包 → 起稿保存 → 质检 → 清洗 → 复检达标 → 状态 Diff 预览与回写 */
async function writeOneChapter({ rpc, ok, refused }: ReturnType<typeof toolkit>, title: string, notebookId: string): Promise<void> {
  const created = await ok("nowen_novel_create_project", {
    title, notebookId, synopsis: "账房先生的复仇", currentChapter: 11, rules: { bannedWords: ["系统提示"] },
  });
  const projectId = created.project.id as string;
  assert.equal((await ok("nowen_novel_upsert_character", {
    projectId, name: "沈砚", aliases: ["阿砚"], goal: "先保命，再翻案", maxSentenceChars: 12, bannedWords: ["帮你"], state: { injury: "左臂刀伤" },
  })).created, true);
  assert.equal((await ok("nowen_novel_upsert_character", { projectId: title, name: "阿砚", state: { location: "青石镇" } })).character.state.injury, "左臂刀伤");
  await ok("nowen_novel_upsert_foreshadowing", { projectId, title: "半枚铜钱", plantedChapter: 3, expectedChapter: 10, characters: ["阿砚"] });
  await ok("nowen_novel_upsert_style_anchor", { projectId, title: "雨夜", content: "雨下了一夜，瓦上全是响。", notes: "短句" });
  const merged = await ok("nowen_novel_update_project", { projectId, rules: { strictMode: false, fillerWords: ["竟然"] } });
  assert.deepEqual(merged.project.rules, { strictMode: false, fillerWords: ["竟然"], bannedWords: ["系统提示"] });

  const beats = await rpc("prompts/get", { name: "novel_beat_sheet", arguments: { project: title, intent: "夜探当铺", chapter: "12" } });
  assert.match(beats.result.messages[0].content.text, /已超期 2 章/);

  const note = await ok("nowen_create_note", { notebookId, title: "第12章 夜谈", content: DRAFT, contentFormat: "markdown" });
  const before = await ok("nowen_novel_lint_chapter", { noteId: note.id });
  assert.equal(before.project.id, projectId, "按笔记本自动识别作品");
  assert.ok(before.lint.score >= 30, `毛坯应不达标：${before.lint.score}`);
  assert.ok(before.dialogue.issues.some((issue: { type: string }) => issue.type === "bookish"));

  await ok("nowen_update_note", { noteId: note.id, content: POLISHED });
  const after = await ok("nowen_novel_lint_chapter", { noteId: note.id, strictMode: true });
  assert.ok(after.lint.score < 30, `清洗稿应达标：${after.lint.score}`);

  const extract = await rpc("prompts/get", { name: "novel_extract_state_diff", arguments: { noteId: note.id } });
  assert.match(extract.result.messages[0].content.text, /门外有人敲了三下。/);
  const diff = {
    projectId, chapter: 12,
    characterUpdates: [{ character: "沈砚", changes: { injury: "" }, reason: "伤已结痂" }],
    newForeshadowings: [{ title: "三下敲门声", expectedChapter: 15, characters: ["沈砚"] }],
    foreshadowingUpdates: [{ foreshadowing: "半枚铜钱", status: "resolved", note: "两半合上了" }],
  };
  const preview = await ok("nowen_novel_apply_state_diff", diff);
  assert.equal(preview.changeCount, 3);
  assert.equal((await ok("nowen_novel_get_project", { projectId })).characters[0].state.injury, "左臂刀伤", "预览不写入");
  await ok("nowen_novel_apply_state_diff", { ...diff, confirmed: true, expectedRevision: preview.expectedRevision });
  await refused(/NOVEL_PROJECT_CONFLICT/, "nowen_novel_apply_state_diff", { ...diff, confirmed: true, expectedRevision: preview.expectedRevision });

  const bible = JSON.parse((await rpc("resources/read", { uri: `nowen://novel/${projectId}/bible` })).result.contents[0].text);
  assert.equal(bible.characters[0].state.injury, "");
  assert.equal(bible.project.currentChapter, 12);
  assert.deepEqual(bible.foreshadowings.map((item: { title: string; status: string }) => [item.title, item.status]).sort(), [["三下敲门声", "open"], ["半枚铜钱", "resolved"]].sort());
  const alerts = JSON.parse((await rpc("resources/read", { uri: `nowen://novel/${projectId}/foreshadowing-alerts` })).result.contents[0].text);
  assert.deepEqual([alerts.overdue, alerts.unresolved.map((item: { title: string }) => item.title)], [[], ["三下敲门声"]]);

  const exported = await ok("nowen_novel_get_project", { projectId, format: "export" });
  const copy = await ok("nowen_novel_create_project", { title: `${title}·副本`, notebookId, importJson: JSON.stringify(exported) });
  assert.equal(copy.foreshadowings.length, 2);
  assert.equal((await ok("nowen_novel_delete_character", { projectId: copy.project.id, character: "沈砚" })).preview, true);
  assert.equal((await ok("nowen_novel_delete_character", { projectId: copy.project.id, character: "沈砚", confirmed: true })).deleted, true);
}

test("the novel writing loop works end to end through embedded HTTP and stdio MCP", async (t) => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { getDb, closeDb } = await import("../src/db/schema.js");
  const { initApiTokensTable, hashApiToken, resolveApiToken } = await import("../src/lib/api-tokens.js");
  const { initAuditTables } = await import("../src/services/audit.js");
  const { enforceApiTokenAccess } = await import("../src/middleware/api-token-resource-scope.js");
  const { createEmbeddedMcpRouter } = await import("../src/mcp.js");
  const { systemSettingsRepository } = await import("../src/repositories/index.js");
  const { default: notes } = await import("../src/routes/notes.js");
  const { default: novelStudio } = await import("../src/routes/novel-studio.js");
  const { getPluginService } = await import("../src/plugins/pluginService.js");
  const { NOVEL_STUDIO_PLUGIN_ID } = await import("../src/plugins/bundledOfficialPlugins.js");
  const { serve } = await import("@hono/node-server");
  const db = getDb();
  let server: ReturnType<typeof serve> | undefined;
  try {
    initApiTokensTable(db);
    initAuditTables();
    await getPluginService().installBundledPlugin(NOVEL_STUDIO_PLUGIN_ID, OWNER);
    db.exec(`
      INSERT INTO users(id, username, passwordHash) VALUES ('${OWNER}', '${OWNER}', 'x');
      INSERT INTO notebooks(id, userId, name) VALUES ('nb-http', '${OWNER}', 'HTTP'), ('nb-stdio', '${OWNER}', 'stdio'), ('nb-denied', '${OWNER}', '未授权');
      INSERT INTO novel_projects(id, userId, notebookId, title) VALUES ('p-denied', '${OWNER}', 'nb-denied', '未授权的书');
      INSERT INTO notes(id, userId, notebookId, title, content, contentText, contentFormat, isLocked) VALUES
        ('n-locked', '${OWNER}', 'nb-http', '锁定章节', '他嘴角勾起。', '', 'markdown', 1);
    `);
    for (const [id, value, scopes, mode] of [
      ["writer", TOKENS.writer, ["notes:read", "notes:write", "notebooks:read"], "unrestricted"],
      ["reader", TOKENS.reader, ["notes:read"], "unrestricted"],
      ["restricted", TOKENS.restricted, ["notes:read", "notes:write", "notebooks:read"], "restricted"],
    ] as const) {
      db.prepare("INSERT INTO api_tokens(id, userId, name, tokenHash, scopes, resourceMode) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, OWNER, id, hashApiToken(value), JSON.stringify(scopes), mode);
    }
    db.prepare("INSERT INTO api_token_resources(id, tokenId, resourceType, resourceId, permission, includeDescendants) VALUES ('g1', 'restricted', 'notebook', 'nb-http', 'write', 1)").run();

    const app = new Hono();
    app.route("/mcp", createEmbeddedMcpRouter((request) => app.fetch(request)));
    app.use("/api/*", async (c, next) => {
      const resolved = resolveApiToken(db, (c.req.header("Authorization") || "").slice(7));
      if (!resolved) return c.json({ error: "Unauthorized" }, 401);
      c.req.raw.headers.set("X-User-Id", resolved.userId);
      c.req.raw.headers.set("X-Auth-Mode", "api-token");
      c.req.raw.headers.set("X-Api-Token-Id", resolved.tokenId);
      c.req.raw.headers.set("X-Api-Resource-Mode", resolved.resourceMode);
      c.req.raw.headers.set("X-Api-Scopes", resolved.scopes.join(","));
      await next();
    });
    app.use("/api/*", enforceApiTokenAccess);
    app.route("/api/notes", notes);
    app.route("/api/novel-studio", novelStudio);

    const configure = (allowWrite: boolean) => systemSettingsRepository.set("mcp_server_config", JSON.stringify({
      enabled: true, allowWrite, publicUrl: "https://note.example.com/mcp",
    }));
    const http = (token: string) => toolkit(async (method, params) => {
      const response = await app.request("https://note.example.com/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    });
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    configure(true);

    await t.test("embedded HTTP", () => writeOneChapter(http(TOKENS.writer), "长夜行", "nb-http"));

    await t.test("stdio", async () => {
      const stdio = await startStdio(baseUrl, TOKENS.writer, { ALLOWED_NOTEBOOK_IDS: "nb-stdio", MCP_ACCESS_MODE: "read-write" });
      try {
        await writeOneChapter(toolkit(stdio.rpc), "断桥记", "nb-stdio");
      } finally {
        await stdio.close();
      }
    });

    await t.test("the server-side read-only switch blocks writes but keeps linting, packing and previews", async () => {
      configure(false);
      const { ok, refused } = http(TOKENS.writer);
      await refused(/MCP_READ_ONLY/, "nowen_novel_upsert_character", { projectId: "长夜行", name: "陆九" });
      await refused(/MCP_READ_ONLY/, "nowen_novel_apply_state_diff", { projectId: "长夜行", newForeshadowings: [{ title: "越权" }], confirmed: true });
      assert.ok((await ok("nowen_novel_lint_chapter", { markdown: DRAFT, projectId: "长夜行" })).lint.score > 0);
      assert.equal((await ok("nowen_novel_apply_state_diff", { projectId: "长夜行", newForeshadowings: [{ title: "只预览" }] })).preview, true);
      configure(true);
    });

    await t.test("token scopes, notebook grants and protected notes are enforced", async () => {
      const reader = http(TOKENS.reader);
      assert.ok((await reader.ok("nowen_novel_list_projects")).projects.length >= 2);
      await reader.refused(/API_TOKEN_SCOPE_REQUIRED/, "nowen_novel_update_project", { projectId: "长夜行", title: "改名" });

      const restricted = http(TOKENS.restricted);
      const visible = (await restricted.ok("nowen_novel_list_projects")).projects.map((item: { title: string }) => item.title).sort();
      assert.deepEqual(visible, ["长夜行", "长夜行·副本"].sort());
      await restricted.refused(/没有找到作品/, "nowen_novel_get_project", { projectId: "断桥记" });
      const deniedId = (db.prepare("SELECT id FROM novel_projects WHERE title = '断桥记'").get() as { id: string }).id;
      await restricted.refused(/API_TOKEN_RESOURCE_DENIED/, "nowen_novel_get_project", { projectId: deniedId });
      await restricted.refused(/API_TOKEN_RESOURCE_DENIED/, "nowen_novel_create_project", { title: "绑到别处", notebookId: "nb-denied" });
      await http(TOKENS.writer).refused(/PROTECTED_DOCUMENT/, "nowen_novel_lint_chapter", { noteId: "n-locked" });
    });
  } finally {
    server?.close();
    closeDb();
  }
});
