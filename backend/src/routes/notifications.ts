import { Hono } from "hono";
import { getDb } from "../db/schema.js";
import { IssueError } from "../services/workspaceIssues.js";
import { visibleNotifications } from "../services/notificationListing.js";
import { attentionUnreadCount, DIRECT_NOTIFICATION_TYPES, hasReplicatedNotificationWorkspace, notificationPreferences, updateNotificationPreference } from "../services/workspaceNotificationPreferences.js";
import { resolveUnlockedFolderNodeIds } from "../lib/knowledgeTreePasswordAccess.js";
import { pageParams } from "./workspace-issues.js";

const app = new Hono();
// V1 为登录账号的协作入口，尚未定义公共 API Token 权限范围。
app.use("*", async (c, next) => {
  if (c.req.header("X-Auth-Mode") === "api-token") return c.json({ error: "议题和通知需要账号登录" }, 403);
  await next();
});
app.onError((error, c) => {
  if (error instanceof IssueError) return c.json({ error: error.message }, error.status);
  console.error("[notifications]", error);
  return c.json({ error: "通知操作失败" }, 500);
});
app.use("*", async (c, next) => {
  if (!c.req.header("X-User-Id")) return c.json({ error: "请先登录" }, 401);
  await next();
});


function filterNotifications<T extends { workspaceId: string | null; type: string }>(items: T[], workspace?: string, direct?: string) {
  if (workspace !== undefined && (!workspace || workspace.length > 200)) throw new IssueError("通知工作区筛选参数无效", 400);
  if (direct !== undefined && direct !== "true" && direct !== "false") throw new IssueError("通知类型筛选参数无效", 400);
  // Start from already ACL-filtered notifications; arbitrary workspace IDs never grant access.
  return items.filter((item) => (!workspace || (workspace === "personal" ? item.workspaceId === null : item.workspaceId === workspace))
    && (direct !== "true" || DIRECT_NOTIFICATION_TYPES.has(item.type)));
}

app.get("/", (c) => {
  const userId = c.req.header("X-User-Id")!;
  const { limit, offset } = pageParams(c.req.query("limit"), c.req.query("offset"));
  const unreadOnly = c.req.query("unread") === "true";
  const visible = visibleNotifications(userId, resolveUnlockedFolderNodeIds(getDb(), userId, c.req.header("X-Folder-Unlock-Tokens")));
  const scoped = filterNotifications(visible, c.req.query("workspace"), c.req.query("direct"));
  const filtered = unreadOnly ? scoped.filter((item) => !item.readAt) : scoped;
  const workspaceOptions = [...new Map(visible.map((item) => [item.workspaceId ?? "personal", { id: item.workspaceId ?? "personal", name: item.workspaceName }])).values()];
  const preferences = notificationPreferences(userId);
  return c.json({ items: filtered.slice(offset, offset + limit), total: filtered.length,
    attentionUnreadCount: attentionUnreadCount(visible, preferences), workspacePreferences: preferences, workspacePreferencesOnlineRequired: hasReplicatedNotificationWorkspace(userId),
    unreadCount: visible.filter((item) => !item.readAt).length,
    filteredUnreadCount: scoped.filter((item) => !item.readAt).length, workspaceOptions });
});

app.patch("/preferences/:workspaceId", async (c) => {
  let body: unknown;
  try { body = await c.req.json(); } catch { throw new IssueError("通知偏好参数无效", 400); }
  return c.json(updateNotificationPreference(c.req.header("X-User-Id")!, c.req.param("workspaceId"), body));
});

function markVisibleRead(userId: string, visible: ReturnType<typeof visibleNotifications>) {
  const db = getDb();
  const read = db.prepare("UPDATE notifications SET readAt = ? WHERE id = ? AND userId = ? AND readAt IS NULL");
  const now = new Date().toISOString();
  db.transaction(() => { for (const item of visible) if (!item.readAt) read.run(now, item.id, userId); })();
}

app.post("/read-all", (c) => {
  if (c.req.query("workspace") !== undefined || c.req.query("direct") !== undefined) throw new IssueError("请使用筛选已读接口", 400);
  const userId = c.req.header("X-User-Id")!;
  const db = getDb();
  markVisibleRead(userId, visibleNotifications(userId, resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"))));
  return c.json({ success: true });
});

// Separate route: an older server cannot ignore filter parameters and accidentally mark everything read.
app.post("/read-filtered", (c) => {
  const workspace = c.req.query("workspace");
  const direct = c.req.query("direct");
  if (!workspace && direct !== "true") throw new IssueError("至少需要一种通知筛选条件", 400);
  const userId = c.req.header("X-User-Id")!;
  const db = getDb();
  markVisibleRead(userId, filterNotifications(visibleNotifications(userId, resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"))), workspace, direct));
  return c.json({ success: true });
});

app.post("/:id/read", (c) => {
  const userId = c.req.header("X-User-Id")!;
  const id = c.req.param("id");
  const db = getDb();
  if (!visibleNotifications(userId, resolveUnlockedFolderNodeIds(db, userId, c.req.header("X-Folder-Unlock-Tokens"))).some((item) => item.id === id)) throw new IssueError("通知不存在", 404);
  db.prepare("UPDATE notifications SET readAt = COALESCE(readAt, ?) WHERE id = ? AND userId = ?").run(new Date().toISOString(), id, userId);
  return c.json({ success: true });
});

export default app;
