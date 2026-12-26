import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-task-schedule-plans-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

const USER_A = "schedule-user-a";
const USER_B = "schedule-user-b";
let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;

async function requestJson(userId: string | null, method: string, url: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (userId) headers["X-User-Id"] = userId;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await app.request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

test.before(async () => {
  const [scheduleModule, tasksModule, schemaModule, migrationModule] = await Promise.all([
    import("../src/routes/task-schedule-plans"),
    import("../src/routes/tasks"),
    import("../src/db/schema"),
    import("../src/db/taskSchedulePlansMigration"),
  ]);
  app = new Hono();
  app.route("/task-schedule-plans", scheduleModule.default);
  app.route("/tasks", tasksModule.default);
  getDb = schemaModule.getDb;
  closeDb = schemaModule.closeDb;

  const db = getDb();
  migrationModule.taskSchedulePlansMigration.up(db);
  const insertUser = db.prepare(
    "INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)",
  );
  insertUser.run(USER_A, USER_A, "hash");
  insertUser.run(USER_B, USER_B, "hash");
});

test.beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM task_schedule_slot_completions").run();
  db.prepare("DELETE FROM task_schedule_plans").run();
  db.prepare("DELETE FROM tasks").run();
  db.prepare("DELETE FROM workspace_members").run();
  db.prepare("DELETE FROM workspaces").run();
});

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("supports all 8 schedule types, priority replacement, and merge overlays", async () => {
  // 1. Daily baseline (priority 10, replace)
  const daily = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Daily Base",
    scheduleType: "daily",
    applyMode: "replace",
    priority: 10,
    slots: [{ startTime: "07:30", endTime: "08:00", title: "Wake up & stretch" }],
  });
  assert.equal(daily.status, 201);

  // 2. Weekdays Mon-Fri (priority 20, replace -> overrides daily on Mon-Fri)
  const weekdays = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Mon-Fri Work",
    scheduleType: "weekdays",
    applyMode: "replace",
    priority: 20,
    slots: [
      { startTime: "09:00", endTime: "11:30", title: "Deep work", priority: 3 },
      { startTime: "17:30", endTime: "18:00", title: "Wrap up" },
    ],
  });
  assert.equal(weekdays.status, 201);

  // 3. Weekends Sat-Sun (priority 20, replace -> overrides daily on Sat-Sun)
  const weekends = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Weekend Plan",
    scheduleType: "weekends",
    applyMode: "replace",
    priority: 20,
    slots: [{ startTime: "10:00", endTime: "12:00", title: "Outdoor run" }],
  });
  assert.equal(weekends.status, 201);

  // 4. Monthly weekends: 1st weekend of March only (priority 40, replace)
  const monthlyWeekend = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "March 1st Weekend Cleanup",
    scheduleType: "monthly_weekends",
    applyMode: "replace",
    priority: 40,
    rule: { months: [3], weekOccurrences: [1] },
    slots: [{ startTime: "09:30", endTime: "11:00", title: "Deep house cleaning" }],
  });
  assert.equal(monthlyWeekend.status, 201);

  // 5. Monthly weekdays: last week Mon-Fri of March (priority 40, merge)
  const monthlyWeekday = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "March Month-End Sprint",
    scheduleType: "monthly_weekdays",
    applyMode: "merge",
    priority: 40,
    rule: { months: [3], weekOccurrences: [-1] },
    slots: [{ startTime: "16:00", endTime: "17:00", title: "Sprint review" }],
  });
  assert.equal(monthlyWeekday.status, 201);

  // 6. Custom weekly: every 2 weeks on Wed starting 2026-03-04 (merge, priority 30)
  const customWeekly = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Biweekly Sync",
    scheduleType: "custom_weekly",
    applyMode: "merge",
    priority: 30,
    rule: { weekdays: [3], weekInterval: 2, anchorDate: "2026-03-04" },
    slots: [{ startTime: "14:00", endTime: "14:45", title: "Biweekly architecture sync" }],
  });
  assert.equal(customWeekly.status, 201);

  // 7. Custom monthly: 15th + last day + 2nd Monday (merge, priority 45)
  const customMonthly = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Monthly Ritual",
    scheduleType: "custom_monthly",
    applyMode: "merge",
    priority: 45,
    rule: {
      monthDays: [15],
      includeLastDay: true,
      nthWeekdays: [{ nth: 2, weekday: 1 }],
    },
    slots: [{ startTime: "20:00", endTime: null, title: "Finance & habit audit" }],
  });
  assert.equal(customMonthly.status, 201);

  // 8. Custom dates: explicit holiday override 2026-03-18 (replace, priority 50)
  const customDates = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Offsite Retreat",
    scheduleType: "custom_dates",
    applyMode: "replace",
    priority: 50,
    rule: { dates: ["2026-03-18"] },
    slots: [{ startTime: "08:00", endTime: "18:00", title: "Team retreat" }],
  });
  assert.equal(customDates.status, 201);

  // Check 2026-03-01 (Sunday, 1st weekend of March -> monthly_weekends replaces weekends & daily)
  const mar1 = await requestJson(USER_A, "GET", "/task-schedule-plans/resolve?date=2026-03-01");
  assert.equal(mar1.status, 200);
  assert.deepEqual(mar1.json.activePlans.map((p: any) => p.name), ["March 1st Weekend Cleanup"]);
  assert.deepEqual(
    mar1.json.overriddenPlans.map((p: any) => p.name).sort(),
    ["Daily Base", "Weekend Plan"],
  );

  // Check 2026-03-04 (Wednesday, week 0 of biweekly -> Mon-Fri Work + Biweekly Sync merged, Daily overridden)
  const mar4 = await requestJson(USER_A, "GET", "/task-schedule-plans/resolve?date=2026-03-04");
  assert.equal(mar4.status, 200);
  assert.deepEqual(
    mar4.json.activePlans.map((p: any) => p.name),
    ["Biweekly Sync", "Mon-Fri Work"],
  );
  assert.deepEqual(mar4.json.slots.map((s: any) => s.startTime), ["09:00", "14:00", "17:30"]);

  // Check 2026-03-11 (Wednesday, week 1 -> biweekly does NOT fire)
  const mar11 = await requestJson(USER_A, "GET", "/task-schedule-plans/resolve?date=2026-03-11");
  assert.equal(mar11.status, 200);
  assert.deepEqual(mar11.json.activePlans.map((p: any) => p.name), ["Mon-Fri Work"]);

  // Check 2026-03-09 (2nd Monday of March -> custom_monthly nthWeekdays merges with Mon-Fri Work)
  const mar9 = await requestJson(USER_A, "GET", "/task-schedule-plans/resolve?date=2026-03-09");
  assert.equal(mar9.status, 200);
  assert.deepEqual(
    mar9.json.activePlans.map((p: any) => p.name),
    ["Monthly Ritual", "Mon-Fri Work"],
  );

  // Check 2026-03-18 (Wednesday, custom_dates priority 50 replace -> overrides everything lower!)
  const mar18 = await requestJson(USER_A, "GET", "/task-schedule-plans/resolve?date=2026-03-18");
  assert.equal(mar18.status, 200);
  assert.deepEqual(mar18.json.activePlans.map((p: any) => p.name), ["Offsite Retreat"]);

  // Check 2026-03-31 (Tuesday, last day of March + last weekday week -> Monthly Ritual + March Month-End Sprint + Mon-Fri Work)
  const mar31 = await requestJson(USER_A, "GET", "/task-schedule-plans/resolve?date=2026-03-31");
  assert.equal(mar31.status, 200);
  assert.deepEqual(
    mar31.json.activePlans.map((p: any) => p.name),
    ["Monthly Ritual", "March Month-End Sprint", "Mon-Fri Work"],
  );

  // Check month preview for 2026-03 returns 31 days
  const monthPreview = await requestJson(
    USER_A,
    "GET",
    "/task-schedule-plans/month-preview?month=2026-03",
  );
  assert.equal(monthPreview.status, 200);
  assert.equal(monthPreview.json.days.length, 31);
  assert.equal(monthPreview.json.days[17].date, "2026-03-18");
  assert.deepEqual(
    monthPreview.json.days[17].activePlans.map((p: any) => p.name),
    ["Offsite Retreat"],
  );
});

