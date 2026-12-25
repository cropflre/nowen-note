import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import WebSocket from "ws";
import * as Y from "yjs";

// 正文由协同房间写回时版本号会自己往前走，只改标题的编辑器并不知道。
// 这里用真实的 PUT /api/notes/:id 和真实的 Y.Doc 房间验证：没人动过标题就存得上，其余仍按冲突处理。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-title-collab-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.JWT_SECRET = "note-title-collab-test-secret-2026-12";

const OWNER = "title-owner";
const VIEWER = "title-viewer";
const STRANGER = "title-stranger";
const NOTE = "title-note";
const SEEN_TITLE = "未命名 Markdown";
const NEW_TITLE = "剩余开发任务";

let db: any;
let closeDb: () => void;
let app: Hono;
let yjs: typeof import("../src/services/yjs.js");

test.before(async () => {
  const schema = await import("../src/db/schema.js");
  db = schema.getDb();
  closeDb = schema.closeDb;
  yjs = await import("../src/services/yjs.js");
  for (const id of [OWNER, VIEWER, STRANGER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('title-space', '团队', ?)").run(OWNER);
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('title-space', ?, 'owner'), ('title-space', ?, 'viewer')")
    .run(OWNER, VIEWER);
  db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES ('title-book', ?, 'title-space', '目录')").run(OWNER);
  app = new Hono();
  app.route("/notes", (await import("../src/routes/notes.js")).default);
  app.route("/tree", (await import("../src/routes/knowledge-tree.js")).default);
});

test.after(() => {
  try { yjs?.yDestroyDoc(NOTE); } catch { /* 房间可能已销毁 */ }
  try { closeDb?.(); } catch { /* 进程即将退出 */ }
  fs.rmSync(directory, { recursive: true, force: true });
});

function resetNote(): void {
  yjs.yDestroyDoc(NOTE);
  for (const table of ["note_versions", "note_yupdates", "note_ysnapshots", "notes"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  db.prepare(`INSERT INTO notes (id, userId, notebookId, workspaceId, title, content, contentText, contentFormat, version)
    VALUES (?, ?, 'title-book', 'title-space', ?, '', '', 'markdown', 1)`).run(NOTE, OWNER, SEEN_TITLE);
}

/** 浏览器里往正文末尾打字：更新交给服务端房间，和 y:update 走同一条写入路径。 */
function typeBody(text: string): void {
  const joined = yjs.yJoin(NOTE, OWNER);
  const client = new Y.Doc();
  Y.applyUpdate(client, new Uint8Array(Buffer.from(joined.stateBase64, "base64")));
  const before = Y.encodeStateVector(client);
  const body = client.getText("content");
  body.insert(body.length, text);
  const update = Buffer.from(Y.encodeStateAsUpdate(client, before)).toString("base64");
  client.destroy();
  yjs.yApplyUpdate(NOTE, update, OWNER);
}

function saveTitle(patch: Record<string, unknown>, userId = OWNER): Promise<Response> {
  return Promise.resolve(app.request(`/notes/${NOTE}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": userId },
    body: JSON.stringify({
      title: NEW_TITLE,
      contentFormat: "markdown",
      version: 1,
      writeSource: "live-autosave",
      ...patch,
    }),
  }));
}

/** 目录树右键「重命名」和 MCP 改名走的是节点接口，不经过笔记保存接口。 */
function renameInTree(userId = OWNER): Promise<Response> {
  const node = db.prepare("SELECT id FROM knowledge_tree_nodes WHERE resourceType = 'note' AND resourceId = ?").get(NOTE) as { id: string };
  return Promise.resolve(app.request(`/tree/nodes/${node.id}?workspaceId=title-space`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-User-Id": userId },
    body: JSON.stringify({ title: NEW_TITLE }),
  }));
}

const stored = () => db.prepare("SELECT title, content, contentFormat, version FROM notes WHERE id = ?").get(NOTE) as {
  title: string;
  content: string;
  contentFormat: string;
  version: number;
};

test("DCC-004: a title edit is saved after the collaborative body has moved the version on", async () => {
  // 改标题前正文已经写回，版本号涨过一次。
  resetNote();
  typeBody("第一段");
  yjs.yFlush(NOTE);
  assert.equal(stored().version, 2, "正文写回会推进版本号");

  const response = await saveTitle({ baseTitle: SEEN_TITLE });
  assert.equal(response.status, 200, await response.clone().text());
  const saved = await response.json() as any;
  assert.equal(saved.title, NEW_TITLE);
  assert.equal(saved.content, "第一段");
  assert.equal(saved.version, 3);
  assert.equal("baseTitle" in saved, false);
  assert.deepEqual(stored(), { title: NEW_TITLE, content: "第一段", contentFormat: "markdown", version: 3 });

  // 标题存上之后，同一个协同房间还能继续写回正文，也不会把标题带回旧值。
  typeBody("，第二段");
  yjs.yFlush(NOTE);
  assert.equal(stored().content, "第一段，第二段");
  assert.equal(stored().title, NEW_TITLE);

  // 打完字马上改标题：正文还没写回，版本号在这次请求里才涨。
  resetNote();
  typeBody("刚打的字");
  assert.equal(stored().version, 1);
  const immediate = await saveTitle({ baseTitle: SEEN_TITLE });
  assert.equal(immediate.status, 200, await immediate.clone().text());
  assert.deepEqual(stored(), { title: NEW_TITLE, content: "刚打的字", contentFormat: "markdown", version: 3 });
});

test("DCC-004: a stale title edit still conflicts when the title, format or body is contested", async () => {
  const rejected = async (label: string, prepare: () => void, patch: Record<string, unknown>) => {
    resetNote();
    typeBody("协同正文");
    yjs.yFlush(NOTE);
    prepare();
    const before = stored();
    const response = await saveTitle(patch);
    assert.equal(response.status, 409, label);
    const payload = await response.json() as any;
    assert.equal(payload.code, "VERSION_CONFLICT", label);
    assert.equal(payload.currentVersion, before.version, label);
    assert.deepEqual(stored(), before, label);
  };

  await rejected("没说明改之前看到的标题", () => {}, {});
  await rejected("别的设备已经改过标题", () => {
    db.prepare("UPDATE notes SET title = '另一台设备的标题', version = version + 1 WHERE id = ?").run(NOTE);
  }, { baseTitle: SEEN_TITLE });
  await rejected("别的设备已经转成富文本", () => {
    db.prepare("UPDATE notes SET content = '{\"type\":\"doc\",\"content\":[]}', contentFormat = 'tiptap-json', version = version + 1 WHERE id = ?").run(NOTE);
  }, { baseTitle: SEEN_TITLE });
  await rejected("同时提交了旧正文", () => {}, { baseTitle: SEEN_TITLE, content: "旧正文", contentText: "旧正文" });
  await rejected("标题基线不是文字", () => {}, { baseTitle: null });
});

test("DCC-002: the body typed after a title edit still reaches the stored note", async () => {
  // 版本号没有冲突的普通标题保存：客户端总会带上 contentFormat。
  resetNote();
  yjs.yJoin(NOTE, OWNER);
  assert.equal((await saveTitle({})).status, 200);
  typeBody("改完标题才写的正文");
  yjs.yFlush(NOTE);
  assert.equal(stored().content, "改完标题才写的正文", "其他设备、搜索和导出读的都是这一份");
  assert.equal(stored().title, NEW_TITLE);

  // 在目录树里改名，同样不能把打开着的正文挡在外面。
  resetNote();
  typeBody("改名前，");
  const renamed = await renameInTree();
  assert.equal(renamed.status, 200, await renamed.clone().text());
  typeBody("改名后");
  yjs.yFlush(NOTE);
  assert.equal(stored().content, "改名前，改名后");
  assert.equal(stored().title, NEW_TITLE);

  // 格式被换掉以后，旧房间里的 Markdown 不能写进转换后的笔记。
  resetNote();
  yjs.yJoin(NOTE, OWNER);
  assert.equal((await saveTitle({ contentFormat: "tiptap-json" })).status, 200);
  const converted = stored();
  typeBody("旧房间里的 Markdown");
  yjs.yFlush(NOTE);
  assert.deepEqual(stored(), converted);
});

/** 用真实的 WebSocket 打开这篇笔记，收集服务端发来的消息。 */
async function openNoteSocket(t: test.TestContext) {
  const { signLoginToken } = await import("../src/lib/auth-security.js");
  const realtime = await import("../src/services/realtime.js");
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as { port: number };
  // 心跳定时器没有对外的关闭入口，记下来自己清，否则测试进程退不出去。
  const heartbeat = t.mock.method(globalThis, "setInterval");
  realtime.attachRealtimeServer(server as unknown as import("node:http").Server);
  const timers = heartbeat.mock.calls.map((call) => call.result);
  heartbeat.mock.restore();
  const token = signLoginToken({ userId: OWNER, username: OWNER, tokenVersion: 0 });
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  t.after(async () => {
    socket.close();
    for (const timer of timers) clearInterval(timer);
    await realtime.shutdownRealtime();
    server.close();
  });

  const received: any[] = [];
  const next = async (type: string) => {
    for (let waited = 0; waited < 3000; waited += 20) {
      const found = received.find((message) => message.type === type);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`没有收到 ${type}，实际收到 ${JSON.stringify(received.map((message) => message.type))}`);
  };
  socket.on("message", (raw) => received.push(JSON.parse(String(raw))));
  await next("connected");
  socket.send(JSON.stringify({ type: "subscribe", room: `note:${NOTE}` }));
  await next("presence");
  return { received, next, socket };
}

test("DCC-001: an open page is told which version its collaborative text was stored as", async (t) => {
  resetNote();
  const { received, next, socket } = await openNoteSocket(t);
  socket.send(JSON.stringify({ type: "y:join", noteId: NOTE }));
  // 正文在别处被改时由服务端并进共享文档，页面看到这个标记就不用自己重写。
  assert.equal((await next("y:sync")).followsNotes, true);

  typeBody("协同正文");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(received.some((message) => message.type === "y:persisted"), false, "还没写进 notes 就不能说存好了");

  yjs.yFlush(NOTE);
  assert.equal(stored().content, "协同正文");
  const { updatedAt } = db.prepare("SELECT updatedAt FROM notes WHERE id = ?").get(NOTE) as { updatedAt: string };
  assert.deepEqual(await next("y:persisted"), { type: "y:persisted", noteId: NOTE, version: stored().version, updatedAt });

  // 没有新内容时不重复通知。
  yjs.yFlush(NOTE);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(received.filter((message) => message.type === "y:persisted").length, 1);
});

test("DCC-004: renaming in the directory tells the open editor its new title and version", async (t) => {
  resetNote();
  const { received, next } = await openNoteSocket(t);

  // 没有编辑权限的人改不了名，也不该惊动打开着的编辑器。
  assert.equal((await renameInTree(VIEWER)).status, 403);
  assert.equal(stored().title, SEEN_TITLE);

  db.prepare("INSERT INTO favorites (userId, noteId) VALUES (?, ?)").run(OWNER, NOTE);
  assert.equal((await renameInTree()).status, 200);
  const { version } = stored();
  assert.equal(version, 2);
  const updated = await next("note:updated");
  assert.deepEqual([updated.noteId, updated.title, updated.version], [NOTE, NEW_TITLE, version]);
  // 列表、标签页以及同账号没打开这篇笔记的设备看这一条。
  const listed = await next("note:list-updated");
  assert.deepEqual([listed.note.id, listed.note.title, listed.note.version], [NOTE, NEW_TITLE, version]);
  assert.deepEqual([listed.note.isFavorite, listed.note.isLocked], [1, 0], "星标和锁定标记不能因为改名被抹掉");
  assert.equal(received.filter((message) => message.type === "note:updated").length, 1);
});

test("DCC-006: renaming a note under a password-protected folder never broadcasts its title or text", async (t) => {
  resetNote();
  db.prepare("UPDATE notes SET contentText = '加密目录里的正文' WHERE id = ?").run(NOTE);
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion) VALUES ('title-book', 'unused', 1)").run();
  t.after(() => { db.prepare("DELETE FROM notebook_passwords WHERE notebookId = 'title-book'").run(); });
  const { received, next } = await openNoteSocket(t);

  assert.equal((await renameInTree()).status, 200);
  // 同账号没解锁目录的页面也连着：只说版本变了，打开着的编辑器带着解锁凭证自己去读。
  const updated = await next("note:updated");
  assert.equal(updated.version, stored().version);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const wire = JSON.stringify(received);
  assert.equal(wire.includes(NEW_TITLE) || wire.includes("加密目录里的正文"), false, wire);
  assert.equal(received.some((message) => message.type === "note:list-updated"), false);
});

test("DCC-006: a matching base title never bypasses write permission or the note lock", async () => {
  resetNote();
  typeBody("协同正文");
  yjs.yFlush(NOTE);
  const before = stored();

  for (const userId of [VIEWER, STRANGER]) {
    const response = await saveTitle({ baseTitle: SEEN_TITLE }, userId);
    assert.equal(response.status, 403, userId);
    assert.deepEqual(stored(), before, userId);
  }

  db.prepare("UPDATE notes SET isLocked = 1 WHERE id = ?").run(NOTE);
  const locked = await saveTitle({ baseTitle: SEEN_TITLE });
  assert.equal(locked.status, 403);
  assert.equal((await locked.json() as any).code, "NOTE_LOCKED");
  assert.deepEqual(stored(), before);
});
