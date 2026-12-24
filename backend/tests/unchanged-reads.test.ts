import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import Database from "better-sqlite3";
import { databaseStamp } from "../src/lib/databaseStamp";
import { signFolderUnlockToken } from "../src/lib/knowledgeTreePasswordAccess";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-unchanged-reads-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;

let app: Hono;
let db: Database.Database;
let closeDb: () => void;

type Node = { id: string; title: string; isFavorite: number };
type Tree = { nodes?: Node[]; keep?: Array<[number, number, number]>; stamp?: string; unchanged?: boolean };

/** 与 frontend/src/lib/knowledgeTreeApi.ts 相同的还原方式。 */
function applied(known: Node[], reply: Tree): Node[] {
  if (reply.unchanged) return known;
  if (!reply.keep) return reply.nodes!;
  let next = 0;
  return reply.keep.flatMap(([from, to, added]) => [...known.slice(from, to), ...reply.nodes!.slice(next, next += added)]);
}

test.before(async () => {
  const [treeModule, notesModule, schemaModule] = await Promise.all([
    import("../src/routes/knowledge-tree"), import("../src/routes/notes"), import("../src/db/schema"),
  ]);
  app = new Hono();
  app.route("/tree", treeModule.default);
  app.route("/notes", notesModule.default);
  db = schemaModule.getDb();
  closeDb = schemaModule.closeDb;
  for (const id of ["owner", "guest"]) db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('nb', 'owner', '目录')").run();
  const insert = db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText) VALUES (?, 'owner', 'nb', ?, '{}', ?)");
  for (let index = 0; index < 5; index += 1) insert.run(`n${index}`, `标题 ${index}`, `正文 ${index}`);
});

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function read<T>(url: string, user = "owner", headers: Record<string, string> = {}): Promise<T> {
  const response = await app.request(url, { headers: { "X-User-Id": user, ...headers } });
  assert.equal(response.status, 200, url);
  return await response.json() as T;
}

test("数据库凭据只在没有任何写入时保持不变", () => {
  const before = databaseStamp(db, "a");
  assert.ok(before);
  db.prepare("SELECT COUNT(*) FROM notes").get();
  assert.equal(databaseStamp(db, "a"), before);
  assert.notEqual(databaseStamp(db, "b"), before);

  db.prepare("UPDATE notes SET isPinned=1 WHERE id='n0'").run();
  const written = databaseStamp(db, "a");
  assert.notEqual(written, before);

  // 另一个进程（备份工具、命令行）改的内容同样要看得见。
  const other = new Database(process.env.DB_PATH!);
  other.prepare("UPDATE users SET email='guest@example.com' WHERE id='guest'").run();
  other.close();
  assert.notEqual(databaseStamp(db, "a"), written);
});

test("事务没有提交时不给凭据，回滚后的凭据与事务前不同也不会误判", () => {
  const before = databaseStamp(db, "a");
  assert.throws(() => db.transaction(() => {
    db.prepare("UPDATE notes SET title='不会留下' WHERE id='n0'").run();
    assert.equal(databaseStamp(db, "a"), null);
    throw new Error("rollback");
  })(), /rollback/);
  assert.notEqual(databaseStamp(db, "a"), before);
});

test("重新打开数据库后，旧连接的凭据不再有效", () => {
  const file = path.join(tmpDir, "reopen.db");
  const open = () => { const next = new Database(file); next.exec("CREATE TABLE IF NOT EXISTS t(x)"); return next; };
  const first = open(), stamp = databaseStamp(first, "a");
  first.close();
  const second = open();
  assert.notEqual(databaseStamp(second, "a"), stamp);
  second.close();
});

test("DCC-005: 目录树没有改动时只回没变，有改动时拼出来和完整目录树完全一样", async () => {
  const insert = db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText) VALUES (?, 'owner', 'nb', ?, '{}', '')");
  db.transaction(() => { for (let index = 0; index < 600; index += 1) insert.run(`bulk-${index}`, `批量 ${index}`); })();
  const complete = async () => (await read<Tree>("/tree?workspaceId=personal")).nodes!;
  let reply = await read<Tree>("/tree?workspaceId=personal");
  let nodes = applied([], reply), stamp = reply.stamp;
  assert.ok(nodes.length > 600);
  assert.deepEqual(await read<Tree>(`/tree?workspaceId=personal&known=${stamp}`), { unchanged: true, stamp });

  const steps: Array<[string, (changed: Tree) => void]> = [
    ["UPDATE notes SET title='改过的标题' WHERE id='n1'", (changed) => assert.ok(changed.nodes!.some((node) => node.title === "改过的标题"))],
    ["INSERT INTO favorites(userId, noteId, createdAt) VALUES ('owner', 'n2', '2026-01-01')", (changed) => assert.equal(changed.nodes!.find((node) => node.id === "note:n2")?.isFavorite, 1)],
    ["UPDATE notes SET isTrashed=1 WHERE id='n3'", (changed) => assert.equal(changed.nodes!.some((node) => node.id === "note:n3"), false)],
    ["INSERT INTO notes (id, userId, notebookId, title, content, contentText) VALUES ('n-new', 'owner', 'nb', '新建', '{}', '')", (changed) => assert.ok(changed.nodes!.some((node) => node.id === "note:n-new"))],
    ["UPDATE notes SET title='批量改名 ' || id WHERE id LIKE 'bulk-1%'", () => undefined],
    ["UPDATE notes SET isTrashed=1 WHERE id LIKE 'bulk-2%'", () => undefined],
    ["UPDATE notes SET isTrashed=0 WHERE id LIKE 'bulk-2%'", () => undefined],
  ];
  for (const [sql, check] of steps) {
    db.prepare(sql).run();
    reply = await read<Tree>(`/tree?workspaceId=personal&known=${stamp}`);
    assert.ok(reply.keep, sql);
    check(reply);
    nodes = applied(nodes, reply);
    stamp = reply.stamp;
    assert.deepEqual(nodes, await complete(), sql);
  }
  // 单条改动只重传它所在的那一段。
  db.prepare("UPDATE notes SET title='只改一篇' WHERE id='bulk-300'").run();
  reply = await read<Tree>(`/tree?workspaceId=personal&known=${stamp}`);
  assert.ok(reply.nodes!.length < nodes.length / 2, `重传了 ${reply.nodes!.length} 个`);

  // 和目录无关的写入（打开笔记、登录时间等）不会让整份目录树重新下发。
  nodes = applied(nodes, reply);
  stamp = reply.stamp;
  db.prepare("UPDATE users SET email='owner@example.com' WHERE id='owner'").run();
  reply = await read<Tree>(`/tree?workspaceId=personal&known=${stamp}`);
  assert.equal(reply.unchanged, true);
  assert.notEqual(reply.stamp, stamp);
  // 全部删除后拼出来是空目录，不会残留旧节点。
  db.prepare("UPDATE notes SET isTrashed=1 WHERE id LIKE 'bulk-%'").run();
  reply = await read<Tree>(`/tree?workspaceId=personal&known=${reply.stamp}`);
  assert.deepEqual(applied(nodes, reply), await complete());
});

