import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(here, "../dist/scoped-entry.js");
const PAT = "nkn_test_novel_studio";
const BASE = "/api/novel-studio/projects";

const TOOLS = [
  "nowen_novel_apply_state_diff", "nowen_novel_create_project", "nowen_novel_delete_character", "nowen_novel_get_project",
  "nowen_novel_lint_chapter", "nowen_novel_list_projects", "nowen_novel_pack_context", "nowen_novel_update_foreshadowing_status",
  "nowen_novel_update_project", "nowen_novel_upsert_character", "nowen_novel_upsert_foreshadowing", "nowen_novel_upsert_style_anchor",
];
const PROMPTS = ["novel_beat_sheet", "novel_deai_polish", "novel_draft_chapter", "novel_extract_state_diff", "novel_write_chapter_pipeline"];

const CHAPTER = [
  "# 第12章 夜谈",
  "",
  "沈砚的嘴角勾起一抹冷笑。",
  "",
  "“并非我不愿意帮你，既然如此，你便听我说。”沈砚说道。",
  "",
  "他望着远方，真正的风暴即将到来。",
].join("\n");

const voice = { aliases: [] as string[], goal: "", flaw: "", stressResponse: "", maxSentenceChars: null, maxTurnChars: null, bannedWords: [] as string[], catchphrases: [] as string[] };
const state = { injury: "", resources: "", location: "", relations: "" };

function seedProjects() {
  const project = (id: string, title: string, notebookId: string | null) => ({
    project: {
      id, title, notebookId, workspaceId: null, tagId: null, synopsis: "账房先生的复仇", currentChapter: 11, revision: 5,
      canEdit: true, canDelete: true, createdAt: "", updatedAt: "",
      rules: { bannedWords: ["系统提示"], thresholds: { wallTextChars: 150 } } as Record<string, unknown>,
      prompts: { draft: "旧的起稿提示词" } as Record<string, string>,
    },
    characters: [
      { id: "c-shen", name: "沈砚", ...voice, aliases: ["阿砚"], goal: "先保命，再翻案", maxSentenceChars: 12, bannedWords: ["帮你"], state: { ...state, injury: "左臂刀伤" } },
      { id: "c-lu", name: "陆九", ...voice, goal: "发财", state },
    ],
    foreshadowings: [{
      id: "f-coin", title: "半枚铜钱", detail: "当铺认得它", plantedChapter: 3, status: "open", expectedChapter: 10,
      resolvedChapter: null, progressNotes: "", characterIds: ["c-shen"],
    }],
    styleAnchors: [{ id: "a-rain", title: "雨夜", content: "雨下了一夜，瓦上全是响。", notes: "短句" }],
    overdue: [{ id: "f-coin", title: "半枚铜钱", expectedChapter: 10, overdueBy: 1 }],
  });
  return [project("p-book", "长夜行", "nb-book"), project("p-secret", "别处的书", "nb-secret"), project("p-unbound", "没有绑定", null)];
}

const NOTES: Record<string, Record<string, unknown>> = {
  "n-12": { id: "n-12", notebookId: "nb-book", title: "第12章 夜谈", version: 7, contentFormat: "markdown", content: CHAPTER, isLocked: 0 },
  "n-rich": {
    id: "n-rich", notebookId: "nb-book", title: "第13章", version: 1, contentFormat: "tiptap-json", isLocked: 0,
    content: JSON.stringify({ type: "doc", content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "第13章" }] },
      { type: "paragraph", content: [{ type: "text", text: "他倒吸" }, { type: "text", marks: [{ type: "bold" }], text: "一口凉气。" }] }] }),
  },
  "n-locked": { id: "n-locked", notebookId: "nb-book", title: "锁定", contentFormat: "markdown", content: CHAPTER, isLocked: 1 },
  "n-encrypted": { id: "n-encrypted", notebookId: "nb-book", title: "加密", contentFormat: "encrypted-note-v1", content: "{}", isLocked: 0 },
  "n-block": { id: "n-block", notebookId: "nb-book", title: "局部加密", contentFormat: "markdown", content: "```nowen-encrypted-v1\n{}\n```", isLocked: 0 },
  "n-secret": { id: "n-secret", notebookId: "nb-secret", title: "第1章", contentFormat: "markdown", content: CHAPTER, isLocked: 0 },
};

