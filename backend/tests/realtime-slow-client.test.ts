import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import WebSocket from "ws";

// 用真实的 WebSocket 复现外网慢速连接：页面暂停收包，服务器要发的内容就压在发送缓冲里。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-slow-client-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;
process.env.JWT_SECRET = "slow-client-realtime-test-secret-2026-12";

const OWNER = "slow-owner";
const NOTE = "slow-note";
// 比系统自己的收发缓冲（几 MB）大得多，才能稳定地压在服务器的发送缓冲里。
const BODY = "长篇正文".repeat(2_500_000);

let closeDb: () => void;
let realtime: typeof import("../src/services/realtime.js");
let port = 0;
let stopServer: () => Promise<void>;

test.before(async () => {
  const schema = await import("../src/db/schema.js");
  const db = schema.getDb();
  closeDb = schema.closeDb;
  realtime = await import("../src/services/realtime.js");
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(OWNER, OWNER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('slow-book', ?, '目录')").run(OWNER);
  db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version)
    VALUES (?, ?, 'slow-book', '大篇笔记', ?, '摘要', 'markdown', 1)`).run(NOTE, OWNER, BODY);

  const server = serve({ fetch: new Hono().fetch, hostname: "127.0.0.1", port: 0 });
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, ready: () => boolean): Promise<void> {
  for (let waited = 0; waited < 10_000; waited += 20) {
    if (ready()) return;
    await pause(20);
  }
  throw new Error(`等不到：${what}`);
}

async function openPage(t: test.TestContext) {
  const { signLoginToken } = await import("../src/lib/auth-security.js");
  const token = signLoginToken({ userId: OWNER, username: OWNER, tokenVersion: 0 });
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  t.after(() => { socket.terminate(); });
  const page = { socket, received: [] as string[], closed: 0 };
  socket.on("message", (raw) => page.received.push((JSON.parse(String(raw)) as { type: string }).type));
  socket.on("close", (code) => { page.closed = code; });
  await until("连接成功", () => page.received.includes("connected"));
  socket.send(JSON.stringify({ type: "subscribe", room: `note:${NOTE}` }));
  await until("进入笔记", () => page.received.includes("presence"));
  page.received.length = 0;
  return page;
}

test("a slow connection keeps loading a long shared note while other devices type", async (t) => {
  const slow = await openPage(t);
  slow.socket.pause();
  slow.socket.send(JSON.stringify({ type: "y:join", noteId: NOTE }));
  await pause(500);

  // 整篇还在路上，别的设备已经在写：这些消息排在后面，不能因此把正在下载的页面断开。
  realtime.broadcastNoteUpdated(NOTE, { version: 2, updatedAt: "2026-12-26 00:00:00", actorUserId: OWNER });
  const other = await openPage(t);
  await pause(100);
  slow.socket.resume();
  await until("整篇内容", () => slow.received.includes("y:sync"));
  await until("排在后面的更新", () => slow.received.includes("note:updated") && slow.received.includes("presence"));
  assert.equal(slow.closed, 0);
  assert.equal(slow.socket.readyState, WebSocket.OPEN);
  assert.equal(other.closed, 0);
});

test("a connection that stops reading is closed once messages keep piling up behind the note", async (t) => {
  const stuck = await openPage(t);
  stuck.socket.pause();
  stuck.socket.send(JSON.stringify({ type: "y:join", noteId: NOTE }));
  await pause(500);
  const before = realtime.getRealtimeStats().backpressureClosed;
  const title = "x".repeat(1024 * 1024);
  for (let i = 0; i < 16; i += 1) {
    realtime.broadcastToUser(OWNER, {
      type: "note:list-updated", note: { id: "missing-note", version: i, title }, actorUserId: OWNER, actorConnectionId: null,
    } as never);
  }
  assert.equal(realtime.getRealtimeStats().backpressureClosed, before + 1);
});

test("a connection that keeps asking for the whole note without reading is closed", async (t) => {
  const greedy = await openPage(t);
  greedy.socket.pause();
  const before = realtime.getRealtimeStats().backpressureClosed;
  for (let i = 0; i < 4; i += 1) greedy.socket.send(JSON.stringify({ type: "y:join", noteId: NOTE }));
  await until("断开", () => realtime.getRealtimeStats().backpressureClosed === before + 1);
});
