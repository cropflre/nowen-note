import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-task-request-id-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;

let db: Database.Database;
let closeDb: () => void;
let app: Hono;

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const schema = await import("../src/db/schema.js");
  db = schema.getDb();
  closeDb = schema.closeDb;
  for (const user of ["owner", "member", "stranger"]) {
    db.prepare("INSERT INTO users (id,username,passwordHash) VALUES (?,?,'hash')").run(user, user);
  }
  for (const id of ["team", "other-team", "no-tasks"]) {
    db.prepare("INSERT INTO workspaces (id,name,ownerId) VALUES (?,?,'owner')").run(id, id);
    db.prepare("INSERT INTO workspace_members (workspaceId,userId,role) VALUES (?,'owner','owner')").run(id);
    db.prepare("INSERT INTO workspace_members (workspaceId,userId,role) VALUES (?,'member','editor')").run(id);
  }
  db.prepare("UPDATE workspaces SET enabledFeatures = ? WHERE id = 'no-tasks'").run(JSON.stringify({ tasks: false }));
  const { automationEventCaptureMiddleware } = await import("../src/automation/eventCapture.js");
  app = new Hono();
  app.use("/api/*", automationEventCaptureMiddleware);
  app.route("/api/tasks", (await import("../src/routes/tasks.js")).default);
});

test.after(() => {
  closeDb?.();
  fs.rmSync(directory, { recursive: true, force: true });
});

async function create(body: Record<string, unknown>, { user = "owner", workspaceId }: { user?: string; workspaceId?: string } = {}) {
  const response = await app.request(`/api/tasks${workspaceId ? `?workspaceId=${workspaceId}` : ""}`, {
    method: "POST",
    headers: { "X-User-Id": user, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}
const countTasks = (title: string) => (db.prepare("SELECT COUNT(*) AS count FROM tasks WHERE title = ?").get(title) as { count: number }).count;
const countCreatedEvents = (taskId: string) => (db.prepare(
  "SELECT COUNT(*) AS count FROM automation_events WHERE type = 'task.created' AND resourceId = ?",
).get(taskId) as { count: number }).count;

test("repeating a creation with the same request id returns the first task instead of adding another", async () => {
  const requestId = randomUUID();
  const first = await create({ requestId, title: "Draft the plan", startDate: "2026-12-14", dueDate: "2026-12-15" });
  assert.equal(first.status, 201);
  assert.equal(first.body.id, requestId);
  db.prepare("UPDATE tasks SET isCompleted = 1, status = 'done' WHERE id = ?").run(requestId);

  // The client lost the first response and sends the request again; progress made meanwhile must survive.
  const replay = await create({ requestId, title: "Draft the plan", startDate: "2027-01-01", dueDate: "2027-01-02" });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, requestId);
  assert.equal(replay.body.isCompleted, 1);
  assert.equal(replay.body.startDate, "2026-12-14");
  assert.equal(countTasks("Draft the plan"), 1);
  assert.equal(countCreatedEvents(requestId), 1);
});

test("creations without a request id stay independent", async () => {
  const [first, second] = [await create({ title: "Same title" }), await create({ title: "Same title" })];
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.id, second.body.id);
  assert.equal(countCreatedEvents(first.body.id), 1);
});

test("a malformed request id is rejected", async () => {
  for (const requestId of ["", "task-1", 7, null, `${randomUUID()}x`]) {
    const result = await create({ requestId, title: "Malformed request" });
    assert.equal(result.status, 400, String(requestId));
    assert.equal(result.body.code, "INVALID_REQUEST_ID");
  }
  assert.equal(countTasks("Malformed request"), 0);
});

test("a request id used by someone else or in another space is refused without showing that task", async () => {
  const personal = randomUUID();
  await create({ requestId: personal, title: "Owner only secret" });
  const shared = randomUUID();
  await create({ requestId: shared, title: "Team secret" }, { workspaceId: "team" });

  for (const [requestId, options] of [
    [personal, { user: "stranger" }],
    [personal, { workspaceId: "team" }],
    [shared, {}],
    [shared, { workspaceId: "other-team" }],
    [shared, { user: "member", workspaceId: "team" }],
  ] as const) {
    const result = await create({ requestId, title: "Reused id" }, options);
    assert.equal(result.status, 409, JSON.stringify(options));
    assert.equal(result.body.code, "REQUEST_ID_CONFLICT");
    assert.doesNotMatch(JSON.stringify(result.body), /secret/i);
  }
  assert.equal(countTasks("Reused id"), 0);
});

test("a deleted task is not revived by a late retry", async () => {
  const requestId = randomUUID();
  await create({ requestId, title: "Deleted soon" });
  const removed = await app.request(`/api/tasks/${requestId}`, { method: "DELETE", headers: { "X-User-Id": "owner" } });
  assert.equal(removed.status, 200);
  // Other devices ignore changes to a deleted id, so a task reusing it would never reach them.
  const retry = await create({ requestId, title: "Deleted soon" });
  assert.equal(retry.status, 409);
  assert.equal(retry.body.code, "TASK_DELETED");
  assert.equal(countTasks("Deleted soon"), 0);
});

test("creating and repeating both need task access to the space", async () => {
  const requestId = randomUUID();
  const outsider = await create({ requestId, title: "No access" }, { user: "stranger", workspaceId: "team" });
  assert.equal(outsider.status, 403);
  const disabled = await create({ requestId, title: "No access" }, { workspaceId: "no-tasks" });
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.code, "FEATURE_DISABLED");
  assert.equal(countTasks("No access"), 0);

  await create({ requestId, title: "Member task" }, { user: "member", workspaceId: "team" });
  db.prepare("DELETE FROM workspace_members WHERE workspaceId = 'team' AND userId = 'member'").run();
  const removedMember = await create({ requestId, title: "Member task" }, { user: "member", workspaceId: "team" });
  assert.equal(removedMember.status, 403);
  assert.equal(removedMember.body.title, undefined);
});

test("siblings keep the order given by the client", async () => {
  const parent = (await create({ title: "Ordered parent" })).body.id;
  for (const [index, title] of ["first", "second", "third"].entries()) {
    const created = await create({ title, parentId: parent, sortOrder: index });
    assert.equal(created.body.sortOrder, index);
  }
  const response = await app.request("/api/tasks", { headers: { "X-User-Id": "owner" } });
  const titles = (await response.json() as Array<{ parentId: string | null; title: string }>).filter((task) => task.parentId === parent).map((task) => task.title);
  assert.deepEqual(titles, ["first", "second", "third"]);
  for (const sortOrder of ["2", 1.5, null, undefined]) {
    assert.equal((await create({ title: "Unordered", sortOrder })).body.sortOrder, 0);
  }
});
