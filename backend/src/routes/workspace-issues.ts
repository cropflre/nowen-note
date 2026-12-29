import { Hono } from "hono";
import { v4 as uuid } from "uuid";
import { getDb } from "../db/schema.js";
import { resolveUnlockedFolderNodeIds } from "../lib/knowledgeTreePasswordAccess.js";
import { broadcastNotificationCreated, IssueError, issueForRead, notifyIssue, requireIssue, textField, validateRelatedNote, validateIssueAssignee, validateIssuePriority, validateIssueDueDate, validateIssueTask, canReadIssueTasks, workspaceIssueAccess, type WorkspaceIssue } from "../services/workspaceIssues.js";

const app = new Hono();
// V1 为登录账号的协作入口，尚未定义公共 API Token 权限范围。
app.use("*", async (c, next) => {
  if (c.req.header("X-Auth-Mode") === "api-token") return c.json({ error: "议题和通知需要账号登录" }, 403);
  await next();
});
app.onError((error, c) => {
  if (error instanceof IssueError) return c.json({ error: error.message }, error.status);
  console.error("[workspace-issues]", error);
  return c.json({ error: "议题操作失败" }, 500);
});

export function pageParams(limit?: string, offset?: string) {
  const size = limit === undefined ? 30 : Number(limit);
  const start = offset === undefined ? 0 : Number(offset);
  if (!Number.isInteger(size) || size < 1 || size > 100 || !Number.isInteger(start) || start < 0 || start > 1000000) {
    throw new IssueError("分页参数无效", 400);
  }
  return { limit: size, offset: start };
}

async function jsonBody(request: { json: () => Promise<unknown> }) {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch { throw new IssueError("请求内容必须是 JSON 对象", 400); }
}

app.get("/", (c) => {
  const workspaceId = c.req.query("workspaceId") || "";
  const userId = c.req.header("X-User-Id") || "";
  const access = workspaceIssueAccess(workspaceId, userId);
  const status = c.req.query("status") || "all";
  if (!["all", "open", "in_progress", "closed"].includes(status)) throw new IssueError("议题状态无效", 400);
  const { limit, offset } = pageParams(c.req.query("limit"), c.req.query("offset"));
  const db = getDb();
  const query = (c.req.query("q") || "").trim();
  if (query.length > 200) throw new IssueError("搜索内容不能超过 200 字符", 400);
  const related = c.req.query("related") || "all";
  if (related !== "all" && related !== "me") throw new IssueError("议题筛选参数无效", 400);
  const conditions = ["i.workspaceId = ?"];
  const params: string[] = [workspaceId];
  if (status === "in_progress") conditions.push("i.status = 'open' AND i.inProgress = 1");
  else if (status !== "all") { conditions.push("i.status = ?"); params.push(status); }
  const priority = c.req.query("priority") || "all";
  if (priority !== "all") { conditions.push("i.priority = ?"); params.push(validateIssuePriority(priority)); }
  const assignment = c.req.query("assignment") || "all";
  if (!["all","me","unassigned"].includes(assignment)) throw new IssueError("负责人筛选参数无效",400);
  if (assignment === "me") {conditions.push("i.assigneeId = ?");params.push(userId);}
  if (assignment === "unassigned") conditions.push("NOT EXISTS (SELECT 1 FROM workspace_members m JOIN users u ON u.id=m.userId WHERE m.workspaceId=i.workspaceId AND m.userId=i.assigneeId AND u.isDisabled=0)");

  if (query) {
    // instr treats %, _, and quotes literally instead of turning user text into LIKE patterns.
    conditions.push("(instr(lower(i.title), lower(?)) > 0 OR instr(lower(i.content), lower(?)) > 0 OR ('#' || i.number) = ?)");
    params.push(query, query, query);
  }
  if (related === "me") {
    // Only the logged-in user's participation counts; notification rows must still refer to this issue and space.
    conditions.push(`(i.assigneeId = ? OR i.createdBy = ? OR EXISTS (SELECT 1 FROM workspace_issue_comments c WHERE c.issueId = i.id AND c.userId = ?)
      OR EXISTS (SELECT 1 FROM notifications n WHERE n.userId = ? AND n.workspaceId = i.workspaceId
        AND n.resourceType = 'workspace_issue' AND n.resourceId = i.id AND n.type = 'issue_mentioned'))`);
    params.push(userId, userId, userId, userId);
  }
  const where = conditions.join(" AND ");
  const rows = db.prepare(`SELECT i.* FROM workspace_issues i WHERE ${where} ORDER BY i.updatedAt DESC, i.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as WorkspaceIssue[];
  const total = (db.prepare(`SELECT COUNT(*) AS total FROM workspace_issues i WHERE ${where}`).get(...params) as { total: number }).total;
  const unlocked = resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"));
  return c.json({ items: rows.map((row) => issueForRead(row, userId, unlocked)), total, canCreate: access.canComment, role: access.role, filters: { query, related, priority, assignment }, workflow: true });
});

app.post("/", async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const body = await jsonBody(c.req);
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : "";
  const access = workspaceIssueAccess(workspaceId, userId);
  if (!access.canComment) throw new IssueError("当前角色不能创建议题", 403);
  const title = textField(body.title, "标题", 200);
  const content = textField(body.content ?? "", "正文", 100000, true);
  const db = getDb();
  const unlocked = resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"));
  const relatedNoteId = validateRelatedNote(body.relatedNoteId, workspaceId, userId, unlocked);
  const assigneeId = validateIssueAssignee(body.assigneeId, workspaceId);
  if (assigneeId && !access.canManage) throw new IssueError("当前角色不能指派负责人",403);
  const priority = validateIssuePriority(body.priority ?? "normal");
  const dueDate = validateIssueDueDate(body.dueDate);
  const relatedTaskId = validateIssueTask(body.relatedTaskId, workspaceId, userId);
  let notifiedUserIds: string[] = [];
  const issue = db.transaction(() => {
    const number = (db.prepare("SELECT COALESCE(MAX(number), 0) + 1 AS number FROM workspace_issues WHERE workspaceId = ?").get(workspaceId) as { number: number }).number;
    const now = new Date().toISOString();
    const row: WorkspaceIssue = { id: uuid(), workspaceId, number, title, content, status: "open", createdBy: userId, closedBy: null, closedAt: null, relatedNoteId, assigneeId, priority, dueDate, relatedTaskId, inProgress: 0, createdAt: now, updatedAt: now };
    db.prepare(`INSERT INTO workspace_issues (id, workspaceId, number, title, content, createdBy, relatedNoteId, assigneeId, priority, dueDate, relatedTaskId, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, workspaceId, number, title, content, userId, relatedNoteId, assigneeId, priority, dueDate, relatedTaskId, now, now);
    notifiedUserIds = notifyIssue(row, userId, "issue_created", content, now);
    return row;
  }).immediate();
  broadcastNotificationCreated(notifiedUserIds, { workspaceId, resourceType: "workspace_issue", resourceId: issue.id, type: "issue_created" });
  return c.json(issueForRead(issue, userId, unlocked), 201);
});