interface Recorded { method: string; path: string; query: Record<string, string>; body: any }
let requests: Recorded[] = [];
let projects = seedProjects();
let server: Server;
let baseUrl = "";

/** 只实现工具会用到的接口，重点是记录 MCP 发出的请求 */
function answer({ method, path: pathname, query, body }: Recorded): [number, unknown] {
  const note = /^\/api\/notes\/([^/]+)$/.exec(pathname);
  if (note && method === "GET") return NOTES[note[1]] ? [200, NOTES[note[1]]] : [404, { error: "Note not found" }];
  if (pathname === BASE && method === "GET") {
    const notebookId = query.noteId ? NOTES[query.noteId]?.notebookId : null;
    return [200, {
      projects: projects.map(({ project, characters, foreshadowings, styleAnchors, overdue }) => ({
        ...project, counts: { characters: characters.length, foreshadowings: foreshadowings.length, overdue: overdue.length, styleAnchors: styleAnchors.length },
      })),
      matchedProjectId: projects.find((item) => notebookId && item.project.notebookId === notebookId)?.project.id ?? null,
    }];
  }
  if ((pathname === BASE || pathname === `${BASE}/import`) && method === "POST") {
    return [201, { ...projects[0], project: { ...projects[0].project, id: "p-new", title: body.title || body.bundle?.project?.title } }];
  }
  const match = /^\/api\/novel-studio\/projects\/([^/]+)(?:\/(.+))?$/.exec(pathname);
  const detail = match && projects.find((item) => item.project.id === match[1]);
  if (!match || !detail) return [404, { error: "作品不存在或无权访问", code: "NOVEL_PROJECT_NOT_FOUND" }];
  const rest = match[2] || "";
  if (!rest) return [200, method === "PUT" ? { ...detail, project: { ...detail.project, ...body } } : detail];
  if (rest === "export") return [200, { format: "nowen-novel-bible", version: 1, project: { title: detail.project.title } }];
  if (rest === "import") return [200, detail];
  if (rest === "state-diff/apply") {
    if (body.expectedRevision !== undefined && body.expectedRevision !== detail.project.revision) return [409, { error: "设定库在预览之后被修改过", code: "NOVEL_PROJECT_CONFLICT" }];
    return [200, { ...detail, project: { ...detail.project, revision: 6, currentChapter: 12 }, overdue: [],
      plan: { chapter: 12, characterChanges: [], newForeshadowings: [{ title: "账本" }], foreshadowingChanges: [], skipped: [] } }];
  }
  if (rest.endsWith("/status")) return [200, { foreshadowing: { ...detail.foreshadowings[0], status: body.status }, overdue: detail.overdue }];
  return [method === "POST" ? 201 : 200, method === "DELETE" ? { success: true } : { id: "item", ...body }];
}

const text = (result: any): string => (result.content || []).map((item: any) => item.text || "").join("\n");
const json = (result: any) => JSON.parse(text(result));
const writes = () => requests.filter((item) => item.method !== "GET");

async function connect(env: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: "novel-studio-test", version: "1.0" }, { capabilities: {} });
  const { ALLOWED_NOTEBOOK_IDS: _ids, MCP_ACCESS_MODE: _mode, ...inherited } = process.env;
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ...inherited, NOWEN_URL: baseUrl, NOWEN_API_TOKEN: PAT, MCP_ACCESS_MODE: "read-write", ...env } as Record<string, string>,
    stderr: "ignore",
  }));
  return client;
}

async function withClient(env: Record<string, string>, run: (call: (name: string, args?: Record<string, unknown>) => Promise<any>, client: Client) => Promise<void>) {
  const client = await connect(env);
  try {
    await run((name, args = {}) => client.callTool({ name, arguments: args }), client);
  } finally {
    await client.close();
  }
}

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const recorded: Recorded = {
        method: req.method || "", path: url.pathname, query: Object.fromEntries(url.searchParams), body: raw ? JSON.parse(raw) : undefined,
      };
      requests.push(recorded);
      const [status, body] = req.headers.authorization === `Bearer ${PAT}` ? answer(recorded) : [401, { error: "bad PAT" }];
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(() => { server.close(); });

