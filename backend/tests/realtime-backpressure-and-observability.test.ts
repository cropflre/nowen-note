import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import {
  EPHEMERAL_DROP_BUFFERED_BYTES,
  MAX_WS_BUFFERED_BYTES,
  evaluateRealtimeBackpressure,
} from "../src/services/realtime.js";
import {
  getRuntimeObservabilitySnapshot,
  recordSlowRequest,
  resetRuntimeObservabilityForTests,
} from "../src/services/runtime-observability.js";

test("E10 realtime backpressure drops ephemeral frames above 256KiB and closes stalled sockets above 4MiB", () => {
  assert.equal(evaluateRealtimeBackpressure(0, "y:awareness"), "send");
  assert.equal(evaluateRealtimeBackpressure(EPHEMERAL_DROP_BUFFERED_BYTES + 1, "y:awareness"), "drop_ephemeral");
  assert.equal(evaluateRealtimeBackpressure(EPHEMERAL_DROP_BUFFERED_BYTES + 1, "presence"), "drop_ephemeral");
  assert.equal(evaluateRealtimeBackpressure(EPHEMERAL_DROP_BUFFERED_BYTES + 1, "pong"), "drop_ephemeral");
  // Real document edits must NOT be dropped between 256KiB and 4MiB
  assert.equal(evaluateRealtimeBackpressure(EPHEMERAL_DROP_BUFFERED_BYTES + 1, "y:update"), "send");
  assert.equal(evaluateRealtimeBackpressure(EPHEMERAL_DROP_BUFFERED_BYTES + 1, "y:ack"), "send");
  // Any frame above 4MiB closes the stalled socket so server RSS stays bounded
  assert.equal(evaluateRealtimeBackpressure(MAX_WS_BUFFERED_BYTES + 1, "y:update"), "close_stalled");
  assert.equal(evaluateRealtimeBackpressure(MAX_WS_BUFFERED_BYTES + 1, "y:awareness"), "close_stalled");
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

  const snap = getRuntimeObservabilitySnapshot();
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
  const body = await ok.json() as ReturnType<typeof getRuntimeObservabilitySnapshot>;
  assert.equal(typeof body.memory.rssMB, "number");
  assert.equal(typeof body.eventLoopDelayMs.p95, "number");
  assert.equal(typeof body.thumbnails.concurrency, "number");
  assert.equal(body.slowRequests.totalCount, 1);
});
