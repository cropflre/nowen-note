import "./setup-db-isolation";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { Hono } from "hono";

import { CURRENT_SCHEMA_VERSION } from "../src/db/migrations";
import { closeDb, getDb } from "../src/db/schema";
import { signSudoToken } from "../src/lib/auth-security";
import { syncNoteBlocks } from "../src/lib/noteBlocks";
import novelStudio from "../src/routes/novel-studio";
import { getPluginService } from "../src/plugins/pluginService";
import { NOVEL_STUDIO_PLUGIN_ID } from "../src/plugins/bundledOfficialPlugins";
import users from "../src/routes/users";
import workspaces from "../src/routes/workspaces";
import { setUserAISettings } from "../src/services/user-ai-settings";

/**
 * 网文工坊 /api/novel-studio/*：设定库 CRUD、导入导出、质检、状态回写、AI 写作，
 * 以及个人空间、工作区、受保护笔记的拒绝用例。
 */

const OWNER = "novel-owner";
const OTHER = "novel-other";
const EDITOR = "novel-editor";
const VIEWER = "novel-viewer";
const ADMIN = "novel-admin";
const WORKSPACE = "novel-ws";
const PROJECT = "/projects";

/** 出现在正文与设定里，任何日志都不应包含它 */
const SECRET = "青石镇绝密桥段";

const AI_TEXT = [
  "# 第12章 夜谈",
  "",
  `沈砚的嘴角勾起一抹冷笑，${SECRET}就藏在他心里。`,
  "",
  "“并非我不愿意帮你，既然如此，你便听我说。”沈砚说道。",
  "",
  "他望着远方，真正的风暴即将到来。",
].join("\n");

const RICH_TEXT = JSON.stringify({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "第13章" }] },
    { type: "paragraph", content: [{ type: "text", text: "他嘴角勾起，" }, { type: "text", marks: [{ type: "bold" }], text: "倒吸一口凉气" }, { type: "text", text: "。" }] },
  ],
});

interface Response {
  status: number;
  body: any;
}

const db = () => getDb();

function app(actor: string | null): Hono {
  const instance = new Hono();
  instance.use("*", async (c, next) => {
    if (actor) c.req.raw.headers.set("X-User-Id", actor);
    return next();
  });
  instance.route("/api/novel-studio", novelStudio);
  instance.route("/api/users", users);
  instance.route("/api/workspaces", workspaces);
  return instance;
}

async function call(actor: string | null, method: string, url: string, body?: unknown): Promise<Response> {
  const response = await app(actor).request(`/api/novel-studio${url}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

async function expectError(response: Promise<Response>, status: number, code: string, label = code): Promise<void> {
  const { status: actual, body } = await response;
  assert.equal(actual, status, `${label}: ${JSON.stringify(body)}`);
  assert.equal(body.code, code, label);
}

async function createProject(actor: string, input: Record<string, unknown> = {}): Promise<any> {
  const { status, body } = await call(actor, "POST", PROJECT, { title: "长夜行", ...input });
  assert.equal(status, 201, JSON.stringify(body));
  return body.project;
}

const logs: string[] = [];
const originalConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
const originalFetch = globalThis.fetch;

before(async () => {
  for (const level of Object.keys(originalConsole) as Array<keyof typeof originalConsole>) {
    console[level] = (...args: unknown[]) => {
      logs.push(args.map((item) => (item instanceof Error ? `${item.message}\n${item.stack}` : String(typeof item === "object" ? JSON.stringify(item) : item))).join(" "));
    };
  }
  await getPluginService().installBundledPlugin(NOVEL_STUDIO_PLUGIN_ID, ADMIN);
});

after(async () => {
  await getPluginService().executions.shutdown(NOVEL_STUDIO_PLUGIN_ID).catch(() => undefined);
  Object.assign(console, originalConsole);
  globalThis.fetch = originalFetch;
  closeDb();
  assert.equal(logs.some((line) => line.includes(SECRET)), false, "章节正文与设定不得写入日志");
});

beforeEach(() => {
  globalThis.fetch = originalFetch;
  db().pragma("foreign_keys = OFF");
  db().exec("DROP TRIGGER IF EXISTS novel_test_injected_failure");
  for (const table of ["users", "notebooks", "notes", "note_tags", "tags", "knowledge_tree_nodes", "notebook_passwords", "workspaces",
    "workspace_members", "user_ai_settings", "novel_projects", "novel_characters", "novel_foreshadowings", "novel_style_anchors"]) {
    db().exec(`DELETE FROM ${table}`);
  }
  db().pragma("foreign_keys = ON");
  for (const [id, role] of [[OWNER, "user"], [OTHER, "user"], [EDITOR, "user"], [VIEWER, "user"], [ADMIN, "admin"]]) {
    db().prepare("INSERT INTO users(id, username, passwordHash, role) VALUES (?, ?, 'x', ?)").run(id, id, role);
  }
  db().exec(`
    INSERT INTO workspaces(id, name, ownerId) VALUES ('${WORKSPACE}', '编辑部', '${OWNER}'), ('novel-ws-other', '别的团队', '${OTHER}');
    INSERT INTO workspace_members(workspaceId, userId, role) VALUES
      ('${WORKSPACE}', '${OWNER}', 'owner'), ('${WORKSPACE}', '${EDITOR}', 'editor'), ('${WORKSPACE}', '${VIEWER}', 'viewer'),
      ('novel-ws-other', '${OTHER}', 'owner');
    INSERT INTO notebooks(id, userId, name) VALUES
      ('nb-book', '${OWNER}', '长夜行'), ('nb-plain', '${OWNER}', '杂记'), ('nb-vault', '${OWNER}', '密码目录'), ('nb-other', '${OTHER}', '他人');
    INSERT INTO notebooks(id, userId, name, parentId) VALUES ('nb-vol-1', '${OWNER}', '第一卷', 'nb-book'), ('nb-vault-child', '${OWNER}', '子目录', 'nb-vault');
    INSERT INTO notebooks(id, userId, name, workspaceId) VALUES ('nb-team', '${OWNER}', '团队稿件', '${WORKSPACE}');
    INSERT INTO notebook_passwords(notebookId, passwordHash) VALUES ('nb-vault', 'hash');
    INSERT INTO tags(id, userId, name) VALUES ('tag-book', '${OWNER}', '长夜行'), ('tag-other', '${OTHER}', '他人标签');
  `);
  const { envelope } = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json"), "utf8"),
  );
  const insert = db().prepare(`
    INSERT INTO notes(id, userId, notebookId, title, content, contentText, contentFormat, isLocked, workspaceId)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const note = (id: string, notebookId: string, content: string, options: { userId?: string; format?: string; locked?: boolean; workspaceId?: string } = {}) =>
    insert.run(id, options.userId ?? OWNER, notebookId, `标题 ${id}`, content, "", options.format ?? "markdown", options.locked ? 1 : 0, options.workspaceId ?? null);
  note("ch-12", "nb-vol-1", AI_TEXT);
  note("ch-13", "nb-book", RICH_TEXT, { format: "tiptap-json" });
  note("plain", "nb-plain", AI_TEXT);
  note("locked", "nb-book", AI_TEXT, { locked: true });
  note("encrypted", "nb-book", JSON.stringify(envelope), { format: "encrypted-note-v1" });
  note("partly-encrypted", "nb-book", `${AI_TEXT}\n\n\`\`\`nowen-encrypted-v1\n{}\n\`\`\``);
  note("vault", "nb-vault", AI_TEXT);
  note("vault-child", "nb-vault-child", AI_TEXT);
  note("slides", "nb-book", "{}", { format: "ppt-json" });
  note("foreign", "nb-other", AI_TEXT, { userId: OTHER });
  note("team-note", "nb-team", AI_TEXT, { workspaceId: WORKSPACE });
});

