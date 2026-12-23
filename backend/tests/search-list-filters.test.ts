import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { Hono } from "hono";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-search-list-filters-"));
process.env.DB_PATH = path.join(tempDir, "search-list-filters.db");
let closeDatabase: (() => void) | null = null;

test.after(() => {
  closeDatabase?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
});

test("DCC-006: 搜索先按目录、收藏和标签收窄，再限制条数，也不会越过权限", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const [
    { getDb, closeDb },
    { createKnowledgeChild },
    { wrapKnowledgeRoute },
    { signFolderUnlockToken },
    { TOKEN_NOTEBOOK_SCOPE_HEADER },
    { default: searchRoutes },
  ] = await Promise.all([
    import("../src/db/schema.js"),
    import("../src/services/knowledgeTree.js"),
    import("../src/runtime/knowledge-tree.js"),
    import("../src/lib/knowledgeTreePasswordAccess.js"),
    import("../src/services/apiTokenNotebookAccess.js"),
    import("../src/routes/search.js"),
  ]);
  closeDatabase = closeDb;
  const db = getDb();
  const owner = "search-filter-owner";
  const other = "search-filter-other";
  for (const userId of [owner, other]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(userId, userId);
  }
  const create = (nodeType: "folder" | "note", title: string, parentId: string | null) =>
    createKnowledgeChild({ actorUserId: owner, workspaceId: null, parentId, nodeType, title, db });
  const note = (title: string, text: string, parentId: string | null, updatedAt: string) => {
    const created = create("note", title, parentId);
    db.prepare("UPDATE notes SET contentText = ?, updatedAt = ? WHERE id = ?").run(text, updatedAt, created.resourceId);
    return created.resourceId;
  };

  const archive = create("folder", "归档", null);
  const target = create("folder", "目标", null);
  const child = create("folder", "子目录", target.id);
  const locked = create("folder", "保密", target.id);
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion) VALUES (?, 'unused-hash', 1)")
    .run(locked.resourceId);

  // 标题命中的排名高于正文命中，数量超过候选上限（1000）和返回上限（100）。
  db.transaction(() => {
    for (let index = 0; index < 1005; index += 1) {
      note("filterneedle filterneedle", `filterneedle ${index}`, archive.id, "2026-12-01 00:00:00");
    }
  })();
  const old = note("旧笔记", "这里只有正文提到 filterneedle 一次", child.id, "2020-01-01 00:00:00");
  const secret = note("保密笔记", "这里只有正文提到 filterneedle 一次", locked.id, "2020-01-01 00:00:00");
  const map = createKnowledgeChild({
    actorUserId: owner, workspaceId: null, parentId: target.id, nodeType: "mindmap", title: "filterneedle 脑图", db,
  });

  for (const [id, userId] of [["tag-a", owner], ["tag-b", owner]]) {
    db.prepare("INSERT INTO tags (id, userId, name) VALUES (?, ?, ?)").run(id, userId, id);
  }
  for (const id of [old, secret]) {
    db.prepare("INSERT INTO favorites (userId, noteId) VALUES (?, ?)").run(owner, id);
    for (const tag of ["tag-a", "tag-b"]) db.prepare("INSERT INTO note_tags (noteId, tagId) VALUES (?, ?)").run(id, tag);
  }

  const app = new Hono();
  app.route("/api/search", wrapKnowledgeRoute("/api/search", searchRoutes));
  const search = async (params: Record<string, string>, headers: Record<string, string> = { "X-User-Id": owner }) => {
    const response = await app.request(`http://localhost/api/search?${new URLSearchParams({ q: "filterneedle", ...params })}`, { headers });
    assert.equal(response.status, 200);
    return (await response.json() as Array<{ id: string }>).map((row) => row.id);
  };

  assert.equal((await search({})).includes(old), false, "不筛选时排名靠后的旧笔记本来就排不进前 100 条");
  const everything = { treeParentId: target.id, isFavorite: "1", tagIds: "tag-a,tag-b" };
  for (const params of [
    { treeParentId: target.id },
    { treeParentId: child.id },
    { notebookId: target.resourceId },
    { isFavorite: "1" },
    { tagIds: "tag-a" },
    { tagIds: "tag-b,tag-a,tag-a" },
    { treeParentId: "root", isFavorite: "1" },
    everything,
  ] as Array<Record<string, string>>) {
    assert.deepEqual(await search(params), [old], JSON.stringify(params));
  }
  assert.deepEqual(await search({ ...everything, treeParentId: archive.id }), [], "条件要同时满足");
  assert.deepEqual(await search({ tagIds: "tag-a,missing" }), [], "标签要全部带有");
  assert.equal((await search({ treeParentId: target.id })).includes(map.resourceId), false, "带条件时只找笔记");

  // 密码目录：没解锁看不到，解锁后才出现。
  const unlock = signFolderUnlockToken({ userId: owner, nodeId: locked.id, notebookId: locked.resourceId, passwordVersion: 1 });
  assert.deepEqual(
    new Set(await search(everything, { "X-User-Id": owner, "X-Folder-Unlock-Tokens": unlock })),
    new Set([old, secret]),
  );

  // 别人拿着这些目录、标签编号也搜不到；受限 Token 不能借目录参数越出授权的笔记本。
  for (const params of [{}, { treeParentId: target.id }, { notebookId: target.resourceId }, { tagIds: "tag-a" }, everything] as Array<Record<string, string>>) {
    assert.deepEqual(await search(params, { "X-User-Id": other }), [], JSON.stringify(params));
  }
  assert.deepEqual(await search({ treeParentId: "missing" }), []);
  assert.deepEqual(await search({ notebookId: "missing" }), []);
  const token = { "X-User-Id": owner, [TOKEN_NOTEBOOK_SCOPE_HEADER]: archive.resourceId };
  assert.ok((await search({}, token)).length > 0);
  assert.deepEqual(await search({ treeParentId: target.id }, token), []);
  assert.deepEqual(await search({ notebookId: target.resourceId }, token), []);
});
