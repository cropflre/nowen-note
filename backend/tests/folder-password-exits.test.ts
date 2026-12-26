import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import "../src/runtime/knowledge-tree-migration-bootstrap";
import "../src/runtime/knowledge-tree"; // 给 /api/notes、/api/notebooks 挂上权限守卫
import "../src/runtime/block-link-redirect"; // 正式入口用它处理 /api/blocks/resolve
import "../src/runtime/task-stats-hardening"; // 拆分笔记、转交目录所有者
import { MINDMAP_LEGACY_NOTEBOOK_PREFIX } from "../src/db/knowledgeTreeMindmapFolderMigration";
import { closeDb, getDb } from "../src/db/schema";
import { signFolderUnlockToken } from "../src/lib/knowledgeTreePasswordAccess";
import blocksRouter from "../src/routes/blocks";
import knowledgeTreeRouter from "../src/routes/knowledge-tree";
import mindmapFoldersRouter from "../src/routes/mindmap-folders";
import mindmapsRouter from "../src/routes/mindmaps";
import noteTemplatesRouter from "../src/routes/note-templates";
import noteTransfersRouter from "../src/routes/note-transfers";
import notebooksRouter from "../src/routes/notebooks";
import notesRouter from "../src/routes/notes";
import { sharedRouter, sharesRouter } from "../src/routes/shares";
import { initAuditTables } from "../src/services/audit";
import { createKnowledgeChild } from "../src/services/knowledgeTree";

// 密码只保护目录里面的内容。没解锁就能把内容移走、复制走或者公开出去，密码就形同虚设。
const app = new Hono();
app.route("/api/knowledge-tree", knowledgeTreeRouter);
app.route("/api/notes", notesRouter);
app.route("/api/notebooks", notebooksRouter);
app.route("/api/blocks", blocksRouter);
app.route("/api/mindmaps", mindmapsRouter);
app.route("/api/mindmap-folders", mindmapFoldersRouter);
app.route("/api/note-transfers", noteTransfersRouter);
app.route("/api/note-templates", noteTemplatesRouter);
app.route("/api/shares", sharesRouter);
app.route("/api/shared", sharedRouter);

const db = getDb();
type Node = { id: string; resourceId: string; title: string };
const SECRET = "机密正文";
const CONTENT = `# 第一章\n\n${SECRET}一\n\n# 第二章\n\n${SECRET}二\n`;

