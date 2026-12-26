/**
 * 用户的数据库从不运行 ANALYZE，查询规划器只能猜每个条件能筛掉多少行。
 * 这里在同样没有统计信息的库上核对执行计划：要从小表或主键查进去，不能先把全部笔记翻一遍再配对。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { Hono } from "hono";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-query-plan-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;

const USER = "plan-user";
const OTHER = "plan-other";
let schema: typeof import("../src/db/schema");
let app: Hono;

/** 运行期间实际准备过的语句及其执行计划。 */
async function plansOf(run: () => unknown, wanted: RegExp): Promise<{ sql: string; steps: string[] }[]> {
  const prepare = Database.prototype.prepare;
  const statements = new Set<string>();
  Database.prototype.prepare = function (this: Database.Database, sql: string) { statements.add(sql); return prepare.call(this, sql); } as typeof prepare;
  try { await run(); } finally { Database.prototype.prepare = prepare; }
  return [...statements].filter((sql) => wanted.test(sql)).map((sql) => ({
    sql, steps: (schema.getDb().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill(null)) as { detail: string }[]).map((row) => row.detail),
  }));
}
const get = async (url: string, user = USER) => {
  const response = await app.request(url, { headers: { "X-User-Id": user } });
  assert.equal(response.status, 200, `${url} ${await response.clone().text()}`);
  return await response.json() as any;
};

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  schema = await import("../src/db/schema");
  const [{ default: files }, { wrapKnowledgeRoute }, { default: blocks }, { default: sync }, { default: notes }, { default: bootstrap }] = await Promise.all([
    import("../src/routes/files"), import("../src/runtime/knowledge-tree"), import("../src/routes/blocks"), import("../src/routes/sync-v2"),
    import("../src/routes/notes"), import("../src/routes/mobile-bootstrap"),
  ]);
  app = new Hono();
  app.route("/api/files", wrapKnowledgeRoute("/api/files", files));
  app.route("/api/blocks", blocks);
  app.route("/api/sync/v2", sync);
  app.route("/api/notes", notes);
  app.route("/api/mobile/bootstrap", bootstrap);
  const db = schema.getDb();
  for (const user of [USER, OTHER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(user, user);
    db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '目录')").run(`${user}-book`, user);
  }
  const note = db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat) VALUES (?, ?, ?, ?, ?, ?, 'markdown')");
  for (const [id, user] of [["n1", USER], ["n10", USER], ["n2", USER], ["n3", USER], ["n25", OTHER]] as const) note.run(id, user, `${user}-book`, id, `正文 ${id} ^blk_plan0001`, `正文 ${id}`);
  for (const id of ["t1", "t2", "t3"]) db.prepare("INSERT INTO tags (id, userId, name) VALUES (?, ?, ?)").run(id, USER, id);
  db.prepare("INSERT INTO tags (id, userId, name) VALUES ('t2-other', ?, '别人的')").run(OTHER);
  for (const [noteId, tagId] of [["n1", "t1"], ["n1", "t3"], ["n10", "t2"], ["n2", "t1"], ["n2", "t2"], ["n2", "t3"], ["n25", "t2-other"], ["n3", "t2"]]) db.prepare("INSERT INTO note_tags (noteId, tagId) VALUES (?, ?)").run(noteId, tagId);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'").get(), undefined, "测试库不应有统计信息");
});
test.after(() => { schema?.closeDb(); fs.rmSync(directory, { recursive: true, force: true }); });

test("文件列表查引用笔记时从附件引用表出发，不逐篇翻全部笔记", async () => {
  const { getCurrentReferenceNotes } = await import("../src/runtime/file-orphan-visibility");
  const [plan] = await plansOf(() => getCurrentReferenceNotes(schema.getDb(), ["a1", "a2"], { kind: "personal", workspaceId: null }, USER), /attachment_references ar/);
  assert.match(plan.steps[0], /^SEARCH ar /, plan.steps.join("\n"));
});

