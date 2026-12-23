import { getDb } from "../db/schema";
import { mindmapIdsUsingAttachment } from "./mindmapAttachments";

/** Recheck inside the deletion transaction, including trashed and inaccessible notes and diagrams. */
export function attachmentDeletionRisk(id: string, options: { allowTrashed?: boolean } = {}): {
  code: "FILE_IN_USE" | "FILE_SHARED" | "FILE_TRASHED";
  error: string;
  referenceCount?: number;
} | null {
  const db = getDb();
  if (!options.allowTrashed && db.prepare("SELECT 1 FROM attachments WHERE id=? AND trashedAt IS NOT NULL").get(id)) {
    return { code: "FILE_TRASHED", error: "文件已在回收站中，请恢复或从回收站明确永久删除" };
  }
  // 用 instr 而非 LIKE：Durable Object 的 SQLite 限制 LIKE 模式长度（约 50 字节）。
  // 只找附件编号：旧版手机写进正文的是本机路径，不含 `/api/attachments/`。
  const references = db.prepare(`SELECT COUNT(*) AS count FROM (
    SELECT noteId FROM attachment_references WHERE attachmentId = ?
    UNION
    SELECT id FROM notes WHERE instr(lower(content), lower(?)) > 0
  )`).get(id, id) as { count: number };
  if (references.count) {
    return { code: "FILE_IN_USE", error: "文件仍被笔记使用，请先移除引用（包括回收站中的笔记）", referenceCount: references.count };
  }
  const mindmaps = mindmapIdsUsingAttachment(db, id).length;
  if (mindmaps) {
    return { code: "FILE_IN_USE", error: "文件仍被脑图或流程图使用，请先从节点移除附件（包括回收站中的图）", referenceCount: mindmaps };
  }
  const hasShares = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'file_shares'").get();
  if (hasShares && db.prepare(`SELECT 1 FROM file_shares WHERE attachmentId = ? AND isActive = 1
    AND (expiresAt IS NULL OR datetime(expiresAt) > datetime('now')) LIMIT 1`).get(id)) {
    return { code: "FILE_SHARED", error: "文件仍有有效分享链接，请先关闭外部访问" };
  }
  return null;
}
