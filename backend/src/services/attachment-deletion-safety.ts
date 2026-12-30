import type Database from "better-sqlite3";
import { getDb } from "../db/schema";
import { extractAttachmentIdsFromContent } from "../lib/attachmentRefs";
import { mindmapIdsUsingAttachment, mindmapsByAttachment } from "./mindmapAttachments";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// 每次只读取一条正文，避免每个候选都在全库做一次 instr 搜索。也检查旧版客户端的本机路径。
const CONTENT_SOURCES = [
  "SELECT content AS text FROM notes",
  "SELECT data AS text FROM mindmaps",
  "SELECT content AS text FROM note_versions",
  "SELECT payload AS text FROM sync_outbox WHERE entityType IN ('note','mindmap')",
  "SELECT payload AS text FROM sync_outbox_legacy_unbound WHERE entityType IN ('note','mindmap')",
  ...["basePayload", "localPayload", "remotePayload"].map(
    (column) => `SELECT ${column} AS text FROM sync_conflicts WHERE entityType IN ('note','mindmap')`,
  ),
];

/**
 * 批量清理前，从候选附件里挑出不能删的：
 * - 只剩历史版本、冲突记录或待同步改动在用的：恢复旧版本、改选另一份内容时还要用到；
 * - 实况照片的视频：它是单独的附件，正文里只有照片的编号，照片留着它就要留着。
 *
 * 一次遍历核对整批编号：历史版本往往比正文大得多，不能逐个附件去扫。
 * 只用于批量清理。用户明确删除某个文件时，不因为旧版本用过它而拒绝。
 */
export function attachmentsKeptFromCleanup(db: Database.Database, candidates: string[]): Set<string> {
  const kept = new Set<string>();
  if (!candidates.length) return kept;
  const pending = new Map(candidates.map((id) => [id.toLowerCase(), id]));
  const protect = (id: string) => {
    const candidate = pending.get(id.toLowerCase());
    if (candidate) kept.add(candidate);
  };
  for (const sql of CONTENT_SOURCES) {
    for (const { text } of db.prepare(sql).iterate() as Iterable<{ text: string | null }>) {
      if (text) for (const [id] of text.matchAll(UUID)) protect(id);
    }
  }
  for (const { id } of db.prepare("SELECT attachmentId AS id FROM attachment_references").iterate() as Iterable<{ id: string }>) {
    protect(id);
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_shares'").get()) {
    for (const { id } of db.prepare(`SELECT attachmentId AS id FROM file_shares WHERE isActive = 1
      AND (expiresAt IS NULL OR datetime(expiresAt) > datetime('now'))`).iterate() as Iterable<{ id: string }>) protect(id);
  }
  // 保留对旧版非 UUID 编号的精确匹配。
  for (const id of candidates) {
    if (id.match(UUID)?.[0] !== id && attachmentDeletionRisk(id)) kept.add(id);
  }
  const motions = db.prepare(`SELECT sourceAttachmentId AS photo, variantAttachmentId AS video FROM attachment_media_variants
    WHERE kind = 'original-motion' AND variantAttachmentId IS NOT NULL`).all() as { photo: string; video: string }[];
  const candidateIds = new Set(candidates);
  for (const { photo, video } of motions) {
    if (!candidateIds.has(video)) continue;
    if (!candidateIds.has(photo) || kept.has(photo)) kept.add(video);
  }
  return kept;
}

/**
 * 重新导入或重新同步同一篇笔记时，被新文件替换下来的旧附件里可以删的那些。写好新正文和引用登记之后调用。
 * 别的笔记、脑图、分享还在用的留下，这篇笔记的历史版本要用的也留下。
 */
export function unusedReplacedAttachments<T extends { id: string }>(db: Database.Database, replaced: T[]): T[] {
  const inHistory = db.prepare(`SELECT 1 FROM note_versions v JOIN attachments a ON a.noteId = v.noteId
    WHERE a.id = ? AND instr(v.content, a.id) > 0 LIMIT 1`);
  return replaced.filter(({ id }) => !attachmentDeletionRisk(id) && !inHistory.get(id));
}

/** 整批核对：这些附件里，除 ownNotes 以外还被笔记、脑图、流程图或有效分享使用的。 */
export function attachmentsUsedOutside(db: Database.Database, ids: string[], ownNotes: ReadonlySet<string>): Set<string> {
  const used = new Set<string>();
  if (!ids.length) return used;
  for (const { id, content } of db.prepare("SELECT id, content FROM notes WHERE instr(content, '/attachments/') > 0").iterate() as Iterable<{ id: string; content: string }>) {
    if (!ownNotes.has(id)) for (const attachment of extractAttachmentIdsFromContent(content)) used.add(attachment);
  }
  // 加密笔记的正文看不到附件编号，只能看引用登记。
  for (const { id, note } of db.prepare("SELECT attachmentId AS id, noteId AS note FROM attachment_references").iterate() as Iterable<{ id: string; note: string }>) {
    if (!ownNotes.has(note)) used.add(id);
  }
  for (const id of mindmapsByAttachment(db).keys()) used.add(id);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'file_shares'").get()) {
    for (const { id } of db.prepare(`SELECT attachmentId AS id FROM file_shares WHERE isActive = 1
      AND (expiresAt IS NULL OR datetime(expiresAt) > datetime('now'))`).all() as { id: string }[]) used.add(id);
  }
  return new Set(ids.filter((id) => used.has(id) || used.has(id.toLowerCase())));
}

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