test("改标题、看块的反向链接和关系图时从链接表出发，不逐篇翻全部笔记", async () => {
  const { syncAutomaticNoteLinkTitles } = await import("../src/lib/noteLinkTitles");
  const { noteLinksRepository } = await import("../src/repositories/noteLinksRepository");
  const plans = await plansOf(async () => {
    syncAutomaticNoteLinkTitles(schema.getDb(), "n1", "旧标题", "新标题");
    noteLinksRepository.getBacklinks("n1", USER);
    await get("/api/blocks/graph");
    await get("/api/blocks/note/n1");
    const { blocks } = await get("/api/blocks/note/n1");
    await get(`/api/blocks/n1/${blocks[0].blockId ?? blocks[0].id}/backlinks`);
  }, /FROM note_links nl/);
  assert.equal(plans.length, 4);
  for (const plan of plans) assert.match(plan.steps[0], /^(SEARCH|SCAN) nl\b/, `${plan.sql}\n${plan.steps.join("\n")}`);
});

test("DCC-005: 首次同步按编号翻笔记和标签关联时，不为每一页重排整个笔记库", async () => {
  const plans = await plansOf(async () => {
    let cursor = "";
    do {
      const page = await get(`/api/sync/v2/snapshot?scopeKey=personal&limit=3${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      cursor = page.nextCursor ?? "";
    } while (cursor);
  }, /FROM (notes\s+WHERE (workspaceId|COALESCE)|note_tags nt\b|notes n\s+CROSS JOIN note_tags)[\s\S]*LIMIT/);
  assert.equal(plans.length, 2, plans.map((plan) => plan.sql).join("\n"));
  for (const plan of plans) assert.ok(!plan.steps.some((step) => step === "USE TEMP B-TREE FOR ORDER BY"), `${plan.sql}\n${plan.steps.join("\n")}`);
});

test("DCC-005: 标签关联逐页取回时每一对恰好一次，客户端自拼的游标和旧格式游标都能接着取", async () => {
  const pairs = ["n10:t2", "n1:t1", "n1:t3", "n2:t1", "n2:t2", "n2:t3", "n3:t2"];
  const page = async (cursor: string, limit: number) => {
    const body = await get(`/api/sync/v2/snapshot?scopeKey=personal&limit=${limit}&cursor=${encodeURIComponent(cursor)}`);
    return { ids: body.items.filter((item: any) => item.entityType === "note_tag").map((item: any) => item.entityId) as string[], next: body.nextCursor as string | null };
  };
  for (const limit of [1, 2, 3, 100]) {
    const seen: string[] = [];
    for (let cursor: string | null = "note_tag:", turn = 0; cursor?.startsWith("note_tag:") && turn < 20; turn += 1) { const result = await page(cursor, limit); seen.push(...result.ids); cursor = result.next; }
    assert.deepEqual(seen.sort(), pairs, `limit=${limit}`);
  }
  const { snapshotSeekCursor } = await import("../src/sync/snapshotSeek");
  for (const pair of pairs) assert.deepEqual((await page(snapshotSeekCursor("note_tag", pair)!, 1)).ids, [pair]);
  assert.deepEqual((await page("note_tag:n2", 2)).ids, ["n2:t1", "n2:t2"], "没有冒号的游标");
});

test("首次同步先给上级目录，层级再深也只按目录表的索引往下找", async () => {
  const db = schema.getDb();
  const insert = db.prepare("INSERT INTO notebooks (id, userId, parentId, name) VALUES (?, ?, ?, ?)");
  db.transaction(() => { for (let index = 0; index < 60; index += 1) insert.run(`z${String(99 - index).padStart(3, "0")}`, USER, index ? `z${String(100 - index).padStart(3, "0")}` : `${USER}-book`, `第 ${index} 层`); })();
  const seen: string[] = [];
  const plans = await plansOf(async () => {
    for (let cursor: string | null = "notebook:"; cursor?.startsWith("notebook:");) { const body: any = await get(`/api/sync/v2/snapshot?scopeKey=personal&limit=7&cursor=${encodeURIComponent(cursor)}`); seen.push(...body.items.filter((item: any) => item.entityType === "notebook").map((item: any) => item.entityId)); cursor = body.nextCursor; }
  }, /WITH RECURSIVE/);
  assert.deepEqual(seen, [`${USER}-book`, ...Array.from({ length: 60 }, (_, index) => `z${String(99 - index).padStart(3, "0")}`)]);
  assert.ok(plans.some((plan) => plan.steps.some((step) => /SEARCH child USING .*idx_notebooks_parent/.test(step))), plans.flatMap((plan) => plan.steps).join("\n"));
});

test("看收藏、查文件被哪些笔记引用时，从收藏和引用表出发", async () => {
  const { attachmentQueryService } = await import("../src/queries/attachmentQueryService");
  schema.getDb().prepare("INSERT INTO favorites (userId, noteId) VALUES (?, 'n2')").run(USER);
  const plans = await plansOf(async () => {
    assert.deepEqual((await get("/api/notes?isFavorite=1")).map((note: any) => note.id), ["n2"]);
    attachmentQueryService.getNotesReferencingAttachment("a1", "personal", USER);
    attachmentQueryService.getNotesReferencingAttachment("a1", "workspace", USER, "team");
  }, /FROM (favorites fav_filter|attachment_references ar)/);
  assert.equal(plans.length, 3, plans.map((plan) => plan.sql).join("\n"));
  for (const plan of plans) assert.match(plan.steps[0], /^SEARCH (fav_filter|ar) /, `${plan.sql}\n${plan.steps.join("\n")}`);
});

test("收到附件变更时按编号查所属笔记，不为每个附件把全部笔记列一遍", async () => {
  const db = schema.getDb();
  const { applyMutation } = await import("../src/sync/apply");
  const change = (user: string, operation: "upsert" | "delete", size: number) => applyMutation(db, {
    userId: user, deviceId: "plan-device", mutationId: `${user}-${operation}-${size}`, entityType: "attachment", entityId: "plan-file", operation,
    payload: { noteId: user === USER ? "n1" : "n25", filename: "图.png", mimeType: "image/png", size },
  });
  const size = () => (db.prepare("SELECT size FROM attachments WHERE id = 'plan-file'").get() as { size: number } | undefined)?.size;
  change(USER, "upsert", 1);
  const plans = await plansOf(() => {
    change(USER, "upsert", 2);
    assert.equal(size(), 2);
    assert.throws(() => change(OTHER, "upsert", 3), "别人账号里的同编号附件不能被接管");
    change(OTHER, "delete", 4);
    assert.equal(size(), 2, "别人的删除不影响这一份");
    change(USER, "delete", 5);
    assert.equal(size(), undefined);
  }, /(SELECT 1|DELETE) FROM attachments WHERE id = \?/);
  assert.equal(plans.length, 2, plans.map((plan) => plan.sql).join("\n"));
  for (const plan of plans) assert.deepEqual(plan.steps.filter((step) => /\b(notes|n)\b/.test(step) && !/\(id=\?\)/.test(step)), [], `${plan.sql}\n${plan.steps.join("\n")}`);
});

test("手机首屏统计各级目录时按上级目录的索引往下找，不为每个目录翻一遍全部目录", async () => {
  const plans = await plansOf(() => get("/api/mobile/bootstrap"), /WITH RECURSIVE nb_tree/);
  assert.equal(plans.length, 1);
  assert.ok(plans[0].steps.some((step) => /^SEARCH n USING INDEX idx_notebooks_parent/.test(step)), plans[0].steps.join("\n"));
});

test("几乎每行都相同的列不单独建索引；永久删除一篇笔记不整表扫描附件、链接、任务和知识树", () => {
  const db = schema.getDb();
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").pluck().all();
  assert.deepEqual(["idx_notes_trashed", "idx_notebooks_isDeleted"].filter((name) => indexes.includes(name)), []);
  const steps = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill(null)) as { detail: string }[]).map((row) => row.detail);
  const cascades = [...steps("DELETE FROM notes WHERE id = ?"), ...steps("DELETE FROM knowledge_tree_nodes WHERE id = ?")];
  assert.deepEqual(cascades.filter((step) => /^SCAN (attachments|note_links|tasks|knowledge_tree_nodes|attachment_references|note_tags|note_versions)\b/.test(step)), []);
  assert.match(steps("SELECT id FROM notes WHERE workspaceId = ? AND isTrashed = 1")[0], /idx_notes_in_trash/);
  assert.match(steps("SELECT id FROM notes WHERE notebookId = ? AND isTrashed = 0")[0], /idx_notes_notebook/);
});