test("the migration creates the setting tables and requests without a user are rejected", async () => {
  assert.ok(CURRENT_SCHEMA_VERSION >= 159);
  const tables = db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'novel_%' ORDER BY name").all() as Array<{ name: string }>;
  assert.deepEqual(tables.map((row) => row.name), ["novel_characters", "novel_foreshadowings", "novel_projects", "novel_style_anchors"]);
  await expectError(call(null, "GET", PROJECT), 401, "UNAUTHORIZED");
});

test("projects, characters, foreshadowings and style anchors can be created, changed and removed", async () => {
  const project = await createProject(OWNER, {
    synopsis: "一个账房先生的复仇",
    notebookId: "nb-book",
    tagId: "tag-book",
    currentChapter: 12,
    rules: { strictMode: true, bannedWords: ["系统提示"], thresholds: { functionWordDensity: 5, unknown: 1 } },
    prompts: { draft: "用第三人称", unknown: "忽略" },
  });
  assert.equal(project.revision, 1);
  assert.equal(project.canEdit, true);
  assert.equal(project.canDelete, true);
  assert.equal("userId" in project, false);
  assert.deepEqual(project.rules.bannedWords, ["系统提示"]);
  assert.deepEqual(project.rules.thresholds, { functionWordDensity: 5 });
  assert.deepEqual(project.prompts, { draft: "用第三人称" });
  const base = `${PROJECT}/${project.id}`;

  const character = await call(OWNER, "POST", `${base}/characters`, {
    name: "沈砚",
    aliases: ["沈先生", "沈先生", " 阿砚 "],
    goal: "先保命，再翻案",
    maxSentenceChars: 12,
    maxTurnChars: 40,
    bannedWords: ["并非"],
    state: { injury: "左臂刀伤" },
  });
  assert.equal(character.status, 201);
  assert.deepEqual(character.body.aliases, ["沈先生", "阿砚"]);
  assert.deepEqual(character.body.state, { injury: "左臂刀伤", resources: "", location: "", relations: "" });
  await expectError(call(OWNER, "POST", `${base}/characters`, { name: "沈砚" }), 409, "NOVEL_NAME_CONFLICT");
  const changed = await call(OWNER, "PUT", `${base}/characters/${character.body.id}`, { state: { location: "青石镇" }, flaw: "太要面子" });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.state, { injury: "左臂刀伤", resources: "", location: "青石镇", relations: "" });
  assert.equal(changed.body.goal, "先保命，再翻案");

  const planted = await call(OWNER, "POST", `${base}/foreshadowings`, {
    title: "半枚铜钱", detail: SECRET, plantedChapter: 3, expectedChapter: 10, characterIds: ["阿砚"],
  });
  assert.equal(planted.status, 201);
  assert.equal(planted.body.status, "open");
  assert.deepEqual(planted.body.characterIds, [character.body.id]);
  await expectError(call(OWNER, "POST", `${base}/foreshadowings`, { title: "空棺", characterIds: ["查无此人"] }), 400, "NOVEL_CHARACTER_NOT_FOUND");
  const edited = await call(OWNER, "PUT", `${base}/foreshadowings/${planted.body.id}`, { expectedChapter: 11 });
  assert.equal(edited.body.expectedChapter, 11);

  for (const title of ["锚点一", "锚点二"]) {
    const anchor = await call(OWNER, "POST", `${base}/style-anchors`, { title, content: "雨下了一夜。", notes: "短句" });
    assert.equal(anchor.status, 201);
  }
  await expectError(call(OWNER, "POST", `${base}/style-anchors`, { title: "锚点三", content: "多了" }), 400, "NOVEL_STYLE_ANCHOR_LIMIT");

  const detail = (await call(OWNER, "GET", base)).body;
  assert.equal(detail.characters.length, 1);
  assert.equal(detail.styleAnchors.length, 2);
  assert.deepEqual(detail.overdue, [{ id: planted.body.id, title: "半枚铜钱", expectedChapter: 11, overdueBy: 1 }]);
  assert.ok(detail.project.revision > project.revision, "任何设定改动都会递增 revision");
  const anchorUrl = `${base}/style-anchors/${detail.styleAnchors[0].id}`;
  assert.equal((await call(OWNER, "PUT", anchorUrl, { notes: "少用形容词" })).body.notes, "少用形容词");
  assert.equal((await call(OWNER, "DELETE", anchorUrl)).status, 200);

  const updated = await call(OWNER, "PUT", base, { title: "长夜行（修订）", notebookId: null, currentChapter: 13 });
  assert.equal(updated.body.project.title, "长夜行（修订）");
  assert.equal(updated.body.project.notebookId, null);
  assert.equal(updated.body.project.tagId, "tag-book", "未提交的字段保持不变");
  assert.equal(updated.body.project.rules.strictMode, true);

  assert.equal((await call(OWNER, "DELETE", `${base}/characters/${character.body.id}`)).status, 200);
  const afterDelete = (await call(OWNER, "GET", base)).body;
  assert.deepEqual(afterDelete.foreshadowings[0].characterIds, [], "删除角色后伏笔不再引用它");
  assert.equal((await call(OWNER, "DELETE", `${base}/foreshadowings/${planted.body.id}`)).status, 200);
  await expectError(call(OWNER, "DELETE", `${base}/foreshadowings/${planted.body.id}`), 404, "NOVEL_ITEM_NOT_FOUND");

  assert.equal((await call(OWNER, "DELETE", base)).status, 200);
  await expectError(call(OWNER, "GET", base), 404, "NOVEL_PROJECT_NOT_FOUND");
  for (const table of ["novel_characters", "novel_foreshadowings", "novel_style_anchors"]) {
    assert.equal((db().prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c, 0, table);
  }
});

