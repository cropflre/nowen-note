import { v4 as uuid } from "uuid";
import { getDb } from "../db/schema.js";
import { getUserWorkspaceRole, hasRole, isSystemAdmin, resolveNotePermission, isFeatureEnabled, resolveWorkspaceFeatures } from "../middleware/acl.js";
import { canViewNoteThroughFolderPasswords } from "../lib/knowledgeTreePasswordAccess.js";

export interface WorkspaceIssue {
  id: string;
  workspaceId: string;
  number: number;
  title: string;
  content: string;
  status: "open" | "closed";
  createdBy: string | null;
  closedBy: string | null;
  closedAt: string | null;
  relatedNoteId: string | null;
  assigneeId: string | null;
  priority: "low" | "normal" | "high" | "urgent";
  dueDate: string | null;
  relatedTaskId: string | null;
  inProgress: number;
  createdAt: string;
  updatedAt: string;
}

export class IssueError extends Error {
  constructor(message: string, public status: 400 | 401 | 403 | 404) { super(message); }
}

export function workspaceIssueAccess(workspaceId: string, userId: string) {
  if (!userId) throw new IssueError("请先登录", 401);
  const db = getDb();
  if (!db.prepare("SELECT id FROM workspaces WHERE id = ?").get(workspaceId)) {
    throw new IssueError("工作区不存在", 404);
  }
  const role = isSystemAdmin(userId) ? "owner" : getUserWorkspaceRole(workspaceId, userId);
  if (!role) throw new IssueError("无权访问该工作区", 403);
  return { role, canComment: hasRole(role, "commenter"), canManage: hasRole(role, "editor"), canAdmin: hasRole(role, "admin") };
}

export function requireIssue(issueId: string, userId: string) {
  const issue = getDb().prepare("SELECT * FROM workspace_issues WHERE id = ?").get(issueId) as WorkspaceIssue | undefined;
  if (!issue) throw new IssueError("议题不存在", 404);
  const access = workspaceIssueAccess(issue.workspaceId, userId);
  return { issue, access };
}

export function issueForRead(issue: WorkspaceIssue, userId: string, unlockedFolderNodeIds = new Set<string>()) {
  const db = getDb();
  const author = db.prepare("SELECT COALESCE(NULLIF(displayName, ''), username) AS name FROM users WHERE id = ?").get(issue.createdBy) as { name: string } | undefined;
  const count = db.prepare("SELECT COUNT(*) AS total FROM workspace_issue_comments WHERE issueId = ?").get(issue.id) as { total: number };
  // 关联笔记可能有更严格的目录权限；议题成员身份不能绕过笔记 ACL。
  const noteId = issue.relatedNoteId;
  const canReadNote = noteId && resolveNotePermission(noteId, userId).permission && canViewNoteThroughFolderPasswords(db, noteId, unlockedFolderNodeIds);
  const note = canReadNote ? db.prepare("SELECT id, title FROM notes WHERE id = ? AND workspaceId = ? AND isTrashed = 0").get(noteId, issue.workspaceId) as { id: string; title: string } | undefined : undefined;
  const assignee = issue.assigneeId ? eligibleIssueMember(issue.workspaceId, issue.assigneeId) : undefined;
  const task = issue.relatedTaskId && canReadIssueTasks(issue.workspaceId, userId)
    ? db.prepare("SELECT id,title,isCompleted FROM tasks WHERE id=? AND workspaceId=? AND archivedAt IS NULL").get(issue.relatedTaskId, issue.workspaceId) as { id: string; title: string; isCompleted: number } | undefined : undefined;
  return { ...issue, assigneeId: assignee?.id ?? null, assigneeName: assignee?.name ?? null,
    relatedTaskId: task?.id ?? null, relatedTask: task ?? null, workflowState: issue.status === "closed" ? "closed" : issue.inProgress ? "in_progress" : "open",
    relatedNoteId: note?.id ?? null, relatedNote: note ?? null, authorName: author?.name ?? null, commentCount: count.total };
}

export function validateRelatedNote(noteId: unknown, workspaceId: string, userId: string, unlockedFolderNodeIds = new Set<string>()): string | null {
  if (noteId === null || noteId === undefined || noteId === "") return null;
  if (typeof noteId !== "string") throw new IssueError("关联笔记格式无效", 400);
  const db = getDb();
  const note = db.prepare("SELECT workspaceId FROM notes WHERE id = ? AND isTrashed = 0").get(noteId) as { workspaceId: string | null } | undefined;
  if (!note || note.workspaceId !== workspaceId || !resolveNotePermission(noteId, userId).permission
    || !canViewNoteThroughFolderPasswords(db, noteId, unlockedFolderNodeIds)) {
    throw new IssueError("无法关联该笔记，请选择当前工作区内可访问的笔记", 403);
  }
  return noteId;
}

