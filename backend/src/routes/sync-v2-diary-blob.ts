// backend/src/routes/sync-v2-diary-blob.ts
//
// 说说附件的同步通道。说说本身经 Sync V2 同步，diary_attachments 行和文件没有同步实体，
// 由本通道按原 ID 搬运：元数据放请求/响应头，正文是裸字节（同 sync-v2-blob）。
//
//   HEAD /api/sync/v2/diary-blobs/:id   服务端是否已有
//   PUT  /api/sync/v2/diary-blobs/:id   上传（幂等；要求说说已同步到服务端且引用该 ID）
//   GET  /api/sync/v2/diary-blobs/:id   下载
//
// /scopes 下发 diaryAttachments: "v1"，客户端据此决定是否传输。

import { Hono } from "hono";
import type { Context } from "hono";
import crypto from "node:crypto";

import { getDb } from "../db/schema";
import { canManageResource, isFeatureEnabled, resolveWorkspaceFeatures } from "../middleware/acl";
import { checkDiaryUpload } from "../lib/diary-upload-policy";
import { isLocalFirstSyncV2Enabled } from "../sync/flag";
import { resolveAuthorizedScope, type SyncScopeAccessStatus, type SyncScopeDescriptor } from "../sync/scope";
import { diaryReferences } from "../sync/diaryReferences";
import { logSyncInfo } from "../sync/log";
import {
  checkAttachmentObjectExists,
  deleteAttachmentObject,
  getUploadMonthPath,
  readAttachmentObject,
  writeAttachmentObject,
} from "../services/attachment-storage";

const app = new Hono();

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

interface DiaryRow {
  id: string;
  userId: string;
  workspaceId: string | null;
  images: string;
  media: string | null;
  attachments: string | null;
}

interface DiaryAttachmentRow {
  id: string;
  diaryId: string | null;
  userId: string;
  kind: "media" | "file";
  mimeType: string;
  path: string;
  filename: string | null;
}

function openScope(c: Context, access: SyncScopeAccessStatus): { userId: string; scope: SyncScopeDescriptor } | Response {
  if (!isLocalFirstSyncV2Enabled()) return c.json({ error: "Sync V2 未启用", code: "SYNC_V2_DISABLED" }, 404);
  const userId = c.req.header("X-User-Id");
  if (!userId) return c.json({ error: "未授权", code: "UNAUTHORIZED" }, 401);
  let scope: SyncScopeDescriptor;
  try { scope = resolveAuthorizedScope(getDb(), userId, c.req.query("scopeKey"), access); }
  catch { return c.json({ error: "工作区权限不足", code: "SCOPE_FORBIDDEN" }, 403); }
  if (scope.workspaceId && !isFeatureEnabled(resolveWorkspaceFeatures(scope.workspaceId), "diaries")) {
    return c.json({ error: "该功能在当前工作区已被管理员关闭", code: "FEATURE_DISABLED" }, 403);
  }
  return { userId, scope };
}

app.get("/:id", async (c) => {
  const opened = openScope(c, "read");
  if (opened instanceof Response) return opened;
  const { userId, scope } = opened;
  const row = getDb().prepare(`
    SELECT a.id, a.diaryId, a.userId, a.kind, a.mimeType, a.path, a.filename
      FROM diary_attachments a JOIN diaries d ON d.id = a.diaryId
     WHERE a.id = ? AND d.workspaceId IS ? AND (? IS NOT NULL OR d.userId = ?)
  `).get(c.req.param("id"), scope.workspaceId, scope.workspaceId, userId) as DiaryAttachmentRow | undefined;
  if (!row) return c.json({ error: "附件不存在", code: "NOT_FOUND" }, 404);

  c.header("X-Diary-Id", row.diaryId as string);
  c.header("X-Diary-Kind", row.kind);
  c.header("X-Blob-Filename", encodeURIComponent(row.filename || ""));
  c.header("Content-Type", row.mimeType);
  // Hono 把 HEAD 交给 GET 处理器。
  if (c.req.method === "HEAD") {
    const state = await checkAttachmentObjectExists(row.path);
    return c.body(null, state.exists ? 200 : 404);
  }
  const buffer = await readAttachmentObject(row.path).catch(() => null);
  if (!buffer?.length) return c.json({ error: "附件内容缺失", code: "BLOB_NOT_READY" }, 409);
  c.header("X-Blob-Size", String(buffer.length));
  return c.body(new Uint8Array(buffer));
});