test("invalid input is rejected without echoing what the author wrote", async () => {
  const project = await createProject(OWNER);
  const base = `${PROJECT}/${project.id}`;
  const cases: Array<[string, string, unknown]> = [
    ["POST", PROJECT, {}],
    ["POST", PROJECT, { title: "   " }],
    ["POST", PROJECT, { title: "书", unknownField: SECRET }],
    ["POST", PROJECT, [SECRET]],
    ["PUT", base, { currentChapter: 0 }],
    ["POST", `${base}/characters`, { name: "甲", maxSentenceChars: SECRET }],
    ["POST", `${base}/foreshadowings`, { title: "乙", status: SECRET }],
    ["POST", `${base}/style-anchors`, { title: "丙" }],
    ["POST", `${base}/context-pack`, { characters: SECRET }],
  ];
  for (const [method, url, body] of cases) {
    const response = await call(OWNER, method, url, body);
    assert.equal(response.status, 400, `${method} ${url} ${JSON.stringify(body)}`);
    assert.equal(response.body.code, "INVALID_INPUT");
    assert.equal(JSON.stringify(response.body).includes(SECRET), false);
  }
  await expectError(call(OWNER, "GET", `${base}?chapter=abc`), 400, "INVALID_INPUT");
});

test("the foreshadowing state machine records progress and reports overdue items for a chapter", async () => {
  const project = await createProject(OWNER, { currentChapter: 5 });
  const base = `${PROJECT}/${project.id}`;
  const add = async (title: string, expectedChapter: number | null) =>
    (await call(OWNER, "POST", `${base}/foreshadowings`, { title, plantedChapter: 1, expectedChapter })).body.id as string;
  const coin = await add("半枚铜钱", 8);
  await add("空棺", 20);
  await add("没有期限", null);

  assert.deepEqual((await call(OWNER, "GET", base)).body.overdue, []);
  assert.deepEqual((await call(OWNER, "GET", `${base}?chapter=21`)).body.overdue.map((item: any) => [item.title, item.overdueBy]), [["半枚铜钱", 13], ["空棺", 1]]);

  const advanced = await call(OWNER, "POST", `${base}/foreshadowings/${coin}/status`, { status: "advanced", chapter: 9, note: "当铺认出了铜钱" });
  assert.equal(advanced.status, 200);
  assert.equal(advanced.body.foreshadowing.status, "advanced");
  assert.match(advanced.body.foreshadowing.progressNotes, /第 9 章.*当铺认出了铜钱/);
  assert.deepEqual(advanced.body.overdue.map((item: any) => item.title), ["半枚铜钱"]);

  const resolved = await call(OWNER, "POST", `${base}/foreshadowings/${coin}/status`, { status: "resolved", chapter: 10 });
  assert.equal(resolved.body.foreshadowing.resolvedChapter, 10);
  assert.deepEqual(resolved.body.overdue, []);
  const reopened = await call(OWNER, "POST", `${base}/foreshadowings/${coin}/status`, { status: "open" });
  assert.equal(reopened.body.foreshadowing.resolvedChapter, null);
  await expectError(call(OWNER, "POST", `${base}/foreshadowings/${coin}/status`, { status: "done" }), 400, "INVALID_INPUT");
});

test("a setting bible survives JSON export and import, and a bad file changes nothing", async () => {
  const source = await createProject(OWNER, { synopsis: "复仇", currentChapter: 7, rules: { fillerWords: ["竟然"] }, prompts: { draft: "短句" }, notebookId: "nb-book" });
  const base = `${PROJECT}/${source.id}`;
  await call(OWNER, "POST", `${base}/characters`, { name: "沈砚", aliases: ["阿砚"], state: { location: "青石镇" } });
  await call(OWNER, "POST", `${base}/foreshadowings`, { title: "半枚铜钱", expectedChapter: 9, characterIds: ["沈砚"] });
  await call(OWNER, "POST", `${base}/style-anchors`, { title: "样章", content: "雨下了一夜。" });

  const exported = await call(OWNER, "GET", `${base}/export`);
  assert.equal(exported.status, 200);
  assert.equal(exported.body.format, "nowen-novel-bible");
  assert.equal(JSON.stringify(exported.body).includes(source.id), false, "导出文件不带内部 id");
  assert.deepEqual(exported.body.foreshadowings[0].characters, ["沈砚"]);

  // 换一个账号导入：关联按角色名重建，绑定不跟着走
  const imported = await call(OTHER, "POST", `${PROJECT}/import`, { bundle: exported.body, title: "借来的设定" });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.project.title, "借来的设定");
  assert.equal(imported.body.project.notebookId, null);
  assert.equal(imported.body.project.currentChapter, 7);
  assert.deepEqual(imported.body.project.rules, source.rules);
  assert.deepEqual(imported.body.foreshadowings[0].characterIds, [imported.body.characters[0].id]);
  assert.equal(imported.body.styleAnchors.length, 1);

  // 合并：同名更新，其余保留，已写好的简介不被覆盖
  const target = await createProject(OWNER, { title: "另一本", synopsis: "已有简介" });
  const targetUrl = `${PROJECT}/${target.id}`;
  await call(OWNER, "POST", `${targetUrl}/characters`, { name: "沈砚", goal: "保留的算盘", state: { injury: "旧伤" } });
  await call(OWNER, "POST", `${targetUrl}/characters`, { name: "陆九" });
  const bundle = { ...exported.body, characters: [{ name: "沈砚", flaw: "要面子" }] };
  const merged = await call(OWNER, "POST", `${targetUrl}/import`, { bundle });
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.equal(merged.body.project.synopsis, "已有简介");
  assert.deepEqual(merged.body.characters.map((item: any) => item.name).sort(), ["沈砚", "陆九"].sort());
  const shen = merged.body.characters.find((item: any) => item.name === "沈砚");
  assert.deepEqual([shen.goal, shen.flaw, shen.state.injury], ["保留的算盘", "要面子", "旧伤"]);

  const replaced = await call(OWNER, "POST", `${targetUrl}/import`, { bundle: exported.body, mode: "replace" });
  assert.deepEqual(replaced.body.characters.map((item: any) => item.name), ["沈砚"]);
  assert.equal(replaced.body.project.synopsis, "复仇");

  const before = (await call(OWNER, "GET", targetUrl)).body;
  await expectError(call(OWNER, "POST", `${targetUrl}/import`, { bundle: { ...exported.body, format: "other" }, mode: "replace" }), 400, "INVALID_INPUT");
  // 写到一半失败（锚点超限）：清空与角色写入一起回滚
  await expectError(call(OWNER, "POST", `${targetUrl}/import`, {
    bundle: { ...exported.body, characters: [{ name: "新角色" }], styleAnchors: [{ title: "a", content: "a" }, { title: "b", content: "b" }] },
  }), 400, "NOVEL_STYLE_ANCHOR_LIMIT");
  assert.deepEqual((await call(OWNER, "GET", targetUrl)).body, before);
});

