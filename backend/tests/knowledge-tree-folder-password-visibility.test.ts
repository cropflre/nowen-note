import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";

test("locked folder notes stay hidden from note lists, direct reads and search until unlocked", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const [
    { getDb },
    { createKnowledgeChild },
    { wrapKnowledgeRoute },
    { signFolderUnlockToken },
  ] = await Promise.all([
    import("../src/db/schema.js"),
    import("../src/services/knowledgeTree.js"),
    import("../src/runtime/knowledge-tree.js"),
    import("../src/lib/knowledgeTreePasswordAccess.js"),
  ]);

  const db = getDb();
  const userId = "folder-password-visibility-owner";
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)")
    .run(userId, userId, "hash");

  const folder = createKnowledgeChild({
    actorUserId: userId,
    workspaceId: null,
    parentId: null,
    nodeType: "folder",
    title: "加密目录",
    db,
  });
  const note = createKnowledgeChild({
    actorUserId: userId,
    workspaceId: null,
    parentId: folder.id,
    nodeType: "note",
    title: "加密笔记",
    db,
  });
  db.prepare(`
    INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion)
    VALUES (?, ?, ?)
  `).run(folder.resourceId, "unused-hash", 3);

  const noteRoutes = new Hono();
  noteRoutes.get("/", (c) => c.json([{ id: note.resourceId, title: "加密笔记" }]));
  noteRoutes.get("/:id", (c) => c.json({ id: c.req.param("id"), title: "加密笔记" }));
  const { default: mobileBootstrapRoutes } = await import("../src/routes/mobile-bootstrap.js");
  db.prepare("UPDATE notes SET contentText = ? WHERE id = ?")
    .run("TOP-SECRET-PREVIEW-805", note.resourceId);

  const searchRoutes = new Hono();
  searchRoutes.get("/", (c) => c.json([{ id: note.resourceId, title: "加密笔记" }]));

  const app = new Hono();
  app.route("/api/notes", wrapKnowledgeRoute("/api/notes", noteRoutes));
  app.route("/api/search", wrapKnowledgeRoute("/api/search", searchRoutes));
  app.route("/api/user-preferences/mobile-bootstrap", mobileBootstrapRoutes);

  const lockedHeaders = { "X-User-Id": userId };
  const lockedList = await app.request("http://localhost/api/notes", { headers: lockedHeaders });
  assert.equal(lockedList.status, 200);
  assert.deepEqual(await lockedList.json(), []);

  const lockedDirect = await app.request(`http://localhost/api/notes/${note.resourceId}`, {
    headers: lockedHeaders,
  });
  assert.equal(lockedDirect.status, 404);

  const lockedSlim = await app.request(`http://localhost/api/notes/${note.resourceId}?slim=1`, {
    headers: lockedHeaders,
  });
  assert.equal(lockedSlim.status, 404);

  const lockedSearch = await app.request("http://localhost/api/search?q=加密", { headers: lockedHeaders });
  assert.equal(lockedSearch.status, 200);
  assert.deepEqual(await lockedSearch.json(), []);

  // Mobile Web/PWA/Android intercept GET /api/notes with this startup snapshot.
  // It is not under the /api/notes guard and used to leak note titles + preview text.
  const lockedBootstrap = await app.request(
    "http://localhost/api/user-preferences/mobile-bootstrap?workspaceId=personal",
    { headers: lockedHeaders },
  );
  assert.equal(lockedBootstrap.status, 200);
  const lockedPayload = await lockedBootstrap.json() as { notes: Array<{ id: string; contentText: string }> };
  assert.equal(lockedPayload.notes.some((n) => n.id === note.resourceId), false);
  assert.equal(JSON.stringify(lockedPayload).includes("TOP-SECRET-PREVIEW-805"), false);

  const unlockToken = signFolderUnlockToken({
    userId,
    nodeId: folder.id,
    notebookId: folder.resourceId,
    passwordVersion: 3,
  });
  const unlockedHeaders = {
    "X-User-Id": userId,
    "X-Folder-Unlock-Tokens": unlockToken,
  };

  const { default: realNotes } = await import("../src/routes/notes.js");
  const paged = new Hono();
  paged.route("/api/notes", wrapKnowledgeRoute("/api/notes", realNotes));
  const visiblePage = async (headers: Record<string, string>) => {
    const response = await paged.request("/api/notes?sortBy=updatedAt&listPageSize=1", { headers });
    assert.equal(response.status, 200);
    return await response.json() as { items: Array<{ id: string }>; nextCursor: string | null };
  };
  assert.deepEqual(await visiblePage(lockedHeaders), { items: [], nextCursor: null });
  assert.equal((await visiblePage(unlockedHeaders)).items[0]?.id, note.resourceId);

  // 增量列表同样不能带出锁定目录里的笔记；解锁状态变化后，旧标记不能让客户端误以为没变。
  const changes = async (headers: Record<string, string>, tags = "") => {
    const response = await paged.request(`/api/notes?listTags=${tags}`, { headers });
    assert.equal(response.status, 200);
    return await response.json() as { items: Array<{ id: string }>; tags: string };
  };
  const locked = await changes(lockedHeaders);
  assert.deepEqual(locked.items, []);
  const unlocked = await changes(unlockedHeaders, locked.tags);
  assert.deepEqual(unlocked.items.map((row) => row.id), [note.resourceId]);
  assert.notEqual(unlocked.tags, locked.tags);
  assert.equal((await changes(lockedHeaders, unlocked.tags)).tags, locked.tags);

  const unlockedList = await app.request("http://localhost/api/notes", { headers: unlockedHeaders });
  assert.deepEqual(await unlockedList.json(), [{ id: note.resourceId, title: "加密笔记" }]);

  const unlockedDirect = await app.request(`http://localhost/api/notes/${note.resourceId}`, {
    headers: unlockedHeaders,
  });
  assert.equal(unlockedDirect.status, 200);

  const unlockedSlim = await app.request(`http://localhost/api/notes/${note.resourceId}?slim=1`, {
    headers: unlockedHeaders,
  });
  assert.equal(unlockedSlim.status, 200);

  const unlockedSearch = await app.request("http://localhost/api/search?q=加密", {
    headers: unlockedHeaders,
  });
  assert.deepEqual(await unlockedSearch.json(), [{ id: note.resourceId, title: "加密笔记" }]);

  const unlockedBootstrap = await app.request(
    "http://localhost/api/user-preferences/mobile-bootstrap?workspaceId=personal",
    { headers: unlockedHeaders },
  );
  assert.equal(unlockedBootstrap.status, 200);
  const unlockedPayload = await unlockedBootstrap.json() as { notes: Array<{ id: string; contentText: string }> };
  assert.equal(unlockedPayload.notes.some((n) => n.id === note.resourceId), true);

  db.prepare("UPDATE notebook_passwords SET passwordVersion = 4 WHERE notebookId = ?").run(folder.resourceId);
  assert.deepEqual(await visiblePage(unlockedHeaders), { items: [], nextCursor: null });
  const staleSlim = await app.request(`http://localhost/api/notes/${note.resourceId}?slim=1`, {
    headers: unlockedHeaders,
  });
  assert.equal(staleSlim.status, 404);
  const staleBootstrap = await app.request(
    "http://localhost/api/user-preferences/mobile-bootstrap?workspaceId=personal",
    { headers: unlockedHeaders },
  );
  const stalePayload = await staleBootstrap.json() as { notes: Array<{ id: string }> };
  assert.equal(stalePayload.notes.some((n) => n.id === note.resourceId), false);
});

