import { assertPermanentNoteDeletion } from "./noteDeletion";
import { applyAssetOrganization, readAssetMetadata } from "./assetOrganization";
import { canManageAttachmentTrash, purgeTrashedRows, syncedDeletionRisk } from "../services/attachment-trash";
import type { FileAttachmentAccessRow } from "../services/fileAttachmentAccess";
import { TASK_SYNC_FIELDS, taskSyncValues } from "./taskFields.js";
import { invalidTaskDateField } from "../lib/taskDates.js";
import { guardTaskRecurrenceWrite, removeTaskOccurrences, taskRemovalRows } from "../lib/taskRecurrenceDeletion.js";
import { withEncryptedBlockWrite } from "../lib/encryptedBlockWrites.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { guardEncryptedNoteMutation, guardEncryptedBlockWriter } from "../lib/encryptedNotes.js";
import { normalizeNoteType, upsertExcelDocumentFromSync } from "../services/excelData.js";
import { runChangeFeedSuppressed } from "./suppression";
import { SyncError } from "./errors";
import type { SyncEntityType, SyncOperation } from "./types";
import { normalizeNoteThemeId } from "../lib/noteThemeId";
import { normalizeNoteColorMark } from "../lib/noteColorMark";
import { normalizeDiaryFileAttachments } from "../lib/diary-file-attachments";
import { KEEP_EXISTING_UPLOAD_SOURCE_SQL, syncedUploadSource } from "../lib/attachmentUploadSource";
import { indexLateAttachment, syncReferencesFromSync } from "../lib/attachmentRefs";
import { applyKnowledgeTreeStructureMutation } from "./knowledgeTreeStructure.js";
import { SERVER_PUSH_MODE, applyNotebookUpserts, withNotebookLive } from "./notebookApply";
import { noteVersionsRepository } from "../repositories/noteVersionsRepository";

/**
 * Sync V2 服务端 mutation 应用层。
 *
 * 三条硬性约束：
 *
 * 1. 幂等。客户端请求超时后无法确认服务端是否成功，必然重发同一个
 *    mutationId。重发不能产生第二条数据，必须返回首次的结果语义。
 *    实现方式是"查台账 → 业务写入 → 记台账"全部在同一事务内。
 *
 * 2. 不静默覆盖正文。note 的 upsert 携带 baseVersion，与服务端当前
 *    version 不一致就返回 VERSION_CONFLICT，交由冲突中心处理。
 *
 * 3. 不产生同步回环。应用远端 mutation 属于"来自客户端的真实修改"，
 *    因此**不**抑制 Change Feed（其他设备需要看到它）；
 *    只有客户端把服务端变更写回本地时才抑制，那发生在客户端侧。
 */

export interface ApplyMutationInput {
  userId: string;
  deviceId: string;
  mutationId: string;
  entityType: SyncEntityType | "knowledge_tree_node" | "attachment_organization";
  entityId: string;
  operation: SyncOperation;
  baseVersion?: number;
  payload?: Record<string, unknown>;
  /** 已授权 Scope 对应的 workspaceId；null 表示个人空间。 */
  workspaceId?: string | null;
}

