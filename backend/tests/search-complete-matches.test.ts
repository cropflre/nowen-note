import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

import { normalizeSearchText, splitSearchTerms } from "../src/lib/searchQuery";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-search-complete-"));
process.env.DB_PATH = path.join(tempDir, "search.db");
let closeDatabase: (() => void) | null = null;

test.after(() => {
  closeDatabase?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
});

const OWNER = "search-complete-owner";
const OTHER = "search-complete-other";

async function setup() {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const [
    { getDb, closeDb },
    { createKnowledgeChild },
    { wrapKnowledgeRoute },
    { signFolderUnlockToken },
    { enforceApiTokenAccess },
    { initApiTokensTable },
    { default: searchRoutes },
  ] = await Promise.all([
    import("../src/db/schema.js"),
    import("../src/services/knowledgeTree.js"),
    import("../src/runtime/knowledge-tree.js"),
    import("../src/lib/knowledgeTreePasswordAccess.js"),
    import("../src/middleware/api-token-resource-scope.js"),
    import("../src/lib/api-tokens.js"),
    import("../src/routes/search.js"),
  ]);
  closeDatabase = closeDb;
  const db = getDb();
  initApiTokensTable(db);
  for (const userId of [OWNER, OTHER]) {
    db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(userId, userId);
  }
  const folder = (title: string) => createKnowledgeChild({
    actorUserId: OWNER, workspaceId: null, parentId: null, nodeType: "folder", title, db,
  });
  const note = (parentId: string, title: string, text: string, updatedAt = "2026-12-01 00:00:00") => {
    const created = createKnowledgeChild({ actorUserId: OWNER, workspaceId: null, parentId, nodeType: "note", title, db });
    db.prepare("UPDATE notes SET contentText = ?, updatedAt = ? WHERE id = ?").run(text, updatedAt, created.resourceId);
    return created.resourceId;
  };
  const app = new Hono();
  app.use("/api/*", async (c, next) => (c.req.header("X-Api-Token-Id") ? enforceApiTokenAccess(c, next) : next()));
  app.route("/api/search", wrapKnowledgeRoute("/api/search", searchRoutes));
  const request = async (params: Record<string, string>, headers: Record<string, string> = { "X-User-Id": OWNER }) => {
    const response = await app.request(`http://localhost/api/search?${new URLSearchParams(params)}`, { headers });
    return { response, body: await response.json() as any };
  };
  /** 一页一页取完；页内页间都不能重复，游标不能停在原地。 */
  const all = async (params: Record<string, string>, headers?: Record<string, string>, size = 100) => {
    const ids: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < 500; page += 1) {
      const { response, body } = await request({ ...params, listPageSize: String(size), ...(after ? { pageAfter: after } : {}) }, headers);
      assert.equal(response.status, 200);
      assert.ok(body.items.length <= size);
      ids.push(...body.items.map((item: any) => item.id));
      if (!body.nextCursor) {
        assert.equal(new Set(ids).size, ids.length, "同一条结果不能出现两次");
        return ids;
      }
      assert.notEqual(body.nextCursor, after);
      after = body.nextCursor;
    }
    throw new Error("分页没有结束");
  };
  return { db, folder, note, request, all, signFolderUnlockToken };
}

test("几个词一起搜时，每个词都很常见也不会漏掉同时命中的旧笔记", async () => {
  const { db, folder, note, request, all } = await setup();
  const parent = folder("大量笔记");
  const old = note(parent.id, "会议纪要 0001", "最早的一篇，提到了预算", "2020-01-01 00:00:00");
  db.transaction(() => {
    for (let index = 2; index <= 1_300; index += 1) {
      note(parent.id, `会议纪要 ${String(index).padStart(4, "0")}`, `第 ${index} 篇，提到了预算`, "2026-12-01 00:00:00");
    }
  })();

  assert.deepEqual((await request({ q: "纪要 0001" })).body.map((row: any) => row.id), [old]);
  assert.deepEqual((await request({ q: "会议纪要 0001" })).body.map((row: any) => row.id), [old]);
  assert.deepEqual((await request({ q: "预算 最早" })).body.map((row: any) => row.id), [old]);
  assert.equal((await request({ q: "预算" })).body.length, 100, "不分页的旧用法仍然只给前 100 条");
  const every = await all({ q: "预算" });
  assert.equal(every.length, 1_300);
  assert.equal(every.at(-1), old, "同样是正文命中，最早的排在最后");
});

