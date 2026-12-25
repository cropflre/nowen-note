import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-publication-resources-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

let closeDb: () => void;

test("published knowledge resources include notes, sheets and mindmaps inside the unified tree only", async () => {
  const [{ getDb, closeDb: close }, { ensureKnowledgeTreeTables }, resourceModule] = await Promise.all([
    import("../src/db/schema"),
    import("../src/db/knowledgeTreeMigration"),
    import("../src/services/notebookPublicationResources"),
  ]);
  closeDb = close;
  const db = getDb();
  ensureKnowledgeTreeTables(db);

  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run("owner", "owner", "hash");
  db.prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)").run("root", "owner", "公开目录", "📚");
  db.prepare("INSERT INTO notebooks (id, userId, parentId, name, icon) VALUES (?, ?, ?, ?, ?)").run("child", "owner", "root", "子目录", "📁");
  db.prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)").run("private", "owner", "未发布目录", "🔒");

  db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run("note-1", "owner", "child", "公开笔记", "# Hello", "Hello", "markdown", "normal");
  db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run("sheet-1", "owner", "child", "服务器清单", "{}", "", "tiptap-json", "sheet");
  db.prepare("INSERT INTO sheets (noteId, userId, data) VALUES (?, ?, ?)").run(
    "sheet-1",
    "owner",
    JSON.stringify({
      version: 1,
      columns: [{ id: "c1", title: "地址", width: 120, type: "text", align: "left" }],
      rows: [{ id: "r1", height: 32 }],
      cells: { "r1:c1": "10.24.8.19" },
    }),
  );
  db.prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES (?, ?, ?, ?)").run(
    "11111111-2222-4333-8444-555555555555",
    "owner",
    "公开脑图",
    JSON.stringify({ root: { id: "root", text: "Agent 架构", children: [{ id: "n1", text: "Tool Router", children: [] }] } }),
  );
  db.prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES (?, ?, ?, ?)").run(
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    "owner",
    "私有脑图",
    JSON.stringify({ root: { id: "root", text: "不能公开", children: [] } }),
  );

  db.prepare("UPDATE knowledge_tree_nodes SET parentId = ? WHERE id = ?").run(
    "notebook:child",
    "mindmap:11111111-2222-4333-8444-555555555555",
  );
  db.prepare("UPDATE knowledge_tree_nodes SET parentId = ? WHERE id = ?").run(
    "notebook:private",
    "mindmap:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  );

  const resources = resourceModule.listPublishedKnowledgeResources(db, "root");
  const types = new Map(resources.map((resource) => [resource.resourceId, resource.resourceType]));
  assert.equal(types.get("note-1"), "note");
  assert.equal(types.get("sheet-1"), "sheet");
  assert.equal(types.get("11111111-2222-4333-8444-555555555555"), "mindmap");
  assert.equal(types.has("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"), false);

  const sheet = resources.find((resource) => resource.resourceId === "sheet-1");
  assert.equal(sheet?.notebookId, "child");
  assert.match(sheet?.contentText || "", /10\.24\.8\.19/);

  const mindmap = resources.find((resource) => resource.resourceType === "mindmap");
  assert.match(mindmap?.contentText || "", /Tool Router/);

  const sheetContent = resourceModule.getPublishedKnowledgeResource(db, "root", "note:sheet-1");
  assert.equal(sheetContent?.resourceType, "sheet");
  assert.match(sheetContent?.data || "", /10\.24\.8\.19/);

  const denied = resourceModule.getPublishedKnowledgeResource(
    db,
    "root",
    "mindmap:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  );
  assert.equal(denied, null);
});

