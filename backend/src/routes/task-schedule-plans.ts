import crypto from "node:crypto";
import { Hono } from "hono";
import { getDb } from "../db/schema";
import { ensureTaskSchedulePlansSchema } from "../db/taskSchedulePlansMigration";
import { getUserWorkspaceRole } from "../middleware/acl";
import {
  APPLY_MODES,
  DEFAULT_PRIORITY_BY_TYPE,
  SCHEDULE_TYPES,
  isValidDateKey,
  isValidMonthKey,
  normalizeScheduleColor,
  normalizeScheduleRule,
  normalizeScheduleSlots,
  resolveDaySchedule,
  resolveMonthPreview,
  type ScheduleApplyMode,
  type SchedulePlanRule,
  type SchedulePlanSlot,
  type SchedulePlanType,
  type TaskSchedulePlan,
} from "../lib/taskSchedulePlans";

const taskSchedulePlans = new Hono();
const MAX_PLANS_PER_SCOPE = 100;
const ROLE_RANK: Record<string, number> = { viewer: 1, commenter: 2, editor: 3, admin: 4, owner: 5 };
let initializedDatabase: object | null = null;

interface PlanRow {
  id: string;
  userId: string;
  scopeKey: string;
  workspaceId: string | null;
  name: string;
  description: string;
  color: string;
  enabled: number;
  scheduleType: SchedulePlanType;
  ruleJson: string;
  applyMode: ScheduleApplyMode;
  priority: number;
  slotsJson: string;
  createdAt: string;
  updatedAt: string;
}

interface CompletionRow {
  planId: string;
  slotId: string;
  completedAt: string;
}

interface ResolvedScope {
  scopeKey: string;
  workspaceId: string | null;
  role: string | null;
  error?: string;
}

function ensureSchema(): void {
  const db = getDb();
  if (initializedDatabase === db) return;
  ensureTaskSchedulePlansSchema(db);
  initializedDatabase = db;
}

function resolveScope(userId: string, rawWorkspaceId: unknown): ResolvedScope {
  const workspaceId = typeof rawWorkspaceId === "string" ? rawWorkspaceId.trim() : "";
  if (!workspaceId || workspaceId === "personal") {
    return { scopeKey: "personal", workspaceId: null, role: "owner" };
  }
  const role = getUserWorkspaceRole(workspaceId, userId);
  if (!role) {
    return { scopeKey: workspaceId, workspaceId, role: null, error: "无权访问该工作区" };
  }
  return { scopeKey: workspaceId, workspaceId, role };
}