beforeEach(() => {
  requests = [];
  projects = seedProjects();
});

test("the bundled engine is identical to the one the backend and the editor use", () => {
  const result = spawnSync(process.execPath, [path.resolve(here, "../../../scripts/sync-novel-engine.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test("projects, characters, foreshadowings and style anchors are managed by id or by name", async () => {
  await withClient({}, async (call, client) => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).filter((name) => name.startsWith("nowen_novel_")).sort(), TOOLS);

    const list = json(await call("nowen_novel_list_projects", { noteId: "n-12" }));
    assert.equal(list.matchedProjectId, "p-book");
    assert.equal(list.projects[0].counts.overdue, 1);

    const bible = json(await call("nowen_novel_get_project", { projectId: "长夜行" }));
    assert.equal(bible.foreshadowings[0].overdueBy, 1);
    assert.ok(bible.bannedWords.custom.includes("系统提示"));
    assert.equal(json(await call("nowen_novel_get_project", { projectId: "p-book", format: "export" })).format, "nowen-novel-bible");
    const unknown = await call("nowen_novel_get_project", { projectId: "没这本书" });
    assert.equal(unknown.isError, true);
    assert.match(text(unknown), /没有找到作品/);

    requests = [];
    await call("nowen_novel_create_project", { title: "新书", notebookId: "nb-book", rules: { strictMode: true } });
    assert.deepEqual(writes()[0], { method: "POST", path: BASE, query: {}, body: { title: "新书", notebookId: "nb-book", rules: { strictMode: true } } });
    const bundle = { format: "nowen-novel-bible", version: 1, project: { title: "导入的书" } };
    await call("nowen_novel_create_project", { importJson: JSON.stringify(bundle), notebookId: "nb-book" });
    assert.deepEqual(writes()[1], { method: "POST", path: `${BASE}/import`, query: {}, body: { notebookId: "nb-book", bundle } });
    assert.equal((await call("nowen_novel_create_project", {})).isError, true);
    assert.equal((await call("nowen_novel_create_project", { importJson: "不是 JSON" })).isError, true);

    requests = [];
    await call("nowen_novel_update_project", { projectId: "p-book", rules: { strictMode: true, thresholds: { sentenceCv: 0.4 } }, prompts: { deai_polish: "更狠一点" } });
    assert.deepEqual(writes()[0].body, {
      rules: { bannedWords: ["系统提示"], strictMode: true, thresholds: { wallTextChars: 150, sentenceCv: 0.4 } },
      prompts: { draft: "旧的起稿提示词", deai_polish: "更狠一点" },
    }, "没提到的规则与提示词保持不变");
    await call("nowen_novel_update_project", { projectId: "p-book", importJson: bundle });
    assert.deepEqual(writes()[1].body, { bundle, mode: "merge" });
    assert.equal((await call("nowen_novel_update_project", { projectId: "p-book", importJson: bundle, title: "混用" })).isError, true);

    requests = [];
    const updated = json(await call("nowen_novel_upsert_character", { projectId: "长夜行", name: "阿砚", state: { location: "青石镇" } }));
    assert.equal(updated.created, false);
    assert.deepEqual(writes()[0], { method: "PUT", path: `${BASE}/p-book/characters/c-shen`, query: {}, body: { state: { location: "青石镇" } } }, "用别名更新时不改名");
    await call("nowen_novel_upsert_character", { projectId: "p-book", characterId: "c-shen", name: "沈二" });
    assert.deepEqual(writes()[1].body, { name: "沈二" });
    assert.equal(json(await call("nowen_novel_upsert_character", { projectId: "p-book", name: "掌柜", goal: "保住铺子" })).created, true);
    assert.deepEqual([writes()[2].method, writes()[2].path, writes()[2].body], ["POST", `${BASE}/p-book/characters`, { name: "掌柜", goal: "保住铺子" }]);

    requests = [];
    const preview = json(await call("nowen_novel_delete_character", { projectId: "p-book", character: "沈砚" }));
    assert.equal(preview.preview, true);
    assert.deepEqual(preview.linkedForeshadowings, ["半枚铜钱"]);
    assert.equal(writes().length, 0, "没有确认就不删除");
    assert.equal(json(await call("nowen_novel_delete_character", { projectId: "p-book", character: "沈砚", confirmed: true })).deleted, true);
    assert.deepEqual([writes()[0].method, writes()[0].path], ["DELETE", `${BASE}/p-book/characters/c-shen`]);

    requests = [];
    await call("nowen_novel_upsert_foreshadowing", { projectId: "p-book", title: "半枚铜钱", expectedChapter: 15 });
    assert.deepEqual([writes()[0].method, writes()[0].path, writes()[0].body], ["PUT", `${BASE}/p-book/foreshadowings/f-coin`, { expectedChapter: 15 }]);
    await call("nowen_novel_upsert_foreshadowing", { projectId: "p-book", title: "空棺", plantedChapter: 12, characters: ["沈砚"] });
    assert.deepEqual([writes()[1].method, writes()[1].body], ["POST", { title: "空棺", plantedChapter: 12, characterIds: ["沈砚"] }]);
    const status = json(await call("nowen_novel_update_foreshadowing_status", { projectId: "p-book", foreshadowing: "半枚铜钱", status: "advanced", chapter: 12, note: "当铺认出来了" }));
    assert.equal(status.foreshadowing.status, "advanced");
    assert.equal(status.overdue[0].title, "半枚铜钱", "自动带出超期伏笔");
    assert.deepEqual(writes()[2].body, { status: "advanced", chapter: 12, note: "当铺认出来了" });
    await call("nowen_novel_upsert_style_anchor", { projectId: "p-book", title: "雨夜", notes: "更短" });
    assert.deepEqual([writes()[3].method, writes()[3].path, writes()[3].body], ["PUT", `${BASE}/p-book/style-anchors/a-rain`, { notes: "更短" }]);
    assert.equal((await call("nowen_novel_upsert_style_anchor", { projectId: "p-book", title: "没有正文" })).isError, true);
  });
});

