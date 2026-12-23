/**
 * 附件反向索引（attachment_references）维护工具
 * ---------------------------------------------------------------------------
 * 背景：
 *   /api/files/:id 详情接口需要回答"这张图被哪些笔记引用了"。在 v11 之前
 *   它走 `SELECT FROM notes WHERE content LIKE '%/api/attachments/<id>%'` 的
 *   全表 LIKE 扫描——每查一次都把所有笔记 content 拖一遍 + 字符串子串匹配，
 *   笔记规模上来后必然成为瓶颈（content 字段经常是 JSON / HTML，体积大）。
 *
 *   v11 引入 `attachment_references(attachmentId, noteId)` 复合主键表作为
 *   倒排索引。本模块提供两个核心能力：
 *     1) extractAttachmentIdsFromContent(content): 从 note.content 字符串里
 *        解析出所有 `/api/attachments/<uuid>` 和 `/api/task-attachments/<uuid>`
 *        引用，去重返回 attachmentId 集合。
 *     2) syncReferences(noteId, content): 把 attachment_references 表里
 *        noteId 对应的行**全量同步**到 content 当前实际引用的集合。
 *        实现：diff old/new → 增删行（在调用方提供的事务里执行）。
 *
 * 维护时机（写时维护）：
 *   - POST /api/notes        新笔记创建后 → syncReferences
 *   - PUT  /api/notes/:id    笔记内容更新后 → syncReferences（仅 content 变更时）
 *   - /api/export/import     批量导入后 → 在导入事务末尾对每条 note 调用
 *   - extractInlineBase64Images：内部 INSERT attachment 行**不算**引用维护，
 *     因为它仅在 content 字符串里把 data URI 替换成 /api/attachments/<id>；
 *     真正的"哪条 note 引用哪个附件"由调用方在 extract 完成后调 syncReferences
 *     统一完成（一次性收口，无遗漏）。
 *
 * 维护时机（自动收尾）：
 *   - 笔记删除 → attachment_references.noteId 外键 ON DELETE CASCADE 自动清
 *   - 附件删除 → attachment_references.attachmentId 外键 ON DELETE CASCADE 自动清
 *
 * 不维护的场景（设计取舍）：
 *   - notes.isTrashed = 1：被丢回收站的笔记**保留**引用记录。这样在回收站
 *     里恢复后无需重算；而详情接口可按需根据 references[i].isTrashed 决定
 *     是否展示"已删除"标记（沿用 v10 之前的语义）。
 *   - task-attachments：与本模块表 attachment_references 中 attachmentId 不
 *     强制外键关联（外键只指向 attachments(id)），所以解析出的 task 附件 id
 *     不会被入库。这是个设计简化——task 附件的反查需求未来再单独建表。
 *     当前仅扫 `/api/attachments/<uuid>` 单一前缀。
 *
 * 正则设计：
 *   - 匹配 `/api/attachments/` 前缀 + 标准 UUID v4 形态（8-4-4-4-12 hex）。
 *     避免误匹配类似 `/api/attachments/_orphans/scan` 之类的非 uuid 路径。
 *   - 不分定界（引号 / 括号 / 反引号），uuid 严格匹配本身已经足够防误。
 *   - 旧版手机把本机文件路径写进了正文，形如
 *     `https://localhost/_capacitor_file_/…/attachments/<16 位账号哈希>/<uuid>`，
 *     编号只取账号哈希后面那一段（iOS 的应用目录里本身就有 uuid）。
 *     与 frontend/src/lib/nativeAttachmentPath.ts 是同一条规则，改动时两边一起改。
 */

import type Database from "better-sqlite3";
import { attachmentReferencesRepository } from "../repositories";
import { logSyncWarn } from "../sync/log";
import { isEncryptedNoteFormat } from "./encryptedNotes";
import { prepareCached } from "./preparedStatements";

// 严格 UUID v4 形态：8-4-4-4-12 hex
// 大小写不敏感（部分客户端可能小写化，但生成端是小写，这里兼顾）。
const ATTACHMENT_ID_RE =
  /\/api\/attachments\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;