test("published flowcharts expose their own text instead of the upgrade placeholder", async () => {
  const [{ getDb }, resourceModule] = await Promise.all([
    import("../src/db/schema"),
    import("../src/services/notebookPublicationResources"),
  ]);
  const db = getDb();
  const id = "bbbbbbbb-2222-4333-8444-555555555555";
  db.prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)").run("flow-root", "owner", "流程目录", "📚");
  db.prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES (?, ?, ?, ?)").run(id, "owner", "工艺流程", JSON.stringify({
    kind: "flowchart",
    root: { id: "root", text: "占位标题", children: [{ id: "flow-upgrade-hint", text: "请升级到最新版本查看", children: [] }] },
    flow: {
      version: 1,
      nodes: [{ id: "a", text: "投料" }, { id: "b", text: "结晶" }],
      edges: [{ id: "e", from: { nodeId: "a" }, to: { nodeId: "b" }, label: "转移，溢流" }],
    },
  }));
  db.prepare("UPDATE knowledge_tree_nodes SET parentId = ? WHERE id = ?").run("notebook:flow-root", `mindmap:${id}`);

  const published = resourceModule.listPublishedKnowledgeResources(db, "flow-root").find((resource) => resource.resourceId === id);
  assert.equal(published?.contentText, "投料\n结晶\n转移，溢流");
});

test("published knowledge resources keep pinned notes first and preserve manual sortOrder within each group", async () => {
  const [{ getDb }, { ensureKnowledgeTreeTables }, resourceModule] = await Promise.all([
    import("../src/db/schema"),
    import("../src/db/knowledgeTreeMigration"),
    import("../src/services/notebookPublicationResources"),
  ]);
  const db = getDb();
  ensureKnowledgeTreeTables(db);

  db.prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)").run("nb-sort", "owner", "排序目录", "📚");

  // 模拟 NoteList 分组手动重排结果：置顶组与普通组各自从 0 开始编号 sortOrder
  const insertNote = db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type, isPinned, sortOrder, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertNote.run("n-regular-0", "owner", "nb-sort", "A 普通第一", "", "", "markdown", "normal", 0, 0, "2026-01-05 10:00:00");
  insertNote.run("n-regular-1", "owner", "nb-sort", "B 普通第二", "", "", "markdown", "normal", 0, 1, "2026-01-06 10:00:00");
  insertNote.run("n-pinned-1", "owner", "nb-sort", "Z 置顶第二", "", "", "markdown", "normal", 1, 1, "2026-01-01 10:00:00");
  insertNote.run("n-pinned-0", "owner", "nb-sort", "M 置顶第一", "", "", "markdown", "normal", 1, 0, "2026-01-02 10:00:00");
  // 未手动排序（同为 sortOrder=5）的两条普通笔记应按 updatedAt DESC 兜底
  insertNote.run("n-tie-old", "owner", "nb-sort", "A 较旧", "", "", "markdown", "normal", 0, 5, "2026-01-01 08:00:00");
  insertNote.run("n-tie-new", "owner", "nb-sort", "Z 较新", "", "", "markdown", "normal", 0, 5, "2026-01-09 08:00:00");

  const resources = resourceModule
    .listPublishedKnowledgeResources(db, "nb-sort")
    .filter((resource) => resource.resourceType !== "notebook");

  assert.deepEqual(
    resources.map((resource) => ({ id: resource.resourceId, isPinned: resource.isPinned, sortOrder: resource.sortOrder })),
    [
      { id: "n-pinned-0", isPinned: 1, sortOrder: 0 },
      { id: "n-pinned-1", isPinned: 1, sortOrder: 1 },
      { id: "n-regular-0", isPinned: 0, sortOrder: 0 },
      { id: "n-regular-1", isPinned: 0, sortOrder: 1 },
      { id: "n-tie-new", isPinned: 0, sortOrder: 5 },
      { id: "n-tie-old", isPinned: 0, sortOrder: 5 },
    ],
  );
});