test("supports slot check-in completion, materialization deduplication, and plan updates", async () => {
  const created = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Daily Routine",
    scheduleType: "daily",
    slots: [
      { id: "slot-morning", startTime: "08:00", endTime: "09:00", title: "Morning reading", priority: 2 },
      { id: "slot-evening", startTime: "21:00", endTime: null, title: "Journal", priority: 1 },
    ],
  });
  assert.equal(created.status, 201);
  const planId = created.json.plan.id as string;

  // Toggle completion on
  const checked = await requestJson(USER_A, "PUT", "/task-schedule-plans/completions", {
    planId,
    slotId: "slot-morning",
    date: "2026-04-02",
    completed: true,
  });
  assert.equal(checked.status, 200);
  assert.equal(checked.json.completed, true);

  const resolvedAfterCheck = await requestJson(
    USER_A,
    "GET",
    "/task-schedule-plans/resolve?date=2026-04-02",
  );
  assert.equal(resolvedAfterCheck.json.slots[0].completed, true);
  assert.equal(resolvedAfterCheck.json.slots[1].completed, false);

  // Materialize into real tasks
  const mat1 = await requestJson(USER_A, "POST", "/task-schedule-plans/materialize", {
    date: "2026-04-02",
  });
  assert.equal(mat1.status, 201);
  assert.equal(mat1.json.createdTasks.length, 2);
  assert.equal(mat1.json.skippedCount, 0);
  assert.equal(mat1.json.createdTasks[0].startDate, "2026-04-02T08:00");
  assert.equal(mat1.json.createdTasks[0].dueAt, "2026-04-02T09:00");
  assert.equal(mat1.json.createdTasks[0].isCompleted, 1);

  // Repeating materialize on same date skips duplicates
  const mat2 = await requestJson(USER_A, "POST", "/task-schedule-plans/materialize", {
    date: "2026-04-02",
  });
  assert.equal(mat2.status, 201);
  assert.equal(mat2.json.createdTasks.length, 0);
  assert.equal(mat2.json.skippedCount, 2);

  // Toggle completion off
  const unchecked = await requestJson(USER_A, "PUT", "/task-schedule-plans/completions", {
    planId,
    slotId: "slot-morning",
    date: "2026-04-02",
    completed: false,
  });
  assert.equal(unchecked.status, 200);
  assert.equal(unchecked.json.completed, false);

  // Update plan removes slot-evening -> orphaned completions cleaned up
  const updated = await requestJson(USER_A, "PUT", `/task-schedule-plans/${planId}`, {
    name: "Updated Daily Routine",
    enabled: false,
    slots: [{ id: "slot-morning", startTime: "08:30", endTime: "09:15", title: "Morning reading" }],
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.plan.enabled, false);
  assert.equal(updated.json.plan.slots.length, 1);

  // Disabled plan does not match resolve
  const resolvedDisabled = await requestJson(
    USER_A,
    "GET",
    "/task-schedule-plans/resolve?date=2026-04-02",
  );
  assert.equal(resolvedDisabled.json.slots.length, 0);
});

