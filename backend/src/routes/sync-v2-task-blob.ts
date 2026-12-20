import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { getDb } from "../db/schema";
import { canManageResource, isFeatureEnabled, resolveWorkspaceFeatures } from "../middleware/acl";
import { getTaskAttachmentExtension, getTaskAttachmentMaxSizeBytes, isBlockedTaskAttachment } from "../lib/task-attachment-policy";
import { deleteAttachmentObject, getUploadMonthPath, readAttachmentObject, writeAttachmentObject } from "../services/attachment-storage";
import { isLocalFirstSyncV2Enabled } from "../sync/flag";
import { resolveAuthorizedScope, type SyncScopeDescriptor } from "../sync/scope";
import { deleteTaskAttachment } from "../sync/taskAttachmentDeletion";
import type { TaskAttachmentRecord } from "../repositories/taskAttachmentsRepository";

type Task = { id: string; userId: string; workspaceId: string | null; archivedAt: string | null };
const app = new Hono<{ Variables: { userId: string; scope: SyncScopeDescriptor } }>();
const PAGE_SIZE = 500;

app.use("*", async (c, next) => {
  if (!isLocalFirstSyncV2Enabled()) return c.json({ code: "SYNC_V2_DISABLED" }, 404);
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ code: "UNAUTHORIZED" }, 401);
  const access = ["HEAD", "GET"].includes(c.req.method) ? "read" : "write";
  let scope: SyncScopeDescriptor;
  try { scope = resolveAuthorizedScope(getDb(), userId, c.req.query("scopeKey"), access); }
  catch { return c.json({ code: "SCOPE_FORBIDDEN" }, 403); }
  if (scope.workspaceId && !isFeatureEnabled(resolveWorkspaceFeatures(scope.workspaceId), "tasks")) {
    return c.json({ code: "FEATURE_DISABLED" }, 403);
  }
  c.set("userId", userId);
  c.set("scope", scope);
  c.header("Cache-Control", "no-store");
  await next();
});

// 附件区文件不一定出现在标题或描述里，按任务归属列出。缺项不等于删除。
app.get("/manifest", (c) => {
  const { workspaceId } = c.var.scope;
  const items = getDb().prepare(`
    SELECT a.id,a.taskId,0 AS deleted FROM task_attachments a JOIN tasks t ON t.id=a.taskId
    WHERE a.id>@after AND t.workspaceId IS @workspaceId AND (@workspaceId IS NOT NULL OR t.userId=@userId)
    UNION ALL
    SELECT s.id,s.taskId,1 AS deleted FROM task_attachment_sync s JOIN tasks t ON t.id=s.taskId
    WHERE s.status IN ('deleted','deleting') AND s.id>@after
      AND t.workspaceId IS @workspaceId AND (@workspaceId IS NOT NULL OR t.userId=@userId)
    ORDER BY 1 LIMIT @limit
  `).all({ after: c.req.header("X-After-Id") || "", workspaceId, userId: c.var.userId, limit: PAGE_SIZE + 1 });
  return c.json({ items: items.slice(0, PAGE_SIZE), more: items.length > PAGE_SIZE });
});

app.get("/:id", async (c) => {
  const { workspaceId } = c.var.scope;
  const row = getDb().prepare(`
    SELECT a.* FROM task_attachments a JOIN tasks t ON t.id=a.taskId
    WHERE a.id=? AND t.workspaceId IS ? AND (? IS NOT NULL OR t.userId=?)
  `).get(c.req.param("id"), workspaceId, workspaceId, c.var.userId) as TaskAttachmentRecord | undefined;
  if (!row) return c.json({ code: "NOT_FOUND" }, 404);
  const bytes = await readAttachmentObject(row.path).catch(() => null);
  if (!bytes || bytes.length !== row.size) return c.json({ code: "BLOB_NOT_READY" }, 409);
  c.header("X-Task-Id", row.taskId!);
  c.header("X-Blob-Filename", encodeURIComponent(row.filename));
  c.header("X-Blob-Size", String(row.size));
  c.header("X-Blob-Sha256", createHash("sha256").update(bytes).digest("hex"));
  c.header("X-Blob-Created", row.createdAt);
  c.header("Content-Type", row.mimeType);
  c.header("Content-Disposition", "attachment");
  return c.body(new Uint8Array(bytes));
});