export function eligibleIssueMember(workspaceId: string, userId: string) {
  return getDb().prepare(`SELECT u.id, COALESCE(NULLIF(u.displayName,''),u.username) AS name
    FROM workspace_members m JOIN users u ON u.id=m.userId
    WHERE m.workspaceId=? AND u.id=? AND u.isDisabled=0`).get(workspaceId, userId) as {id: string; name: string} | undefined;
}
export function canReadIssueTasks(workspaceId: string, userId: string) {
  return !!getUserWorkspaceRole(workspaceId, userId) && isFeatureEnabled(resolveWorkspaceFeatures(workspaceId), "tasks");
}
export function validateIssueAssignee(value: unknown, workspaceId: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !eligibleIssueMember(workspaceId, value)) throw new IssueError("负责人必须是当前工作区的有效成员", 400);
  return value;
}
export function validateIssueTask(value: unknown, workspaceId: string, userId: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !canReadIssueTasks(workspaceId, userId) ||
    !getDb().prepare("SELECT id FROM tasks WHERE id=? AND workspaceId=? AND archivedAt IS NULL").get(value,workspaceId)) throw new IssueError("无法关联该待办",403);
  return value;
}
export function validateIssuePriority(value: unknown): WorkspaceIssue["priority"] {
  if (value !== "low" && value !== "normal" && value !== "high" && value !== "urgent") throw new IssueError("优先级无效",400);
  return value;
}
export function validateIssueDueDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new IssueError("截止日期无效",400);
  const parsed = new Date(value+"T00:00:00Z");
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0,10) !== value) throw new IssueError("截止日期无效",400);
  return value;
}

export function textField(value: unknown, label: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim()) || value.length > max) {
    throw new IssueError(`${label}不能为空且不能超过 ${max} 字符`, 400);
  }
  return value.trim();
}

import { broadcastToUser } from "./realtime.js";
import { resolveMentionedWorkspaceUserIds } from "./teamMentions.js";

export function notifyIssue(issue: WorkspaceIssue, actorId: string, type: string, body: string, now: string): string[] {
  const db = getDb();
  const members = db.prepare(`SELECT m.userId FROM workspace_members m JOIN users u ON u.id = m.userId
    WHERE m.workspaceId = ? AND m.userId <> ? AND u.isDisabled = 0`).all(issue.workspaceId, actorId) as { userId: string }[];
  const mentionedUserIds = resolveMentionedWorkspaceUserIds(
    db,
    issue.workspaceId,
    `${issue.title}\n${body}`,
    actorId,
  );
  const insert = db.prepare(`INSERT INTO notifications
    (id, userId, workspaceId, type, actorUserId, resourceType, resourceId, title, body, createdAt)
    VALUES (?, ?, ?, ?, ?, 'workspace_issue', ?, ?, ?, ?)`);
  for (const member of members) {
    const effectiveType = type === "issue_created" && issue.assigneeId === member.userId ? "issue_assigned" : mentionedUserIds.has(member.userId) ? "issue_mentioned" : type;
    insert.run(uuid(), member.userId, issue.workspaceId, effectiveType, actorId, issue.id, issue.title, body.slice(0, 200), now);
  }
  return members.map((member) => member.userId);
}

/** 事务提交后再向在线成员推送轻量通知事件，避免回滚时误推。 */
export function broadcastNotificationCreated(
  userIds: string[],
  meta: { workspaceId?: string | null; resourceType: string; resourceId: string; type?: string },
): void {
  const uniqueIds = new Set(userIds.filter(Boolean));
  for (const uid of uniqueIds) {
    broadcastToUser(uid, {
      type: "notification:created",
      ...meta,
    } as any);
  }
}

// 每次读取重新检查成员身份和资源存在性，移除成员后不会泄露历史通知。
export const VISIBLE_NOTIFICATIONS = `FROM notifications n
  JOIN workspace_members m ON m.workspaceId = n.workspaceId AND m.userId = n.userId
  JOIN workspace_issues i ON i.id = n.resourceId AND i.workspaceId = n.workspaceId
  WHERE n.userId = ? AND n.resourceType = 'workspace_issue'`;