test("DCC-006: 别人的凭据、别的空间、API Token 和带解锁信息的请求都得到各自的完整目录", async () => {
  const mine = await read<Tree>("/tree?workspaceId=personal");
  const others: Array<[string, string, Record<string, string>?]> = [
    ["/tree?workspaceId=personal", "guest"],
    ["/tree?workspaceId=team", "owner"],
    ["/tree?workspaceId=personal&includeDeleted=1", "owner"],
    // 自己的目录和共享给我的目录用同一套凭据，也不能互相代替。
    ["/tree/shared-with-me?workspaceId=personal", "owner"],
    // API Token 的结果还要在外层按授权过滤，只给一部分会算错。
    ["/tree?workspaceId=personal", "owner", { "X-Api-Token-Id": "token" }],
    ["/tree?workspaceId=personal", "owner", {
      "X-Folder-Unlock-Tokens": signFolderUnlockToken({ userId: "owner", nodeId: "notebook:nb", notebookId: "nb", passwordVersion: 1 }),
    }],
  ];
  for (const [url, user, headers] of others) {
    const reply = await read<Tree>(`${url}&known=${mine.stamp}`, user, headers);
    assert.equal(reply.unchanged, undefined, url);
    assert.equal(reply.keep, undefined, url);
    assert.ok(Array.isArray(reply.nodes), url);
    assert.equal(reply.stamp === undefined, headers !== undefined, url);
  }
  assert.deepEqual((await read<Tree>(`/tree?workspaceId=personal&known=${mine.stamp}`, "guest")).nodes, []);
});

test("DCC-006: 共享目录收回权限后，旧凭据立即失效", async () => {
  db.prepare("INSERT INTO notebook_members (id, notebookId, userId, role, status) VALUES ('m1', 'nb', 'guest', 'viewer', 'active')").run();
  const shared = await read<Tree>("/tree/shared-with-me?workspaceId=personal", "guest");
  assert.ok(shared.nodes?.some((node) => node.id === "note:n0"));
  assert.equal((await read<Tree>(`/tree/shared-with-me?workspaceId=personal&known=${shared.stamp}`, "guest")).unchanged, true);
  db.prepare("DELETE FROM notebook_members WHERE id='m1'").run();
  const revoked = await read<Tree>(`/tree/shared-with-me?workspaceId=personal&known=${shared.stamp}`, "guest");
  assert.equal(revoked.unchanged, undefined);
  assert.deepEqual(applied(shared.nodes!, revoked), []);
});

test("DCC-005: 笔记列表没有任何改动时不再逐条读取，有改动时照常返回变化的部分", async () => {
  type Changes = { tags: string; items: Array<{ id: string; title: string }> };
  const pull = (tags: string, user?: string) => read<Changes>(`/notes?listTags=${tags}`, user);
  const first = await pull("");
  const prepare = db.prepare.bind(db);
  let listReads = 0;
  db.prepare = ((sql: string) => { if (/FROM notes\b[\s\S]*ORDER BY/.test(sql)) listReads += 1; return prepare(sql); }) as typeof db.prepare;
  try {
    assert.deepEqual(await pull(first.tags), { tags: first.tags, items: [] });
    assert.equal(listReads, 0);
    // 手里缺几组标记的客户端不能被当成“没变”。
    assert.equal((await pull("")).items.length, first.items.length);
    assert.equal(listReads, 1);
    // 同样的标记换一个账号来问，读到的仍是他自己的列表。
    assert.notEqual((await pull(first.tags, "guest")).tags, first.tags);
  } finally {
    db.prepare = prepare as typeof db.prepare;
  }
  db.prepare("UPDATE notes SET title='又改了' WHERE id='n4'").run();
  assert.ok((await pull(first.tags)).items.some((note) => note.title === "又改了"));
});