app.get("/workflow-options", (c) => {
  const workspaceId = c.req.query("workspaceId") || "";
  const userId = c.req.header("X-User-Id") || "";
  const access = workspaceIssueAccess(workspaceId, userId);
  const db = getDb();
  const members = access.canManage ? db.prepare(`SELECT u.id, COALESCE(NULLIF(u.displayName,''),u.username) AS name
    FROM workspace_members m JOIN users u ON u.id=m.userId WHERE m.workspaceId=? AND u.isDisabled=0 ORDER BY name,u.id`).all(workspaceId) : [];
  const tasks = canReadIssueTasks(workspaceId, userId) ? db.prepare("SELECT id,title,isCompleted FROM tasks WHERE workspaceId=? AND archivedAt IS NULL ORDER BY isCompleted,title,id").all(workspaceId) : [];
  return c.json({ members, tasks, canAssign: access.canManage });
});

app.get("/:id", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const { issue, access } = requireIssue(c.req.param("id"), userId);
  const unlocked = resolveUnlockedFolderNodeIds(getDb(), userId, c.req.header("X-Folder-Unlock-Tokens"));
  return c.json({ ...issueForRead(issue, userId, unlocked), canComment: access.canComment,
    canChangeStatus: access.canManage || (access.canComment && (issue.createdBy === userId || issue.assigneeId === userId)),
    canEditWorkflow: access.canManage || (access.canComment && issue.createdBy === userId), canAssign: access.canManage,
    canEdit: access.canAdmin || (access.canComment && issue.createdBy === userId) });
});