function writableTask(id: string, workspaceId: string | null, userId: string): Task | undefined {
  const task = getDb().prepare("SELECT id,userId,workspaceId,archivedAt FROM tasks WHERE id=? AND workspaceId IS ?")
    .get(id, workspaceId) as Task | undefined;
  if (task && !task.archivedAt && canManageResource(task.userId, workspaceId, userId)) return task;
}

app.put("/:id", async (c) => {
  const id = c.req.param("id");
  const { userId, scope: { workspaceId } } = c.var;
  const taskId = c.req.header("X-Task-Id") || "";
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return c.json({ code: "INVALID_PAYLOAD" }, 400);
  if (!writableTask(taskId, workspaceId, userId)) return c.json({ code: "SCOPE_FORBIDDEN" }, 403);
  let filename: string;
  try { filename = decodeURIComponent(c.req.header("X-Blob-Filename") || ""); }
  catch { return c.json({ code: "INVALID_PAYLOAD" }, 400); }
  const mime = (c.req.header("Content-Type") || "application/octet-stream").split(";")[0].trim().toLowerCase();
  if (!filename || isBlockedTaskAttachment(filename, mime)) return c.json({ code: "INVALID_PAYLOAD" }, 415);
  const max = getTaskAttachmentMaxSizeBytes();
  if (Number(c.req.header("Content-Length")) > max) return c.json({ code: "INVALID_PAYLOAD" }, 413);
  const bytes = Buffer.from(await c.req.arrayBuffer());
  if (bytes.length > max) return c.json({ code: "INVALID_PAYLOAD" }, 413);
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== c.req.header("X-Blob-Sha256")) return c.json({ code: "INVALID_PAYLOAD" }, 400);
  const db = getDb();
  const existing = db.prepare("SELECT * FROM task_attachments WHERE id=?").get(id) as TaskAttachmentRecord | undefined;
  if (existing) {
    if (existing.taskId !== taskId || existing.userId !== userId || existing.filename !== filename || existing.mimeType !== mime) {
      return c.json({ code: "SCOPE_FORBIDDEN" }, 403);
    }
    const previous = await readAttachmentObject(existing.path).catch(() => null);
    if (!previous || !previous.equals(bytes)) return c.json({ code: "VERSION_CONFLICT" }, 409);
    return c.json({ id, taskId, hash });
  }

  const path = `${getUploadMonthPath()}/task-${randomUUID()}.${getTaskAttachmentExtension(filename, mime)}`;
  await writeAttachmentObject(path, bytes, mime);
  let saved = false;
  try {
    // 传输期间可能撤权、归档或删除，不允许迟到的上传覆盖现有文件或复活已删附件。
    if (!writableTask(taskId, workspaceId, userId)) return c.json({ code: "SCOPE_FORBIDDEN" }, 403);
    if (workspaceId) {
      try { resolveAuthorizedScope(db, userId, c.var.scope.scopeKey, "write"); }
      catch { return c.json({ code: "SCOPE_FORBIDDEN" }, 403); }
    }
    saved = !!db.prepare(`
      INSERT OR IGNORE INTO task_attachments(id,taskId,userId,workspaceId,filename,mimeType,size,path)
      SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM task_attachment_sync WHERE id=? AND status IN ('deleting','deleted')
      )
    `).run(id, taskId, userId, workspaceId, filename, mime, bytes.length, path, id).changes;
    if (!saved) return c.json({ code: "VERSION_CONFLICT" }, 409);
    return c.json({ id, taskId, hash });
  } finally {
    if (!saved) await deleteAttachmentObject(path).catch(() => {});
  }
});

app.delete("/:id", async (c) => {
  const db = getDb();
  const { userId, scope: { workspaceId } } = c.var;
  const id = c.req.param("id");
  const taskId = c.req.header("X-Task-Id") || "";
  if (!writableTask(taskId, workspaceId, userId)) return c.json({ code: "SCOPE_FORBIDDEN" }, 403);
  const row = db.prepare("SELECT id,taskId,path FROM task_attachments WHERE id=? AND taskId=?")
    .get(id, taskId) as TaskAttachmentRecord | undefined;
  if (row) await deleteTaskAttachment(db, row, userId, true);
  else if (!db.prepare("SELECT 1 FROM task_attachment_sync WHERE id=? AND taskId=? AND status='deleted'").get(id, taskId)) {
    return c.json({ code: "NOT_FOUND" }, 404);
  }
  return c.json({ id, taskId, deleted: true });
});

export default app;