const NATIVE_ATTACHMENT_PATH_RE =
  /(?:https?|capacitor):\/\/localhost(?::\d+)?\/_(?:capacitor_file|app_file)_\/[^\s"'<>()\\]*?\/attachments\/[0-9a-f]{16}\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![\w-])/gi;

/** 廉价预检：正文里是否可能有附件引用（稳定地址或旧的手机本机路径）。 */
export function mayReferenceAttachments(content: string): boolean {
  return content.includes("/api/attachments/") || /\/_(?:capacitor_file|app_file)_\//.test(content);
}

/**
 * 从 note.content 字符串里解析出所有 attachment id（去重）。
 *
 * 兼容三种语境：
 *   - Tiptap JSON：序列化后形如 `"src":"/api/attachments/<uuid>"`
 *   - HTML：`<img src="/api/attachments/<uuid>">`
 *   - Markdown：`![alt](/api/attachments/<uuid>)`
 * 全靠子串匹配，不需要解析 JSON / HTML / Markdown。
 *
 * 空字符串 / null 安全返回空集合。
 */
export function extractAttachmentIdsFromContent(
  content: string | null | undefined,
): Set<string> {
  const out = new Set<string>();
  if (!content || typeof content !== "string") return out;
  if (!mayReferenceAttachments(content)) return out;

  for (const pattern of [ATTACHMENT_ID_RE, NATIVE_ATTACHMENT_PATH_RE]) {
    for (const match of content.matchAll(pattern)) out.add(match[1].toLowerCase());
  }
  return out;
}

/**
 * 把 attachment_references 表里 noteId 对应的行同步到 content 当前实际引用的集合。
 *
 * 行为：
 *   - 读出 old = SELECT attachmentId FROM attachment_references WHERE noteId = ?
 *   - 计算 new = extractAttachmentIdsFromContent(content)
 *   - toAdd = new - old；toDel = old - new
 *   - 批量 INSERT OR IGNORE / DELETE
 *
 * 幂等：再次以同样的 (noteId, content) 调用是 no-op。
 *
 * 事务：本函数**不**开事务；调用方在自己的事务里调用即可，与
 * extractInlineBase64Images 同款约定，避免嵌套事务。
 *
 * 容错：
 *   - 个别 attachmentId 在 attachments 表中已不存在（脏引用）→ INSERT OR IGNORE
 *     会失败（外键约束），用 try/catch 单条吞错，不阻塞整体维护。这种脏引用
 *     在用户编辑器里也会渲染成"裂图"，不索引才是正确行为。
 */
export function syncReferences(
  db: Database.Database,
  noteId: string,
  content: string | null | undefined,
): { added: number; removed: number } {
  const newSet = extractAttachmentIdsFromContent(content);

  const oldIds = attachmentReferencesRepository.listByNoteId(noteId);
  const oldSet = new Set(oldIds.map((id) => id.toLowerCase()));

  // toAdd / toDel
  const toAdd: string[] = [];
  for (const id of newSet) if (!oldSet.has(id)) toAdd.push(id);
  const toDel: string[] = [];
  for (const id of oldSet) if (!newSet.has(id)) toDel.push(id);

  attachmentReferencesRepository.addReferences(noteId, toAdd);
  const removed = attachmentReferencesRepository.removeReferences(noteId, toDel);

  return { added: toAdd.length, removed };
}

const ADD_REFERENCE_SQL = `INSERT OR IGNORE INTO attachment_references (attachmentId, noteId)
  SELECT a.id, n.id FROM attachments a, notes n WHERE a.id = ? AND n.id = ?`;

/** 同步写入不能因为索引失败而回滚；清理前仍会直接扫描正文，这里只记一条不含正文的日志。 */
function indexWithoutBlockingSync(entityId: string, work: () => void): void {
  try { work(); }
  catch (error) { logSyncWarn("attachment-references.failed", { entityId, sqliteCode: (error as { code?: string }).code }); }
}

/**
 * 同步路径（推送、拉取、冲突副本）写完笔记后登记引用。
 * 整篇加密的正文解析不出编号，保持原样；含加密块时只增不删，避免误丢仍在使用的引用。
 */
export function syncReferencesFromSync(
  db: Database.Database,
  noteId: string,
  content: string,
  contentFormat: string,
): void {
  if (isEncryptedNoteFormat(contentFormat)) return;
  indexWithoutBlockingSync(noteId, () => {
    const current = extractAttachmentIdsFromContent(content);
    const add = prepareCached(db, ADD_REFERENCE_SQL);
    for (const id of current) add.run(id, noteId);
    if (/nowen-encrypted/i.test(content)) return;
    const remove = prepareCached(db, "DELETE FROM attachment_references WHERE attachmentId = ? AND noteId = ?");
    const stored = prepareCached(db, "SELECT attachmentId FROM attachment_references WHERE noteId = ?").all(noteId) as { attachmentId: string }[];
    for (const { attachmentId } of stored) if (!current.has(attachmentId.toLowerCase())) remove.run(attachmentId, noteId);
  });
}

/** 正文可能比附件记录先到。附件写入后，所属笔记确实引用了它才补登记。 */
export function indexLateAttachment(db: Database.Database, attachmentId: string, noteId: string): void {
  indexWithoutBlockingSync(attachmentId, () => {
    const note = db.prepare("SELECT content, contentFormat FROM notes WHERE id = ? AND instr(lower(content), lower(?)) > 0")
      .get(noteId, attachmentId) as { content: string; contentFormat: string } | undefined;
    if (!note || isEncryptedNoteFormat(note.contentFormat)) return;
    if (extractAttachmentIdsFromContent(note.content).has(attachmentId.toLowerCase())) db.prepare(ADD_REFERENCE_SQL).run(attachmentId, noteId);
  });
}