app.patch("/:id", async (c) => {
  const body = await jsonBody(c.req);
  const userId = c.req.header("X-User-Id") || "";
  const { issue, access } = requireIssue(c.req.param("id"), userId);
  const editing = body.title !== undefined || body.content !== undefined || body.relatedNoteId !== undefined;
  if (editing && !(access.canAdmin || (access.canComment && issue.createdBy === userId))) throw new IssueError("无权编辑该议题", 403);
  const workflowEditing = body.priority !== undefined || body.dueDate !== undefined || body.relatedTaskId !== undefined || body.assigneeId !== undefined;
  if (workflowEditing && !(access.canManage || (access.canComment && issue.createdBy === userId))) throw new IssueError("无权编辑议题计划",403);
  if (body.assigneeId !== undefined && !access.canManage) throw new IssueError("无权指派议题",403);
  if ((body.status !== undefined || body.workflowState !== undefined) && !(access.canManage || (access.canComment && (issue.createdBy === userId || issue.assigneeId === userId)))) throw new IssueError("无权改变该议题状态", 403);
  if (body.status !== undefined && body.status !== "open" && body.status !== "closed") throw new IssueError("议题状态无效", 400);
  const db = getDb();
  const unlocked = resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"));
  if (body.workflowState !== undefined && body.workflowState !== "open" && body.workflowState !== "in_progress" && body.workflowState !== "closed") throw new IssueError("议题状态无效",400);
  if (body.workflowState !== undefined && body.status !== undefined) throw new IssueError("请只使用一种状态参数",400);
  const stage = body.workflowState;
  const next = { ...issue,
    title: body.title === undefined ? issue.title : textField(body.title, "标题", 200),
    content: body.content === undefined ? issue.content : textField(body.content, "正文", 100000, true),
    relatedNoteId: body.relatedNoteId === undefined ? issue.relatedNoteId : validateRelatedNote(body.relatedNoteId, issue.workspaceId, userId, unlocked),
    assigneeId: body.assigneeId === undefined ? issue.assigneeId : validateIssueAssignee(body.assigneeId, issue.workspaceId),
    priority: body.priority === undefined ? issue.priority : validateIssuePriority(body.priority),
    dueDate: body.dueDate === undefined ? issue.dueDate : validateIssueDueDate(body.dueDate),
    relatedTaskId: body.relatedTaskId === undefined ? issue.relatedTaskId : validateIssueTask(body.relatedTaskId, issue.workspaceId, userId),
    status: (stage !== undefined ? stage === "closed" ? "closed" : "open" : body.status ?? issue.status) as WorkspaceIssue["status"],
    inProgress: stage !== undefined ? Number(stage === "in_progress") : body.status !== undefined && body.status !== issue.status ? 0 : issue.inProgress,

  };
  const changed = next.status !== issue.status;
  if (!editing && !changed && !workflowEditing && next.inProgress === issue.inProgress) return c.json(issueForRead(issue, userId, unlocked));
  let notifiedUserIds: string[] = [];
  let statusEventType = "";
  db.transaction(() => {
    const now = new Date().toISOString();
    next.updatedAt = now;
    if (changed) {
      next.closedAt = next.status === "closed" ? now : null;
      next.closedBy = next.status === "closed" ? userId : null;
    }
    db.prepare(`UPDATE workspace_issues SET title = ?, content = ?, relatedNoteId = ?, status = ?, closedAt = ?, closedBy = ?, updatedAt = ?,
      assigneeId=?, priority=?, dueDate=?, relatedTaskId=?, inProgress=? WHERE id = ?`)
      .run(next.title, next.content, next.relatedNoteId, next.status, next.closedAt, next.closedBy, now,
        next.assigneeId, next.priority,next.dueDate,next.relatedTaskId,next.inProgress,next.id);
    if (changed) {
      const type = next.status === "closed" ? "closed" : "reopened";
      statusEventType = `issue_${type}`;
      db.prepare("INSERT INTO workspace_issue_events (id, issueId, userId, type, createdAt) VALUES (?, ?, ?, ?, ?)").run(uuid(), next.id, userId, type, now);
      notifiedUserIds = notifyIssue(next, userId, statusEventType, "", now);
    }
    if (next.status === "open" && next.inProgress !== issue.inProgress) {
      db.prepare("INSERT INTO workspace_issue_workflow_events (id,issueId,userId,type,createdAt) VALUES (?,?,?,?,?)").run(uuid(),next.id,userId,next.inProgress ? "started" : "returned",now);
    }
    if (next.assigneeId && next.assigneeId !== issue.assigneeId && next.assigneeId !== userId) {
      db.prepare(`INSERT INTO notifications (id,userId,workspaceId,type,actorUserId,resourceType,resourceId,title,body,createdAt)
        VALUES (?,?,?,'issue_assigned',?,'workspace_issue',?,?,'',?)`).run(uuid(),next.assigneeId,next.workspaceId,userId,next.id,next.title,now);
      notifiedUserIds.push(next.assigneeId);
      if (!statusEventType) statusEventType = "issue_assigned";
    }
  })();
  if (notifiedUserIds.length > 0) {
    broadcastNotificationCreated(notifiedUserIds, { workspaceId: next.workspaceId, resourceType: "workspace_issue", resourceId: next.id, type: statusEventType });
  }
  return c.json(issueForRead(next, userId, unlocked));
});