test("enforces authentication, cross-user isolation, workspace ACL, and input validation", async () => {
  // Missing user header -> 401
  const unauth = await requestJson(null, "GET", "/task-schedule-plans");
  assert.equal(unauth.status, 401);

  // Invalid slot time range -> 400
  const invalidTime = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Bad Time",
    scheduleType: "daily",
    slots: [{ startTime: "10:00", endTime: "09:00", title: "Backwards" }],
  });
  assert.equal(invalidTime.status, 400);

  // Empty custom_dates -> 400
  const invalidDates = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "Empty Dates",
    scheduleType: "custom_dates",
    rule: { dates: [] },
    slots: [{ startTime: "10:00", title: "Task" }],
  });
  assert.equal(invalidDates.status, 400);

  // Create plan as USER_A
  const created = await requestJson(USER_A, "POST", "/task-schedule-plans", {
    name: "User A Private Plan",
    scheduleType: "daily",
    slots: [{ id: "s1", startTime: "09:00", title: "Private slot" }],
  });
  assert.equal(created.status, 201);
  const planId = created.json.plan.id as string;

  // USER_B cannot see, update, check-in, or delete USER_A's plan
  const listB = await requestJson(USER_B, "GET", "/task-schedule-plans");
  assert.equal(listB.status, 200);
  assert.equal(listB.json.plans.length, 0);

  const updateB = await requestJson(USER_B, "PUT", `/task-schedule-plans/${planId}`, {
    name: "Hijack",
  });
  assert.equal(updateB.status, 404);

  const checkB = await requestJson(USER_B, "PUT", "/task-schedule-plans/completions", {
    planId,
    slotId: "s1",
    date: "2026-04-02",
    completed: true,
  });
  assert.equal(checkB.status, 404);

  const deleteB = await requestJson(USER_B, "DELETE", `/task-schedule-plans/${planId}`);
  assert.equal(deleteB.status, 404);

  // Workspace ACL: non-member gets 403; viewer cannot materialize tasks
  const db = getDb();
  db.prepare(
    "INSERT INTO workspaces (id, name, ownerId, enabledFeatures) VALUES (?, ?, ?, ?)",
  ).run("ws-1", "Team WS", USER_A, "{}");
  db.prepare(
    "INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)",
  ).run("ws-1", USER_A, "owner");

  const nonMember = await requestJson(USER_B, "GET", "/task-schedule-plans?workspaceId=ws-1");
  assert.equal(nonMember.status, 403);

  db.prepare(
    "INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)",
  ).run("ws-1", USER_B, "viewer");

  const viewerMaterialize = await requestJson(USER_B, "POST", "/task-schedule-plans/materialize", {
    date: "2026-04-02",
    workspaceId: "ws-1",
  });
  assert.equal(viewerMaterialize.status, 403);
});