test("published knowledge resources still include notes whose knowledge tree node is missing", async () => {
  const [{ getDb }, { ensureKnowledgeTreeTables }, resourceModule] = await Promise.all([
    import("../src/db/schema"),
    import("../src/db/knowledgeTreeMigration"),
    import("../src/services/notebookPublicationResources"),
  ]);
  const db = getDb();
  ensureKnowledgeTreeTables(db);
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run("owner", "owner", "hash");
  db.prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)").run("missing-root", "owner", "分享目录", "📚");
  db.prepare("INSERT INTO notebooks (id, userId, parentId, name, icon) VALUES (?, ?, ?, ?, ?)").run("missing-child", "owner", "missing-root", "子目录", "📁");
  const insertNote = db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type)
    VALUES (?, 'owner', ?, ?, '', ?, 'markdown', 'normal')
  `);
  insertNote.run("missing-old-note", "missing-root", "旧笔记", "旧笔记正文");
  insertNote.run("missing-child-note", "missing-child", "子目录笔记", "子目录正文");
  // 模拟历史数据/异常写入造成知识树投影缺行：目录节点或笔记节点缺失、脱离目录树。
  db.prepare("DELETE FROM knowledge_tree_nodes WHERE resourceType = 'note' AND resourceId IN (?, ?)")
    .run("missing-old-note", "missing-child-note");
  insertNote.run("missing-new-note", "missing-root", "新增笔记", "新增正文");
  db.prepare(`
    DELETE FROM knowledge_tree_nodes
    WHERE (resourceType = 'note' AND resourceId = 'missing-new-note')
       OR (resourceType = 'notebook' AND resourceId = 'missing-child')
  `).run();

  const resources = resourceModule.listPublishedKnowledgeResources(db, "missing-root");
  const notes = resources.filter((resource) => resource.resourceType === "note");
  assert.deepEqual(
    notes.map((resource) => ({ id: resource.resourceId, notebookId: resource.notebookId })).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "missing-child-note", notebookId: "missing-child" },
      { id: "missing-new-note", notebookId: "missing-root" },
      { id: "missing-old-note", notebookId: "missing-root" },
    ],
  );
  assert.equal(resourceModule.getPublishedKnowledgeResource(db, "missing-root", "note:missing-old-note")?.contentText, "旧笔记正文");
});

test("missing knowledge tree fallback still excludes encrypted, trashed and password-protected child notes and keeps sort order", async () => {
  const [{ getDb }, { ensureKnowledgeTreeTables }, { ENCRYPTED_NOTE_FORMAT }, resourceModule] = await Promise.all([
    import("../src/db/schema"),
    import("../src/db/knowledgeTreeMigration"),
    import("../src/lib/encryptedNotes"),
    import("../src/services/notebookPublicationResources"),
  ]);
  const db = getDb();
  ensureKnowledgeTreeTables(db);
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run("owner", "owner", "hash");
  db.prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)").run("guard-root", "owner", "受控目录", "📚");
  db.prepare("INSERT INTO notebooks (id, userId, parentId, name, icon) VALUES (?, ?, ?, ?, ?)").run("guard-vault", "owner", "guard-root", "私密子目录", "🔒");
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash) VALUES (?, ?)").run("guard-vault", "hash");

  const { envelope } = JSON.parse(fs.readFileSync(
    new URL("../../frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json", import.meta.url),
    "utf8",
  ));

  const insertNote = db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type, isPinned, sortOrder, isTrashed, updatedAt)
    VALUES (?, 'owner', ?, ?, ?, ?, ?, 'normal', ?, ?, ?, ?)
  `);
  insertNote.run("guard-normal-2", "guard-root", "普通二", "", "ok", "markdown", 0, 2, 0, "2026-01-02 08:00:00");
  insertNote.run("guard-missing-1", "guard-root", "缺行普通一", "", "ok", "markdown", 0, 1, 0, "2026-01-01 08:00:00");
  insertNote.run("guard-missing-pinned", "guard-root", "缺行置顶", "", "ok", "markdown", 1, 0, 0, "2026-01-01 07:00:00");
  insertNote.run("guard-missing-cipher", "guard-root", "缺行加密", JSON.stringify(envelope), "", ENCRYPTED_NOTE_FORMAT, 0, 0, 0, "2026-01-03 08:00:00");
  insertNote.run("guard-missing-trashed", "guard-root", "缺行回收站", "", "secret", "markdown", 0, 0, 1, "2026-01-03 08:00:00");
  insertNote.run("guard-missing-vault", "guard-vault", "缺行密码子目录", "", "secret", "markdown", 0, 0, 0, "2026-01-03 08:00:00");

  db.prepare(`
    DELETE FROM knowledge_tree_nodes
    WHERE resourceType = 'note'
      AND resourceId IN ('guard-missing-1', 'guard-missing-pinned', 'guard-missing-cipher', 'guard-missing-trashed', 'guard-missing-vault')
  `).run();

  const resources = resourceModule
    .listPublishedKnowledgeResources(db, "guard-root")
    .filter((resource) => resource.resourceType !== "notebook");
  assert.deepEqual(
    resources.map((resource) => resource.resourceId),
    ["guard-missing-pinned", "guard-missing-1", "guard-normal-2"],
  );
  for (const blockedId of ["guard-missing-cipher", "guard-missing-trashed", "guard-missing-vault"]) {
    assert.equal(resourceModule.getPublishedKnowledgeResource(db, "guard-root", `note:${blockedId}`), null);
  }
});