async function call(method: string, path: string, body?: unknown, tokens: string[] = [], userId = "owner") {
  const response = await app.request(path, {
    method,
    headers: {
      "X-User-Id": userId,
      "Content-Type": "application/json",
      ...(tokens.length ? { "X-Folder-Unlock-Tokens": tokens.join(",") } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as any };
}
type Result = Awaited<ReturnType<typeof call>>;

function create(nodeType: "folder" | "markdown" | "mindmap", title: string, parentId: string | null = null, workspaceId: string | null = null, userId = "owner"): Node {
  const node = createKnowledgeChild({ actorUserId: userId, workspaceId, parentId, nodeType, title, db });
  if (nodeType === "markdown") {
    db.prepare("UPDATE notes SET content = ?, contentText = ? WHERE id = ?").run(CONTENT, CONTENT, node.resourceId);
  }
  return { id: node.id, resourceId: node.resourceId, title };
}

const protect = (folder: Node) =>
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion) VALUES (?, 'x', 1)").run(folder.resourceId);
const tokenFor = (folder: Node, userId = "owner", passwordVersion = 1) =>
  signFolderUnlockToken({ userId, nodeId: folder.id, notebookId: folder.resourceId, passwordVersion });

/** 每条用例一套：外面的目录 > 密码目录 > 子目录，密码目录里放笔记和脑图。 */
function setup(label: string) {
  const outside = create("folder", `外面-${label}`);
  const locked = create("folder", `密码-${label}`, outside.id);
  const sub = create("folder", `子目录-${label}`, locked.id);
  const content = {
    outside, locked, sub,
    note: create("markdown", `笔记-${label}`, locked.id),
    map: create("mindmap", `脑图-${label}`, locked.id),
    subNote: create("markdown", `子笔记-${label}`, sub.id),
  };
  protect(locked);
  return content;
}
type Setup = ReturnType<typeof setup>;

const snapshot = () => JSON.stringify([
  "SELECT id, parentId, isDeleted FROM knowledge_tree_nodes ORDER BY id",
  "SELECT id, notebookId, userId, workspaceId, isTrashed FROM notes ORDER BY id",
  "SELECT id, parentId, userId, isDeleted FROM notebooks ORDER BY id",
  "SELECT id, folderId FROM mindmaps ORDER BY id",
  "SELECT id, parentId FROM mindmap_folders ORDER BY id",
  "SELECT id FROM note_templates ORDER BY id",
].map((sql) => db.prepare(sql).all()));

/** 没解锁时被拒绝，而且什么都没变；带上令牌后成功。 */
async function expectUnlockRequired(folder: Node, run: (tokens: string[]) => Promise<Result>): Promise<Result> {
  const before = snapshot();
  const denied = await run([]);
  assert.equal(denied.status, 403, denied.text);
  assert.equal(denied.body.code, "FOLDER_UNLOCK_REQUIRED");
  assert.ok(!denied.text.includes(SECRET));
  assert.equal(snapshot(), before, "被拒绝时什么都不能变");
  const allowed = await run([tokenFor(folder)]);
  assert.ok(allowed.status < 300, allowed.text);
  assert.notEqual(snapshot(), before);
  return denied;
}

const readable = async (note: Node, tokens: string[] = []) => (await call("GET", `/api/notes/${note.resourceId}`, undefined, tokens)).status === 200;

let teamFolder: Node;
test.before(() => {
  initAuditTables();
  const insertUser = db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')");
  for (const id of ["owner", "colleague"]) insertUser.run(id, id);
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('team', '团队', 'owner')").run();
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('team', 'owner', 'owner')").run();
  teamFolder = create("folder", "团队目录", null, "team");
});

test.after(() => closeDb());

const exits: Array<{ name: string; run: (s: Setup, tokens: string[]) => Promise<Result>; prepare?: (s: Setup) => void }> = [
  { name: "在目录树里移到别的目录", run: (s, t) => call("PUT", `/api/knowledge-tree/nodes/${s.note.id}/move`, { parentId: s.outside.id }, t) },
  { name: "在目录树里移到最外层", run: (s, t) => call("PUT", `/api/knowledge-tree/nodes/${s.sub.id}/move`, { parentId: null }, t) },
  { name: "批量移动", run: (s, t) => call("PUT", "/api/knowledge-tree/batch/move", { nodeIds: [s.map.id, s.sub.id], parentId: s.outside.id }, t) },
  { name: "删除目录但保留子内容", run: (s, t) => call("DELETE", `/api/knowledge-tree/nodes/${s.locked.id}?mode=promote`, undefined, t) },
  { name: "修改笔记所在目录", run: (s, t) => call("PUT", `/api/notes/${s.note.resourceId}`, { notebookId: s.outside.resourceId }, t) },
  { name: "旧的目录移动接口", run: (s, t) => call("PUT", `/api/notebooks/${s.sub.resourceId}/move`, { parentId: s.outside.resourceId }, t) },
  { name: "旧的目录修改接口", run: (s, t) => call("PUT", `/api/notebooks/${s.sub.resourceId}`, { parentId: s.outside.resourceId }, t) },
  { name: "创建笔记副本", run: (s, t) => call("POST", `/api/notes/${s.note.resourceId}/duplicate`, {}, t) },
  {
    name: "拆分笔记到别的目录",
    run: (s, t) => call("POST", `/api/notes/${s.note.resourceId}/split`, { headingLevel: 1, version: 1, targetNotebookId: s.outside.resourceId }, t),
  },
  { name: "保存为模板", run: (s, t) => call("POST", `/api/note-templates/from-note/${s.note.resourceId}`, { name: `模板-${s.note.title}` }, t) },
  {
    name: "转交子目录的所有者",
    prepare: (s) => db.prepare("INSERT INTO notebook_members (id, notebookId, userId, role, status, invitedBy) VALUES (?, ?, 'colleague', 'editor', 'active', 'owner')")
      .run(`${s.sub.resourceId}:colleague`, s.sub.resourceId),
    run: (s, t) => call("POST", `/api/notebooks/${s.sub.resourceId}/transfer-owner`, { targetUserId: "colleague" }, t),
  },
];

for (const exit of exits) {
  test(`没解锁不能${exit.name}，解锁后可以`, async () => {
    const s = setup(exit.name);
    exit.prepare?.(s);
    const denied = await expectUnlockRequired(s.locked, (tokens) => exit.run(s, tokens));
    assert.deepEqual(denied.body.folder, { id: s.locked.id, title: s.locked.title }, "前端要知道该解锁哪个目录");
  });
}

for (const mode of ["copy", "move"]) {
  test(`没解锁不能把笔记${mode === "copy" ? "复制" : "移动"}到团队空间，预检时就说明原因`, async () => {
    const s = setup(`跨空间-${mode}`);
    const body = { sourceNoteIds: [s.note.resourceId], targetWorkspaceId: "team", targetNotebookId: teamFolder.resourceId, mode, expectedVersions: { [s.note.resourceId]: 1 } };
    const preview = await call("POST", "/api/note-transfers/preview", body);
    assert.equal(preview.body.canExecute, false);
    assert.deepEqual(preview.body.blockers.map((item: any) => [item.code, item.message]), [
      ["FOLDER_UNLOCK_REQUIRED", `目录“${s.locked.title}”设有密码，请先解锁`],
    ]);
    await expectUnlockRequired(s.locked, (tokens) => call("POST", "/api/note-transfers", body, tokens));
  });
}

test("旧的脑图文件夹接口也不能把脑图带出密码目录", async () => {
  const legacyFolder = async (name: string, parentId?: string): Promise<Node> => {
    const { id } = (await call("POST", "/api/mindmap-folders", { name, parentId })).body;
    const resourceId = `${MINDMAP_LEGACY_NOTEBOOK_PREFIX}${id}`;
    return { id: `notebook:${resourceId}`, resourceId, title: name };
  };
  const legacyId = (folder: Node) => folder.resourceId.slice(MINDMAP_LEGACY_NOTEBOOK_PREFIX.length);
  const putMapInto = async (folder: Node) => {
    const map = create("mindmap", `图-${folder.title}`);
    assert.equal((await call("PATCH", `/api/mindmaps/${map.resourceId}/move`, { folderId: legacyId(folder) })).status, 200);
    return map;
  };

  const parent = await legacyFolder("旧父级");
  const child = await legacyFolder("旧子级", legacyId(parent));
  await putMapInto(child);
  protect(parent);
  await expectUnlockRequired(parent, (tokens) => call("PATCH", `/api/mindmap-folders/${legacyId(child)}`, { parentId: null }, tokens));

  const doomed = await legacyFolder("旧目录");
  await putMapInto(doomed);
  protect(doomed);
  await expectUnlockRequired(doomed, (tokens) => call("DELETE", `/api/mindmap-folders/${legacyId(doomed)}`, undefined, tokens));
});

test("旧的整目录复制接口和现在的跨空间转移一致：自己、上级或下级带密码都不能转出", async () => {
  const s = setup("复制到团队");
  const copy = (folder: Node, tokens: string[] = []) => call("POST", `/api/notebooks/${folder.resourceId}/transfer`, { targetWorkspaceId: "team" }, tokens);
  const before = snapshot();
  for (const folder of [s.outside, s.locked, s.sub]) {
    const denied = await copy(folder, [tokenFor(s.locked)]);
    assert.equal(denied.status, 403, denied.text);
    assert.equal(denied.body.code, "FOLDER_PROTECTED");
  }
  assert.equal(snapshot(), before);

  const plain = create("folder", "普通目录");
  create("markdown", "普通笔记", plain.id);
  assert.equal((await copy(plain)).status, 200);
});

test("没有离开密码目录的操作不用解锁", async () => {
  const s = setup("不用解锁");
  const plainNote = create("markdown", "外面的笔记", s.outside.id);
  const ok = async (result: Promise<Result>) => assert.equal((await result).status, 200, (await result).text);

  await ok(call("PUT", `/api/knowledge-tree/nodes/${s.note.id}/move`, { parentId: s.sub.id }));
  await ok(call("PUT", `/api/notes/${s.note.resourceId}`, { notebookId: s.locked.resourceId }));
  await ok(call("PUT", "/api/knowledge-tree/reorder", { items: [{ id: s.note.id, sortOrder: 3 }, { id: s.map.id, sortOrder: 1 }] }));
  await ok(call("PUT", `/api/knowledge-tree/nodes/${s.note.id}/move`, { parentId: s.locked.id, sortOrder: 0 }));
  await ok(call("PUT", `/api/notebooks/${s.sub.resourceId}`, { sortOrder: 5 }));
  await ok(call("DELETE", `/api/knowledge-tree/nodes/${s.sub.id}?mode=promote`));
  assert.equal(await readable(s.subNote), false, "提到上一级以后仍在密码目录里");

  await ok(call("PUT", `/api/knowledge-tree/nodes/${plainNote.id}/move`, { parentId: s.locked.id }));
  assert.equal(await readable(plainNote), false, "移入以后立即受保护");

  // 移动密码目录本身：密码跟着走，里面的内容仍受保护。
  await ok(call("PUT", `/api/knowledge-tree/nodes/${s.locked.id}/move`, { parentId: null }));
  assert.equal(await readable(s.note), false);
  assert.equal(await readable(s.note, [tokenFor(s.locked)]), true);

  await ok(call("DELETE", `/api/knowledge-tree/nodes/${s.locked.id}`));
});

test("普通目录的移动和保留子内容删除不受影响", async () => {
  const from = create("folder", "普通来源");
  const to = create("folder", "普通目标");
  const inner = create("folder", "普通下级", from.id);
  const note = create("markdown", "普通笔记", inner.id);
  assert.equal((await call("DELETE", `/api/knowledge-tree/nodes/${inner.id}?mode=promote`)).status, 200);
  assert.equal((await call("PUT", `/api/knowledge-tree/nodes/${note.id}/move`, { parentId: to.id })).status, 200);
  assert.equal(await readable(note), true);
});

test("嵌套的密码目录：离开哪几级就要解锁哪几级，批量移动有一项没解锁就整批不动", async () => {
  const s = setup("嵌套");
  protect(s.sub);
  const move = (nodeIds: string[], parentId: string, tokens: string[]) => call("PUT", "/api/knowledge-tree/batch/move", { nodeIds, parentId }, tokens);
  const before = snapshot();

  assert.equal((await move([s.subNote.id], s.outside.id, [tokenFor(s.sub)])).status, 403);
  assert.equal((await move([s.subNote.id], s.outside.id, [tokenFor(s.locked)])).status, 403);
  assert.equal((await move([s.note.id, s.subNote.id], s.outside.id, [tokenFor(s.locked)])).status, 403);
  assert.equal(snapshot(), before);

  assert.equal((await move([s.subNote.id], s.locked.id, [tokenFor(s.sub)])).status, 200, "只离开内层，外层仍然管着它");
  assert.equal((await move([s.note.id, s.subNote.id], s.outside.id, [tokenFor(s.locked)])).status, 200);
});

test("别的目录、别的用户或改密码前的令牌都不能用来移动", async () => {
  const s = setup("令牌");
  const other = setup("另一套");
  const move = (tokens: string[]) => call("PUT", `/api/knowledge-tree/nodes/${s.note.id}/move`, { parentId: s.outside.id }, tokens);
  assert.equal((await move([tokenFor(other.locked)])).status, 403);
  assert.equal((await move([tokenFor(s.locked, "colleague")])).status, 403);
  db.prepare("UPDATE notebook_passwords SET passwordVersion = 2 WHERE notebookId = ?").run(s.locked.resourceId);
  assert.equal((await move([tokenFor(s.locked)])).status, 403);
  assert.equal((await move([tokenFor(s.locked, "owner", 2)])).status, 200);
});

test("看不到密码目录的协作者得不到它的名字", async () => {
  const s = setup("机密项目");
  db.prepare("INSERT INTO notebook_acl_overrides (notebookId, userId, permission, createdBy) VALUES (?, 'colleague', 'manage', 'owner')").run(s.sub.resourceId);
  const denied = await call("POST", `/api/note-templates/from-note/${s.subNote.resourceId}`, { name: "偷存模板" }, [], "colleague");
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "FOLDER_UNLOCK_REQUIRED");
  assert.ok(!denied.text.includes(s.locked.title) && !denied.text.includes(s.locked.id));
});

for (const kind of ["note", "mindmap"] as const) {
  test(`${kind === "note" ? "笔记" : "脑图"}分享：没解锁时只能关闭和删除，不能重新启用或放宽`, async () => {
    const s = setup(`分享-${kind}`);
    const token = tokenFor(s.locked);
    const resource = kind === "note" ? { noteId: s.note.resourceId } : { mindmapId: s.map.resourceId };
    const { id, shareToken } = (await call("POST", "/api/shares", { ...resource, password: "visitor-pass" }, [token])).body;
    const table = kind === "note" ? "shares" : "mindmap_shares";
    const row = () => db.prepare(`SELECT shareToken, password, permission, expiresAt, maxViews, isActive FROM ${table} WHERE id = ?`).get(id) as any;
    const update = (body: object, tokens: string[] = []) => call("PUT", `/api/shares/${id}`, body, tokens);

    assert.equal((await update({ isActive: 0 })).status, 200, "关闭分享随时可以");
    const closed = row();
    assert.equal(closed.isActive, 0);
    for (const change of [
      { isActive: 1 }, { password: null }, { rotateToken: true }, { resetViews: true }, { permission: "comment" },
      { expiresAt: null }, { maxViews: null }, { isActive: 0, password: null },
    ]) {
      const denied = await update(change);
      assert.equal(denied.status, 403, JSON.stringify(change));
      assert.equal(denied.body.code, "FOLDER_UNLOCK_REQUIRED");
      assert.deepEqual(denied.body.folder, { id: s.locked.id, title: s.locked.title });
      assert.deepEqual(row(), closed);
    }
    assert.notEqual((await call("GET", `/api/shared/${shareToken}/content`)).status, 200);

    assert.equal((await update({ isActive: 1, password: null }, [token])).status, 200);
    assert.equal((await call("GET", `/api/shared/${shareToken}/content`)).status, 200);

    const node = kind === "note" ? s.note : s.map;
    assert.equal((await call("DELETE", `/api/knowledge-tree/nodes/${node.id}`)).status, 200);
    assert.equal((await update({ rotateToken: true })).status, 403, "先删进回收站再改分享也不行，否则恢复后就公开了");
    assert.equal((await call("DELETE", `/api/shares/${id}`)).status, 200, "删除分享随时可以");
  });
}

test("普通目录里的分享照常修改", async () => {
  const note = create("markdown", "普通分享", create("folder", "普通分享目录").id);
  const { id } = (await call("POST", "/api/shares", { noteId: note.resourceId })).body;
  assert.equal((await call("PUT", `/api/shares/${id}`, { isActive: 0 })).status, 200);
  assert.equal((await call("PUT", `/api/shares/${id}`, { isActive: 1, rotateToken: true })).status, 200);
});

test("没解锁时，块接口和反向链接不给出密码目录里的正文和标题，解锁后照常", async () => {
  const s = setup("块接口");
  const outsideNote = create("markdown", "外面的笔记", s.outside.id);
  const linkTo = (note: Node, text: string) => db.prepare(`INSERT INTO note_links (id, userId, sourceNoteId, targetNoteId, linkType, linkText, excerpt)
    VALUES (?, 'owner', ?, ?, 'note', ?, ?)`).run(`${text}-link`, text === "进" ? outsideNote.resourceId : note.resourceId, text === "进" ? note.resourceId : outsideNote.resourceId, text, SECRET);
  linkTo(s.note, "进"); linkTo(s.note, "出");
  const tokens = [tokenFor(s.locked)];
  await call("GET", `/api/blocks/note/${outsideNote.resourceId}`); // 打开过才进块索引
  const { blocks } = (await call("GET", `/api/blocks/note/${s.note.resourceId}`, undefined, tokens)).body;
  const link = encodeURIComponent(`note:${s.note.resourceId}#blk:${blocks[0].blockId}`);
  const single = [
    `/api/blocks/note/${s.note.resourceId}`, `/api/blocks/${s.note.resourceId}/${blocks[0].blockId}`, `/api/blocks/${s.note.resourceId}/${blocks[0].blockId}/backlinks`,
    `/api/blocks/resolve?link=${link}`, `/api/blocks/resolve?link=${encodeURIComponent(`note:${s.note.resourceId}`)}`,
  ];
  for (const url of single) {
    const denied = await call("GET", url);
    assert.equal(denied.status, 404, `${url} ${denied.text}`);
    assert.ok(!denied.text.includes(SECRET) && !denied.text.includes(s.note.title), url);
    assert.equal((await call("GET", url, undefined, tokens)).status, 200, url);
  }
  for (const url of [`/api/blocks/search?q=${encodeURIComponent(SECRET)}`, "/api/blocks/graph", `/api/notes/${outsideNote.resourceId}/backlinks`]) {
    const [denied, allowed] = [await call("GET", url), await call("GET", url, undefined, tokens)];
    assert.equal(denied.status, 200, denied.text);
    assert.ok(!denied.text.includes(s.note.resourceId), `${url} ${denied.text}`);
    assert.ok(allowed.text.includes(s.note.resourceId), `${url} ${allowed.text}`);
  }
  assert.ok((await call("GET", `/api/blocks/search?q=${encodeURIComponent(SECRET)}`)).text.includes(outsideNote.resourceId), "目录外的笔记照常能搜到");
});

test("旧版客户端存块时不带解锁令牌，已打开的笔记仍然存得上", async () => {
  const s = setup("存块");
  const { blocks } = (await call("GET", `/api/blocks/note/${s.note.resourceId}`, undefined, [tokenFor(s.locked)])).body;
  const { version } = db.prepare("SELECT version FROM notes WHERE id = ?").get(s.note.resourceId) as { version: number };
  const saved = await call("PUT", `/api/blocks/${s.note.resourceId}/${blocks[0].blockId}`, { text: "改过的章节", expectedNoteVersion: version, operationId: "old-client-block" });
  assert.ok(saved.status < 300, saved.text);
  assert.match((db.prepare("SELECT content FROM notes WHERE id = ?").get(s.note.resourceId) as { content: string }).content, /改过的章节/);
});
