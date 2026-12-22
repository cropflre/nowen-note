import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import WebSocket from "ws";

// 实时连接只带登录凭证，服务端分不清哪个页面解锁过目录。
// 这里用真实的 HTTP 保存和真实的 WebSocket 验证：加密码目录里的标题和正文不会推给任何连接。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-locked-realtime-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.JWT_SECRET = "locked-folder-realtime-test-secret-2026-12";

const OWNER = "locked-owner";
const STRANGER = "locked-stranger";
const SECRET = "locked-note";
const OPEN = "open-note";
const SECRET_TITLE = "机密标题";
const SECRET_BODY = "机密正文";

let db: any;
let closeDb: () => void;
let app: Hono;
let realtime: typeof import("../src/services/realtime.js");
let unlockToken = "";
let port = 0;
let stopServer: () => Promise<void>;

test.before(async () => {
  const schema = await import("../src/db/schema.js");
  db = schema.getDb();
  closeDb = schema.closeDb;
  realtime = await import("../src/services/realtime.js");
  const { signFolderUnlockToken } = await import("../src/lib/knowledgeTreePasswordAccess.js");
  for (const id of [OWNER, STRANGER]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  }
  // 密码加在上级目录，笔记放在它的子目录里：任一上级加了密码都要拦住。
  db.prepare(`INSERT INTO notebooks (id, userId, parentId, name) VALUES
    ('locked-book', ?, NULL, '加密码的目录'), ('locked-child', ?, 'locked-book', '子目录'), ('open-book', ?, NULL, '普通目录')`)
    .run(OWNER, OWNER, OWNER);
  db.prepare("INSERT INTO notebook_passwords (notebookId, passwordHash, passwordVersion) VALUES ('locked-book', 'unused', 1)").run();
  const folder = db.prepare("SELECT id FROM knowledge_tree_nodes WHERE resourceType = 'notebook' AND resourceId = 'locked-book'").get() as { id: string };
  unlockToken = signFolderUnlockToken({ userId: OWNER, nodeId: folder.id, notebookId: "locked-book", passwordVersion: 1 });

  app = new Hono();
  app.route("/notes", (await import("../src/routes/notes.js")).default);
  app.route("/tree", (await import("../src/routes/knowledge-tree.js")).default);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  port = (server.address() as { port: number }).port;
  // 心跳定时器没有对外的关闭入口，记下来自己清，否则测试进程退不出去。
  const timers: NodeJS.Timeout[] = [];
  const nativeSetInterval = globalThis.setInterval;
  (globalThis as any).setInterval = (...args: Parameters<typeof setInterval>) => {
    const timer = nativeSetInterval(...args);
    timers.push(timer);
    return timer;
  };
  realtime.attachRealtimeServer(server as unknown as import("node:http").Server);
  globalThis.setInterval = nativeSetInterval;
  stopServer = async () => {
    for (const timer of timers) clearInterval(timer);
    await realtime.shutdownRealtime();
    server.close();
  };
});

test.after(async () => {
  await stopServer?.();
  try { closeDb?.(); } catch { /* 进程即将退出 */ }
  fs.rmSync(directory, { recursive: true, force: true });
});

