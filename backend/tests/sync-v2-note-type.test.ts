/**
 * 笔记类型随 Sync V2 往返：演示文稿、日记。
 *
 * 界面按类型选编辑器。演示文稿被记成普通笔记后会以一屏 JSON 的形式打开，
 * 再编辑一下整份演示稿就没了；日记被记成普通笔记后会从日记列表里消失。
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { before, after } from "node:test";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-note-type-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const USER = "note-type-user";
const NOTEBOOK = "note-type-notebook";
const DECK = JSON.stringify({ version: 1, slides: [{ id: "s1", title: "季度回顾" }] });

let db: Database.Database;
let schema: typeof import("../src/db/schema.js");
let applyMutation: typeof import("../src/sync/apply").applyMutation;
let applyRemoteChanges: typeof import("../src/sync/applyLocal").applyRemoteChanges;
let reconcile: typeof import("../src/sync/bootstrap").reconcile;

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  schema = await import("../src/db/schema.js");
  ({ applyMutation } = await import("../src/sync/apply"));
  ({ applyRemoteChanges } = await import("../src/sync/applyLocal"));
  ({ reconcile } = await import("../src/sync/bootstrap"));
  db = schema.getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '演示')").run(NOTEBOOK, USER);
});

after(() => {
  schema?.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

type Row = { note_type: string; journal_date: string | null; version: number; content: string; updatedAt: string };
const note = (id: string) => db.prepare("SELECT note_type, journal_date, version, content, updatedAt FROM notes WHERE id = ?").get(id) as Row;
const payload = (id: string, patch: Record<string, unknown>) => ({
  id, notebookId: NOTEBOOK, title: "演示", content: DECK, contentText: "季度回顾", contentFormat: "ppt-json", note_type: "ppt", ...patch,
});
const push = (id: string, patch: Record<string, unknown>, baseVersion?: number) => applyMutation(db, {
  mutationId: randomUUID(), deviceId: "device", userId: USER, entityType: "note", entityId: id,
  operation: "upsert", baseVersion, payload: payload(id, patch),
} as Parameters<typeof applyMutation>[1]);

test("DCC-001: 推送演示文稿后服务器仍记为演示文稿，旧客户端当普通笔记发回来也不改", () => {
  const id = randomUUID();
  push(id, {});
  assert.equal(note(id).note_type, "ppt");
  // 1.6.2–1.6.6 的桌面端把拉到的演示文稿存成普通笔记，置顶、改标题时原样发回。
  push(id, { note_type: "normal", title: "改了标题" }, 1);
  assert.deepEqual([note(id).note_type, note(id).version, note(id).content], ["ppt", 2, DECK]);
  const fromOldClient = randomUUID();
  push(fromOldClient, { note_type: "normal" });
  assert.equal(note(fromOldClient).note_type, "ppt");
});

test("DCC-001: 本机拉取演示文稿时保留类型，旧服务器发来普通笔记也按正文格式认出", () => {
  for (const type of ["ppt", "normal"]) {
    const id = randomUUID();
    applyRemoteChanges(db, [{ entityType: "note", entityId: id, operation: "upsert", payload: payload(id, { note_type: type, version: 3 }) }], { userId: USER });
    assert.equal(note(id).note_type, "ppt", type);
  }
});

test("DCC-004: 只有演示文稿或日记的类型写法不同，首次对账不算内容冲突", () => {
  const id = randomUUID();
  const side = (patch: Record<string, unknown>) => [{ entityType: "note" as const, entityId: id, operation: "upsert" as const, payload: payload(id, patch) }];
  assert.equal(reconcile(side({}), side({ note_type: "normal" })).conflicts.length, 0);
  const journal = { content: "{}", contentFormat: "tiptap-json" };
  assert.equal(reconcile(side({ ...journal, note_type: "journal" }), side({ ...journal, note_type: "normal" })).conflicts.length, 0);
  assert.equal(reconcile(side({}), side({ content: "{}" })).conflicts.length, 1, "正文不同仍要记冲突");
  assert.equal(reconcile(side({ ...journal, note_type: "word" }), side({ ...journal, note_type: "normal" })).conflicts.length, 1);
});

test("DCC-004: 日记在另一台设备上改过正文后仍是日记，日期不丢", () => {
  const seed = (id: string, date: string) => db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type, journal_date)
    VALUES (?, ?, ?, ?, '{}', '', 'tiptap-json', 'journal', ?)`).run(id, USER, NOTEBOOK, date, date);
  const written = { title: "2026-12-01", content: '{"type":"doc"}', contentText: "", contentFormat: "tiptap-json", note_type: "normal" };
  const [server, local] = [randomUUID(), randomUUID()];
  seed(server, "2026-12-01");
  push(server, written, 1);
  assert.deepEqual([note(server).note_type, note(server).journal_date, note(server).content], ["journal", "2026-12-01", '{"type":"doc"}']);
  seed(local, "2026-12-02");
  applyRemoteChanges(db, [{ entityType: "note", entityId: local, operation: "upsert", payload: payload(local, { ...written, version: 2 }) }], { userId: USER });
  assert.deepEqual([note(local).note_type, note(local).journal_date, note(local).content], ["journal", "2026-12-02", '{"type":"doc"}']);
});

test("DCC-001: 升级时改回被旧版同步记成普通笔记的演示文稿和日记，不涨版本也不当成修改发出去", () => {
  const add = (id: string, format: string, type: string, date: string | null) => db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type, journal_date, version, updatedAt)
    VALUES (?, ?, ?, 'x', ?, '', ?, ?, ?, 7, '2026-01-01 00:00:00')`).run(id, USER, NOTEBOOK, DECK, format, type, date);
  const [deck, lostJournal, reopened, reopenedLater, plain, word] = Array.from({ length: 6 }, () => randomUUID());
  add(deck, "ppt-json", "normal", null);
  add(lostJournal, "tiptap-json", "normal", "2026-11-01");
  // 类型丢了之后用户又打开过那天的日记，生成了新的一篇：日期已被占用，旧的保持普通笔记。
  add(reopened, "tiptap-json", "normal", "2026-11-02");
  add(reopenedLater, "tiptap-json", "journal", "2026-11-02");
  add(plain, "tiptap-json", "normal", null);
  add(word, "tiptap-json", "word", null);
  const counts = () => ["sync_changes_v2", "sync_outbox", "note_versions"].map((table) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  const before = counts();
  for (let time = 0; time < 2; time += 1) {
    // 和用户升级一样：旧版本留下的库由新程序重新打开，迁移在启动时执行。
    db.prepare("DELETE FROM schema_migrations WHERE version = 170").run();
    schema.closeDb();
    db = schema.getDb();
    assert.deepEqual([deck, lostJournal, reopened, reopenedLater, plain, word].map((id) => note(id).note_type), ["ppt", "journal", "normal", "journal", "normal", "word"]);
  }
  assert.deepEqual(counts(), before);
  assert.deepEqual([note(deck).version, note(deck).updatedAt, note(lostJournal).version], [7, "2026-01-01 00:00:00", 7]);
  // 修正结束后，正常修改照常进入变更日志。
  db.prepare("UPDATE notes SET title = '之后的修改' WHERE id = ?").run(deck);
  assert.ok(counts()[0] > before[0]);
});

test("v170 修复日记使用日期覆盖索引筛选，不再扫描整张正文表", async (t) => {
  const { syncedNoteTypeRepairMigration } = await import("../src/db/syncedNoteTypeRepairMigration.js");
  const prepare = t.mock.method(db, "prepare");
  db.transaction(() => syncedNoteTypeRepairMigration.up(db))();
  const statement = prepare.mock.calls.map(({ arguments: args }) => String(args[0]))
    .find((sql) => /UPDATE notes SET note_type = 'journal'/.test(sql));
  assert.ok(statement);
  const plan = db.prepare("EXPLAIN QUERY PLAN " + statement).all() as Array<{ detail: string }>;
  assert.ok(plan.some(({ detail }) => /SCAN notes USING COVERING INDEX idx_notes_journal/.test(detail)), JSON.stringify(plan));
  assert.ok(!plan.some(({ detail }) => detail === "SCAN notes"));
});
