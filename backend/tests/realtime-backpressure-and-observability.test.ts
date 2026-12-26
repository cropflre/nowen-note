import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import {
  EPHEMERAL_DROP_BUFFERED_BYTES,
  MAX_WS_BUFFERED_BYTES,
  MAX_WS_PENDING_BYTES,
  evaluateRealtimeBackpressure,
} from "../src/services/realtime.js";
import {
  getRuntimeObservabilitySnapshot,
  recordSlowRequest,
  resetRuntimeObservabilityForTests,
} from "../src/services/runtime-observability.js";

test("E10 realtime backpressure drops ephemeral frames above 256KiB and closes stalled sockets above 4MiB", () => {
  const cursor = { type: "presence", noteId: "n", cursorUpdate: {} } as const;
  const people = { type: "presence", noteId: "n", users: [] } as const;
  assert.equal(evaluateRealtimeBackpressure(0, { type: "y:awareness" }), "send");
  for (const msg of [{ type: "y:awareness" }, { type: "pong" }, cursor] as const) {
    assert.equal(evaluateRealtimeBackpressure(EPHEMERAL_DROP_BUFFERED_BYTES + 1, msg), "drop_ephemeral", msg.type);
  }
  // Real document edits must NOT be dropped between 256KiB and 4MiB, nor the list of people on the note:
  // nothing sends it again until someone comes or goes.
  for (const msg of [{ type: "y:update" }, { type: "y:ack" }, people] as const) {
    assert.equal(evaluateRealtimeBackpressure(EPHEMERAL_DROP_BUFFERED_BYTES + 1, msg), "send", msg.type);
  }
  // Any frame above 4MiB closes the stalled socket so server RSS stays bounded
  assert.equal(evaluateRealtimeBackpressure(MAX_WS_BUFFERED_BYTES + 1, { type: "y:update" }), "close_stalled");
  assert.equal(evaluateRealtimeBackpressure(MAX_WS_BUFFERED_BYTES + 1, { type: "y:awareness" }), "close_stalled");
});

test("a requested whole document on its way is no backlog, what waits behind it is", () => {
  const document = 20 * 1024 * 1024;
  assert.equal(evaluateRealtimeBackpressure(document, { type: "y:awareness" }, 0), "send");
  assert.equal(evaluateRealtimeBackpressure(document, { type: "y:awareness" }, EPHEMERAL_DROP_BUFFERED_BYTES + 1), "drop_ephemeral");
  assert.equal(evaluateRealtimeBackpressure(document, { type: "y:update" }, MAX_WS_BUFFERED_BYTES + 1), "close_stalled");
  // Once the document has arrived, what was sent since no longer counts.
  assert.equal(evaluateRealtimeBackpressure(0, { type: "y:update" }, document), "send");
  // Asking again and again without reading has a limit as well.
  assert.equal(evaluateRealtimeBackpressure(MAX_WS_PENDING_BYTES + 1, { type: "y:sync" }, 0), "close_stalled");
});

test("E11 the event loop delay is measured on request, and many readers share one measurement", async () => {
  // 第一次读就要量得到眼前的卡顿。
  const readings = Array.from({ length: 20 }, () => getRuntimeObservabilitySnapshot());
  assert.equal(new Set(readings).size, 1);
  setTimeout(() => { const until = performance.now() + 300; while (performance.now() < until); }, 100);
  const blocked = (await readings[0]).eventLoopDelayMs;
  assert.ok(blocked.max >= 200, JSON.stringify(blocked));

  // 采样间隔本身不是延迟，空闲时应接近 0。机器忙时单次会偏高，几次里有一次对就行。
  const idle: number[] = [];
  while (idle.length < 5 && !idle.some((p50) => p50 < 8)) idle.push((await getRuntimeObservabilitySnapshot()).eventLoopDelayMs.p50);
  assert.ok(idle.some((p50) => p50 < 8), String(idle));
});

test("E11 runtime observability redacts query params and enforces admin-only access on /runtime", async () => {
  resetRuntimeObservabilityForTests();
  recordSlowRequest({
    method: "GET",
    route: "/api/notes/550e8400-e29b-41d4-a716-446655440000?token=topsecret&q=private-body",
    status: 200,
    durationMs: 742,
    requestId: "req-slow-1",
  });
  recordSlowRequest({
    method: "GET",
    route: "/api/notes/fast",
    status: 200,
    durationMs: 12,
    requestId: "req-fast-1",
  });

  const snap = await getRuntimeObservabilitySnapshot();
  assert.equal(snap.slowRequests.totalCount, 1);
  assert.equal(snap.slowRequests.recent.length, 1);
  const serialized = JSON.stringify(snap);
  assert.equal(serialized.includes("topsecret"), false);
  assert.equal(serialized.includes("private-body"), false);
  assert.equal(serialized.includes("550e8400-e29b-41d4-a716-446655440000"), false);

  const [{ getDb }, { default: diagnosticsRouter }] = await Promise.all([
    import("../src/db/schema.js"),
    import("../src/routes/system-diagnostics.js"),
  ]);
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO users (id, username, passwordHash, role) VALUES (?, ?, ?, ?)").run(
    "obs-admin", "obs-admin", "h", "admin",
  );
  db.prepare("INSERT OR REPLACE INTO users (id, username, passwordHash, role) VALUES (?, ?, ?, ?)").run(
    "obs-member", "obs-member", "h", "user",
  );

  const app = new Hono();
  app.route("/api/system-diagnostics", diagnosticsRouter);

  const denied = await app.request("http://localhost/api/system-diagnostics/runtime", {
    headers: { "X-User-Id": "obs-member" },
  });
  assert.equal(denied.status, 403);

  const ok = await app.request("http://localhost/api/system-diagnostics/runtime", {
    headers: { "X-User-Id": "obs-admin" },
  });
  assert.equal(ok.status, 200);
  const body = await ok.json() as Awaited<ReturnType<typeof getRuntimeObservabilitySnapshot>>;
  assert.equal(typeof body.memory.rssMB, "number");
  assert.equal(typeof body.eventLoopDelayMs.p95, "number");
  assert.equal(typeof body.thumbnails.concurrency, "number");
  assert.equal(body.slowRequests.totalCount, 1);
});