function resetNotes(): void {
  for (const table of ["note_versions", "favorites", "notes"]) db.prepare(`DELETE FROM ${table}`).run();
  const insert = db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version)
    VALUES (?, ?, ?, ?, ?, ?, 'markdown', 1)`);
  insert.run(SECRET, OWNER, "locked-child", SECRET_TITLE, SECRET_BODY, SECRET_BODY);
  insert.run(OPEN, OWNER, "open-book", "普通标题", "普通正文", "普通正文");
}

/** 一个开着的页面：真实 WebSocket，可选地打开某篇笔记。 */
async function openPage(t: test.TestContext, userId: string, noteId?: string) {
  const { signLoginToken } = await import("../src/lib/auth-security.js");
  const token = signLoginToken({ userId, username: userId, tokenVersion: 0 });
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  t.after(() => { socket.close(); });
  const received: any[] = [];
  socket.on("message", (raw) => received.push(JSON.parse(String(raw))));
  const next = async (...types: string[]) => {
    for (let waited = 0; waited < 3000; waited += 20) {
      const found = received.find((message) => types.includes(message.type));
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`没有收到 ${types.join(" / ")}，实际收到 ${JSON.stringify(received.map((message) => message.type))}`);
  };
  await next("connected");
  if (noteId) {
    socket.send(JSON.stringify({ type: "subscribe", room: `note:${noteId}` }));
    await next(userId === STRANGER ? "error" : "presence");
  }
  received.length = 0;
  return { received, next };
}

/** 等消息都到齐再看：断言「没有收到」之前必须先让它们有机会到达。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

function save(noteId: string, patch: Record<string, unknown>): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/notes/${noteId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": OWNER, "X-Folder-Unlock-Tokens": unlockToken },
    body: JSON.stringify(patch),
  });
}

const version = (noteId: string) => (db.prepare("SELECT version FROM notes WHERE id = ?").get(noteId) as { version: number }).version;

function assertNoSecret(label: string, received: any[]): void {
  const wire = JSON.stringify(received);
  assert.equal(wire.includes("机密"), false, `${label}：${wire}`);
}

test("DCC-006: saving a note under a password-protected folder sends its title and text to no connection", async (t) => {
  resetNotes();
  const editor = await openPage(t, OWNER, SECRET);
  const elsewhere = await openPage(t, OWNER);
  const pages = [["打开着这篇笔记的页面", editor], ["没解锁的页面", elsewhere]] as const;

  const steps: Array<[string, () => Promise<Response>]> = [
    ["保存正文和标题", () => save(SECRET, { title: "机密标题二", content: "机密正文二", contentText: "机密正文二", contentFormat: "markdown", version: version(SECRET) })],
    ["只改置顶", () => save(SECRET, { isPinned: 1 })],
    ["移入回收站", () => save(SECRET, { isTrashed: 1 })],
  ];
  for (const [label, run] of steps) {
    for (const [, page] of pages) page.received.length = 0;
    const response = await run();
    assert.equal(response.status, 200, `${label}：${await response.clone().text()}`);
    const listed = await elsewhere.next("note:list-updated", "note:list-stale");
    await settle();
    for (const [who, page] of pages) assertNoSecret(`${label} · ${who}`, page.received);
    // 已发布的客户端会把缺少的标题写成空，所以不能发一条缺字段的 note:list-updated；
    // 换一个类型，只说哪篇笔记变到了哪个版本，解锁过的页面自己带着凭证重读。
    assert.deepEqual([listed.type, listed.noteId, listed.version], ["note:list-stale", SECRET, version(SECRET)], label);
    if (label === "移入回收站") continue;
    const updated = editor.received.find((message) => message.type === "note:updated");
    assert.equal(updated?.version, version(SECRET), `${label}：打开着的编辑器要知道该重读`);
  }
});

test("DCC-006: every broadcast that carries note text drops it for password-protected folders", async (t) => {
  resetNotes();
  const editor = await openPage(t, OWNER, SECRET);
  const elsewhere = await openPage(t, OWNER);
  const text = { title: SECRET_TITLE, contentText: SECRET_BODY };

  // 块编辑、拆分、历史恢复、同步推送等入口都从这两个出口发出。
  realtime.broadcastNoteUpdated(SECRET, {
    version: 7, updatedAt: "2026-12-22 00:00:00", actorUserId: OWNER, rebasedFromVersion: 6, ...text,
  });
  realtime.broadcastToUser(OWNER, {
    type: "note:list-updated", note: { id: SECRET, version: 7, ...text }, actorUserId: OWNER, actorConnectionId: null,
  } as never);
  const updated = await editor.next("note:updated");
  assert.deepEqual([updated.version, updated.rebasedFromVersion, updated.actorUserId], [7, 6, OWNER]);
  await settle();
  assertNoSecret("打开着这篇笔记的页面", editor.received);
  assertNoSecret("没解锁的页面", elsewhere.received);
  assert.deepEqual(elsewhere.received.map((message) => message.type), ["note:list-stale"]);

  // 图标消息不含标题和正文，不能连图标更新一起拦掉。
  realtime.broadcastToUser(OWNER, {
    type: "note:list-updated", note: { id: SECRET, icon: "📌" }, actorUserId: OWNER, actorConnectionId: null,
  } as never);
  const icon = await elsewhere.next("note:list-updated");
  assert.deepEqual(icon.note, { id: SECRET, icon: "📌" });

  // 判断不了有没有密码时按加了密码处理，也不能抛错：写入已经提交，保存请求不该因此失败。
  elsewhere.received.length = 0;
  db.exec("ALTER TABLE notebook_passwords RENAME TO notebook_passwords_unreadable");
  try {
    realtime.broadcastToUser(OWNER, {
      type: "note:list-updated", note: { id: SECRET, version: 8, ...text }, actorUserId: OWNER, actorConnectionId: null,
    } as never);
  } finally {
    db.exec("ALTER TABLE notebook_passwords_unreadable RENAME TO notebook_passwords");
  }
  assert.equal((await elsewhere.next("note:list-updated", "note:list-stale")).type, "note:list-stale");
  assertNoSecret("判断失败时", elsewhere.received);
});

test("DCC-006: notes outside password-protected folders keep updating titles live, and strangers receive nothing", async (t) => {
  resetNotes();
  const editor = await openPage(t, OWNER, OPEN);
  const list = await openPage(t, OWNER);
  const stranger = await openPage(t, STRANGER, OPEN);
  const strangerOnSecret = await openPage(t, STRANGER, SECRET);

  const response = await save(OPEN, { title: "新的普通标题", content: "新的普通正文", contentText: "新的普通正文", contentFormat: "markdown", version: 1 });
  assert.equal(response.status, 200, await response.clone().text());
  const updated = await editor.next("note:updated");
  assert.deepEqual([updated.title, updated.version], ["新的普通标题", version(OPEN)]);
  const listed = await list.next("note:list-updated");
  assert.deepEqual([listed.note.id, listed.note.title, listed.note.version], [OPEN, "新的普通标题", version(OPEN)]);
  assert.match(listed.note.contentText, /新的普通正文/);
  assert.equal(list.received.some((message) => message.type === "note:list-stale"), false);

  assert.equal((await save(SECRET, { isPinned: 1 })).status, 200);
  await settle();
  assert.deepEqual([stranger.received, strangerOnSecret.received], [[], []], "没有权限的用户收不到任何消息");
});
