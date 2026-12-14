import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import WebSocket from "ws";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-color-mark-realtime-"));
process.env.DB_PATH = path.join(tmpDir, "notes.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.JWT_SECRET = "color-mark-realtime-test-secret-2026-12";

const load = createRequire(path.resolve(__dirname, "../package.json"));

test("PUT /api/notes/:id persists colorMark, broadcasts it in note:list-updated, and enforces canEdit", async (t) => {
  const schema = load("./src/db/schema.ts") as typeof import("../src/db/schema");
  const auth = load("./src/lib/auth-security.ts") as typeof import("../src/lib/auth-security");
  const ktMigration = load("./src/db/knowledgeTreeMigration.ts") as typeof import("../src/db/knowledgeTreeMigration");
  const guard = load("./src/middleware/knowledgeCapabilityGuard.ts") as typeof import("../src/middleware/knowledgeCapabilityGuard");
  const notesRoute = load("./src/routes/notes.ts") as typeof import("../src/routes/notes");
  const realtime = load("./src/services/realtime.ts") as typeof import("../src/services/realtime");

  const db = schema.getDb();
  ktMigration.ensureKnowledgeTreeTables(db);

  const ownerId = "00000000-0000-4000-8000-000000000001";
  const viewerId = "00000000-0000-4000-8000-000000000002";
  const notebookId = "10000000-0000-4000-8000-000000000001";
  const noteId = "20000000-0000-4000-8000-000000000001";
  const notebookNodeId = "30000000-0000-4000-8000-000000000001";
  const noteNodeId = "30000000-0000-4000-8000-000000000002";

  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(ownerId, "owner", "hash");
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(viewerId, "viewer", "hash");
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, ?)").run(notebookId, ownerId, "Folder");
  db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(noteId, ownerId, notebookId, "Color Note", "# Color", "Color", "markdown", 1);
  db.prepare("INSERT INTO notebook_members (notebookId, userId, role) VALUES (?, ?, ?)").run(notebookId, viewerId, "viewer");

  const ownerToken = auth.signLoginToken({ userId: ownerId, username: "owner", tokenVersion: 0 });
  const app = new Hono();
  app.use("/api/notes/*", guard.enforceKnowledgeNoteCapabilities);
  app.use("/api/notes", guard.enforceKnowledgeNoteCapabilities);
  app.route("/api/notes", notesRoute.default);

  const httpServer = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => httpServer.once("listening", resolve));
  const address = httpServer.address();
  assert.ok(address && typeof address !== "string");
  const serverUrl = `http://127.0.0.1:${address.port}`;

  const timers: NodeJS.Timeout[] = [];
  const origSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const timer = origSetInterval(...args);
    timers.push(timer);
    return timer;
  }) as typeof setInterval;
  try {
    realtime.attachRealtimeServer(httpServer as unknown as import("http").Server);
  } finally {
    globalThis.setInterval = origSetInterval;
  }

  const messages: Array<Record<string, any>> = [];
  const socket = new WebSocket(`${serverUrl.replace(/^http/, "ws")}/ws?token=${encodeURIComponent(ownerToken)}`);
  await new Promise<void>((resolve, reject) => {
    socket.on("message", (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, any>;
      messages.push(msg);
      if (msg.type === "connected") resolve();
    });
    socket.on("error", reject);
  });

  t.after(async () => {
    try { socket.close(); } catch {}
    for (const timer of timers) clearInterval(timer);
    await realtime.shutdownRealtime().catch(() => undefined);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    schema.closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const waitForMessage = async (predicate: (msg: Record<string, any>) => boolean) => {
    const deadline = Date.now() + 2000;
    for (;;) {
      const found = messages.find(predicate);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for message; got ${JSON.stringify(messages)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  // Viewer cannot mutate colorMark (capability guard must deny with 403)
  const viewerRes = await fetch(`${serverUrl}/api/notes/${noteId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": viewerId },
    body: JSON.stringify({ colorMark: "red" }),
  });
  assert.equal(viewerRes.status, 403);
  const viewerBody = await viewerRes.json() as { code?: string };
  assert.equal(viewerBody.code, "KNOWLEDGE_CAPABILITY_FORBIDDEN");

  // Owner sets colorMark to red
  const setRes = await fetch(`${serverUrl}/api/notes/${noteId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": ownerId },
    body: JSON.stringify({ colorMark: "red" }),
  });
  assert.equal(setRes.status, 200);
  const setBody = await setRes.json() as { colorMark?: string | null; version?: number };
  assert.equal(setBody.colorMark, "red");
  assert.equal(setBody.version, 2);

  const setListEvent = await waitForMessage((msg) => msg.type === "note:list-updated" && msg.note?.version === 2);
  assert.equal(setListEvent.note?.colorMark, "red");

  // GET detail, GET slim, and GET list all return persisted colorMark
  const detailRes = await fetch(`${serverUrl}/api/notes/${noteId}`, { headers: { "X-User-Id": ownerId } });
  assert.equal(detailRes.status, 200);
  assert.equal((await detailRes.json() as { colorMark?: string | null }).colorMark, "red");

  const slimRes = await fetch(`${serverUrl}/api/notes/${noteId}?slim=1`, { headers: { "X-User-Id": ownerId } });
  assert.equal(slimRes.status, 200);
  assert.equal((await slimRes.json() as { colorMark?: string | null }).colorMark, "red");

  const listRes = await fetch(`${serverUrl}/api/notes?notebookId=${notebookId}`, { headers: { "X-User-Id": ownerId } });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json() as Array<{ id: string; colorMark?: string | null }>;
  assert.equal(listBody.find((item) => item.id === noteId)?.colorMark, "red");

  // Clearing colorMark broadcasts explicit null
  const clearRes = await fetch(`${serverUrl}/api/notes/${noteId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": ownerId },
    body: JSON.stringify({ colorMark: null }),
  });
  assert.equal(clearRes.status, 200);
  assert.equal((await clearRes.json() as { colorMark?: string | null }).colorMark, null);

  const clearListEvent = await waitForMessage((msg) => msg.type === "note:list-updated" && msg.note?.version === 3);
  assert.equal(clearListEvent.note?.colorMark, null);
});