function deserializePlan(row: PlanRow): TaskSchedulePlan {
  let rule: SchedulePlanRule = {};
  try {
    const parsed = JSON.parse(row.ruleJson || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      rule = parsed as SchedulePlanRule;
    }
  } catch {
    rule = {};
  }
  let slots: SchedulePlanSlot[] = [];
  try {
    const parsed = JSON.parse(row.slotsJson || "[]");
    if (Array.isArray(parsed)) {
      slots = parsed as SchedulePlanSlot[];
    }
  } catch {
    slots = [];
  }
  return {
    id: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId || "personal",
    name: row.name,
    description: row.description || "",
    color: normalizeScheduleColor(row.color),
    enabled: row.enabled !== 0,
    scheduleType: row.scheduleType,
    rule,
    applyMode: row.applyMode === "merge" ? "merge" : "replace",
    priority: Number.isFinite(Number(row.priority)) ? Number(row.priority) : DEFAULT_PRIORITY_BY_TYPE[row.scheduleType] ?? 20,
    slots,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function listScopePlans(userId: string, scopeKey: string): TaskSchedulePlan[] {
  const rows = getDb().prepare(`
    SELECT *
    FROM task_schedule_plans
    WHERE userId = ? AND scopeKey = ?
    ORDER BY priority DESC, updatedAt DESC, createdAt DESC
  `).all(userId, scopeKey) as PlanRow[];
  return rows.map(deserializePlan);
}

function loadCompletionMap(userId: string, scopeKey: string, planDate: string): Map<string, string> {
  const rows = getDb().prepare(`
    SELECT planId, slotId, completedAt
    FROM task_schedule_slot_completions
    WHERE userId = ? AND scopeKey = ? AND planDate = ?
  `).all(userId, scopeKey, planDate) as CompletionRow[];
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(`${row.planId}:${row.slotId}`, row.completedAt);
  }
  return map;
}

function parsePlanPayload(
  body: Record<string, unknown>,
  existing?: TaskSchedulePlan,
):
  | {
      name: string;
      description: string;
      color: string;
      enabled: boolean;
      scheduleType: SchedulePlanType;
      rule: SchedulePlanRule;
      applyMode: ScheduleApplyMode;
      priority: number;
      slots: SchedulePlanSlot[];
    }
  | { error: string; code: string } {
  const nameRaw = body.name !== undefined ? body.name : existing?.name;
  const name = typeof nameRaw === "string" ? nameRaw.trim().slice(0, 100) : "";
  if (!name) {
    return { error: "请填写计划名称", code: "INVALID_PLAN_NAME" };
  }

  const descriptionRaw = body.description !== undefined ? body.description : existing?.description ?? "";
  const description = typeof descriptionRaw === "string" ? descriptionRaw.trim().slice(0, 500) : "";
  const color = normalizeScheduleColor(body.color !== undefined ? body.color : existing?.color);
  const enabled = body.enabled !== undefined ? body.enabled !== false && body.enabled !== 0 : (existing?.enabled ?? true);

  const scheduleTypeRaw = body.scheduleType !== undefined ? body.scheduleType : existing?.scheduleType;
  if (typeof scheduleTypeRaw !== "string" || !SCHEDULE_TYPES.includes(scheduleTypeRaw as SchedulePlanType)) {
    return { error: "不支持的计划周期类型", code: "INVALID_SCHEDULE_TYPE" };
  }
  const scheduleType = scheduleTypeRaw as SchedulePlanType;

  const applyModeRaw = body.applyMode !== undefined ? body.applyMode : (existing?.applyMode ?? "replace");
  if (typeof applyModeRaw !== "string" || !APPLY_MODES.includes(applyModeRaw as ScheduleApplyMode)) {
    return { error: "生效模式必须为 replace 或 merge", code: "INVALID_APPLY_MODE" };
  }
  const applyMode = applyModeRaw as ScheduleApplyMode;

  const defaultPriority = DEFAULT_PRIORITY_BY_TYPE[scheduleType];
  let priority = existing && body.scheduleType === undefined ? existing.priority : defaultPriority;
  if (body.priority !== undefined && body.priority !== null && body.priority !== "") {
    const parsedPriority = Number(body.priority);
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0 || parsedPriority > 1000) {
      return { error: "优先级必须为 0 到 1000 之间的整数", code: "INVALID_PRIORITY" };
    }
    priority = parsedPriority;
  }

  const ruleResult = normalizeScheduleRule(
    scheduleType,
    body.rule !== undefined ? body.rule : existing?.rule ?? {},
  );
  if ("error" in ruleResult) return ruleResult;

  const slotsResult = normalizeScheduleSlots(
    body.slots !== undefined ? body.slots : existing?.slots,
  );
  if ("error" in slotsResult) return slotsResult;

  return {
    name,
    description,
    color,
    enabled,
    scheduleType,
    rule: ruleResult.rule,
    applyMode,
    priority,
    slots: slotsResult.slots,
  };
}

// GET /api/user-preferences/task-schedule-plans?workspaceId=personal|uuid
taskSchedulePlans.get("/", (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const scope = resolveScope(userId, c.req.query("workspaceId"));
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  return c.json({
    workspaceId: scope.workspaceId || "personal",
    plans: listScopePlans(userId, scope.scopeKey),
  });
});

// GET /api/user-preferences/task-schedule-plans/resolve?date=YYYY-MM-DD&workspaceId=personal|uuid
taskSchedulePlans.get("/resolve", (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const dateKey = c.req.query("date");
  if (!isValidDateKey(dateKey)) {
    return c.json({ error: "date must use YYYY-MM-DD", code: "INVALID_PLAN_DATE" }, 400);
  }
  const scope = resolveScope(userId, c.req.query("workspaceId"));
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  const plans = listScopePlans(userId, scope.scopeKey);
  const completions = loadCompletionMap(userId, scope.scopeKey, dateKey);
  return c.json(resolveDaySchedule(plans, dateKey, scope.workspaceId || "personal", completions));
});