test("context packs contain only the requested cast and foreshadowings with a token estimate", async () => {
  const project = await createProject(OWNER, { synopsis: "复仇", rules: { bannedWords: ["系统提示"] } });
  const base = `${PROJECT}/${project.id}`;
  await call(OWNER, "POST", `${base}/characters`, { name: "沈砚", goal: "翻案" });
  await call(OWNER, "POST", `${base}/characters`, { name: "陆九", goal: "发财" });
  await call(OWNER, "POST", `${base}/foreshadowings`, { title: "半枚铜钱" });
  const { status, body } = await call(OWNER, "POST", `${base}/context-pack`, {
    chapterNumber: 12, intent: "夜探当铺", characters: ["沈砚", "查无此人"], foreshadowings: [], extraBannedWords: ["竟然"],
  });
  assert.equal(status, 200);
  assert.match(body.markdown, /夜探当铺/);
  assert.match(body.markdown, /沈砚/);
  assert.match(body.markdown, /系统提示/);
  assert.match(body.markdown, /竟然/);
  assert.doesNotMatch(body.markdown, /陆九/);
  assert.doesNotMatch(body.markdown, /半枚铜钱/);
  assert.ok(body.tokenEstimate > 0);
  assert.match(JSON.stringify(body.missing), /查无此人/);
});

test("lint accepts markdown or a note, and applies the rules of the project the note belongs to", async () => {
  const bare = await call(OWNER, "POST", "/lint", { markdown: AI_TEXT });
  assert.equal(bare.status, 200);
  assert.equal(bare.body.project, null);
  assert.equal(bare.body.lineBasis, "source");
  assert.ok(bare.body.lint.score > 0);
  assert.ok(bare.body.lint.issues.some((issue: any) => issue.line === 3 && issue.category === "filler"));
  assert.ok(bare.body.lint.issues.some((issue: any) => issue.line === 7 && issue.category === "ending"));
  assert.equal("turns" in bare.body.dialogue, false);

  const project = await createProject(OWNER, { notebookId: "nb-book", rules: { bannedWords: ["夜谈", "藏在他心里"] } });
  await call(OWNER, "POST", `${PROJECT}/${project.id}/characters`, { name: "沈砚", bannedWords: ["帮你"] });
  const note = await call(OWNER, "POST", "/lint", { noteId: "ch-12" });
  assert.equal(note.status, 200);
  assert.deepEqual(note.body.project, { id: project.id, title: "长夜行" });
  assert.equal(note.body.source.noteId, "ch-12");
  assert.ok(note.body.lint.issues.some((issue: any) => issue.match === "藏在他心里"), "套用作品自定义禁用词");
  assert.equal(note.body.lint.issues.some((issue: any) => issue.match === "夜谈"), false, "标题不参与质检");
  assert.ok(note.body.dialogue.issues.some((issue: any) => issue.type === "banned-word" && issue.characterName === "沈砚" && issue.line === 5));

  const rich = await call(OWNER, "POST", "/lint", { noteId: "ch-13", strictMode: true });
  assert.equal(rich.status, 200);
  assert.equal(rich.body.lineBasis, "block");
  assert.equal(rich.body.lint.strictMode, true);
  assert.ok(rich.body.lint.issues.some((issue: any) => issue.line === 2 && issue.match.includes("倒吸一口凉气")), "跨行内样式也能命中");

  const unbound = await call(OWNER, "POST", "/lint", { noteId: "plain" });
  assert.equal(unbound.body.project, null);
  const explicit = await call(OWNER, "POST", "/lint", { noteId: "plain", projectId: project.id });
  assert.equal(explicit.body.project.id, project.id);

  await expectError(call(OWNER, "POST", "/lint", {}), 400, "INVALID_INPUT");
  await expectError(call(OWNER, "POST", "/lint", { markdown: "a", noteId: "ch-12" }), 400, "INVALID_INPUT");
  await expectError(call(OWNER, "POST", "/lint", { noteId: "slides" }), 400, "UNSUPPORTED_NOTE_FORMAT");
});

test("hidden block ids written on save never reach the report or shift its line numbers", async () => {
  const clean = AI_TEXT.replace("“并非", "```\n系统面板\n```\n\n“并非");
  const saved = syncNoteBlocks(db(), "plain", clean, "markdown");
  assert.match(saved.content, /冷笑.+ \^blk_/);
  assert.match(saved.content, /\n\^blk_[^\n]+\n/, "代码块的编号独占一行");

  const direct = await call(OWNER, "POST", "/lint", { markdown: clean });
  const stored = await call(OWNER, "POST", "/lint", { noteId: "plain" });
  assert.equal(stored.status, 200);
  assert.deepEqual(stored.body.lint, direct.body.lint);
  assert.deepEqual(stored.body.dialogue, direct.body.dialogue);
  assert.ok(stored.body.lint.issues.some((issue: any) => issue.line === 11 && issue.category === "ending"));
  assert.doesNotMatch(JSON.stringify(stored.body), /blk_/);
});

