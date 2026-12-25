import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import * as Y from "yjs";

// 移动、进出回收站这类写入不改正文，却会推进 notes.version。
// 这里用真实接口和真实的 Y.Doc 房间验证：笔记开着时发生这些写入，之后写的正文仍能写回 notes.content。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-move-collab-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.JWT_SECRET = "note-move-collab-test-secret-2026-12";

const OWNER = "move-owner";
const VIEWER = "move-viewer";
const NOTE = "move-note";
const OTHER = "move-other";
const PERSONAL = "move-personal";
const DAY = "2026-08-10";

let db: any;
let closeDb: () => void;
let app: Hono;
let yjs: typeof import("../src/services/yjs.js");

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const schema = await import("../src/db/schema.js");
  db = schema.getDb();
  closeDb = schema.closeDb;
  yjs = await import("../src/services/yjs.js");
  for (const id of [OWNER, VIEWER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('move-space', '团队', ?)").run(OWNER);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('move-space', ?, 'owner'), ('move-space', ?, 'viewer')")
    .run(OWNER, VIEWER);
  app = new Hono();
  app.route("/notes/:id/encryption", (await import("../src/routes/encrypted-note-conversion.js")).default);
  app.route("/notes", (await import("../src/routes/notes.js")).default);
  app.route("/tree", (await import("../src/routes/knowledge-tree.js")).default);
  app.route("/journals", (await import("../src/routes/journals.js")).default);
  app.route("/folder-sync", (await import("../src/routes/folder-sync.js")).default);
  app.route("/transfers", (await import("../src/routes/note-transfers.js")).default);
});

test.after(() => {
  closeRooms();
  try { closeDb?.(); } catch { /* 进程即将退出 */ }
  fs.rmSync(directory, { recursive: true, force: true });
});

function closeRooms(): void {
  for (const { id } of db?.prepare("SELECT id FROM notes").all() ?? []) yjs.yDestroyDoc(id);
}

