import * as Y from "yjs";
import type { Migration } from "./migrations.impl.js";
import { ATTACHMENT_ID_PATTERN, relinkAttachmentIds } from "../lib/relinkAttachmentIds.js";
import { withEncryptedBlockWrite } from "../lib/encryptedBlockWrites.js";
import { ensureNormalizedSearchFts } from "../lib/searchIndex.js";

type MigrationDb = Parameters<Migration["up"]>[0];

/** 一份副本附件，和它复制自的团队附件。 */
interface CopiedAttachment {
  copyId: string;
  originalId: string;
  noteId: string;
  userId: string;
}

/**
 * 旧版本「复制到个人空间」留下的记录：副本附件与团队附件共用同一个文件。
 * 复制只能在撤权后执行，所以只认已撤权的团队空间：原附件对本账号已经打不开，改指向副本不会丢东西。
 * 只认本机已经下载到内容的行；服务端没有登记过团队空间，查不到任何记录。
 */
function findCopiedAttachments(db: MigrationDb): CopiedAttachment[] {
  return db.prepare(`
    SELECT c.id AS copyId, o.id AS originalId, c.noteId AS noteId, c.userId AS userId
    FROM attachments c
    JOIN notes n ON n.id = c.noteId AND n.workspaceId IS NULL AND n.userId = c.userId
    JOIN attachments o ON o.path = c.path AND o.id <> c.id
    JOIN notes source ON source.id = o.noteId
    WHERE c.path <> '' AND c.path NOT LIKE 'pending-sync:%'
      AND source.workspaceId IN (
        SELECT workspaceId FROM sync_workspace_scopes WHERE workspaceId IS NOT NULL AND accessStatus = 'access_revoked'
      )
    ORDER BY c.createdAt, c.id
  `).all() as CopiedAttachment[];
}

/** 副本附件归到个人空间并重新排队上传；服务端确认过内容的不动。 */
function queueCopyUpload(db: MigrationDb, copyId: string): void {
  db.prepare("UPDATE attachments SET workspaceId = NULL WHERE id = ? AND workspaceId IS NOT NULL").run(copyId);
  db.prepare(`
    UPDATE attachment_sync_state
    SET status = 'pending', remoteOnly = 0, retryCount = 0, lastError = NULL, updatedAt = datetime('now')
    WHERE attachmentId = ? AND remoteConfirmed = 0
  `).run(copyId);
  db.prepare(`
    INSERT INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly, updatedAt)
    SELECT ?, profileId, 'pending', 0, datetime('now') FROM sync_v2_active_profile
    WHERE NOT EXISTS (SELECT 1 FROM attachment_sync_state WHERE attachmentId = ?)
  `).run(copyId, copyId);
}

/**
 * 打开过协同编辑的 Markdown 笔记，下次会从协同状态还原正文；只改 notes.content 会被旧链接盖回去。
 * 就地替换链接并追加一条增量，其他内容原样保留。
 */
function relinkCollaborativeText(db: MigrationDb, noteId: string, ids: ReadonlyMap<string, string>): void {
  const snapshot = db.prepare("SELECT snapshot_blob, updatesMergedTo FROM note_ysnapshots WHERE noteId = ?")
    .get(noteId) as { snapshot_blob: Uint8Array; updatesMergedTo: number } | undefined;
  const updates = db.prepare("SELECT update_blob FROM note_yupdates WHERE noteId = ? AND id > ? ORDER BY id")
    .all(noteId, snapshot?.updatesMergedTo ?? 0) as Array<{ update_blob: Uint8Array }>;
  if (!snapshot && updates.length === 0) return;

  const doc = new Y.Doc();
  if (snapshot) Y.applyUpdate(doc, new Uint8Array(snapshot.snapshot_blob));
  for (const update of updates) Y.applyUpdate(doc, new Uint8Array(update.update_blob));
  const text = doc.getText("content");
  const current = text.toString();
  const before = Y.encodeStateVector(doc);
  let changed = false;
  // 从后往前替换，前面的下标不受影响（Y.Text 与 JS 字符串用同一套下标）。
  for (const match of [...current.matchAll(ATTACHMENT_ID_PATTERN)].reverse()) {
    const copyId = ids.get(match[0].toLowerCase());
    if (!copyId) continue;
    text.delete(match.index, match[0].length);
    text.insert(match.index, copyId);
    changed = true;
  }
  if (changed) {
    db.prepare("INSERT INTO note_yupdates (noteId, userId, update_blob) VALUES (?, NULL, ?)")
      .run(noteId, Buffer.from(Y.encodeStateAsUpdate(doc, before)));
  }
  doc.destroy();
}