test("locked, encrypted and password-protected notes are refused by lint and by AI", async () => {
  configureAI(OWNER);
  let requested = 0;
  globalThis.fetch = (async () => { requested += 1; return sse(["不该被调用"]); }) as typeof fetch;
  for (const noteId of ["locked", "encrypted", "partly-encrypted", "vault", "vault-child"]) {
    await expectError(call(OWNER, "POST", "/lint", { noteId }), 403, "PROTECTED_DOCUMENT", `lint ${noteId}`);
    for (const action of ["beat_sheet", "draft", "deai_polish", "state_diff"]) {
      await expectError(call(OWNER, "POST", "/ai/stream", { action, noteId, instruction: "改" }), 403, "PROTECTED_DOCUMENT", `${action} ${noteId}`);
    }
    // 连客户端自带正文也不行：笔记受保护时不能借编辑器内容绕过
    await expectError(call(OWNER, "POST", "/ai/stream", { action: "deai_polish", noteId, markdown: AI_TEXT }), 403, "PROTECTED_DOCUMENT", `markdown ${noteId}`);
  }
  await expectError(
    call(OWNER, "POST", "/ai/stream", { action: "deai_polish", markdown: "正文\n\n```nowen-encrypted-v1\n{}\n```" }),
    403, "PROTECTED_DOCUMENT", "未保存正文里的加密块",
  );
  assert.equal(requested, 0);
});

test("notes the user cannot see look like they do not exist", async () => {
  configureAI(OWNER);
  db().prepare("UPDATE notes SET isTrashed = 1 WHERE id = 'ch-13'").run();
  for (const noteId of ["foreign", "missing", "ch-13"]) {
    await expectError(call(OWNER, "POST", "/lint", { noteId }), 404, "NOTE_NOT_FOUND", noteId);
    await expectError(call(OWNER, "GET", `${PROJECT}?noteId=${noteId}`), 404, "NOTE_NOT_FOUND", noteId);
    await expectError(call(OWNER, "POST", "/ai/stream", { action: "deai_polish", noteId }), 404, "NOTE_NOT_FOUND", noteId);
  }
  await expectError(call(VIEWER, "POST", "/lint", { noteId: "ch-12" }), 404, "NOTE_NOT_FOUND");
  assert.equal((await call(VIEWER, "POST", "/lint", { noteId: "team-note" })).status, 200, "工作区只读成员可以质检自己能读的笔记");
});

/** 一部作品的全部接口，用来逐个验证越权 */
function projectRequests(projectId: string, characterId: string, foreshadowingId: string, anchorId: string): {
  read: Array<[string, string, unknown?]>;
  write: Array<[string, string, unknown?]>;
} {
  const base = `${PROJECT}/${projectId}`;
  const bundle = { format: "nowen-novel-bible", version: 1, project: { title: "x" } };
  return {
    read: [["GET", base], ["GET", `${base}/export`], ["POST", `${base}/context-pack`, {}], ["POST", "/lint", { markdown: "正文", projectId }]],
    write: [
      ["PUT", base, { title: "改名" }],
      ["POST", `${base}/import`, { bundle }],
      ["POST", `${base}/characters`, { name: "新角色" }],
      ["PUT", `${base}/characters/${characterId}`, { goal: "改" }],
      ["DELETE", `${base}/characters/${characterId}`],
      ["POST", `${base}/foreshadowings`, { title: "新伏笔" }],
      ["PUT", `${base}/foreshadowings/${foreshadowingId}`, { detail: "改" }],
      ["POST", `${base}/foreshadowings/${foreshadowingId}/status`, { status: "resolved" }],
      ["DELETE", `${base}/foreshadowings/${foreshadowingId}`],
      ["POST", `${base}/style-anchors`, { title: "新锚点", content: "正文" }],
      ["PUT", `${base}/style-anchors/${anchorId}`, { notes: "改" }],
      ["DELETE", `${base}/style-anchors/${anchorId}`],
      ["POST", `${base}/state-diff/apply`, { confirmed: true, diff: { newForeshadowings: [{ title: "越权伏笔" }] } }],
    ],
  };
}

async function seedProject(actor: string, input: Record<string, unknown> = {}) {
  const project = await createProject(actor, input);
  const base = `${PROJECT}/${project.id}`;
  const character = (await call(actor, "POST", `${base}/characters`, { name: "沈砚" })).body;
  const foreshadowing = (await call(actor, "POST", `${base}/foreshadowings`, { title: "半枚铜钱" })).body;
  const anchor = (await call(actor, "POST", `${base}/style-anchors`, { title: "样章", content: "雨下了一夜。" })).body;
  return { project, base, requests: projectRequests(project.id, character.id, foreshadowing.id, anchor.id) };
}

test("personal projects are invisible to every other user, including system admins", async () => {
  const { project, base, requests } = await seedProject(OWNER, { notebookId: "nb-book" });
  const before = (await call(OWNER, "GET", base)).body;
  for (const actor of [OTHER, EDITOR, ADMIN]) {
    for (const [method, url, body] of [...requests.read, ...requests.write, ["DELETE", base] as [string, string]]) {
      await expectError(call(actor, method, url, body), 404, "NOVEL_PROJECT_NOT_FOUND", `${actor} ${method} ${url}`);
    }
    const list = await call(actor, "GET", PROJECT);
    assert.deepEqual(list.body.projects, [], actor);
  }
  configureAI(OTHER);
  await expectError(call(OTHER, "POST", "/ai/stream", { action: "draft", projectId: project.id }), 404, "NOVEL_PROJECT_NOT_FOUND");
  assert.deepEqual((await call(OWNER, "GET", base)).body, before, "越权请求没有改动任何设定");

  // 条目 id 不能跨作品使用
  const mine = await createProject(OTHER);
  await expectError(call(OTHER, "PUT", `${PROJECT}/${mine.id}/characters/${before.characters[0].id}`, { goal: "偷改" }), 404, "NOVEL_ITEM_NOT_FOUND");
  await expectError(call(OTHER, "DELETE", `${PROJECT}/${mine.id}/foreshadowings/${before.foreshadowings[0].id}`), 404, "NOVEL_ITEM_NOT_FOUND");
  await expectError(call(OTHER, "DELETE", `${PROJECT}/${mine.id}/style-anchors/${before.styleAnchors[0].id}`), 404, "NOVEL_ITEM_NOT_FOUND");
});

