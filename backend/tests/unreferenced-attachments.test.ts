/** “未引用”文件的名单：宁可少列，不能把在用的文件说成没用；大库里核对正文时也不能让整台服务停下来。 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { Hono } from "hono";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-unreferenced-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;

const USER = "unused-user";
const SPACE = "unused-space";
let schema: typeof import("../src/db/schema");
let guarded: Hono;
let plain: Hono;

const file = (id: string = randomUUID(), { workspaceId = null as string | null, createdAt = "2020-01-01 00:00:00", trashedAt = null as string | null } = {}) => {
  schema.getDb().prepare(`INSERT INTO attachments (id, noteId, userId, workspaceId, filename, mimeType, size, path, createdAt, uploadSource, trashedAt)
    VALUES (?, 'holder', ?, ?, 'a.png', 'image/png', 7, ?, ?, 'editor', ?)`).run(id, USER, workspaceId, `${id}.png`, createdAt, trashedAt);
  return id;
};
const note = (id: string, content: string, workspaceId: string | null = null) => schema.getDb()
  .prepare("INSERT INTO notes (id, userId, notebookId, workspaceId, title, content, contentFormat) VALUES (?, ?, 'book', ?, ?, ?, 'markdown')").run(id, USER, workspaceId, id, content);
const link = (attachmentId: string, noteId: string) => schema.getDb().prepare("INSERT INTO attachment_references (attachmentId, noteId) VALUES (?, ?)").run(attachmentId, noteId);
const json = async (app: Hono, url: string) => {
  const response = await app.request(url, { headers: { "X-User-Id": USER } });
  assert.equal(response.status, 200, await response.clone().text());
  return await response.json() as any;
};
/** 运行期间准备过的、会读出整篇正文的语句。 */
async function contentReads(run: () => Promise<unknown>): Promise<string[]> {
  const prepare = Database.prototype.prepare;
  const statements: string[] = [];
  Database.prototype.prepare = function (this: Database.Database, sql: string) { statements.push(sql); return prepare.call(this, sql); } as typeof prepare;
  try { await run(); } finally { Database.prototype.prepare = prepare; }
  return statements.filter((sql) => /SELECT (id, )?content\s+FROM notes/.test(sql));
}

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  schema = await import("../src/db/schema");
  const { default: files } = await import("../src/routes/files");
  // 守卫会原地装进导出的路由，先留一份没有守卫的（Cloudflare 版就是这样挂载的）。
  plain = new Hono().route("/api/files", files);
  const { wrapKnowledgeRoute } = await import("../src/runtime/knowledge-tree");
  guarded = new Hono().route("/api/files", wrapKnowledgeRoute("/api/files", files));
  const db = schema.getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(USER, USER);
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '空间', ?)").run(SPACE, USER);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, 'owner')").run(SPACE, USER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('book', ?, '目录')").run(USER);
  note("holder", "");
});
test.after(() => { schema?.closeDb(); fs.rmSync(directory, { recursive: true, force: true }); });

test("DCC-007: 只列正文、脑图、别的空间都没用到，且上传满一天的文件", async () => {
  const { unreferencedAttachmentIds } = await import("../src/services/unreferencedAttachments");
  const db = schema.getDb();
  const indexed = file(), oldPath = file(), elsewhere = file(), inMap = file(), irregularUsed = file("legacy_file_1"), upper = file(randomUUID().toUpperCase());
  const fresh = file(undefined, { createdAt: new Date().toISOString() }), trashed = file(undefined, { trashedAt: "2026-01-01 00:00:00" }), shared = file(undefined, { workspaceId: SPACE });
  const unused = file(), irregularUnused = file("legacy_file_2"), isoOld = file(undefined, { createdAt: "2020-01-01T00:00:00.000Z" });
  note("uses", `![](/api/attachments/${indexed}) @[video](https://localhost/_capacitor_file_/data/files/attachments/0123456789abcdef/${oldPath}) ${upper} legacy_file_1`);
  link(indexed, "uses");
  note("space-note", `![](/api/attachments/${elsewhere})`, SPACE); link(elsewhere, "space-note");
  db.prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES ('map', ?, '图', ?)").run(USER, JSON.stringify({ root: { id: "r", text: "", children: [], attachments: [{ id: inMap }] } }));
  assert.deepEqual((await unreferencedAttachmentIds(db, null, USER)).sort(), [unused, irregularUnused, isoOld].sort());
  assert.deepEqual(await unreferencedAttachmentIds(db, SPACE, USER), [shared]);
  for (const [label, app] of [["有权限守卫", guarded], ["没有权限守卫", plain]] as const) {
    const list = await json(app, "/api/files?filter=unreferenced");
    assert.deepEqual(list.items.map((item: any) => item.id).sort(), [unused, irregularUnused, isoOld].sort(), label);
  }
  void [irregularUsed, fresh, trashed];
});

test("打开文件页的统计不读正文，“未引用”列表只核对一遍", async () => {
  assert.deepEqual(await contentReads(() => json(guarded, "/api/files/stats")), []);
  assert.deepEqual(await contentReads(() => json(guarded, "/api/files?page=1&pageSize=50")), []);
  const reads = await contentReads(() => json(guarded, "/api/files?filter=unreferenced"));
  assert.equal(reads.length, 1, reads.join("\n"));
  assert.match(reads[0], /LIMIT \d+/);
});

test("引用索引已经说明每个文件都在用时，不必再读正文", async () => {
  const { unreferencedAttachmentIds } = await import("../src/services/unreferencedAttachments");
  const db = schema.getDb();
  db.prepare("INSERT OR IGNORE INTO attachment_references (attachmentId, noteId) SELECT id, 'uses' FROM attachments").run();
  let ids: string[] = [];
  const executed: string[] = [];
  const probe = new Proxy(db, { get: (target, key) => key !== "prepare" ? Reflect.get(target, key) : (sql: string) => {
    const statement = target.prepare(sql);
    return new Proxy(statement, { get: (inner, name) => { const value = Reflect.get(inner, name); return typeof value === "function" ? (...args: unknown[]) => { executed.push(sql); return value.apply(inner, args); } : value; } });
  } });
  ids = await unreferencedAttachmentIds(probe as never, null, USER);
  assert.deepEqual(ids, []);
  assert.equal(executed.filter((sql) => /content/.test(sql) && /FROM notes\s+WHERE/.test(sql)).length, 0, executed.join("\n"));
});

test("笔记很多时分批核对正文，中间别的请求能插进来", async () => {
  const { unreferencedAttachmentIds } = await import("../src/services/unreferencedAttachments");
  const db = schema.getDb();
  const last = file(), unused = file();
  db.transaction(() => { for (let index = 0; index < 260; index += 1) note(`many-${String(index).padStart(4, "0")}`, `第 ${index} 篇`); })();
  note("zz-last", `![](/api/attachments/${last})`);
  let turns = 0, running = true;
  const spin = () => { if (running) { turns += 1; setImmediate(spin); } };
  setImmediate(spin);
  const ids = await unreferencedAttachmentIds(db, null, USER);
  running = false;
  assert.deepEqual(ids, [unused]);
  assert.ok(turns >= 5, `只让出了 ${turns} 次`);
});