// GET /api/user-preferences/task-schedule-plans/month-preview?month=YYYY-MM&workspaceId=personal|uuid
taskSchedulePlans.get("/month-preview", (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const monthKey = c.req.query("month");
  if (!isValidMonthKey(monthKey)) {
    return c.json({ error: "month must use YYYY-MM", code: "INVALID_PLAN_MONTH" }, 400);
  }
  const scope = resolveScope(userId, c.req.query("workspaceId"));
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  const plans = listScopePlans(userId, scope.scopeKey);
  return c.json({
    month: monthKey,
    workspaceId: scope.workspaceId || "personal",
    days: resolveMonthPreview(plans, monthKey, scope.workspaceId || "personal"),
  });
});

// POST /api/user-preferences/task-schedule-plans
taskSchedulePlans.post("/", async (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "Invalid request body", code: "BAD_REQUEST" }, 400);
  }

  const scope = resolveScope(userId, body.workspaceId ?? c.req.query("workspaceId"));
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  const countRow = getDb().prepare(
    "SELECT COUNT(*) AS count FROM task_schedule_plans WHERE userId = ? AND scopeKey = ?",
  ).get(userId, scope.scopeKey) as { count: number };
  if ((countRow?.count ?? 0) >= MAX_PLANS_PER_SCOPE) {
    return c.json({ error: `最多支持创建 ${MAX_PLANS_PER_SCOPE} 套计划方案`, code: "PLAN_LIMIT_EXCEEDED" }, 400);
  }

  const parsed = parsePlanPayload(body);
  if ("error" in parsed) return c.json(parsed, 400);

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  getDb().prepare(`
    INSERT INTO task_schedule_plans (
      id, userId, scopeKey, workspaceId, name, description, color, enabled,
      scheduleType, ruleJson, applyMode, priority, slotsJson, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    userId,
    scope.scopeKey,
    scope.workspaceId,
    parsed.name,
    parsed.description,
    parsed.color,
    parsed.enabled ? 1 : 0,
    parsed.scheduleType,
    JSON.stringify(parsed.rule),
    parsed.applyMode,
    parsed.priority,
    JSON.stringify(parsed.slots),
    now,
    now,
  );

  const row = getDb().prepare("SELECT * FROM task_schedule_plans WHERE id = ?").get(id) as PlanRow;
  return c.json({ plan: deserializePlan(row) }, 201);
});

// PUT /api/user-preferences/task-schedule-plans/completions
taskSchedulePlans.put("/completions", async (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "Invalid request body", code: "BAD_REQUEST" }, 400);
  }

  const planId = typeof body.planId === "string" ? body.planId.trim() : "";
  const slotId = typeof body.slotId === "string" ? body.slotId.trim() : "";
  const dateKey = body.date;
  const completed = body.completed === true;

  if (!planId || !slotId) {
    return c.json({ error: "planId and slotId are required", code: "BAD_REQUEST" }, 400);
  }
  if (!isValidDateKey(dateKey)) {
    return c.json({ error: "date must use YYYY-MM-DD", code: "INVALID_PLAN_DATE" }, 400);
  }

  const planRow = getDb().prepare(
    "SELECT * FROM task_schedule_plans WHERE id = ? AND userId = ?",
  ).get(planId, userId) as PlanRow | undefined;
  if (!planRow) {
    return c.json({ error: "Schedule plan not found", code: "SCHEDULE_PLAN_NOT_FOUND" }, 404);
  }
  if (planRow.workspaceId && !getUserWorkspaceRole(planRow.workspaceId, userId)) {
    return c.json({ error: "无权访问该工作区", code: "FORBIDDEN" }, 403);
  }

  const plan = deserializePlan(planRow);
  if (!plan.slots.some((slot) => slot.id === slotId)) {
    return c.json({ error: "Schedule slot not found", code: "SCHEDULE_SLOT_NOT_FOUND" }, 404);
  }

  const db = getDb();
  if (completed) {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO task_schedule_slot_completions (
        id, planId, slotId, userId, scopeKey, workspaceId, planDate, completedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(planId, slotId, planDate, userId)
      DO UPDATE SET completedAt = excluded.completedAt
    `).run(
      crypto.randomUUID(),
      planRow.id,
      slotId,
      userId,
      planRow.scopeKey,
      planRow.workspaceId,
      dateKey,
      now,
    );
    return c.json({ planId, slotId, date: dateKey, completed: true, completedAt: now });
  }

  db.prepare(`
    DELETE FROM task_schedule_slot_completions
    WHERE planId = ? AND slotId = ? AND planDate = ? AND userId = ?
  `).run(planRow.id, slotId, dateKey, userId);
  return c.json({ planId, slotId, date: dateKey, completed: false, completedAt: null });
});