test("a project can only be bound to notebooks and tags the user owns in the same space", async () => {
  await expectError(call(OWNER, "POST", PROJECT, { title: "书", notebookId: "nb-other" }), 404, "NOTEBOOK_NOT_FOUND");
  await expectError(call(OWNER, "POST", PROJECT, { title: "书", notebookId: "missing" }), 404, "NOTEBOOK_NOT_FOUND");
  await expectError(call(OWNER, "POST", PROJECT, { title: "书", tagId: "tag-other" }), 404, "TAG_NOT_FOUND");
  await expectError(call(OWNER, "POST", PROJECT, { title: "书", notebookId: "nb-team" }), 400, "INVALID_INPUT", "团队笔记本不能绑定个人作品");
  await expectError(call(OWNER, "POST", PROJECT, { title: "书", workspaceId: WORKSPACE, notebookId: "nb-book" }), 400, "INVALID_INPUT");
  await expectError(call(OWNER, "POST", PROJECT, { title: "书", workspaceId: WORKSPACE, tagId: "tag-book" }), 404, "TAG_NOT_FOUND");
  const project = await createProject(OWNER);
  await expectError(call(OWNER, "PUT", `${PROJECT}/${project.id}`, { notebookId: "nb-other" }), 404, "NOTEBOOK_NOT_FOUND");
  const bundle = { format: "nowen-novel-bible", version: 1, project: { title: "导入" } };
  await expectError(call(OWNER, "POST", `${PROJECT}/import`, { bundle, notebookId: "nb-other" }), 404, "NOTEBOOK_NOT_FOUND");
  assert.equal((await call(OWNER, "GET", PROJECT)).body.projects.length, 1, "失败的导入没有留下作品");
});

test("workspace projects follow member roles: viewers read, editors write, outsiders see nothing", async () => {
  const { project, base, requests } = await seedProject(OWNER, { workspaceId: WORKSPACE, notebookId: "nb-team" });
  const list = async (actor: string) => (await call(actor, "GET", `${PROJECT}?workspaceId=${WORKSPACE}`)).body.projects;

  assert.deepEqual((await list(VIEWER)).map((item: any) => [item.id, item.canEdit, item.canDelete]), [[project.id, false, false]]);
  assert.deepEqual((await list(EDITOR)).map((item: any) => [item.canEdit, item.canDelete]), [[true, false]]);
  assert.deepEqual((await call(OWNER, "GET", PROJECT)).body.projects, [], "团队作品不混入个人空间");

  for (const [method, url, body] of requests.read) {
    assert.equal((await call(VIEWER, method, url, body)).status, 200, `viewer ${method} ${url}`);
  }
  const before = (await call(OWNER, "GET", base)).body;
  for (const [method, url, body] of requests.write) {
    await expectError(call(VIEWER, method, url, body), 403, "FORBIDDEN", `viewer ${method} ${url}`);
  }
  assert.deepEqual((await call(OWNER, "GET", base)).body, before);

  const added = await call(EDITOR, "POST", `${base}/characters`, { name: "陆九" });
  assert.equal(added.status, 201);
  await expectError(call(EDITOR, "DELETE", base), 403, "FORBIDDEN", "编辑者不能删除别人创建的整部作品");

  for (const [method, url, body] of [...requests.read, ...requests.write]) {
    await expectError(call(OTHER, method, url, body), 404, "NOVEL_PROJECT_NOT_FOUND", `outsider ${method} ${url}`);
  }
  await expectError(call(OTHER, "GET", `${PROJECT}?workspaceId=${WORKSPACE}`), 403, "FORBIDDEN");
  await expectError(call(OTHER, "POST", PROJECT, { title: "书", workspaceId: WORKSPACE }), 403, "FORBIDDEN");
  await expectError(call(VIEWER, "POST", PROJECT, { title: "书", workspaceId: WORKSPACE }), 403, "FORBIDDEN");

  // 移出工作区后立即失去访问权
  db().prepare("DELETE FROM workspace_members WHERE workspaceId = ? AND userId = ?").run(WORKSPACE, EDITOR);
  await expectError(call(EDITOR, "GET", base), 404, "NOVEL_PROJECT_NOT_FOUND");
  // 笔记本进回收站后，只有创建者和管理员还能看到绑定它的设定
  db().prepare("UPDATE notebooks SET isDeleted = 1 WHERE id = 'nb-team'").run();
  await expectError(call(VIEWER, "GET", base), 404, "NOVEL_PROJECT_NOT_FOUND");
  assert.equal((await call(OWNER, "GET", base)).status, 200);
  assert.equal((await call(OWNER, "DELETE", base)).status, 200);
});

test("a note is matched to the project on its nearest notebook, then by tag", async () => {
  const matched = async (noteId: string) => (await call(OWNER, "GET", `${PROJECT}?noteId=${noteId}`)).body.matchedProjectId;
  const tagged = await createProject(OWNER, { title: "按标签", tagId: "tag-book" });
  assert.equal(await matched("ch-12"), null);
  db().prepare("INSERT INTO note_tags(noteId, tagId) VALUES ('ch-12', 'tag-book')").run();
  assert.equal(await matched("ch-12"), tagged.id);
  const book = await createProject(OWNER, { title: "整本书", notebookId: "nb-book" });
  assert.equal(await matched("ch-12"), book.id);
  const volume = await createProject(OWNER, { title: "第一卷", notebookId: "nb-vol-1" });
  assert.equal(await matched("ch-12"), volume.id);
  assert.equal(await matched("ch-13"), book.id);
  assert.equal(await matched("plain"), null);
  assert.equal((await call(OWNER, "GET", `${PROJECT}?noteId=plain`)).body.projects.length, 3, "没匹配上也列出可选作品");
  const team = await createProject(OWNER, { workspaceId: WORKSPACE, notebookId: "nb-team" });
  assert.equal(await matched("team-note"), team.id);
});

