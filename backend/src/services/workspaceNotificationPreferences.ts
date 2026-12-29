import { getDb } from "../db/schema.js";
import { IssueError } from "./workspaceIssues.js";

export type WorkspaceNotificationPreference = { workspaceId: string; name: string; subscription: "all" | "direct"; mutedUntil: string | null };
// Direct notifications are never muted. Plugin approvals/rejections are personal, not team prefs.
export const DIRECT_NOTIFICATION_TYPES = new Set(["issue_mentioned", "note_comment_mentioned", "task_assigned", "issue_assigned", "plugin_install_approved", "plugin_install_rejected"]);

export function notificationPreferences(userId: string): WorkspaceNotificationPreference[] {
  // Only authoritative online membership. A local replica cannot enable or mutate team attention settings.
  return getDb().prepare(`SELECT w.id AS workspaceId, w.name, COALESCE(p.subscription,'all') AS subscription, p.mutedUntil
    FROM workspace_members m JOIN workspaces w ON w.id=m.workspaceId
    LEFT JOIN workspace_notification_preferences p ON p.workspaceId=m.workspaceId AND p.userId=m.userId
    WHERE m.userId=? AND w.ownerId NOT LIKE 'sync-remote-%' AND NOT EXISTS (SELECT 1 FROM sync_workspace_scopes s WHERE s.workspaceId=w.id)
    ORDER BY w.name, w.id`).all(userId) as WorkspaceNotificationPreference[];
}

export function hasReplicatedNotificationWorkspace(userId: string): boolean {
  return !!getDb().prepare(`SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspaceId
    WHERE m.userId=? AND (w.ownerId LIKE 'sync-remote-%' OR EXISTS (SELECT 1 FROM sync_workspace_scopes s WHERE s.workspaceId=w.id)) LIMIT 1`).get(userId);
}

export function updateNotificationPreference(userId: string, workspaceId: string, input: unknown, now = Date.now()): WorkspaceNotificationPreference {
  // Validate even partially supplied fields; only one or both explicit preference fields may be updated.
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new IssueError("通知偏好参数无效", 400);
  const body = input as Record<string, unknown>;
  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => key !== "subscription" && key !== "muteForMinutes")) throw new IssueError("通知偏好参数无效", 400);
  if ("subscription" in body && body.subscription !== "all" && body.subscription !== "direct") throw new IssueError("通知订阅方式无效", 400);
  if ("muteForMinutes" in body && body.muteForMinutes !== 0 && body.muteForMinutes !== 60 && body.muteForMinutes !== 1440) throw new IssueError("免打扰时长无效", 400);
  const db = getDb();
  return db.transaction(() => {
    const membership = db.prepare(`SELECT w.name, w.ownerId FROM workspace_members m JOIN workspaces w ON w.id=m.workspaceId WHERE m.userId=? AND m.workspaceId=?`).get(userId, workspaceId) as { name: string; ownerId: string } | undefined;
    if (!membership) throw new IssueError("工作区不存在或无权访问", 404);
    if (membership.ownerId.startsWith("sync-remote-") || db.prepare(`SELECT 1 FROM sync_workspace_scopes WHERE workspaceId=?`).get(workspaceId)) throw new IssueError("请在线登录同步服务端修改工作区通知偏好", 403);
    const previous = db.prepare(`SELECT subscription, mutedUntil FROM workspace_notification_preferences WHERE workspaceId=? AND userId=?`).get(workspaceId, userId) as Pick<WorkspaceNotificationPreference, "subscription" | "mutedUntil"> | undefined;
    const subscription = (body.subscription ?? previous?.subscription ?? "all") as "all" | "direct";
    const mutedUntil = "muteForMinutes" in body ? (body.muteForMinutes ? new Date(now + Number(body.muteForMinutes) * 60000).toISOString() : null) : previous?.mutedUntil ?? null;
    db.prepare(`INSERT INTO workspace_notification_preferences(workspaceId,userId,subscription,mutedUntil) VALUES (?,?,?,?) ON CONFLICT(workspaceId,userId) DO UPDATE SET subscription=excluded.subscription,mutedUntil=excluded.mutedUntil`).run(workspaceId, userId, subscription, mutedUntil);
    return { workspaceId, name: membership.name, subscription, mutedUntil };
  })();
}

export function attentionUnreadCount(items: Array<{ workspaceId: string | null; type: string; readAt: string | null }>, preferences: WorkspaceNotificationPreference[], now = Date.now()): number {
  const byWorkspace = new Map(preferences.map((preference) => [preference.workspaceId, preference]));
  return items.filter((item) => {
    if (item.readAt) return false;
    if (!item.workspaceId || DIRECT_NOTIFICATION_TYPES.has(item.type)) return true;
    const preference = byWorkspace.get(item.workspaceId);
    return !preference || (preference.subscription === "all" && !(preference.mutedUntil && Date.parse(preference.mutedUntil) > now));
  }).length;
}