// POST /api/user-preferences/task-schedule-plans/materialize
// Creates real tasks in `tasks` for either one slot or all active slots of a date.
taskSchedulePlans.post("/materialize", async (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "Invalid request body", code: "BAD_REQUEST" }, 400);
  }
  if (!isValidDateKey(body.date)) {
    return c.json({ error: "date must use YYYY-MM-DD", code: "INVALID_PLAN_DATE" }, 400);
  }
  const dateKey = body.date;
  const scope = resolveScope(userId, body.workspaceId ?? c.req.query("workspaceId"));
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);
  if (scope.workspaceId && (!scope.role || (ROLE_RANK[scope.role] ?? 0) < ROLE_RANK.editor)) {
    return c.json({ error: "无权在该工作区创建待办任务", code: "FORBIDDEN" }, 403);
  }

  const filterPlanId = typeof body.planId === "string" && body.planId.trim() ? body.planId.trim() : null;
  const filterSlotId = typeof body.slotId === "string" && body.slotId.trim() ? body.slotId.trim() : null;

  const plans = listScopePlans(userId, scope.scopeKey);
  const completions = loadCompletionMap(userId, scope.scopeKey, dateKey);
  const resolved = resolveDaySchedule(plans, dateKey, scope.workspaceId || "personal", completions);

  const targetSlots = resolved.slots.filter((slot) => {
    if (filterPlanId && slot.planId !== filterPlanId) return false;
    if (filterSlotId && slot.id !== filterSlotId) return false;
    return true;
  });

  if (targetSlots.length === 0) {
    return c.json({ createdTasks: [], skippedCount: 0, totalSlots: 0 });
  }

  const db = getDb();
  const checkExisting = scope.workspaceId
    ? db.prepare(`
        SELECT id FROM tasks
        WHERE workspaceId = ? AND archivedAt IS NULL AND title = ? AND dueDate = ? AND COALESCE(dueAt, '') = ?
        LIMIT 1
      `)
    : db.prepare(`
        SELECT id FROM tasks
        WHERE userId = ? AND workspaceId IS NULL AND archivedAt IS NULL AND title = ? AND dueDate = ? AND COALESCE(dueAt, '') = ?
        LIMIT 1
      `);

  const insertTask = db.prepare(`
    INSERT INTO tasks (
      id, userId, workspaceId, title, description, isCompleted, completedAt,
      priority, dueDate, dueAt, startDate, status, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
  `);

  const createdTasks: Array<Record<string, unknown>> = [];
  let skippedCount = 0;

  db.transaction(() => {
    for (const slot of targetSlots) {
      const startDate = `${dateKey}T${slot.startTime}`;
      const dueAt = `${dateKey}T${slot.endTime || slot.startTime}`;
      const scopeArg = scope.workspaceId ?? userId;
      const existing = checkExisting.get(scopeArg, slot.title, dateKey, dueAt) as { id: string } | undefined;
      if (existing) {
        skippedCount += 1;
        continue;
      }
      const taskId = crypto.randomUUID();
      const isCompleted = slot.completed ? 1 : 0;
      const completedAt = slot.completed ? (slot.completedAt || new Date().toISOString()) : null;
      const status = isCompleted ? "done" : "todo";
      const description = slot.note
        ? `${slot.note}\n\n[${slot.planName} · ${slot.startTime}${slot.endTime ? `-${slot.endTime}` : ""}]`
        : `[${slot.planName} · ${slot.startTime}${slot.endTime ? `-${slot.endTime}` : ""}]`;

      insertTask.run(
        taskId,
        userId,
        scope.workspaceId,
        slot.title,
        description,
        isCompleted,
        completedAt,
        slot.priority,
        dateKey,
        dueAt,
        startDate,
        status,
      );
      createdTasks.push({
        id: taskId,
        title: slot.title,
        description,
        priority: slot.priority,
        dueDate: dateKey,
        dueAt,
        startDate,
        isCompleted,
        status,
      });
    }
  })();

  return c.json({
    createdTasks,
    skippedCount,
    totalSlots: targetSlots.length,
  }, 201);
});