test("state changes are written back atomically and only after confirmation", async () => {
  const project = await createProject(OWNER, { currentChapter: 11 });
  const base = `${PROJECT}/${project.id}`;
  await call(OWNER, "POST", `${base}/characters`, { name: "沈砚", aliases: ["阿砚"], state: { injury: "左臂刀伤", resources: "三两银子" } });
  await call(OWNER, "POST", `${base}/foreshadowings`, { title: "半枚铜钱", plantedChapter: 3, expectedChapter: 12 });
  const apply = `${base}/state-diff/apply`;
  const diff = {
    chapter: 12,
    characterUpdates: [
      { character: "阿砚", changes: { injury: "伤口结痂", resources: "一文不剩" }, reason: SECRET },
      { character: "路人", changes: { injury: "断腿" } },
    ],
    newForeshadowings: [{ title: "当铺的账本", detail: "掌柜藏起了一页", expectedChapter: 20, characters: ["沈砚"] }],
    foreshadowingUpdates: [{ foreshadowing: "半枚铜钱", status: "resolved", note: "两半合上了" }],
  };
  const before = (await call(OWNER, "GET", base)).body;

  await expectError(call(OWNER, "POST", apply, { diff }), 400, "CONFIRMATION_REQUIRED");
  await expectError(call(OWNER, "POST", apply, { diff, confirmed: false }), 400, "CONFIRMATION_REQUIRED");
  await expectError(call(OWNER, "POST", apply, { diff, confirmed: true, expectedRevision: before.project.revision + 5 }), 409, "NOVEL_PROJECT_CONFLICT");
  // 最后一步失败时，前面的角色与伏笔写入一起回滚
  db().exec(`CREATE TRIGGER novel_test_injected_failure BEFORE UPDATE OF status ON novel_foreshadowings
    BEGIN SELECT RAISE(ABORT, 'injected'); END`);
  const failed = await app(OWNER).request(`/api/novel-studio${apply}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ diff, confirmed: true }),
  });
  assert.equal(failed.status, 500);
  db().exec("DROP TRIGGER novel_test_injected_failure");
  assert.deepEqual((await call(OWNER, "GET", base)).body, before, "未确认、冲突或失败都不写入");

  const applied = await call(OWNER, "POST", apply, { diff, confirmed: true, expectedRevision: before.project.revision });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.deepEqual(applied.body.characters[0].state, { injury: "伤口结痂", resources: "一文不剩", location: "", relations: "" });
  const planted = applied.body.foreshadowings.find((item: any) => item.title === "当铺的账本");
  assert.equal(planted.plantedChapter, 12);
  assert.deepEqual(planted.characterIds, [applied.body.characters[0].id]);
  const coin = applied.body.foreshadowings.find((item: any) => item.title === "半枚铜钱");
  assert.deepEqual([coin.status, coin.resolvedChapter], ["resolved", 12]);
  assert.match(coin.progressNotes, /两半合上了/);
  assert.equal(applied.body.project.currentChapter, 12, "定稿后当前章节随之推进");
  assert.equal(applied.body.plan.skipped.length, 1, "设定库里没有的角色列为跳过");
  assert.ok(applied.body.project.revision > before.project.revision);

  const again = await call(OWNER, "POST", apply, { diff, confirmed: true });
  assert.equal(again.status, 200);
  assert.equal(again.body.foreshadowings.length, 2, "重复提交不会重复埋伏笔");
  assert.equal(again.body.project.revision, applied.body.project.revision, "没有变化就不动 revision");
});

/* ------------------------------------------------------------------ AI 写作 */

function configureAI(userId: string): void {
  setUserAISettings(userId, [
    { key: "ai_api_url", value: "https://ai.example.test/v1" },
    { key: "ai_api_key", value: "sk-test-novel" },
    { key: "ai_model", value: "test-model" },
  ]);
}

function sse(chunks: string[], options: { failAfter?: boolean } = {}): globalThis.Response {
  const encoder = new TextEncoder();
  const queue = [...chunks];
  return new globalThis.Response(new ReadableStream({
    pull(controller) {
      const content = queue.shift();
      if (content !== undefined) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
      } else if (options.failAfter) {
        controller.error(new Error(`连接中断 ${SECRET}`));
      } else {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

async function stream(actor: string, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const response = await app(actor).request("/api/novel-studio/ai/stream", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const raw = await response.text();
  const events = raw.split("\n\n").filter(Boolean).map((block) => ({
    event: /^event: (.*)$/m.exec(block)?.[1] ?? "message",
    data: /^data: ?(.*)$/m.exec(block)?.[1] ?? "",
  }));
  return {
    status: response.status,
    contentType: response.headers.get("Content-Type") || "",
    raw,
    events,
    text: events.filter((item) => item.event === "message").map((item) => JSON.parse(item.data).t as string).join(""),
  };
}

test("AI writing requires a login session, the user's own AI switch and a configured provider", async () => {
  globalThis.fetch = (async () => { throw new Error("不该发起请求"); }) as typeof fetch;
  await expectError(call(OWNER, "POST", "/ai/stream", { action: "draft", instruction: "写" }), 400, "AI_NOT_CONFIGURED");
  configureAI(OWNER);
  const token = await app(OWNER).request("/api/novel-studio/ai/stream", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Auth-Mode": "api-token" }, body: JSON.stringify({ action: "draft", instruction: "写" }),
  });
  assert.equal(token.status, 403);
  assert.equal((await token.json() as any).code, "AGENT_SESSION_REQUIRED");
  setUserAISettings(OWNER, [{ key: "ai_manual_enabled", value: "false" }]);
  await expectError(call(OWNER, "POST", "/ai/stream", { action: "draft", instruction: "写" }), 403, "AGENT_DISABLED");
  setUserAISettings(OWNER, [{ key: "ai_manual_enabled", value: "true" }]);

  await expectError(call(OWNER, "POST", "/ai/stream", { action: "draft" }), 400, "INVALID_INPUT", "没有作品也没有意图");
  await expectError(call(OWNER, "POST", "/ai/stream", { action: "deai_polish" }), 400, "INVALID_INPUT", "没有正文");
  await expectError(call(OWNER, "POST", "/ai/stream", { action: "deai_polish", markdown: "# 只有标题" }), 400, "INVALID_INPUT");
  await expectError(call(OWNER, "POST", "/ai/stream", { action: "deai_polish", markdown: "一行", range: { startLine: 1, endLine: 9 } }), 400, "INVALID_INPUT");
  await expectError(call(OWNER, "POST", "/ai/stream", { action: "deai_polish", markdown: "字".repeat(40_001) }), 413, "CONTENT_TOO_LARGE");
  await expectError(call(OWNER, "POST", "/ai/stream", { action: "unknown", markdown: "一行" }), 400, "INVALID_INPUT");
  for (const field of ["messages", "history"]) {
    await expectError(call(OWNER, "POST", "/ai/stream", { action: "deai_polish", markdown: "一行", [field]: [{ role: "user", content: "之前聊过" }] }), 400, "INVALID_INPUT", field);
  }
});

test("polishing streams with zero history and the line-numbered findings the server just computed", async () => {
  configureAI(OWNER);
  const project = await createProject(OWNER, { notebookId: "nb-book", prompts: { deai_polish: "你是毒舌编辑，只做减法。" } });
  await call(OWNER, "POST", `${PROJECT}/${project.id}/style-anchors`, { title: "样章", content: "雨下了一夜，瓦上全是响。" });
  const requests: any[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return sse(["沈砚笑了", "一下。"]);
  }) as typeof fetch;

  const result = await stream(OWNER, { action: "deai_polish", projectId: project.id, noteId: "ch-12" });
  assert.equal(result.status, 200, result.raw);
  assert.match(result.contentType, /text\/event-stream/);
  assert.equal(result.text, "沈砚笑了一下。");
  assert.deepEqual(result.events.at(-1), { event: "done", data: "[DONE]" });

  assert.equal(requests.length, 1);
  const { messages, stream: streaming } = requests[0];
  assert.equal(streaming, true);
  assert.deepEqual(messages.map((item: any) => item.role), ["system", "user"], "没有任何历史对话");
  assert.match(messages[0].content, /你是毒舌编辑，只做减法。/, "使用作品自定义的提示词模板");
  assert.match(messages[1].content, /第\s*3\s*行.*一抹冷笑/, "带行号的问题清单来自服务端质检");
  assert.match(messages[1].content, /第\s*7\s*行.*真正的风暴/);
  assert.match(messages[1].content, /雨下了一夜，瓦上全是响。/, "文风锚点随请求带入");

  // 编辑器里尚未保存的正文优先，只处理指定行区间
  await stream(OWNER, {
    action: "deai_polish", projectId: project.id, noteId: "ch-12",
    lines: [{ text: "他倒吸一口凉气。", kind: "prose" }, { text: "", kind: "blank" }, { text: "门外嘴角勾起的人走了。", kind: "prose" }],
    range: { startLine: 3, endLine: 3 },
  });
  const prompt = requests[1].messages[1].content as string;
  assert.match(prompt, /门外嘴角勾起的人走了/);
  assert.doesNotMatch(prompt, /一抹冷笑/, "以未保存正文为准，不读已保存的旧正文");
  assert.equal(requests[1].messages.length, 2, "第二次请求同样不带上一轮内容");

  // 没有关联作品时用客户端随请求带来的本机规则；有作品时以作品的为准
  const lines = [{ text: "他把铜灯拨亮了些。", kind: "prose" }];
  const rules = { bannedWords: ["铜灯"] };
  await stream(OWNER, { action: "deai_polish", lines, rules });
  assert.match(requests[2].messages[1].content, /第\s*1\s*行.*铜灯/);
  await stream(OWNER, { action: "deai_polish", lines, rules, projectId: project.id });
  assert.doesNotMatch(requests[3].messages[1].content, /第\s*1\s*行.*铜灯/);
});

test("planning, drafting and state extraction receive the context pack; failures never echo the manuscript", async () => {
  configureAI(OWNER);
  const project = await createProject(OWNER, { notebookId: "nb-book" });
  const base = `${PROJECT}/${project.id}`;
  await call(OWNER, "POST", `${base}/characters`, { name: "沈砚", goal: "翻案" });
  await call(OWNER, "POST", `${base}/foreshadowings`, { title: "半枚铜钱" });
  const requests: any[] = [];
  let respond: () => globalThis.Response = () => sse(["好"]);
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return respond();
  }) as typeof fetch;
  const lastPrompt = () => requests.at(-1).messages[1].content as string;

  await stream(OWNER, { action: "beat_sheet", projectId: project.id, context: { chapterNumber: 12, intent: "夜探当铺" } });
  assert.match(lastPrompt(), /夜探当铺/);
  assert.match(lastPrompt(), /翻案/);
  await stream(OWNER, { action: "draft", projectId: project.id, context: { intent: "夜探当铺" }, beats: "节拍一：翻墙", targetWords: 2000, markdown: "上一段结尾。", continueFromText: true });
  assert.match(lastPrompt(), /节拍一：翻墙/);
  assert.match(lastPrompt(), /2000/);
  assert.match(lastPrompt(), /上一段结尾。/);
  await stream(OWNER, { action: "state_diff", projectId: project.id, noteId: "ch-12", context: { chapterNumber: 12 } });
  assert.match(lastPrompt(), /半枚铜钱/);
  assert.match(lastPrompt(), new RegExp(SECRET));

  respond = () => sse(["写到一半"], { failAfter: true });
  const interrupted = await stream(OWNER, { action: "deai_polish", noteId: "ch-12" });
  assert.equal(interrupted.text, "写到一半");
  assert.equal(interrupted.events.filter((item) => item.event === "error").length, 1, "中断必须告诉用户内容不完整");
  respond = () => new globalThis.Response(`上游报错，回显了 ${SECRET}`, { status: 500 });
  const failed = await stream(OWNER, { action: "deai_polish", noteId: "ch-12" });
  assert.deepEqual(failed.events.map((item) => item.event), ["error", "done"]);
  for (const { raw } of [interrupted, failed]) {
    assert.equal(raw.includes(SECRET), false);
    assert.equal(raw.includes("sk-test-novel"), false);
  }
});

/* ------------------------------------------------------------------ 账号与工作区删除 */

test("settings follow the notes when a user is transferred and when a workspace is deleted", async () => {
  db().prepare("INSERT INTO tags(id, userId, name) VALUES ('tag-same', ?, '长夜行')").run(OTHER);
  const { project } = await seedProject(OWNER, { tagId: "tag-book", notebookId: "nb-book" });
  const team = await seedProject(EDITOR, { title: "团队作品", workspaceId: WORKSPACE, notebookId: "nb-team" });

  const previewResponse = await app(OWNER).request(`/api/workspaces/${WORKSPACE}/deletion-preview`);
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as import("../src/services/workspace-lifecycle").WorkspaceDeletionPreview;
  assert.equal(preview.canDelete, true, JSON.stringify(preview.resources.filter(row => row.disposition === "blocked" && row.count)));
  const removed = await app(OWNER).request(`/api/workspaces/${WORKSPACE}`, {
    method: "DELETE", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: preview.token, confirmName: preview.workspaceName }),
  });
  assert.equal(removed.status, 200, await removed.clone().text());
  const kept = await call(OWNER, "GET", team.base);
  assert.equal(kept.status, 200, "团队解散后设定随笔记回到所有者的个人空间");
  assert.equal(kept.body.project.workspaceId, null);
  assert.equal(kept.body.characters.length, 1);
  await expectError(call(EDITOR, "GET", team.base), 404, "NOVEL_PROJECT_NOT_FOUND");

  const transferred = await app(ADMIN).request(`/api/users/${OWNER}?transferTo=${OTHER}`, {
    method: "DELETE", headers: { "X-Sudo-Token": signSudoToken(ADMIN, 0) },
  });
  assert.equal(transferred.status, 200, await transferred.clone().text());
  const inherited = await call(OTHER, "GET", `${PROJECT}/${project.id}`);
  assert.equal(inherited.status, 200);
  assert.equal(inherited.body.characters.length, 1);
  assert.equal(inherited.body.project.notebookId, "nb-book");
  assert.equal(inherited.body.project.tagId, "tag-same", "同名标签合并后绑定改到接收人的标签");
});