test("任意长短的词都和逐篇核对的结果一致，翻页不重不漏", async () => {
  const { db, folder, note, all } = await setup();
  const parent = folder("随机文本");
  const pool = ["的", "一", "同步", "笔记", "ab", "Ab", "c++", "C", "１２", "é", "Σ", "ς", "ß", "İ", " ", "  ", "\n", "。", "-", "\u200b", "表", "格", "v1", ".", "6", "😀", "\"", "'", "%", "_"];
  let seed = 20261223;
  const random = (limit: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % limit; };
  const text = (parts: number) => Array.from({ length: parts }, () => pool[random(pool.length)]).join("");
  const rows: Array<{ id: string; title: string; text: string }> = [];
  db.transaction(() => {
    for (let index = 0; index < 900; index += 1) {
      const title = text(1 + random(4)) || "空";
      const body = text(random(9));
      rows.push({ id: note(parent.id, title, body, `2026-0${1 + random(9)}-01 00:00:00`), title, text: body });
    }
  })();
  const scope = { treeParentId: parent.id };
  const stored = db.prepare("SELECT title, contentText FROM notes WHERE id = ?");
  const queries = ["的", "一", "同步", "步", "笔记", "ab", "a", "c", "c++", "+", "12", "1", "é", "σ", "ς", "Σ", "ß", "i̇", "表格", "格", "v1.6", "v1", ".", "\"", "'", "%", "_", "-", "😀", "的 一", "同步 笔记 ab", "笔记的", "ab c", "不存在"];
  for (const query of queries) {
    const terms = splitSearchTerms(query);
    const expected = rows.filter(({ id }) => {
      const row = stored.get(id) as { title: string; contentText: string };
      const title = normalizeSearchText(row.title), content = normalizeSearchText(row.contentText);
      return terms.length > 0 && terms.every((term) => title.includes(term) || content.includes(term));
    }).map(({ id }) => id).sort();
    assert.deepEqual((await all({ q: query, ...scope }, undefined, 7 + random(120))).sort(), expected, JSON.stringify(query));
  }
});

test("只看标题、只看正文、按时间排和置顶在前都对全部命中生效，不是只处理前面一批", async () => {
  const { db, folder, note, request, all } = await setup();
  const parent = folder("排序目录").id;
  const day = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
  const inBody = db.transaction(() => Array.from({ length: 700 }, (_, index) => note(parent, `正文 ${index}`, `这里有共同词 ${index}`, day(index + 10))))();
  const both = note(parent, "共同词在两处", "这里也有共同词", day(2));
  const inTitle = note(parent, "共同词只在标题", "没有别的", day(1));
  const newestFirst = [...inBody].reverse();

  assert.deepEqual((await all({ q: "共同词", matchField: "title" }, undefined, 50)).sort(), [both, inTitle].sort());
  assert.deepEqual((await all({ q: "共同词", matchField: "content" }, undefined, 50)).sort(), [...inBody, both].sort());
  assert.deepEqual(await all({ q: "共同词", sortBy: "updatedAt" }, undefined, 90), [...newestFirst, both, inTitle]);
  assert.deepEqual(await all({ q: "共同词", sortBy: "updatedAt", matchField: "title" }), [both, inTitle]);

  db.prepare("UPDATE notes SET isPinned = 1 WHERE id IN (?, ?)").run(inBody[0], inBody[5]);
  const pinned = (await all({ q: "共同词", pinnedFirst: "1", matchField: "content" }, undefined, 60));
  assert.deepEqual(pinned.slice(0, 2), [inBody[5], inBody[0]]);
  assert.equal(pinned.length, 701);
  assert.deepEqual((await all({ q: "共同词", pinnedFirst: "1", sortBy: "updatedAt" }, undefined, 90)).slice(0, 3), [inBody[5], inBody[0], inBody[699]]);
  // 不翻页的老用法同样先筛再取前 100 条。
  assert.deepEqual((await request({ q: "共同词", matchField: "title" })).body.map((item: any) => item.id).sort(), [both, inTitle].sort());
});