/** 同一团队附件可能被复制过几次：优先用挂在这篇笔记上的那份。 */
function idsFor(noteId: string, userId: string, copies: CopiedAttachment[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const copy of copies) {
    if (copy.userId !== userId) continue;
    const key = copy.originalId.toLowerCase();
    if (!ids.has(key) || copy.noteId === noteId) ids.set(key, copy.copyId);
  }
  return ids;
}

/** 副本笔记和导图仍指向团队附件（连执行复制的电脑也打不开），改指向副本附件。 */
function relinkPersonalContent(db: MigrationDb, copies: CopiedAttachment[]): void {
  // 笔记的搜索触发器调用应用注册的 SQL 函数，启动时它排在迁移之后才注册。
  ensureNormalizedSearchFts(db);
  const addReference = db.prepare("INSERT OR IGNORE INTO attachment_references (attachmentId, noteId) VALUES (?, ?)");
  for (const userId of new Set(copies.map((copy) => copy.userId))) {
    const notes = db.prepare(`
      SELECT id FROM notes WHERE workspaceId IS NULL AND userId = ?
        AND (instr(content, '/api/attachments/') > 0 OR instr(contentText, '/api/attachments/') > 0)
    `).all(userId) as Array<{ id: string }>;
    for (const { id } of notes) {
      const ids = idsFor(id, userId, copies);
      const note = db.prepare("SELECT content, contentText, contentFormat FROM notes WHERE id = ?")
        .get(id) as { content: string; contentText: string; contentFormat: string };
      const content = relinkAttachmentIds(note.content, ids);
      const contentText = relinkAttachmentIds(note.contentText, ids);
      if (content === note.content && contentText === note.contentText) continue;
      try {
        // 版本加一，按原版本号推送：别处改过就进冲突中心，不会被覆盖。
        withEncryptedBlockWrite(db, id, content, note.contentFormat, () =>
          db.prepare("UPDATE notes SET content = ?, contentText = ?, version = version + 1 WHERE id = ?")
            .run(content, contentText, id));
      } catch (error) {
        // 只跳过加密内容的写保护；其他错误照常让迁移失败，不能悄悄记成修好了。
        if (!/ENCRYPTED/.test(`${(error as { code?: string }).code} ${(error as Error).message}`)) throw error;
        console.warn("[migration] skipped relinking a copied note with protected encrypted content");
        continue;
      }
      relinkCollaborativeText(db, id, ids);
      for (const copyId of ids.values()) {
        if (content.includes(copyId)) addReference.run(copyId, id);
      }
    }

    const mindmaps = db.prepare(`
      SELECT id, data FROM mindmaps WHERE workspaceId IS NULL AND userId = ? AND instr(data, '/api/attachments/') > 0
    `).all(userId) as Array<{ id: string; data: string }>;
    for (const mindmap of mindmaps) {
      const data = relinkAttachmentIds(mindmap.data, idsFor("", userId, copies));
      if (data !== mindmap.data) {
        db.prepare("UPDATE mindmaps SET data = ?, updatedAt = datetime('now') WHERE id = ?").run(data, mindmap.id);
      }
    }
  }
}

/**
 * v163: 修复「复制到个人空间」留下的旧记录。
 *
 * 旧版本复制时附件带着团队的 workspaceId，从不登记上传（元数据回流后还被记成 synced），
 * 笔记正文也仍指向团队附件（DCC-001）。
 */
export const copiedAttachmentRepairMigration: Migration = {
  version: 163,
  name: "copied-workspace-attachment-repair",
  up: (db) => {
    // 绝大多数数据库没有撤权过的团队空间，不必扫描附件。
    if (!db.prepare("SELECT 1 FROM sync_workspace_scopes WHERE accessStatus = 'access_revoked' LIMIT 1").get()) return;
    const copies = findCopiedAttachments(db);
    if (copies.length === 0) return;
    for (const copy of copies) queueCopyUpload(db, copy.copyId);
    relinkPersonalContent(db, copies);
  },
};