app.put("/:id", async (c) => {
  const opened = openScope(c, "write");
  if (opened instanceof Response) return opened;
  const { userId, scope } = opened;
  const db = getDb();
  const id = c.req.param("id");
  const kind = c.req.header("X-Diary-Kind") === "file" ? "file" as const : "media" as const;
  if (!ID_PATTERN.test(id)) return c.json({ error: "附件 ID 无效", code: "INVALID_PAYLOAD" }, 400);

  const diary = db.prepare(`
    SELECT id, userId, workspaceId, images, media, attachments FROM diaries
     WHERE id = ? AND workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
  `).get(c.req.header("X-Diary-Id") || "", scope.workspaceId, scope.workspaceId, userId) as DiaryRow | undefined;
  if (!diary) return c.json({ error: "说说尚未同步到服务端", code: "MISSING_DEPENDENCY" }, 409);
  // 与网页端编辑说说同一条件：作者本人，或团队的管理员。
  if (!canManageResource(diary.userId, diary.workspaceId, userId)) {
    return c.json({ error: "无权修改该说说", code: "SCOPE_FORBIDDEN" }, 403);
  }
  const referenced = diaryReferences(diary).some((ref) => ref.id === id && ref.kind === kind);
  if (!referenced) return c.json({ error: "说说没有引用该附件", code: "MISSING_DEPENDENCY" }, 409);

  const existing = db.prepare("SELECT id, diaryId, userId, kind, mimeType, path, filename FROM diary_attachments WHERE id = ?")
    .get(id) as DiaryAttachmentRow | undefined;
  if (existing && (existing.kind !== kind
    || (existing.diaryId ? existing.diaryId !== diary.id : existing.userId !== userId))) {
    return c.json({ error: "附件 ID 已被占用", code: "SCOPE_FORBIDDEN" }, 403);
  }
  const bind = db.prepare("UPDATE diary_attachments SET diaryId = ?, workspaceId = ? WHERE id = ?");
  if (existing && (await checkAttachmentObjectExists(existing.path)).exists) {
    bind.run(diary.id, diary.workspaceId, id);
    return c.json({ id, stored: true });
  }

  const buffer = Buffer.from(await c.req.arrayBuffer());
  if (!buffer.length) return c.json({ error: "上传内容为空", code: "INVALID_PAYLOAD" }, 400);
  let filename = "";
  try { filename = decodeURIComponent(c.req.header("X-Blob-Filename") || ""); } catch { /* 文件名损坏时按无文件名处理 */ }
  const checked = checkDiaryUpload(kind, existing?.mimeType || c.req.header("Content-Type") || "", buffer.length, filename);
  if ("error" in checked) return c.json({ error: checked.error, code: "INVALID_PAYLOAD" }, checked.status);

  // 路径由服务端生成：客户端给出的 ID 不参与拼路径，不会覆盖别的文件。
  const relPath = `${getUploadMonthPath()}/diary-${crypto.randomUUID()}.${checked.ext}`;
  await writeAttachmentObject(relPath, buffer, checked.mime);
  const saved = existing
    ? db.prepare("UPDATE diary_attachments SET path = ?, size = ? WHERE id = ? AND path = ?")
      .run(relPath, buffer.length, id, existing.path).changes
    : db.prepare(`
        INSERT OR IGNORE INTO diary_attachments (id, diaryId, userId, workspaceId, mimeType, size, path, kind, filename)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, diary.id, userId, diary.workspaceId, checked.mime, buffer.length, relPath, kind,
        kind === "file" ? filename || "attachment" : null).changes;
  if (saved) bind.run(diary.id, diary.workspaceId, id);
  else await deleteAttachmentObject(relPath).catch(() => {});
  logSyncInfo("diary-blob.uploaded", { entityId: id });
  return c.json({ id, stored: true });
});

export default app;
