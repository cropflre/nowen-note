import { Hono } from "hono";

import { logAudit } from "../services/audit.js";
import {
  convertHtmlAttachmentsToNotes,
  HtmlAttachmentConvertError,
  parseHtmlAttachmentConvertBody,
  type HtmlAttachmentConvertResult,
} from "../services/htmlAttachmentNotes.js";
import { broadcastNoteUpdated, broadcastToUser, broadcastYjsUpdate } from "../services/realtime.js";
import { yReplaceContentAsUpdate } from "../services/yjs.js";

const app = new Hono();

function listUpdate(userId: string, note: Record<string, unknown>): void {
  broadcastToUser(userId, {
    type: "note:list-updated",
    note,
    actorUserId: userId,
    actorConnectionId: null,
  } as any);
}

function publish(result: HtmlAttachmentConvertResult, userId: string, actorConnectionId?: string): void {
  const { source } = result;
  if (source.changed && result.markdownContent !== null) {
    // 与 PUT /notes/:id 一致：Markdown 正文改写后同步 Yjs 房间，避免活动房间把旧正文写回。
    try {
      const update = yReplaceContentAsUpdate(source.id, result.markdownContent, userId);
      if (update) broadcastYjsUpdate(source.id, update.updateBase64);
    } catch (error) {
      console.warn("[html-attachment-notes] yjs sync failed:", error instanceof Error ? error.name : typeof error);
    }
  }
  try {
    if (source.changed) {
      broadcastNoteUpdated(source.id, {
        version: source.version,
        updatedAt: source.updatedAt,
        title: source.title,
        contentText: source.contentText,
        actorUserId: userId,
      }, actorConnectionId);
      listUpdate(userId, {
        id: source.id,
        title: source.title,
        contentText: source.contentText,
        updatedAt: source.updatedAt,
        version: source.version,
      });
    }
    for (const note of result.created) {
      listUpdate(userId, {
        id: note.noteId,
        title: note.title,
        contentText: note.contentText,
        updatedAt: note.updatedAt,
        version: note.version,
        notebookId: note.notebookId,
        workspaceId: note.workspaceId,
      });
    }
  } catch (error) {
    console.warn("[html-attachment-notes] realtime publish failed:", error instanceof Error ? error.name : typeof error);
  }
}

// 把 HTML 附件转换为独立笔记，并按需把源笔记里的附件链接换成摘要卡片 / 笔记链接。
app.post("/convert", async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "请求格式无效", code: "INVALID_PAYLOAD" }, 400);
  }
  try {
    const input = parseHtmlAttachmentConvertBody(userId, body);
    const result = convertHtmlAttachmentsToNotes(input);
    publish(result, userId, c.req.header("X-Connection-Id") || undefined);
    // 审计只记录 ID 与选项，不记录标题和正文。
    logAudit(userId, "note", "html_attachments_convert", {
      sourceNoteId: result.source.id,
      placement: input.placement,
      replaceMode: input.replaceMode,
      attachmentIds: result.created.map((item) => item.attachmentId),
      createdNoteIds: result.created.map((item) => item.noteId),
      sourceChanged: result.source.changed,
    }, { targetType: "note", targetId: result.source.id });
    const { markdownContent: _markdownContent, ...response } = result;
    return c.json(response, 201);
  } catch (error) {
    if (error instanceof HtmlAttachmentConvertError) {
      return c.json({ error: error.message, code: error.code, ...(error.details || {}) }, error.status);
    }
    console.error("[html-attachment-notes] convert failed:", error instanceof Error ? error.name : typeof error);
    return c.json({ error: "转换失败", code: "HTML_ATTACHMENT_CONVERT_FAILED" }, 500);
  }
});

export default app;