test("mind maps pass the search guard by their own access rules and folder passwords", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const [
    { getDb },
    { createKnowledgeChild },
    { wrapKnowledgeRoute },
    { signFolderUnlockToken },
    { default: searchRoutes },
  ] = await Promise.all([
    import("../src/db/schema.js"),
    import("../src/services/knowledgeTree.js"),
    import("../src/runtime/knowledge-tree.js"),
    import("../src/lib/knowledgeTreePasswordAccess.js"),
    import("../src/routes/search.js"),
  ]);

  const db = getDb();
  const ownerId = "mindmap-search-guard-owner";
  const otherId = "mindmap-search-guard-other";
  for (const id of [ownerId, otherId]) {
    db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(id, id, "hash");
  }
  const create = (parentId: string | null, nodeType: "folder" | "mindmap", title: string) => createKnowledgeChild({
    actorUserId: ownerId, workspaceId: null, parentId, nodeType, title, db,
  });
  const openMap = create(null, "mindmap", "公开脑图");
  const lockedFolder = create(null, "folder", "加密工艺");
  const lockedMap = create(lockedFolder.id, "mindmap", "加密脑图");
  const body = (text: string) => JSON.stringify({ root: { id: "root", text, children: [{ id: "a", text: "守卫检索词", children: [] }] } });
  db.prepare("UPDATE mindmaps SET data = ? WHERE id = ?").run(body("公开脑图"), openMap.resourceId);
  db.prepare("UPDATE mindmaps SET data = ? WHERE id = ?").run(body("加密脑图"), lockedMap.resourceId);
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion) VALUES (?, ?, ?)")
    .run(lockedFolder.resourceId, "unused-hash", 1);

  const app = new Hono();
  app.route("/api/search", wrapKnowledgeRoute("/api/search", searchRoutes));
  const search = async (headers: Record<string, string>) => {
    const response = await app.request("http://localhost/api/search?q=守卫检索词", { headers });
    assert.equal(response.status, 200);
    return (await response.json() as Array<{ id: string }>).map((item) => item.id).sort();
  };

  assert.deepEqual(await search({ "X-User-Id": ownerId }), [openMap.resourceId]);
  assert.deepEqual(await search({ "X-User-Id": otherId }), []);
  const unlockToken = signFolderUnlockToken({
    userId: ownerId, nodeId: lockedFolder.id, notebookId: lockedFolder.resourceId, passwordVersion: 1,
  });
  assert.deepEqual(
    await search({ "X-User-Id": ownerId, "X-Folder-Unlock-Tokens": unlockToken }),
    [openMap.resourceId, lockedMap.resourceId].sort(),
  );
});