test("linting and context packing run locally, with the project's cast and rules", async () => {
  await withClient({}, async (call) => {
    const bare = json(await call("nowen_novel_lint_chapter", { markdown: CHAPTER }));
    assert.equal(requests.length, 0, "直接传正文时不发任何请求");
    assert.equal(bare.lineBasis, "source");
    assert.ok(bare.lint.score > 0 && bare.lint.score <= 100);
    assert.ok(bare.lint.issues.some((issue: any) => issue.line === 3 && issue.category === "filler"));
    assert.ok(bare.lint.issues.some((issue: any) => issue.line === 7 && issue.category === "ending"));
    assert.equal("numberedText" in bare, false);

    const note = json(await call("nowen_novel_lint_chapter", { noteId: "n-12", strictMode: true, includeText: true }));
    assert.deepEqual(note.project, { id: "p-book", title: "长夜行" });
    assert.deepEqual([note.source.noteId, note.source.version, note.lint.strictMode], ["n-12", 7, true]);
    assert.ok(note.dialogue.issues.some((issue: any) => issue.type === "banned-word" && issue.characterName === "沈砚" && issue.line === 5));
    assert.ok(note.dialogue.speakers.some((speaker: any) => speaker.name === "沈砚" && speaker.turns === 1), "返回角色对话对比表");
    assert.match(note.numberedText, /^1\| # 第12章 夜谈/);
    assert.match(note.numberedText, /^7\| 他望着远方/m);

    const rich = json(await call("nowen_novel_lint_chapter", { noteId: "n-rich" }));
    assert.equal(rich.lineBasis, "block");
    assert.ok(rich.lint.issues.some((issue: any) => issue.line === 2 && issue.match.includes("倒吸一口凉气")));

    for (const noteId of ["n-locked", "n-encrypted", "n-block"]) {
      const refused = await call("nowen_novel_lint_chapter", { noteId });
      assert.equal(refused.isError, true, noteId);
      assert.match(text(refused), /PROTECTED_DOCUMENT/);
    }
    assert.equal((await call("nowen_novel_lint_chapter", {})).isError, true);
    assert.equal((await call("nowen_novel_lint_chapter", { noteId: "n-12", markdown: "x" })).isError, true);

    const pack = await call("nowen_novel_pack_context", { projectId: "长夜行", chapterNumber: 12, intent: "夜探当铺", characters: ["阿砚", "查无此人"] });
    const [markdown, meta] = pack.content.map((item: any) => item.text);
    assert.match(markdown, /夜探当铺/);
    assert.match(markdown, /先保命，再翻案/);
    assert.match(markdown, /已超期 2 章/);
    assert.doesNotMatch(markdown, /发财/);
    assert.deepEqual(JSON.parse(meta).missing, ["查无此人"]);
    assert.ok(JSON.parse(meta).tokenEstimate > 0);
    const packed = json(await call("nowen_novel_pack_context", { projectId: "p-book", foreshadowings: [], format: "json" }));
    assert.deepEqual(packed.context.foreshadowings, []);
    assert.equal(writes().length, 0, "质检与装包只读取数据");
  });
});

test("state changes are previewed first and written only with confirmed: true", async () => {
  await withClient({}, async (call) => {
    const diff = {
      projectId: "长夜行",
      chapter: 12,
      characterUpdates: [{ character: "阿砚", changes: { injury: "结痂", resources: "" } }, { character: "路人", changes: { injury: "断腿" } }],
      newForeshadowings: [{ title: "账本", expectedChapter: 20 }],
      foreshadowingUpdates: [{ foreshadowing: "半枚铜钱", status: "resolved", note: "两半合上" }],
    };
    const preview = json(await call("nowen_novel_apply_state_diff", diff));
    assert.equal(preview.preview, true);
    assert.equal(preview.changeCount, 3);
    assert.deepEqual(preview.plan.characterChanges.map((item: any) => [item.name, item.field, item.before, item.after]), [["沈砚", "injury", "左臂刀伤", "结痂"]]);
    assert.equal(preview.plan.skipped[0].reference, "路人");
    assert.equal(writes().length, 0);

    const applied = json(await call("nowen_novel_apply_state_diff", { ...diff, confirmed: true, expectedRevision: preview.expectedRevision }));
    assert.equal(applied.applied, true);
    assert.equal(applied.currentChapter, 12);
    assert.deepEqual([writes()[0].path, writes()[0].body.confirmed, writes()[0].body.expectedRevision], [`${BASE}/p-book/state-diff/apply`, true, 5]);
    assert.equal(writes()[0].body.diff.newForeshadowings[0].title, "账本");
    const stale = await call("nowen_novel_apply_state_diff", { ...diff, confirmed: true, expectedRevision: 4 });
    assert.equal(stale.isError, true);
    assert.match(text(stale), /NOVEL_PROJECT_CONFLICT/);
  });
});

test("MCP_ACCESS_MODE=read-only blocks every write but keeps reading, linting and previews", async () => {
  await withClient({ MCP_ACCESS_MODE: "read-only" }, async (call, client) => {
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["nowen_novel_create_project", { title: "新书" }],
      ["nowen_novel_create_project", { importJson: { format: "nowen-novel-bible", version: 1, project: { title: "导入" } } }],
      ["nowen_novel_update_project", { projectId: "p-book", title: "改名" }],
      ["nowen_novel_upsert_character", { projectId: "p-book", name: "新角色" }],
      ["nowen_novel_delete_character", { projectId: "p-book", character: "沈砚", confirmed: true }],
      ["nowen_novel_upsert_foreshadowing", { projectId: "p-book", title: "新伏笔" }],
      ["nowen_novel_update_foreshadowing_status", { projectId: "p-book", foreshadowing: "半枚铜钱", status: "resolved" }],
      ["nowen_novel_upsert_style_anchor", { projectId: "p-book", title: "新锚点", content: "正文" }],
      ["nowen_novel_apply_state_diff", { projectId: "p-book", newForeshadowings: [{ title: "账本" }], confirmed: true }],
    ];
    for (const [name, args] of attempts) {
      const result = await call(name, args);
      assert.equal(result.isError, true, name);
      assert.match(text(result), /read-only/, name);
    }
    assert.equal(writes().length, 0, "写请求没有离开 MCP 进程");

    for (const [name, args] of [
      ["nowen_novel_list_projects", {}],
      ["nowen_novel_get_project", { projectId: "p-book" }],
      ["nowen_novel_pack_context", { projectId: "p-book" }],
      ["nowen_novel_lint_chapter", { noteId: "n-12" }],
      ["nowen_novel_apply_state_diff", { projectId: "p-book", newForeshadowings: [{ title: "账本" }] }],
    ] as Array<[string, Record<string, unknown>]>) {
      const result = await call(name, args);
      assert.ok(!result.isError, `${name}: ${text(result)}`);
    }
    assert.ok((await client.readResource({ uri: "nowen://novel/p-book/bible" })).contents.length);
  });
});