export interface ApplyMutationResult {
  mutationId: string;
  status: "applied" | "duplicate" | "conflict";
  version?: number;
  code?: string;
  serverVersion?: number;
  serverPayload?: Record<string, unknown>;
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bit(value: unknown): number {
  return value ? 1 : 0;
}

function workspaceIdOf(input: ApplyMutationInput): string | null {
  return input.workspaceId ?? null;
}

/** 查台账：已处理过的 mutation 直接返回首次结果。 */
function findApplied(
  db: Database.Database,
  mutationId: string,
  userId: string,
): { resultVersion: number | null } | null {
  const row = db.prepare(`
    SELECT resultVersion FROM sync_v2_applied_mutations
    WHERE mutationId = ? AND userId = ?
  `).get(mutationId, userId) as { resultVersion: number | null } | undefined;
  return row || null;
}

function recordApplied(
  db: Database.Database,
  input: ApplyMutationInput,
  resultVersion: number | null,
): void {
  db.prepare(`
    INSERT INTO sync_v2_applied_mutations (
      mutationId, userId, deviceId, entityType, entityId, operation, resultVersion, appliedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    input.mutationId,
    input.userId,
    input.deviceId,
    input.entityType,
    input.entityId,
    input.operation,
    resultVersion,
  );
}

/**
 * 实体 ID 由客户端给出。同 ID 的行已经存在却不在本次推送的空间里时必须拒绝，
 * 否则知道 ID 就能改到别的账号、别的空间的数据。
 * `foreignRow` 依次接收：实体 ID、workspaceId、workspaceId、userId。
 */
function assertNotForeignRow(db: Database.Database, input: ApplyMutationInput, foreignRow: string): void {
  const workspaceId = workspaceIdOf(input);
  if (db.prepare(foreignRow).get(input.entityId, workspaceId, workspaceId, input.userId)) {
    throw new SyncError("SCOPE_FORBIDDEN", "该记录不属于当前同步空间");
  }
}

const foreignRowOf = (table: "diaries" | "mindmaps") =>
  `SELECT 1 FROM ${table} WHERE id = ? AND NOT (workspaceId IS ? AND (? IS NOT NULL OR userId = ?))`;

// ---------------------------------------------------------------------------
// 各实体的写入
// ---------------------------------------------------------------------------

function applyNotebook(db: Database.Database, input: ApplyMutationInput): number | null {
  assertNotForeignRow(db, input, `SELECT 1 FROM notebooks WHERE id=? AND NOT (workspaceId IS ? AND (? IS NOT NULL OR userId=?))`);
  if (input.operation === "delete") {
    // 软删除：notebooks 有 isDeleted 列，硬删会连带级联清掉笔记，
    // 而删除笔记本不应意味着销毁其中的内容。
    db.prepare(`
      UPDATE notebooks SET isDeleted = 1, deletedAt = datetime('now'), updatedAt = datetime('now')
      WHERE id = ? AND workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
    `).run(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
    return null;
  }

  // 目录的父子链接受数据库守卫（父目录必须存在且未删除）。逐条 upsert 会在两种常见情形下被
  // 守卫拒绝：已删除子树里的子目录（父目录先被推上来标记为已删除），以及挂在根文档隐藏容器下的目录
  // （重命名也会重写未变化的 parentId）。统一交给 applyNotebookUpserts：只在父目录真的变了才写
  // parentId，必要时像 activateRootContainer 那样临时让父目录可用。
  //
  // 与本机副本不同，这里对"无法兑现的父目录"选择拒绝而不是回退到根：父目录还没推上来时
  // 客户端的修改留在 Outbox 里等它先到，不能替客户端把 NAS 上的结构改坏。
  applyNotebookUpserts(
    db,
    [{ entityType: "notebook", entityId: input.entityId, operation: "upsert", payload: input.payload ?? {} }],
    { userId: input.userId, workspaceId: workspaceIdOf(input) },
    {},
    SERVER_PUSH_MODE,
  );
  return null;
}

function applyTag(db: Database.Database, input: ApplyMutationInput): number | null {
  assertNotForeignRow(db,input,`SELECT 1 FROM tags WHERE id=? AND NOT (workspaceId IS ? AND (? IS NOT NULL OR userId=?))`);
  if (input.operation === "delete") {
    db.prepare(`DELETE FROM tags WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)`)
      .run(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
    return null;
  }

  const p = input.payload || {};
  db.prepare(`
    INSERT INTO tags (id, userId, name, color, createdAt, workspaceId)
    VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')), ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      color = excluded.color
    WHERE tags.workspaceId IS excluded.workspaceId
      AND (excluded.workspaceId IS NOT NULL OR tags.userId = excluded.userId)
  `).run(
    input.entityId,
    input.userId,
    str(p.name, "未命名标签"),
    str(p.color, "#58a6ff"),
    p.createdAt ?? null,
    workspaceIdOf(input),
  );
  return null;
}

/**
 * note 是唯一带版本冲突检测的实体，因为它承载正文。
 *
 * baseVersion 缺失时按"客户端不知道自己在覆盖什么"处理：
 * 若服务端已存在该笔记，一律判冲突，绝不盲目覆盖正文。
 */
function applyNote(db: Database.Database, input: ApplyMutationInput): number | null {
  assertNotForeignRow(db, input, `SELECT 1 FROM notes WHERE id=? AND NOT (workspaceId IS ? AND (? IS NOT NULL OR userId=?))`);
  const existing = db.prepare(`
    SELECT version, notebookId, themeId, colorMark, title, content, contentText, contentFormat, note_type FROM notes WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)
  `).get(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId) as
    | { version: number; notebookId: string; themeId: string | null; colorMark: string | null; title: string; content: string; contentText: string; contentFormat: string; note_type: string | null }
    | undefined;

  if (input.operation === "delete") {
    if (!existing) {
      if(db.prepare("SELECT 1 FROM notes WHERE id=?").get(input.entityId)) throw new SyncError("SCOPE_FORBIDDEN","笔记不属于当前同步空间");
      return null; // Already deleted: idempotent without reviving the note.
    }
    if (input.baseVersion === undefined || existing.version !== input.baseVersion) {
      throw new SyncError("VERSION_CONFLICT", `服务端版本 ${existing.version}`);
    }
    assertPermanentNoteDeletion(db,input.entityId,input.userId);
    const attachments=db.prepare("SELECT id,path FROM attachments WHERE noteId=?").all(input.entityId);
    db.prepare("INSERT INTO sync_note_deletion_cleanup(mutationId,noteId,attachments) VALUES(?,?,?)")
      .run(input.mutationId,input.entityId,JSON.stringify(attachments));
    db.prepare(`DELETE FROM notes WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)`)
      .run(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
    return null;
  }

  const p = input.payload || {};

  // 新建或挪动时，目标目录必须在本次推送的空间里：否则能把笔记塞进别人共享中的笔记本。
  // 原地保存不查，存量数据里目录与笔记的空间不一致时仍能继续同步。
  const notebookId = str(p.notebookId);
  if (existing?.notebookId !== notebookId && db.prepare(`SELECT 1 FROM notebooks WHERE id = ?
      AND NOT (workspaceId IS ? AND (? IS NOT NULL OR userId = ?))`)
    .get(notebookId, workspaceIdOf(input), workspaceIdOf(input), input.userId)) {
    throw new SyncError("SCOPE_FORBIDDEN", "目标目录不属于当前同步空间");
  }

  const effective = { ...p, content: str(p.content, "{}"), contentFormat: str(p.contentFormat, "richtext") };
  guardEncryptedNoteMutation(effective, existing);
  guardEncryptedBlockWriter(effective, existing);

  if (existing) {
    const base = input.baseVersion;
    if (base === undefined || existing.version !== base) {
      throw new SyncError("VERSION_CONFLICT", `服务端版本 ${existing.version}`);
    }
    // A pre-trash body update cannot implicitly restore a child while its
    // folder is still deleted. Restoration belongs to the tree lifecycle.
    if (!p.isTrashed && db.prepare(`WITH RECURSIVE ancestry(id,parentId,isDeleted) AS (
      SELECT id,parentId,isDeleted FROM knowledge_tree_nodes WHERE id=?
      UNION SELECT t.id,t.parentId,t.isDeleted FROM knowledge_tree_nodes t JOIN ancestry a ON t.id=a.parentId
    ) SELECT 1 FROM ancestry WHERE id<>? AND isDeleted=1 LIMIT 1`).get(`note:${input.entityId}`,`note:${input.entityId}`)) {
      throw new SyncError("VERSION_CONFLICT","所在目录仍在回收站，请先恢复目录后处理正文修改");
    }
    const nextVersion = existing.version + 1;
    // 日记只在各自的库里登记类型和日期，对方发回来的是普通笔记，不能因此移出日记列表。
    const resolvedNoteType = existing.note_type === "journal" ? "journal"
      : Object.prototype.hasOwnProperty.call(p, "note_type") || Object.prototype.hasOwnProperty.call(p, "noteType")
        ? normalizeNoteType(p.note_type ?? p.noteType, existing.note_type || "normal", effective.contentFormat)
        : (existing.note_type || "normal");
    // 和网页保存一样，先把修改前的内容留进版本历史，手机上改坏的笔记才找得回来。
    const formatChanged = effective.contentFormat !== existing.contentFormat;
    if ((formatChanged || effective.content !== existing.content || str(p.title, "无标题笔记") !== existing.title)
      && (formatChanged || !noteVersionsRepository.hasRecentEdit(input.entityId))) {
      noteVersionsRepository.create({
        id: randomUUID(), noteId: input.entityId, userId: input.userId, title: existing.title, content: existing.content,
        contentText: existing.contentText, contentFormat: existing.contentFormat, version: existing.version, changeType: "edit",
      });
    }
    withEncryptedBlockWrite(db, input.entityId, effective.content, effective.contentFormat, () => db.prepare(`
      UPDATE notes SET
        notebookId = ?, title = ?, content = ?, contentText = ?, contentFormat = ?, note_type = ?,
        isPinned = ?, isFavorite = ?, isLocked = ?, isArchived = ?, isTrashed = ?,
        trashedAt = ?, themeId = ?, colorMark = ?, sortOrder = ?, version = ?, updatedAt = datetime('now')
      WHERE id = ? AND workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
    `).run(
      str(p.notebookId),
      str(p.title, "无标题笔记"),
      str(p.content, "{}"),
      str(p.contentText),
      str(p.contentFormat, "richtext"),
      resolvedNoteType,
      bit(p.isPinned),
      bit(p.isFavorite),
      bit(p.isLocked),
      bit(p.isArchived),
      bit(p.isTrashed),
      p.trashedAt ?? null,
      Object.prototype.hasOwnProperty.call(p, "themeId")
        ? normalizeNoteThemeId(p.themeId)
        : existing.themeId,
      Object.prototype.hasOwnProperty.call(p, "colorMark")
        ? normalizeNoteColorMark(p.colorMark)
        : existing.colorMark,
      num(p.sortOrder),
      nextVersion,
      input.entityId,
      workspaceIdOf(input),
      workspaceIdOf(input),
      input.userId,
    ), p.encryptedBlocksVersion);
    if (resolvedNoteType === "excel") {
      try {
        upsertExcelDocumentFromSync(db, {
          noteId: input.entityId,
          userId: input.userId,
          workspaceId: workspaceIdOf(input),
          excelData: p.excelData,
          excelRevision: p.excelRevision,
          title: str(p.title, "无标题表格"),
          strict: true,
        });
      } catch {
        throw new SyncError("INVALID_PAYLOAD", "Excel 工作簿同步数据格式无效");
      }
    }
    syncReferencesFromSync(db, input.entityId, effective.content, effective.contentFormat);
    return nextVersion;
  }

  // An update based on an existing revision is not a new entity. An old device
  // must not resurrect a permanently deleted note, even after feed retention.
  if (input.baseVersion !== undefined) throw new SyncError("VERSION_CONFLICT", "远端笔记已删除，请保留冲突或另存为新笔记");

  // 新建：客户端生成 UUID，离线也能创建，不依赖服务端分配 ID。
  const version = Math.max(1, num(p.version, 1));
  const resolvedNoteType = normalizeNoteType(p.note_type ?? p.noteType, "normal", p.contentFormat);
  // 笔记属于一个已删除的目录（例如首次同步上传本机已删除的目录子树）时，目录临时可用：
  // 知识树镜像只有目录未删除才把笔记的树父节点指向它，否则落到根，
  // 而客户端那一侧的树父节点仍指向目录，两边的知识树基线会因此判成结构冲突。
  withNotebookLive(db, { userId: input.userId, workspaceId: workspaceIdOf(input) }, str(p.notebookId), () => db.prepare(`
    INSERT INTO notes (
      id, userId, notebookId, workspaceId, title, content, contentText, contentFormat, note_type,
      isPinned, isFavorite, isLocked, isArchived, isTrashed, trashedAt,
      themeId, colorMark, version, sortOrder, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              COALESCE(?, datetime('now')), datetime('now'))
  `).run(
    input.entityId,
    input.userId,
    str(p.notebookId),
    workspaceIdOf(input),
    str(p.title, "无标题笔记"),
    str(p.content, "{}"),
    str(p.contentText),
    str(p.contentFormat, "richtext"),
    resolvedNoteType,
    bit(p.isPinned),
    bit(p.isFavorite),
    bit(p.isLocked),
    bit(p.isArchived),
    bit(p.isTrashed),
    p.trashedAt ?? null,
    normalizeNoteThemeId(p.themeId),
    normalizeNoteColorMark(p.colorMark),
    version,
    num(p.sortOrder),
    p.createdAt ?? null,
  ));
  if (resolvedNoteType === "excel") {
    try {
      upsertExcelDocumentFromSync(db, {
        noteId: input.entityId,
        userId: input.userId,
        workspaceId: workspaceIdOf(input),
        excelData: p.excelData,
        excelRevision: p.excelRevision,
        title: str(p.title, "无标题表格"),
        strict: true,
      });
    } catch {
      throw new SyncError("INVALID_PAYLOAD", "Excel 工作簿同步数据格式无效");
    }
  }
  syncReferencesFromSync(db, input.entityId, effective.content, effective.contentFormat);
  return version;
}

/** entityId 形如 "noteId:tagId"。 */
function applyNoteTag(db: Database.Database, input: ApplyMutationInput): number | null {
  const separator = input.entityId.lastIndexOf(":");
  if (separator <= 0) throw new SyncError("INVALID_PAYLOAD", "note_tag entityId 需为 noteId:tagId");
  const noteId = input.entityId.slice(0, separator);
  const tagId = input.entityId.slice(separator + 1);

  // 校验笔记归属：不能通过关系表把别人的笔记挂上自己的标签。
  const owned = db.prepare(`
    SELECT 1 FROM notes WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)
  `).get(noteId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
  if (!owned) throw new SyncError("MISSING_DEPENDENCY", "笔记不存在或无权访问");

  if (input.operation === "delete") {
    db.prepare("DELETE FROM note_tags WHERE noteId = ? AND tagId = ?").run(noteId, tagId);
    return null;
  }

  const tagOwned = db.prepare(`SELECT 1 FROM tags WHERE id = ? AND workspaceId IS ?
    AND (? IS NOT NULL OR userId = ?)`)
    .get(tagId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
  if (!tagOwned) throw new SyncError("MISSING_DEPENDENCY", "标签不存在或无权访问");

  db.prepare("INSERT OR IGNORE INTO note_tags (noteId, tagId) VALUES (?, ?)")
    .run(noteId, tagId);
  return null;
}

/** entityId 形如 "userId:noteId"。 */
function applyFavorite(db: Database.Database, input: ApplyMutationInput): number | null {
  const separator = input.entityId.lastIndexOf(":");
  if (separator <= 0) throw new SyncError("INVALID_PAYLOAD", "favorite entityId 需为 userId:noteId");
  const noteId = input.entityId.slice(separator + 1);

  const owned = db.prepare(`
    SELECT 1 FROM notes WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)
  `).get(noteId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
  if (!owned) throw new SyncError("MISSING_DEPENDENCY", "笔记不存在或无权访问");

  if (input.operation === "delete") {
    db.prepare("DELETE FROM favorites WHERE userId = ? AND noteId = ?")
      .run(input.userId, noteId);
    return null;
  }

  db.prepare(`
    INSERT OR IGNORE INTO favorites (userId, noteId, workspaceId, createdAt)
    VALUES (?, ?, ?, datetime('now'))
  `).run(input.userId, noteId, workspaceIdOf(input));
  return null;
}

/**
 * 附件只同步元数据。
 *
 * 二进制走独立 upload/download：把文件内容塞进 mutation 会让
 * push 请求体不可控，且上传失败时不应阻塞元数据同步。
 * 元数据先通过 push 创建，二进制随后通过 blob PUT 落地。
 * path 在二进制到达前为空字符串，避免产生“先传文件但没有引用”的孤儿对象。
 */
/** 本机已经删掉的文件服务端决定保留：重新记一条变更，让那台电脑把它拿回来。 */
function announceKeptAttachment(db: Database.Database, id: string): void {
  db.prepare(`INSERT INTO sync_changes_v2(entityType,entityId,noteId,userId,workspaceId,operation,version)
    SELECT 'attachment',a.id,a.noteId,a.userId,n.workspaceId,'upsert',NULL FROM attachments a JOIN notes n ON n.id=a.noteId WHERE a.id=?`).run(id);
  db.prepare("UPDATE asset_sync_metadata SET version=version+1,payload=json_set(payload,'$.version',version+1) WHERE id=?").run(`file:${id}`);
}

/** 附件所属笔记在这个空间里。按编号查那一篇，不把空间里的全部笔记列一遍。 */
const ATTACHMENT_NOTE_IN_SCOPE = `EXISTS (
    SELECT 1 FROM notes n WHERE n.id = attachments.noteId AND n.workspaceId IS ? AND (? IS NOT NULL OR n.userId = ?))`;

function deleteAttachment(db: Database.Database, input: ApplyMutationInput): void {
  const scope = [input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId] as const;
  const inScope = `id = ? AND ${ATTACHMENT_NOTE_IN_SCOPE}`;
  // 没有明确的彻底删除标记（旧版桌面端、级联清理）时，回收站里的文件继续保留、可恢复。
  if (input.payload?.purge !== true) {
    db.prepare(`DELETE FROM attachments WHERE ${inScope} AND trashedAt IS NULL`).run(...scope);
    return;
  }
  const row = db.prepare(`SELECT * FROM attachments WHERE ${inScope}`).get(...scope) as
    (FileAttachmentAccessRow & { id: string; trashedAt: string | null }) | undefined;
  if (!row) return;
  // 本机只能彻底删除回收站里的文件。个人空间里服务端这份不在回收站，且整理版本在那之后变过，说明别处已经恢复。
  const version = Number(readAssetMetadata(db, `file:${row.id}`, input.userId)?.version ?? 0);
  const seen = input.payload.pendingBase;
  const restored = !input.workspaceId && !row.trashedAt && !(seen === version || (seen === 0 && version === 1));
  if (restored || !canManageAttachmentTrash(row, input.userId) || syncedDeletionRisk(db, row.id, { allowTrashed: true })) {
    announceKeptAttachment(db, row.id);
    return;
  }
  purgeTrashedRows(db, [row]);
}

function applyAttachment(db: Database.Database, input: ApplyMutationInput): number | null {
  if (input.operation === "delete") {
    deleteAttachment(db, input);
    return null;
  }

  const p = input.payload || {};
  const noteId = typeof p.noteId === "string" ? p.noteId : "";
  if (!noteId || !noteExists(db, noteId, input)) {
    throw new SyncError("MISSING_DEPENDENCY", "附件所属笔记不存在或无权访问");
  }
  // 只校验目标笔记不够：同 ID 附件挂在别处时改 noteId，就等于接管它（随后能读到内容）。
  assertNotForeignRow(db, input, `SELECT 1 FROM attachments WHERE id = ? AND NOT ${ATTACHMENT_NOTE_IN_SCOPE}`);
  db.prepare(`
    INSERT INTO attachments (
      id, noteId, userId, filename, mimeType, size, path, createdAt, workspaceId, hash, uploadSource
    ) VALUES (?, ?, ?, ?, ?, ?, '', COALESCE(?, datetime('now')), ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      noteId = excluded.noteId,
      filename = excluded.filename,
      mimeType = excluded.mimeType,
      size = excluded.size,
      workspaceId = excluded.workspaceId,
      hash = COALESCE(excluded.hash, attachments.hash),
      -- 来源决定文件对工作区成员是否可见、能否被自动清理，只接受上传者本人的修改。
      uploadSource = CASE
        WHEN attachments.userId IS NOT excluded.userId OR ${KEEP_EXISTING_UPLOAD_SOURCE_SQL} THEN attachments.uploadSource
        ELSE excluded.uploadSource
      END
  `).run(
    input.entityId,
    noteId,
    input.userId,
    typeof p.filename === "string" ? p.filename : "attachment",
    typeof p.mimeType === "string" ? p.mimeType : "application/octet-stream",
    Number.isFinite(Number(p.size)) ? Math.max(0, Number(p.size)) : 0,
    typeof p.createdAt === "string" ? p.createdAt : null,
    workspaceIdOf(input),
    typeof p.hash === "string" ? p.hash : null,
    syncedUploadSource(p),
  );
  indexLateAttachment(db, input.entityId, noteId);
  return null;
}

// ---------------------------------------------------------------------------
// 阶段 J：其余个人实体
// ---------------------------------------------------------------------------

/**
 * 任务：可变结构化对象。
 *
 * 冲突策略与 note 不同 —— tasks 表没有 version 列，用 updatedAt 作逻辑版本。
 * 但**不做时间戳大小比较**：两台设备的系统时钟可能相差几分钟，
 * 按时间判定"谁更新"会让慢钟设备的修改被永久吞掉。
 * 因此只要双方 updatedAt 不同就判冲突，交给用户决定。
 */
function applyTask(db: Database.Database, input: ApplyMutationInput): number | null {
  const p = input.payload || {};
  const scopeTask = db.prepare(`SELECT * FROM tasks WHERE id=? AND workspaceId IS ? AND (? IS NOT NULL OR userId=?)`)
    .get(input.entityId,workspaceIdOf(input),workspaceIdOf(input),input.userId) as any;
  const tombstone = db.prepare(`SELECT * FROM task_deletion_tombstones WHERE id=? AND workspaceId IS ? AND (? IS NOT NULL OR userId=?)`)
    .get(input.entityId,workspaceIdOf(input),workspaceIdOf(input),input.userId) as any;
  if ((!scopeTask && db.prepare("SELECT 1 FROM tasks WHERE id=?").get(input.entityId)) || (!tombstone && db.prepare("SELECT 1 FROM task_deletion_tombstones WHERE id=?").get(input.entityId))) {
    throw new SyncError("SCOPE_FORBIDDEN", "任务不属于当前同步作用域");
  }
  if (scopeTask && p.repeatGroupId !== undefined && (p.repeatGroupId || input.entityId) !== (scopeTask.repeatGroupId || input.entityId)) {
    throw new SyncError("VERSION_CONFLICT", "不能通过同步更改循环任务系列");
  }
  const anchor = scopeTask || tombstone || { id: input.entityId, userId: input.userId, workspaceId: workspaceIdOf(input) };
  const removalMode = p.recurrenceAction === "stop" ? "stop" : (input.operation === "delete" ? (p.recurrenceAction === "series" ? "series" : "single") : null);
  const removalRows = removalMode ? taskRemovalRows(db,anchor,removalMode) : [];
  if (input.operation === "delete" && p.recurrenceAction === "stop") removalRows.push(...taskRemovalRows(db,anchor,"single"));
  if (removalRows.some(row => {
    if (row.userId === input.userId) return false;
    if (!row.workspaceId) return true;
    const role = db.prepare("SELECT role FROM workspace_members WHERE workspaceId=? AND userId=?").get(row.workspaceId,input.userId) as {role:string} | undefined;
    return role?.role !== "owner" && role?.role !== "admin";
  })) {
    throw new SyncError("SCOPE_FORBIDDEN", "无权操作部分循环任务");
  }
  if (input.operation === "delete") {
    if (p.recurrenceAction === "stop") removeTaskOccurrences(db,anchor,"stop");
    if (p.recurrenceAction === "series" && anchor) removeTaskOccurrences(db,anchor,"series");
    else if (scopeTask) removeTaskOccurrences(db,scopeTask,"single");
    db.prepare("INSERT OR IGNORE INTO task_deletion_tombstones(id,userId,workspaceId,repeatGroupId,deletedAt) VALUES(?,?,?,?,?)")
      .run(input.entityId,input.userId,workspaceIdOf(input),anchor.repeatGroupId || null,new Date().toISOString());
    // 子任务通过 parentId 的 CASCADE 一并删除，与本地删除语义一致。
    return null;
  }
  if (p.recurrenceAction === "stop" && anchor && p.title === undefined) {
    removeTaskOccurrences(db,anchor,"stop"); return null;
  }
  if (tombstone && !scopeTask) throw new SyncError("VERSION_CONFLICT", "任务已删除，请保留冲突或另建任务");
  const requestedNoteId = typeof p.noteId === "string" ? p.noteId : null;
  const requestedParentId = typeof p.parentId === "string" ? p.parentId : null;
  if (requestedNoteId && !noteExists(db,requestedNoteId,input)) {
    throw new SyncError("MISSING_DEPENDENCY", "任务关联的笔记尚未同步");
  }
  if (requestedParentId && !taskExists(db,requestedParentId,input)) {
    throw new SyncError("MISSING_DEPENDENCY", "父任务尚未同步");
  }
  const existing = db.prepare(
    `SELECT * FROM tasks WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)`,
  ).get(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId) as
    | ({ updatedAt: string; archivedAt: string | null } & Record<string, unknown>)
    | undefined;

  if (existing) {
    // baseVersion 在 task 上承载的是"客户端看到的 updatedAt 哈希"没有意义，
    // 因此直接比对 updatedAt 字符串：不一致说明双方各自改过。
    const clientBase = typeof p.baseUpdatedAt === "string" ? p.baseUpdatedAt : null;
    if (clientBase !== null && clientBase !== existing.updatedAt) {
      throw new SyncError("VERSION_CONFLICT", "任务在服务端已被修改");
    }
  }

  const invalidDate = invalidTaskDateField(p,existing);
  if (invalidDate) throw new SyncError("INVALID_PAYLOAD",`Invalid ${invalidDate}`);
  const taskScope = { id: input.entityId, userId: input.userId, workspaceId: workspaceIdOf(input), repeatGroupId: typeof p.repeatGroupId === "string" ? p.repeatGroupId : (scopeTask?.repeatGroupId ?? null) };
  if (p.recurrenceAction === "stop" && existing) removeTaskOccurrences(db,taskScope,"stop");
  guardTaskRecurrenceWrite(db,taskScope,p.repeatRule ?? existing?.repeatRule);

  const archivedAt = Object.prototype.hasOwnProperty.call(p,"archivedAt") ? (typeof p.archivedAt === "string" ? p.archivedAt : null) : (existing?.archivedAt ?? null);
  if (archivedAt && !p.isCompleted) throw new SyncError("VERSION_CONFLICT", "请先恢复已归档任务");
  db.prepare(`
    INSERT INTO tasks (
      id, userId, title, isCompleted, completedAt, archivedAt, priority, dueDate,
      noteId, parentId, sortOrder, createdAt, updatedAt, workspaceId, ${TASK_SYNC_FIELDS.join(",")}
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), datetime('now'), ?, ${TASK_SYNC_FIELDS.map(() => "?").join(",")})
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      isCompleted = excluded.isCompleted,
      completedAt = excluded.completedAt,
      archivedAt = excluded.archivedAt,
      priority = excluded.priority,
      dueDate = excluded.dueDate,
      noteId = excluded.noteId,
      parentId = excluded.parentId,
      sortOrder = excluded.sortOrder,
      updatedAt = datetime('now'),
      ${TASK_SYNC_FIELDS.map(field => `${field}=excluded.${field}`).join(",")}
  `).run(
    input.entityId,
    input.userId,
    typeof p.title === "string" ? p.title : "",
    p.isCompleted ? 1 : 0,
    typeof p.completedAt === "string" ? p.completedAt : null,
    archivedAt,
    Number.isFinite(p.priority as number) ? Number(p.priority) : 2,
    typeof p.dueDate === "string" ? p.dueDate : null,
    requestedNoteId,
    requestedParentId,
    Number.isFinite(p.sortOrder as number) ? Number(p.sortOrder) : 0,
    typeof p.createdAt === "string" ? p.createdAt : null,
    workspaceIdOf(input),
    ...taskSyncValues(p, existing),
  );
  return null;
}

function noteExists(db: Database.Database, id: string, input: ApplyMutationInput): boolean {
  return !!db.prepare(`SELECT 1 FROM notes WHERE id = ? AND workspaceId IS ?
    AND (? IS NOT NULL OR userId = ?)`)
    .get(id, workspaceIdOf(input), workspaceIdOf(input), input.userId);
}

function taskExists(db: Database.Database, id: string, input: ApplyMutationInput): boolean {
  return !!db.prepare(`SELECT 1 FROM tasks WHERE id = ? AND workspaceId IS ?
    AND (? IS NOT NULL OR userId = ?)`)
    .get(id, workspaceIdOf(input), workspaceIdOf(input), input.userId);
}

/**
 * 任务提醒：依附于 task 的时间型实体。
 *
 * 不参与版本冲突：一条提醒就是 (taskId, offsetMinutes, enabled) 三元组，
 * 两端各自设置同一提醒时结果相同。
 *
 * lastNotifiedAt **不同步** —— 那是"这台设备有没有弹过通知"的本机状态，
 * 同步过来会让另一台设备漏掉提醒。
 */
function applyTaskReminder(db: Database.Database, input: ApplyMutationInput): number | null {
  if (input.operation === "delete") {
    db.prepare("DELETE FROM task_reminders WHERE id = ? AND userId = ?")
      .run(input.entityId, input.userId);
    return null;
  }

  const p = input.payload || {};
  const taskId = typeof p.taskId === "string" ? p.taskId : "";
  if (!taskId || !taskExists(db, taskId, input)) {
    // 提醒无法脱离任务存在：明确报缺依赖，让客户端在 task 同步后重试。
    throw new SyncError("MISSING_DEPENDENCY", "提醒所属任务尚未同步");
  }
  assertNotForeignRow(db, input, `SELECT 1 FROM task_reminders r JOIN tasks t ON t.id = r.taskId
    WHERE r.id = ? AND NOT (t.workspaceId IS ? AND (? IS NOT NULL OR r.userId = ?))`);

  db.prepare(`
    INSERT INTO task_reminders (id, taskId, userId, offsetMinutes, enabled, createdAt)
    VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
    ON CONFLICT(id) DO UPDATE SET
      offsetMinutes = excluded.offsetMinutes,
      enabled = excluded.enabled
  `).run(
    input.entityId,
    taskId,
    input.userId,
    Number.isFinite(p.offsetMinutes as number) ? Number(p.offsetMinutes) : 30,
    p.enabled === false ? 0 : 1,
    typeof p.createdAt === "string" ? p.createdAt : null,
  );
  return null;
}

/**
 * 说说 / 日记：追加型记录。
 *
 * 表里只有 createdAt 没有 updatedAt —— 这类内容发布后极少修改。
 * 因此用幂等 upsert 而不做冲突检测：同 ID 就是同一条记录。
 *
 * images / media / attachments 是 JSON 数组字符串，元素指向 diary_attachments。
 * 那些附件的二进制走独立通道（与 attachments 同理），
 * 此处只同步引用关系。
 */
function applyDiary(db: Database.Database, input: ApplyMutationInput): number | null {
  if (input.operation === "delete") {
    db.prepare(`DELETE FROM diaries WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)`)
      .run(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
    return null;
  }

  const p = input.payload || {};
  const asJsonArray = (value: unknown): string => {
    if (typeof value === "string") {
      // 已是 JSON 字符串：校验可解析，坏数据一律退化为空数组，
      // 否则前端 JSON.parse 会直接抛错把整个列表打崩。
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? value : "[]";
      } catch {
        return "[]";
      }
    }
    return Array.isArray(value) ? JSON.stringify(value) : "[]";
  };
  // 旧客户端的载荷没有 attachments 字段：保留已有附件，普通编辑不能把附件清空。
  const attachmentsProvided = Object.prototype.hasOwnProperty.call(p, "attachments");
  const attachments = normalizeDiaryFileAttachments(p.attachments);
  const images = asJsonArray(p.images);
  const media = asJsonArray(p.media);

  assertNotForeignRow(db, input, foreignRowOf("diaries"));
  db.prepare(`
    INSERT INTO diaries (id, userId, contentText, mood, images, media, attachments, createdAt, workspaceId)
    VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), ?)
    ON CONFLICT(id) DO UPDATE SET
      contentText = excluded.contentText,
      mood = excluded.mood,
      images = excluded.images,
      media = excluded.media,
      attachments = CASE WHEN ? = 1 THEN excluded.attachments ELSE diaries.attachments END
  `).run(
    input.entityId,
    input.userId,
    typeof p.contentText === "string" ? p.contentText : "",
    typeof p.mood === "string" ? p.mood : "",
    images,
    media,
    JSON.stringify(attachments),
    typeof p.createdAt === "string" ? p.createdAt : null,
    workspaceIdOf(input),
    attachmentsProvided ? 1 : 0,
  );
  bindSyncedDiaryUploads(db, input, syncedDiaryMediaIds(images, media), attachments.map((item) => item.id));
  return null;
}

function syncedDiaryMediaIds(images: string, media: string): string[] {
  const ids = new Set<string>();
  for (const item of JSON.parse(media) as unknown[]) {
    if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
      ids.add((item as { id: string }).id);
    }
  }
  for (const item of JSON.parse(images) as unknown[]) {
    if (typeof item === "string") ids.add(item);
  }
  return [...ids];
}

/**
 * Android 等 Local-first 客户端先把媒体/附件直传服务端（此时 diaryId 为 NULL），
 * 说说本身再经 Sync V2 推送。这里把载荷引用的、属于推送者且仍悬空的上传绑定到
 * 这条说说；否则 24h 孤儿清理会把它们当成没发布的上传删掉。
 * 图片/视频只绑 kind='media'，文件附件只绑 kind='file'，与 REST 发布同口径。
 */
function bindSyncedDiaryUploads(
  db: Database.Database,
  input: ApplyMutationInput,
  mediaIds: string[],
  fileIds: string[],
): void {
  const bind = (ids: string[], kind: "media" | "file") => {
    if (ids.length === 0) return;
    db.prepare(`
      UPDATE diary_attachments
         SET diaryId = ?, workspaceId = ?
       WHERE id IN (${ids.map(() => "?").join(",")})
         AND userId = ?
         AND diaryId IS NULL
         AND kind = ?
    `).run(input.entityId, workspaceIdOf(input), ...ids, input.userId, kind);
  };
  bind(mediaIds, "media");
  bind(fileIds, "file");
}

/**
 * 思维导图：版本化文档。
 *
 * data 是整份图的 JSON。这类实体**必须**防覆盖：
 * 盲目写入会让另一台设备上新增的整个分支瞬间消失，而且无法恢复。
 *
 * 与 note 一样用 baseUpdatedAt 比对，不一致即冲突。
 */
function applyMindmap(db: Database.Database, input: ApplyMutationInput): number | null {
  if (input.operation === "delete") {
    db.prepare(`DELETE FROM mindmaps WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)`)
      .run(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId);
    return null;
  }

  const p = input.payload || {};
  assertNotForeignRow(db, input, foreignRowOf("mindmaps"));
  const existing = db.prepare(
    `SELECT updatedAt FROM mindmaps WHERE id = ? AND workspaceId IS ?
      AND (? IS NOT NULL OR userId = ?)`,
  ).get(input.entityId, workspaceIdOf(input), workspaceIdOf(input), input.userId) as
    | { updatedAt: string }
    | undefined;

  if (existing) {
    const clientBase = typeof p.baseUpdatedAt === "string" ? p.baseUpdatedAt : null;
    // 与 note 同一原则：**缺少 base 也判冲突**。
    // 客户端不知道自己在覆盖什么，宁可报冲突也不盲目覆盖整份导图。
    if (clientBase === null || clientBase !== existing.updatedAt) {
      throw new SyncError("VERSION_CONFLICT", "思维导图在服务端已被修改");
    }
  }

  db.prepare(`
    INSERT INTO mindmaps (id, userId, workspaceId, title, data, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')), datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      data = excluded.data,
      updatedAt = datetime('now')
  `).run(
    input.entityId,
    input.userId,
    workspaceIdOf(input),
    typeof p.title === "string" ? p.title : "无标题导图",
    typeof p.data === "string" ? p.data : JSON.stringify(p.data ?? {}),
    typeof p.createdAt === "string" ? p.createdAt : null,
  );
  return null;
}

const APPLIERS: Record<ApplyMutationInput["entityType"], (db: Database.Database, input: ApplyMutationInput) => number | null> = {
  attachment_organization: applyAssetOrganization,
  notebook: applyNotebook,
  note: applyNote,
  tag: applyTag,
  note_tag: applyNoteTag,
  favorite: applyFavorite,
  attachment: applyAttachment,
  task: applyTask,
  task_reminder: applyTaskReminder,
  diary: applyDiary,
  mindmap: applyMindmap,
  knowledge_tree_node: (db, input) => {
    if(input.payload?.lifecycle && input.payload.lifecycleMutationId!==input.mutationId) throw new SyncError("INVALID_PAYLOAD","回收站操作身份不匹配");
    applyKnowledgeTreeStructureMutation(db, {
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      entityId: input.entityId,
      operation: input.operation,
      payload: input.payload,
    });
    return null;
  },
};

/**
 * 应用单条 mutation。
 *
 * 调用方负责开事务——push 的每条 mutation 独立成事务，
 * 这样一条冲突不会回滚同批次已成功的其他条目。
 */
export function applyMutation(
  db: Database.Database,
  input: ApplyMutationInput,
): ApplyMutationResult {
  const already = findApplied(db, input.mutationId, input.userId);
  if (already) {
    // 幂等命中：返回首次的结果，不再执行业务写入。
    return {
      mutationId: input.mutationId,
      status: "duplicate",
      version: already.resultVersion ?? undefined,
    };
  }

  const applier = APPLIERS[input.entityType];
  if (!applier) throw new SyncError("INVALID_PAYLOAD", `不支持的实体：${input.entityType}`);

  const resultVersion = applier(db, input);
  recordApplied(db, input, resultVersion);

  return {
    mutationId: input.mutationId,
    status: "applied",
    version: resultVersion ?? undefined,
  };
}

/**
 * 应用一批远端变更时抑制 Change Feed。
 *
 * 供服务端内部的"从别处导入/回填"路径使用；
 * 常规 push 不走这里，因为其他设备必须看到这些变更。
 */
export function applyWithoutFeed<T>(db: Database.Database, fn: () => T): T {
  return runChangeFeedSuppressed(db, fn);
}