app.get("/:id/activity", (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const { issue, access } = requireIssue(c.req.param("id"), userId);
  const { limit, offset } = pageParams(c.req.query("limit"), c.req.query("offset"));
  const db = getDb();
  const union = `SELECT id, issueId, userId, parentId, content, 'comment' AS type, createdAt, updatedAt FROM workspace_issue_comments WHERE issueId = ?
    UNION ALL SELECT id, issueId, userId, NULL AS parentId, '' AS content, type, createdAt, createdAt AS updatedAt FROM workspace_issue_events WHERE issueId = ?
    UNION ALL SELECT id,issueId,userId,NULL AS parentId,'' AS content,type,createdAt,createdAt AS updatedAt FROM workspace_issue_workflow_events WHERE issueId = ?`;
  const items = db.prepare(`SELECT a.*, COALESCE(NULLIF(u.displayName, ''), u.username) AS authorName FROM (${union}) a
    LEFT JOIN users u ON u.id = a.userId ORDER BY a.createdAt ASC, a.id ASC LIMIT ? OFFSET ?`).all(issue.id, issue.id, issue.id, limit, offset) as { userId: string | null; type: string }[];
  const total = (db.prepare(`SELECT COUNT(*) AS total FROM (${union})`).get(issue.id, issue.id, issue.id) as { total: number }).total;
  return c.json({ items: items.map((item) => ({ ...item, canEdit: item.type === "comment" && access.canComment && item.userId === userId })), total });
});

app.post("/:id/comments", async (c) => {
  const body = await jsonBody(c.req);
  const userId = c.req.header("X-User-Id") || "";
  const { issue, access } = requireIssue(c.req.param("id"), userId);
  if (!access.canComment) throw new IssueError("当前角色不能回复议题", 403);
  const content = textField(body.content, "回复", 20000);
  const parentId = body.parentId ?? null;
  const db = getDb();
  if (parentId !== null && (typeof parentId !== "string" || !db.prepare("SELECT id FROM workspace_issue_comments WHERE id = ? AND issueId = ?").get(parentId, issue.id))) {
    throw new IssueError("回复的父评论不属于当前议题", 400);
  }
  const row = { id: uuid(), issueId: issue.id, userId, parentId, content, createdAt: new Date().toISOString(), updatedAt: "" };
  row.updatedAt = row.createdAt;
  let notifiedUserIds: string[] = [];
  db.transaction(() => {
    db.prepare(`INSERT INTO workspace_issue_comments (id, issueId, userId, parentId, content, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(row.id, issue.id, userId, parentId, content, row.createdAt, row.updatedAt);
    db.prepare("UPDATE workspace_issues SET updatedAt = ? WHERE id = ?").run(row.createdAt, issue.id);
    notifiedUserIds = notifyIssue(issue, userId, "issue_commented", content, row.createdAt);
  })();
  broadcastNotificationCreated(notifiedUserIds, { workspaceId: issue.workspaceId, resourceType: "workspace_issue", resourceId: issue.id, type: "issue_commented" });
  return c.json(row, 201);
});

app.on(["PATCH", "DELETE"], "/:id/comments/:commentId", async (c) => {
  const body = c.req.method === "PATCH" ? await jsonBody(c.req) : null;
  const userId = c.req.header("X-User-Id") || "";
  const { issue, access } = requireIssue(c.req.param("id"), userId);
  const db = getDb();
  const row = db.prepare("SELECT * FROM workspace_issue_comments WHERE id = ? AND issueId = ?").get(c.req.param("commentId"), issue.id) as { id: string; userId: string | null } | undefined;
  if (!row) throw new IssueError("回复不存在", 404);
  if (!access.canComment || row.userId !== userId) throw new IssueError("只能修改自己的回复", 403);
  const content = body ? textField(body.content, "回复", 20000) : null;
  const now = new Date().toISOString();
  db.transaction(() => {
    if (content !== null) db.prepare("UPDATE workspace_issue_comments SET content = ?, updatedAt = ? WHERE id = ?").run(content, now, row.id);
    else db.prepare("DELETE FROM workspace_issue_comments WHERE id = ?").run(row.id);
    db.prepare("UPDATE workspace_issues SET updatedAt = ? WHERE id = ?").run(now, issue.id);
  })();
  return c.json({ success: true });
});

export default app;