test("ALLOWED_NOTEBOOK_IDS hides projects outside the allowed notebooks", async () => {
  await withClient({ ALLOWED_NOTEBOOK_IDS: "nb-book" }, async (call, client) => {
    assert.deepEqual(json(await call("nowen_novel_list_projects")).projects.map((item: any) => item.id), ["p-book"]);
    assert.equal(json(await call("nowen_novel_lint_chapter", { noteId: "n-12" })).project.id, "p-book");
    assert.equal(json(await call("nowen_novel_upsert_character", { projectId: "p-book", name: "掌柜" })).created, true);

    const denied: Array<[string, Record<string, unknown>]> = [
      ["nowen_novel_list_projects", { noteId: "n-secret" }],
      ["nowen_novel_lint_chapter", { noteId: "n-secret" }],
      ["nowen_novel_create_project", { title: "没绑定" }],
      ["nowen_novel_create_project", { title: "绑到别处", notebookId: "nb-secret" }],
      ["nowen_novel_update_project", { projectId: "p-book", notebookId: "nb-secret" }],
      ["nowen_novel_update_project", { projectId: "p-book", notebookId: null }],
    ];
    for (const projectId of ["p-secret", "p-unbound"]) {
      denied.push(["nowen_novel_get_project", { projectId }], ["nowen_novel_upsert_character", { projectId, name: "越权" }]);
    }
    requests = [];
    for (const [name, args] of denied) {
      assert.equal((await call(name, args)).isError, true, `${name} ${JSON.stringify(args)}`);
    }
    await assert.rejects(client.readResource({ uri: "nowen://novel/p-secret/bible" }));
    await assert.rejects(client.getPrompt({ name: "novel_beat_sheet", arguments: { project: "p-secret", intent: "偷看" } }));
    assert.equal(writes().length, 0);
  });
});