/** 甲（上级）/ 子目录 里有两篇 Markdown 笔记，旁边还有一个乙；另有一篇个人空间的笔记。 */
function reset(): void {
  closeRooms();
  for (const table of ["note_versions", "note_yupdates", "note_ysnapshots", "folder_sync_files", "notes", "notebooks"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  const notebook = db.prepare("INSERT INTO notebooks (id, userId, workspaceId, parentId, name) VALUES (?, ?, ?, ?, ?)");
  notebook.run("move-a", OWNER, "move-space", null, "甲");
  notebook.run("move-a-child", OWNER, "move-space", "move-a", "子目录");
  notebook.run("move-b", OWNER, "move-space", null, "乙");
  notebook.run("move-own", OWNER, null, null, "个人目录");
  const note = db.prepare(`INSERT INTO notes (id, userId, notebookId, workspaceId, title, content, contentText, contentFormat, version)
    VALUES (?, ?, ?, ?, '标题', '', '', 'markdown', 1)`);
  note.run(NOTE, OWNER, "move-a-child", "move-space");
  note.run(OTHER, OWNER, "move-a-child", "move-space");
  note.run(PERSONAL, OWNER, "move-own", null);
}

/** 浏览器里往正文末尾打字：更新交给服务端房间，和 y:update 走同一条写入路径。 */
function typeBody(text: string, noteId = NOTE): void {
  const joined = yjs.yJoin(noteId, OWNER);
  const client = new Y.Doc();
  Y.applyUpdate(client, new Uint8Array(Buffer.from(joined.stateBase64, "base64")));
  const before = Y.encodeStateVector(client);
  const body = client.getText("content");
  body.insert(body.length, text);
  const update = Buffer.from(Y.encodeStateAsUpdate(client, before)).toString("base64");
  client.destroy();
  yjs.yApplyUpdate(noteId, update, OWNER);
}

const stored = (noteId = NOTE) => db.prepare("SELECT title, content, notebookId, version, isTrashed FROM notes WHERE id = ?").get(noteId) as {
  title: string;
  content: string;
  notebookId: string;
  version: number;
  isTrashed: number;
};

const nodeOf = (resourceType: "note" | "notebook", resourceId: string) => (db.prepare(
  "SELECT id FROM knowledge_tree_nodes WHERE resourceType = ? AND resourceId = ? AND isDeleted = 0",
).get(resourceType, resourceId) as { id: string }).id;

async function request(method: string, url: string, body: Record<string, unknown> = {}, userId = OWNER) {
  const response = await app.request(url, {
    method,
    headers: { "Content-Type": "application/json", "X-User-Id": userId },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as any };
}

const moveTo = (parentId: string | null, noteId = NOTE, userId = OWNER) =>
  request("PUT", `/tree/nodes/${nodeOf("note", noteId)}/move`, { parentId }, userId);

const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

/** 登记成「文件夹同步」导入的笔记，来源文件在 archive/memo.md。 */
function trackSource(noteId: string): string {
  const sourcePathHash = sha(noteId);
  db.prepare(`INSERT INTO folder_sync_files (id, userId, sourcePathHash, relativePath, filename, sha256, noteId)
    VALUES (?, ?, ?, 'archive/memo.md', 'memo.md', ?, ?)`).run(`source-${noteId}`, OWNER, sourcePathHash, sha("memo"), noteId);
  return sourcePathHash;
}

/** 写一段、做一次只改元数据的写入、再写一段，返回最后存进 notes 的正文。 */
async function bodyAfter(run: () => Promise<{ status: number; body: any }>, noteId = NOTE): Promise<string> {
  typeBody("之前，", noteId);
  yjs.yFlush(noteId);
  const before = stored(noteId);
  // 第二段还没写回时就发生移动：防抖里的正文也不能丢。
  typeBody("当时，", noteId);
  const result = await run();
  assert.ok(result.status < 300, JSON.stringify(result.body));
  assert.ok(stored(noteId).version > before.version, "这次写入必须推进过版本号，否则用例什么也没验证");
  typeBody("之后", noteId);
  yjs.yFlush(noteId);
  return stored(noteId).content;
}

test("DCC-002: the body typed after a note is moved still reaches the stored note", async () => {
  const moves: Array<[string, () => Promise<{ status: number; body: any }>]> = [
    ["移动单篇", () => moveTo(nodeOf("notebook", "move-b"))],
    ["移到根目录", () => moveTo(null)],
    ["批量移动", () => request("PUT", "/tree/batch/move", {
      nodeIds: [nodeOf("note", OTHER), nodeOf("note", NOTE)], parentId: nodeOf("notebook", "move-b"),
    })],
    ["删掉所在目录、内容上移", () => request("DELETE", `/tree/nodes/${nodeOf("notebook", "move-a-child")}?mode=promote`)],
  ];
  const saved: Record<string, string> = {};
  for (const [label, run] of moves) {
    reset();
    saved[label] = await bodyAfter(run);
    assert.notEqual(stored().notebookId, "move-a-child", label);
  }

  // 上级文档带着子文档一起移动，两篇都开着。
  reset();
  assert.equal((await moveTo(nodeOf("note", OTHER))).status, 200);
  typeBody("子文档之前，");
  saved["移动上级文档"] = await bodyAfter(() => moveTo(nodeOf("notebook", "move-b"), OTHER), OTHER);
  typeBody("子文档之后");
  yjs.yFlush(NOTE);
  saved["跟着移动的子文档"] = stored().content;

  assert.deepEqual(saved, {
    移动单篇: "之前，当时，之后",
    移到根目录: "之前，当时，之后",
    批量移动: "之前，当时，之后",
    "删掉所在目录、内容上移": "之前，当时，之后",
    移动上级文档: "之前，当时，之后",
    跟着移动的子文档: "子文档之前，子文档之后",
  });
});

test("DCC-002: other writes that only advance the version keep the open body writable", async () => {
  const personal = (patch: Record<string, unknown>) => request("PUT", `/notes/${PERSONAL}`, patch);
  /** 进了回收站又恢复：恢复接口只认上一步的版本号，中间漏一次就再也跟不上。 */
  const trashThenRestore = async (trash: () => Promise<{ status: number; body: any }>) => {
    const trashed = await trash();
    if (trashed.status >= 300) return trashed;
    assert.equal(stored(PERSONAL).isTrashed, 1);
    return personal({ isTrashed: 0 });
  };
  const writes: Array<[string, () => Promise<{ status: number; body: any }>]> = [
    ["按来源文件夹整理目录", () => request("POST", "/folder-sync/organize-file", {
      relativePath: "archive/memo.md", targetNotebookId: "move-own", sourcePathHash: trackSource(PERSONAL), sourceFolderId: "source-folder-abcdef",
    })],
    ["来源文件删除后进回收站再恢复", () => trashThenRestore(() => request("POST", "/folder-sync/source-deleted", {
      sourcePathHash: trackSource(PERSONAL), policy: "trash",
    }))],
    ["转移到团队空间后恢复原件", () => trashThenRestore(async () => request("POST", "/transfers", {
      mode: "move", sourceNoteIds: [PERSONAL], targetWorkspaceId: "move-space", targetNotebookId: "move-b",
      expectedVersions: { [PERSONAL]: stored(PERSONAL).version },
    }))],
    ["重新打开回收站里的日记", async () => {
      db.prepare("UPDATE notes SET note_type = 'journal', journal_date = ? WHERE id = ?").run(DAY, PERSONAL);
      const trashed = await personal({ isTrashed: 1 });
      return trashed.status === 200 ? request("POST", "/journals/today", { localDate: DAY }) : trashed;
    }],
    ["取消加密转换", () => request("POST", `/notes/${PERSONAL}/encryption/cancel`, { version: stored(PERSONAL).version })],
  ];
  const saved: Record<string, string> = {};
  for (const [label, run] of writes) {
    reset();
    saved[label] = await bodyAfter(run, PERSONAL);
  }
  assert.deepEqual(saved, Object.fromEntries(writes.map(([label]) => [label, "之前，当时，之后"])));
});

test("DCC-002: a move that is refused, rolled back or changes no directory leaves the open body writable", async () => {
  const untouched = async (label: string, expectedStatus: number, run: () => Promise<{ status: number; body: any }>) => {
    reset();
    typeBody("之前，");
    yjs.yFlush(NOTE);
    const before = stored();
    const result = await run();
    assert.equal(result.status, expectedStatus, `${label}：${JSON.stringify(result.body)}`);
    assert.deepEqual(stored(), before, label);
    typeBody("之后");
    yjs.yFlush(NOTE);
    assert.equal(stored().content, "之前，之后", label);
  };

  await untouched("只读成员移动", 403, () => moveTo(nodeOf("notebook", "move-b"), NOTE, VIEWER));
  await untouched("只读成员批量移动", 403, () => request("PUT", "/tree/batch/move", {
    nodeIds: [nodeOf("note", NOTE)], parentId: nodeOf("notebook", "move-b"),
  }, VIEWER));
  // 第一篇已经移动并推进过版本号，第二篇跨空间被拒，整批回滚。
  await untouched("批量移动中途失败", 400, () => request("PUT", "/tree/batch/move", {
    nodeIds: [nodeOf("note", NOTE), nodeOf("note", PERSONAL)], parentId: nodeOf("notebook", "move-b"),
  }));
  await untouched("放到同目录的另一篇文档下面", 200, () => moveTo(nodeOf("note", OTHER)));
});

test("DCC-002: moving a note never lets a room that was already behind overwrite the newer body", async () => {
  reset();
  typeBody("房间里的旧正文");
  yjs.yFlush(NOTE);
  // 正文在别处改过、房间没有跟上：移动只推进版本号，不能让房间以为 notes 还是它那一份。
  db.prepare("UPDATE notes SET content = '别处写的新正文', version = version + 1 WHERE id = ?").run(NOTE);
  assert.equal((await moveTo(nodeOf("notebook", "move-b"))).status, 200);
  typeBody("，继续写");
  yjs.yFlush(NOTE);
  assert.equal(stored().content, "别处写的新正文，继续写");
});

test("DCC-004: renaming an open note after it was moved is not reported as a conflict", async () => {
  reset();
  typeBody("正文");
  assert.equal((await moveTo(nodeOf("notebook", "move-b"))).status, 200);
  // 编辑器只知道移动前的版本号，标题还是它打开时看到的那个。
  const renamed = await request("PUT", `/notes/${NOTE}`, {
    title: "移动后改的标题", baseTitle: "标题", contentFormat: "markdown", version: 1, writeSource: "live-autosave",
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  typeBody("，继续写");
  yjs.yFlush(NOTE);
  const { title, content, notebookId } = stored();
  assert.deepEqual({ title, content, notebookId }, { title: "移动后改的标题", content: "正文，继续写", notebookId: "move-b" });
});
