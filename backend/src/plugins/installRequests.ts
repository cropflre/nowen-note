import crypto from "node:crypto";
import { getDb } from "../db/schema.js";
import { isSystemAdmin } from "../middleware/acl.js";
import { broadcastNotificationCreated } from "../services/workspaceIssues.js";
import { getBundledOfficialPlugin } from "./bundledOfficialPlugins.js";

export interface PluginInstallRequest {
  id: string; pluginId: string; pluginName: string; requestedBy: string; requesterName: string | null;
  status: "pending" | "approved" | "rejected"; decidedAt: string | null; createdAt: string;
}

/** One person cannot flood the administrators. */
const MAX_PENDING_PER_USER = 20;

function coded(message: string, code: string): Error { return Object.assign(new Error(message), { code }); }

/** The name comes from a verified catalogue, never from the applicant. */
function catalogueName(pluginId: string): string {
  const bundled = getBundledOfficialPlugin(pluginId);
  if (bundled) return bundled.manifest.name;
  const row = getDb().prepare(`SELECT c.metadataJson FROM marketplace_cache c JOIN plugin_sources s ON s.id = c.sourceId
    WHERE c.extensionId = ? AND s.enabled = 1 ORDER BY s.official DESC LIMIT 1`).get(pluginId) as { metadataJson: string } | undefined;
  if (!row) throw coded("扩展目录中没有这个插件", "PLUGIN_NOT_FOUND");
  return String((JSON.parse(row.metadataJson) as { name?: string }).name || pluginId).slice(0, 200);
}

function notify(requestId: string, pluginName: string, userIds: string[], actorId: string, type: string, now: string): void {
  const insert = getDb().prepare(`INSERT INTO notifications
    (id, userId, workspaceId, type, actorUserId, resourceType, resourceId, title, body, createdAt)
    VALUES (?, ?, NULL, ?, ?, 'plugin_install_request', ?, ?, '', ?)`);
  for (const userId of userIds) insert.run(crypto.randomUUID(), userId, type, actorId, requestId, pluginName, now);
}

/** Administrators see every open request; everyone else sees only their own, with the outcome. */
export function listInstallRequests(userId: string): PluginInstallRequest[] {
  const admin = isSystemAdmin(userId);
  return getDb().prepare(`SELECT r.id, r.pluginId, r.pluginName, r.requestedBy, r.status, r.decidedAt, r.createdAt,
      COALESCE(NULLIF(u.displayName, ''), u.username) AS requesterName
    FROM plugin_install_requests r JOIN users u ON u.id = r.requestedBy
    WHERE ${admin ? "r.status = 'pending'" : "r.requestedBy = ?"}
    ORDER BY r.createdAt DESC, r.id LIMIT 200`).all(...(admin ? [] : [userId])) as PluginInstallRequest[];
}

export function requestInstall(pluginId: string, userId: string): PluginInstallRequest {
  if (isSystemAdmin(userId)) throw coded("管理员可以直接安装，不需要申请", "PLUGIN_INSTALL_REQUEST_ADMIN");
  const db = getDb();
  const pluginName = catalogueName(pluginId);
  const installed = db.prepare("SELECT status FROM plugin_registry WHERE id = ?").get(pluginId) as { status: string } | undefined;
  if (installed?.status === "enabled") throw coded("该插件已经可以使用", "PLUGIN_ALREADY_ENABLED");
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const admins = db.transaction(() => {
    const open = db.prepare("SELECT pluginId FROM plugin_install_requests WHERE requestedBy = ? AND status = 'pending'").all(userId) as { pluginId: string }[];
    if (open.some((row) => row.pluginId === pluginId)) throw coded("你已经申请过这个插件，请等待管理员处理", "PLUGIN_INSTALL_REQUEST_EXISTS");
    if (open.length >= MAX_PENDING_PER_USER) throw coded("待处理的申请过多，请等待管理员处理", "PLUGIN_INSTALL_REQUEST_LIMIT");
    db.prepare("INSERT INTO plugin_install_requests (id, pluginId, pluginName, requestedBy, createdAt) VALUES (?, ?, ?, ?, ?)")
      .run(id, pluginId, pluginName, userId, now);
    const ids = (db.prepare("SELECT id FROM users WHERE role = 'admin' AND isDisabled = 0").all() as { id: string }[]).map((row) => row.id);
    notify(id, pluginName, ids, userId, "plugin_install_requested", now);
    return ids;
  })();
  broadcastNotificationCreated(admins, { resourceType: "plugin_install_request", resourceId: id, type: "plugin_install_requested" });
  return listInstallRequests(userId).find((row) => row.id === id)!;
}

function decide(rows: Array<{ id: string; pluginName: string; requestedBy: string }>, status: "approved" | "rejected", actorId: string): void {
  if (!rows.length) return;
  const db = getDb();
  const now = new Date().toISOString();
  const type = `plugin_install_${status}`;
  db.transaction(() => {
    const update = db.prepare("UPDATE plugin_install_requests SET status = ?, decidedBy = ?, decidedAt = ? WHERE id = ? AND status = 'pending'");
    for (const row of rows) if (update.run(status, actorId, now, row.id).changes) notify(row.id, row.pluginName, [row.requestedBy], actorId, type, now);
  })();
  for (const row of rows) broadcastNotificationCreated([row.requestedBy], { resourceType: "plugin_install_request", resourceId: row.id, type });
}

export function rejectInstallRequest(id: string, actorId: string): void {
  const row = getDb().prepare("SELECT id, pluginName, requestedBy FROM plugin_install_requests WHERE id = ? AND status = 'pending'")
    .get(id) as { id: string; pluginName: string; requestedBy: string } | undefined;
  if (!row) throw coded("申请不存在或已处理", "PLUGIN_INSTALL_REQUEST_NOT_FOUND");
  decide([row], "rejected", actorId);
}

/**
 * There is deliberately no "approve" call: a request is approved by the plugin actually running, which only happens
 * after an administrator went through the ordinary install and permission review.
 */
export function settleInstallRequests(pluginId: string, actorId: string): void {
  const db = getDb();
  const plugin = db.prepare("SELECT status FROM plugin_registry WHERE id = ?").get(pluginId) as { status: string } | undefined;
  if (plugin?.status !== "enabled") return;
  decide(db.prepare("SELECT id, pluginName, requestedBy FROM plugin_install_requests WHERE pluginId = ? AND status = 'pending'")
    .all(pluginId) as Array<{ id: string; pluginName: string; requestedBy: string }>, "approved", actorId);
}