test("novel resources expose projects, the bible and foreshadowing alerts", async () => {
  await withClient({}, async (_call, client) => {
    const read = async (uri: string) => JSON.parse(String((await client.readResource({ uri })).contents[0].text));
    assert.ok((await client.listResources()).resources.some((item) => item.uri === "nowen://novel/projects"));
    const templates = (await client.listResourceTemplates()).resourceTemplates.map((item) => item.uriTemplate);
    assert.ok(templates.includes("nowen://novel/{projectId}/bible"));
    assert.ok(templates.includes("nowen://novel/{projectId}/foreshadowing-alerts"));

    assert.equal((await read("nowen://novel/projects")).projects.length, 3);
    const bible = await read("nowen://novel/p-book/bible");
    assert.deepEqual(bible.characters.map((item: any) => item.name), ["沈砚", "陆九"]);
    assert.equal(bible.styleAnchors[0].title, "雨夜");
    assert.ok(bible.bannedWords.custom.includes("系统提示"));
    const alerts = await read("nowen://novel/p-book/foreshadowing-alerts");
    assert.deepEqual(alerts.overdue.map((item: any) => [item.title, item.overdueBy]), [["半枚铜钱", 1]]);
    assert.equal(alerts.unresolved[0].status, "open");
    assert.equal((await read(`nowen://novel/${encodeURIComponent("长夜行")}/bible`)).project.id, "p-book", "资源地址也可以用书名");
    assert.equal(writes().length, 0);
  });
});