test("改动、删除和移入回收站之后，短词立刻按新内容搜", async () => {
  const { db, folder, note, all } = await setup();
  const parent = folder("短词变更");
  const id = note(parent.id, "购物", "买牛奶");
  const scope = { treeParentId: parent.id };
  assert.deepEqual(await all({ q: "牛奶", ...scope }), [id], "正文最后两个字");
  assert.deepEqual(await all({ q: "奶", ...scope }), [id]);
  assert.deepEqual(await all({ q: "购物", ...scope }), [id], "只有两个字的标题");
  db.prepare("UPDATE notes SET contentText = '买鸡蛋' WHERE id = ?").run(id);
  assert.deepEqual(await all({ q: "牛奶", ...scope }), []);
  assert.deepEqual(await all({ q: "鸡蛋", ...scope }), [id]);
  // 同步用这种写法落库，触发器里的冲突处理会被它覆盖。
  db.prepare(`INSERT INTO notes (id, userId, notebookId, title, contentText) SELECT id, userId, notebookId, '清单', '买面包' FROM notes WHERE id = ?
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, contentText = excluded.contentText`).run(id);
  assert.deepEqual(await all({ q: "鸡蛋", ...scope }), []);
  assert.deepEqual(await all({ q: "面包 清单", ...scope }), [id]);
  db.prepare("UPDATE notes SET contentText = ? WHERE id = ?").run(`买鸡蛋${" ".repeat(500)}`, id);
  assert.deepEqual(await all({ q: "鸡蛋", ...scope }), [id], "末尾有大段空白");
  db.prepare("UPDATE notes SET isTrashed = 1 WHERE id = ?").run(id);
  assert.deepEqual(await all({ q: "鸡蛋", ...scope }), []);
  db.prepare("UPDATE notes SET isTrashed = 0 WHERE id = ?").run(id);
  assert.deepEqual(await all({ q: "鸡蛋", ...scope }), [id]);
  db.prepare("DELETE FROM notes WHERE id = ?").run(id);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM notes_search_fts_ends WHERE textEnd = '鸡蛋'").get() as { count: number }).count, 0);
});