// PUT /api/user-preferences/task-schedule-plans/:id
taskSchedulePlans.put("/:id", async (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const id = c.req.param("id");
  const existingRow = getDb().prepare(
    "SELECT * FROM task_schedule_plans WHERE id = ? AND userId = ?",
  ).get(id, userId) as PlanRow | undefined;
  if (!existingRow) {
    return c.json({ error: "Schedule plan not found", code: "SCHEDULE_PLAN_NOT_FOUND" }, 404);
  }
  if (existingRow.workspaceId && !getUserWorkspaceRole(existingRow.workspaceId, userId)) {
    return c.json({ error: "无权访问该工作区", code: "FORBIDDEN" }, 403);
  }

  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "Invalid request body", code: "BAD_REQUEST" }, 400);
  }

  const existing = deserializePlan(existingRow);
  const parsed = parsePlanPayload(body, existing);
  if ("error" in parsed) return c.json(parsed, 400);

  const now = new Date().toISOString();
  getDb().prepare(`
    UPDATE task_schedule_plans
    SET name = ?, description = ?, color = ?, enabled = ?,
        scheduleType = ?, ruleJson = ?, applyMode = ?, priority = ?,
        slotsJson = ?, updatedAt = ?
    WHERE id = ? AND userId = ?
  `).run(
    parsed.name,
    parsed.description,
    parsed.color,
    parsed.enabled ? 1 : 0,
    parsed.scheduleType,
    JSON.stringify(parsed.rule),
    parsed.applyMode,
    parsed.priority,
    JSON.stringify(parsed.slots),
    now,
    id,
    userId,
  );

  // Clean up orphaned completions for removed slot IDs
  const validSlotIds = new Set(parsed.slots.map((slot) => slot.id));
  const storedSlotRows = getDb().prepare(
    "SELECT DISTINCT slotId FROM task_schedule_slot_completions WHERE planId = ? AND userId = ?",
  ).all(id, userId) as Array<{ slotId: string }>;
  for (const row of storedSlotRows) {
    if (!validSlotIds.has(row.slotId)) {
      getDb().prepare(
        "DELETE FROM task_schedule_slot_completions WHERE planId = ? AND slotId = ? AND userId = ?",
      ).run(id, row.slotId, userId);
    }
  }

  const updated = getDb().prepare("SELECT * FROM task_schedule_plans WHERE id = ?").get(id) as PlanRow;
  return c.json({ plan: deserializePlan(updated) });
});

// DELETE /api/user-preferences/task-schedule-plans/:id
taskSchedulePlans.delete("/:id", (c) => {
  ensureSchema();
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);

  const id = c.req.param("id");
  const existingRow = getDb().prepare(
    "SELECT id, workspaceId FROM task_schedule_plans WHERE id = ? AND userId = ?",
  ).get(id, userId) as { id: string; workspaceId: string | null } | undefined;
  if (!existingRow) {
    return c.json({ error: "Schedule plan not found", code: "SCHEDULE_PLAN_NOT_FOUND" }, 404);
  }
  if (existingRow.workspaceId && !getUserWorkspaceRole(existingRow.workspaceId, userId)) {
    return c.json({ error: "无权访问该工作区", code: "FORBIDDEN" }, 403);
  }

  getDb().prepare("DELETE FROM task_schedule_plans WHERE id = ? AND userId = ?").run(id, userId);
  return c.json({ success: true });
});

export default taskSchedulePlans;