test("novel prompts carry the context pack, the project's own rules and the confirmation gates", async () => {
  await withClient({}, async (_call, client) => {
    const names = (await client.listPrompts()).prompts.map((item) => item.name).filter((name) => name.startsWith("novel_")).sort();
    assert.deepEqual(names, PROMPTS);
    const prompt = async (name: string, args: Record<string, string>) => {
      const { messages } = await client.getPrompt({ name, arguments: args });
      assert.equal(messages.length, 1);
      return (messages[0].content as { text: string }).text;
    };

    const beats = await prompt("novel_beat_sheet", { project: "长夜行", intent: "夜探当铺", chapter: "第十二章", characters: "沈砚，路人", foreshadowings: "", pov: "沈砚" });
    assert.match(beats, /4–6 个场景节拍/);
    assert.match(beats, /信息差/);
    assert.match(beats, /夜探当铺/);
    assert.match(beats, /第 12 章/);
    assert.match(beats, /已超期 2 章/);
    assert.match(beats, /设定库里没有：路人/);
    assert.doesNotMatch(beats, /发财/, "没点名的角色不进上下文包");

    const draft = await prompt("novel_draft_chapter", { project: "长夜行", beats: "节拍一：翻墙", chapter: "12", targetWords: "2500", notebookId: "nb-book", title: "夜谈" });
    assert.match(draft, /旧的起稿提示词/, "使用作品自定义的起稿提示词");
    assert.match(draft, /雨下了一夜，瓦上全是响。/);
    assert.match(draft, /禁词黑名单/);
    assert.match(draft, /节拍一：翻墙/);
    assert.match(draft, /约 2500 字/);
    assert.match(draft, /nowen_create_note.*nb-book.*第12章 夜谈/);
    assert.match(await prompt("novel_draft_chapter", { project: "长夜行" }), /不要写入任何笔记/);

    const polish = await prompt("novel_deai_polish", { noteId: "n-12", strictMode: "true" });
    assert.match(polish, /nowen_novel_lint_chapter.*noteId: "n-12".*projectId: "p-book".*strictMode: true/);
    assert.match(polish, /评分低于 30 且没有 HIGH/);
    assert.match(polish, /最多 3 轮/);
    assert.match(polish, /我同意后再保存/);
    assert.match(await prompt("novel_deai_polish", { noteId: "n-12", targetScore: "15" }), /评分低于 15/);

    const extract = await prompt("novel_extract_state_diff", { noteId: "n-12" });
    assert.match(extract, /当前章节：第 12 章/, "章节号从标题识别");
    assert.match(extract, /沈砚的嘴角勾起一抹冷笑/);
    assert.match(extract, /左臂刀伤/);
    assert.match(extract, /nowen_novel_apply_state_diff/);
    assert.match(extract, /等我确认/);

    const pipeline = await prompt("novel_write_chapter_pipeline", { project: "长夜行", intent: "夜探当铺", chapter: "12", noteId: "n-12" });
    const order = ["1. 装包", "2. 节拍", "3. 起稿", "4. 质检", "5. 毒舌自清洗", "6. 复检", "8. 保存", "9. 章末状态 Diff"].map((step) => pipeline.indexOf(step));
    assert.ok(order.every((position, index) => position > (index ? order[index - 1] : -1)), "步骤齐全且有序");
    assert.match(pipeline, /confirmed: true/);

    await assert.rejects(prompt("novel_extract_state_diff", { noteId: "n-locked" }), /PROTECTED_DOCUMENT/);
    await assert.rejects(prompt("novel_beat_sheet", { project: "长夜行", intent: "x", chapter: "abc" }), /章节号无效/);
    assert.equal(writes().length, 0, "取 Prompt 不会写入任何数据");
  });
});