test("DCC-006: 翻页时看不见的笔记不出现，也看不出它们存在", async () => {
  const { db, folder, note, request, all, signFolderUnlockToken } = await setup();
  const open = folder("公开目录");
  const locked = folder("保密目录");
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion) VALUES (?, 'unused-hash', 1)").run(locked.resourceId);
  const visible: string[] = [], hidden: string[] = [];
  db.transaction(() => {
    for (let index = 0; index < 30; index += 1) {
      hidden.push(note(locked.id, `机密 ${index}`, "权限 分页词", "2026-12-20 00:00:00"));
      if (index < 12) visible.push(note(open.id, `普通 ${index}`, "权限 分页词", "2026-12-10 00:00:00"));
    }
  })();
  assert.deepEqual((await all({ q: "分页词" }, undefined, 5)).sort(), [...visible].sort());
  const last = await request({ q: "分页词", listPageSize: "12" });
  assert.equal(last.body.items.length, 12);
  assert.equal(last.body.nextCursor, null, "只剩看不见的笔记时不能提示还有下一页");
  assert.equal(last.response.headers.get("x-search-candidate-count"), "12");

  const unlock = signFolderUnlockToken({ userId: OWNER, nodeId: locked.id, notebookId: locked.resourceId, passwordVersion: 1 });
  assert.equal((await all({ q: "分页词" }, { "X-User-Id": OWNER, "X-Folder-Unlock-Tokens": unlock }, 7)).length, 42);
  assert.deepEqual(await all({ q: "分页词" }, { "X-User-Id": OTHER }), []);

  // 限定笔记本的 API Token：先只授权一个没有命中的目录，再授权公开目录。
  const token = {
    "X-User-Id": OWNER, "X-Auth-Mode": "api-token", "X-Api-Token-Id": "search-token", "X-Api-Resource-Mode": "restricted", "X-Api-Scopes": "notes:read",
  };
  db.prepare("INSERT INTO api_tokens(id, userId, name, tokenHash, scopes, resourceMode) VALUES ('search-token', ?, '搜索', 'hash', '[]', 'restricted')").run(OWNER);
  const grant = (notebookId: string) => db.prepare(`INSERT INTO api_token_resources(id, tokenId, resourceType, resourceId, permission, includeDescendants)
    VALUES (?, 'search-token', 'notebook', ?, 'read', 1)`).run(`grant-${notebookId}`, notebookId);
  grant(folder("无关目录").resourceId);
  assert.deepEqual(await all({ q: "分页词" }, token), []);
  grant(open.resourceId);
  assert.deepEqual((await all({ q: "分页词" }, token, 5)).sort(), [...visible].sort());
  assert.equal((await request({ q: "分页词", listPageSize: "5" }, { ...token, "X-Api-Scopes": "tasks:read" })).response.status, 403);

  for (const params of [{ listPageSize: "0" }, { listPageSize: "501" }, { listPageSize: "x" }, { pageAfter: "0.5" }, { listPageSize: "5", pageAfter: "x" }, { listPageSize: "5", pageAfter: "-1.0" }] as Array<Record<string, string>>) {
    assert.equal((await request({ q: "分页词", ...params })).response.status, 400, JSON.stringify(params));
  }
});

test("词太常见时改读原文，标题命中仍排在前面", async () => {
  const { folder, note, all, request } = await setup();
  const parent = folder("常见字");
  const crowded = note(parent.id, "长文", "嗯".repeat(510_000), "2026-12-20 00:00:00");
  const body = note(parent.id, "短文", "他说嗯，好", "2026-12-21 00:00:00");
  const title = note(parent.id, "嗯嗯", "没有提到", "2020-01-01 00:00:00");
  note(parent.id, "无关", "什么也没有");
  const scope = { treeParentId: parent.id };
  assert.deepEqual(await all({ q: "嗯", ...scope }), [title, crowded, body]);
  assert.deepEqual(await all({ q: "嗯 好", ...scope }), [body]);
  assert.equal((await request({ q: "嗯", ...scope })).response.headers.get("x-search-literal-fallback"), "0");
});

test("索引用不了时改为逐篇核对，结果不变", async () => {
  const { db, folder, note, request, all } = await setup();
  const parent = folder("索引损坏");
  const first = note(parent.id, "检索降级", "这里有降级正文词", "2026-12-02 00:00:00");
  const second = note(parent.id, "别的", "也有降级正文词", "2026-12-01 00:00:00");
  const scope = { treeParentId: parent.id };
  const expected = [first, second].sort();
  const find = async (q: string) => (await all({ q, ...scope })).sort();
  assert.deepEqual([await find("降级正文词"), await find("降级")], [expected, expected]);
  db.exec("DROP TABLE notes_search_fts");
  const { response } = await request({ q: "降级正文词", ...scope });
  assert.equal(response.headers.get("x-search-index-status"), "degraded");
  assert.equal(response.headers.get("x-search-literal-fallback"), "1");
  assert.deepEqual([await find("降级正文词"), await find("降级")], [expected, expected]);
});