test("collaborator creating subfolder and excel inside shared personal notebook stays attached to published tree and denies unauthorized users", async () => {
  const [{ Hono }, { getDb }, { ensureKnowledgeTreeTables }, notebooksModule, excelsModule, resourceModule] = await Promise.all([
    import("hono"),
    import("../src/db/schema"),
    import("../src/db/knowledgeTreeMigration"),
    import("../src/routes/notebooks"),
    import("../src/routes/excels"),
    import("../src/services/notebookPublicationResources"),
  ]);
  const db = getDb();
  ensureKnowledgeTreeTables(db);
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run("owner", "owner", "hash");
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run("collab", "collab", "hash");
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run("outsider", "outsider", "hash");
  db.prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)").run("shared-pub-root", "owner", "协作公开目录", "📚");
  db.prepare(`
    INSERT INTO notebook_members (id, notebookId, userId, role, invitedBy)
    VALUES ('shared-pub-root:collab', 'shared-pub-root', 'collab', 'editor', 'owner')
  `).run();

  const app = new Hono();
  app.route("/api/notebooks", notebooksModule.default);
  app.route("/api/excels", excelsModule.default);

  // 无权限用户不得在他人目录下创建子目录
  const denied = await app.request("/api/notebooks", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "outsider" },
    body: JSON.stringify({ name: "越权子目录", parentId: "shared-pub-root" }),
  });
  assert.equal(denied.status, 403);
  assert.equal(db.prepare("SELECT id FROM notebooks WHERE name = '越权子目录'").get(), undefined);

  // 具备写权限的协作者创建子目录与 Excel 表格应继承个人目录拥有者并正确挂入知识树
  const subRes = await app.request("/api/notebooks", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "collab" },
    body: JSON.stringify({ name: "协作子目录", parentId: "shared-pub-root" }),
  });
  assert.equal(subRes.status, 201);
  const sub = await subRes.json() as { id: string; userId: string; workspaceId: string | null };
  assert.equal(sub.userId, "owner");
  assert.equal(sub.workspaceId, null);

  const subTreeNode = db.prepare("SELECT parentId, scopeKey FROM knowledge_tree_nodes WHERE id = ?")
    .get(`notebook:${sub.id}`) as { parentId: string | null; scopeKey: string } | undefined;
  assert.deepEqual(subTreeNode, { parentId: "notebook:shared-pub-root", scopeKey: "personal:owner" });

  const excelRes = await app.request("/api/excels", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "collab" },
    body: JSON.stringify({ notebookId: sub.id, title: "协作表格" }),
  });
  assert.equal(excelRes.status, 201);
  const excel = await excelRes.json() as { noteId: string };

  const excelTreeNode = db.prepare("SELECT parentId, scopeKey FROM knowledge_tree_nodes WHERE id = ?")
    .get(`note:${excel.noteId}`) as { parentId: string | null; scopeKey: string } | undefined;
  assert.deepEqual(excelTreeNode, { parentId: `notebook:${sub.id}`, scopeKey: "personal:owner" });

  const published = resourceModule.listPublishedKnowledgeResources(db, "shared-pub-root");
  assert.equal(published.some((item) => item.resourceType === "notebook" && item.resourceId === sub.id), true);
  assert.equal(
    published.some((item) => item.resourceType === "excel" && item.resourceId === excel.noteId && item.notebookId === sub.id),
    true,
  );
});

test.after(() => {
  closeDb?.();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
