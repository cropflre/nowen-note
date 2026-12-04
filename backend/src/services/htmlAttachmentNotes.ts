import type Database from "better-sqlite3";
import { v4 as uuid } from "uuid";

import { getDb } from "../db/schema.js";
import { extractAttachmentIdsFromContent, syncReferences } from "../lib/attachmentRefs.js";
import { readAuthoritativeNoteContent, rebuildBlockAuthorityStore } from "../lib/blockAuthorityStore.js";
import {
  rewriteMarkdownAttachmentLinks,
  rewriteTiptapAttachmentLinks,
  type AttachmentNoteTarget,
} from "../lib/htmlAttachmentNoteLinks.js";
import { stabilizePersistedNoteContent, TransientPersistedImageSourceError } from "../lib/noteContentAttachmentIdentity.js";
import { syncNoteBlocks } from "../lib/noteBlocks.js";
import { syncNoteLinks } from "../lib/noteLinks.js";
import { hasPermission, resolveNotePermission } from "../middleware/acl.js";
import { extractInlineBase64Images } from "../routes/attachments-core.js";
import { resolveFileAttachmentAccess } from "./fileAttachmentAccess.js";
import { resolveKnowledgeNodeAccess } from "./knowledgeCapabilities.js";
import { createKnowledgeChild, KnowledgeTreeError } from "./knowledgeTree.js";
import { yFlush } from "./yjs.js";
import { rebuildYjsSubdocumentsIfEnabled } from "./yjs-subdocuments.js";

export type HtmlAttachmentPlacement = "notebook-root" | "child" | "folder";
export type HtmlAttachmentReplaceMode = "card" | "link" | "keep";

export const MAX_HTML_ATTACHMENT_ITEMS = 50;
const MAX_TITLE_LENGTH = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface HtmlAttachmentConvertItem {
  attachmentId: string;
  title: string;
  /** 前端用编辑器 schema 生成的 tiptap-json 文档（字符串）。 */
  content: string;
}

export interface HtmlAttachmentConvertInput {
  userId: string;
  sourceNoteId: string;
  sourceVersion: number | null;
  placement: HtmlAttachmentPlacement;
  targetParentId: string | null;
  replaceMode: HtmlAttachmentReplaceMode;
  items: HtmlAttachmentConvertItem[];
}

export interface HtmlAttachmentConvertResult {
  source: {
    id: string;
    title: string;
    version: number;
    updatedAt: string;
    contentText: string;
    contentFormat: string;
    changed: boolean;
  };
  created: Array<{
    attachmentId: string;
    noteId: string;
    title: string;
    treeNodeId: string;
    treeParentId: string | null;
    replacedLinks: number;
    version: number;
    updatedAt: string;
    contentText: string;
    notebookId: string | null;
    workspaceId: string | null;
  }>;
  /** 仅 Markdown 源笔记被改写时返回，供路由同步 Yjs 房间。 */
  markdownContent: string | null;
}

export class HtmlAttachmentConvertError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "HtmlAttachmentConvertError";
  }
}

interface SourceNoteRow {
  id: string;
  workspaceId: string | null;
  title: string;
  content: string;
  contentText: string;
  contentFormat: string;
  isLocked: number;
  isTrashed: number;
  version: number;
  updatedAt: string;
  treeNodeId: string;
  treeParentId: string | null;
  treeScopeKey: string;
}

interface AttachmentRow {
  id: string;
  noteId: string;
  userId: string;
  workspaceId: string | null;
  filename: string;
  mimeType: string;
  size: number;
  uploadSource: string | null;
  trashedAt: string | null;
}

interface PreparedItem {
  attachment: AttachmentRow;
  title: string;
  doc: Record<string, unknown>;
}

function fail(code: string, status: 400 | 403 | 404 | 409, message: string, details?: Record<string, unknown>): never {
  throw new HtmlAttachmentConvertError(code, status, message, details);
}

/** 校验并规整请求体；只接受明确的枚举和形状，不信任客户端的 contentText 等派生字段。 */
export function parseHtmlAttachmentConvertBody(userId: string, body: unknown): HtmlAttachmentConvertInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("INVALID_PAYLOAD", 400, "请求格式无效");
  const raw = body as Record<string, unknown>;
  const placement = raw.placement;
  if (placement !== "notebook-root" && placement !== "child" && placement !== "folder") {
    fail("INVALID_PLACEMENT", 400, "无效的放置位置");
  }
  const replaceMode = raw.replaceMode;
  if (replaceMode !== "card" && replaceMode !== "link" && replaceMode !== "keep") {
    fail("INVALID_REPLACE_MODE", 400, "无效的原笔记处理方式");
  }
  const sourceNoteId = typeof raw.sourceNoteId === "string" ? raw.sourceNoteId : "";
  if (!UUID_RE.test(sourceNoteId)) fail("INVALID_PAYLOAD", 400, "缺少源笔记");
  const sourceVersion = Number.isSafeInteger(raw.sourceVersion) ? raw.sourceVersion as number : null;
  if (replaceMode !== "keep" && sourceVersion === null) fail("INVALID_PAYLOAD", 400, "缺少源笔记版本");
  const targetParentId = typeof raw.targetParentId === "string" && raw.targetParentId ? raw.targetParentId : null;
  if (placement === "folder" && !targetParentId) fail("INVALID_PLACEMENT", 400, "请选择目标目录");
  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > MAX_HTML_ATTACHMENT_ITEMS) {
    fail("INVALID_ITEMS", 400, `一次可转换 1–${MAX_HTML_ATTACHMENT_ITEMS} 个附件`);
  }
  const seen = new Set<string>();
  const items = raw.items.map((entry) => {
    const item = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const attachmentId = typeof item.attachmentId === "string" ? item.attachmentId.toLowerCase() : "";
    if (!UUID_RE.test(attachmentId) || seen.has(attachmentId)) fail("INVALID_ITEMS", 400, "附件列表无效");
    seen.add(attachmentId);
    const title = typeof item.title === "string" ? item.title.replace(/\s+/g, " ").trim() : "";
    if (title.length > MAX_TITLE_LENGTH) fail("TITLE_TOO_LONG", 400, `标题不能超过 ${MAX_TITLE_LENGTH} 个字符`);
    if (typeof item.content !== "string") fail("ITEM_CONTENT_INVALID", 400, "转换结果无效");
    return { attachmentId, title, content: item.content };
  });
  return {
    userId,
    sourceNoteId,
    sourceVersion,
    placement,
    targetParentId,
    replaceMode,
    items,
  };
}

function readSourceNote(db: Database.Database, noteId: string): SourceNoteRow | null {
  return (db.prepare(`
    SELECT note.id, note.workspaceId, note.title, note.content, note.contentText, note.contentFormat,
           note.isLocked, note.isTrashed, note.version, note.updatedAt,
           tree.id AS treeNodeId, tree.parentId AS treeParentId, tree.scopeKey AS treeScopeKey
    FROM notes note
    JOIN knowledge_tree_nodes tree
      ON tree.resourceType = 'note' AND tree.resourceId = note.id AND tree.isDeleted = 0
    WHERE note.id = ?
    LIMIT 1
  `).get(noteId) as SourceNoteRow | undefined) || null;
}

function assertSourceAccess(source: SourceNoteRow | null, input: HtmlAttachmentConvertInput): SourceNoteRow {
  if (!source || source.isTrashed === 1) fail("SOURCE_NOT_FOUND", 404, "源笔记不存在或已进入回收站");
  const { permission } = resolveNotePermission(source.id, input.userId);
  if (!hasPermission(permission, "read")) fail("SOURCE_FORBIDDEN", 403, "没有读取源笔记的权限");
  if (input.replaceMode === "keep") return source;
  if (!hasPermission(permission, "write")) fail("SOURCE_READ_ONLY", 403, "没有修改源笔记的权限，只能保留原笔记不变");
  if (source.isLocked === 1) fail("SOURCE_LOCKED", 403, "源笔记已锁定，请先解锁");
  if (source.contentFormat !== "tiptap-json" && source.contentFormat !== "markdown") {
    fail("SOURCE_FORMAT_UNSUPPORTED", 400, "仅支持改写富文本和 Markdown 笔记");
  }
  if (/nowen-encrypted/i.test(source.content || "")) {
    fail("SOURCE_ENCRYPTED", 400, "源笔记包含加密内容，只能保留原笔记不变");
  }
  if (source.version !== input.sourceVersion) {
    fail("VERSION_CONFLICT", 409, "笔记已被更新，请刷新后重试", { currentVersion: source.version });
  }
  return source;
}

function readAttachment(db: Database.Database, attachmentId: string): AttachmentRow | null {
  return (db.prepare(`
    SELECT id, noteId, userId, workspaceId, filename, mimeType, size, uploadSource, trashedAt
    FROM attachments WHERE id = ?
  `).get(attachmentId) as AttachmentRow | undefined) || null;
}

function isHtmlAttachment(attachment: AttachmentRow): boolean {
  const mime = String(attachment.mimeType || "").toLowerCase().split(";")[0].trim();
  return mime === "text/html" || mime === "application/xhtml+xml" || /\.html?$/i.test(attachment.filename || "");
}

function prepareItems(db: Database.Database, input: HtmlAttachmentConvertInput): PreparedItem[] {
  return input.items.map((item) => {
    const attachment = readAttachment(db, item.attachmentId);
    if (!attachment || attachment.trashedAt) fail("ATTACHMENT_NOT_FOUND", 404, "附件不存在或已删除");
    if (!resolveFileAttachmentAccess(attachment, input.userId).canDownload) {
      fail("ATTACHMENT_FORBIDDEN", 403, "没有读取该附件的权限");
    }
    if (!isHtmlAttachment(attachment)) fail("ATTACHMENT_NOT_HTML", 400, "只能转换 HTML 附件");
    let doc: unknown;
    try {
      doc = JSON.parse(item.content);
    } catch {
      doc = null;
    }
    if (!doc || typeof doc !== "object" || (doc as any).type !== "doc" || !Array.isArray((doc as any).content)) {
      fail("ITEM_CONTENT_INVALID", 400, "转换结果无效");
    }
    const fallbackTitle = attachment.filename.replace(/\.[^./\\]+$/, "").trim();
    return { attachment, title: item.title || fallbackTitle || "无标题笔记", doc: doc as Record<string, unknown> };
  });
}

function nearestFolderNodeId(db: Database.Database, nodeId: string | null): string | null {
  let cursor = nodeId;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node = db.prepare("SELECT id, parentId, resourceType FROM knowledge_tree_nodes WHERE id = ? AND isDeleted = 0")
      .get(cursor) as { id: string; parentId: string | null; resourceType: string } | undefined;
    if (!node) return null;
    if (node.resourceType === "notebook") return node.id;
    cursor = node.parentId;
  }
  return null;
}

function resolveTargetParent(db: Database.Database, source: SourceNoteRow, input: HtmlAttachmentConvertInput): string | null {
  let parentId: string | null;
  if (input.placement === "child") {
    parentId = source.treeNodeId;
  } else if (input.placement === "notebook-root") {
    parentId = nearestFolderNodeId(db, source.treeParentId);
  } else {
    const target = db.prepare(`
      SELECT id, scopeKey, resourceType FROM knowledge_tree_nodes WHERE id = ? AND isDeleted = 0
    `).get(input.targetParentId) as { id: string; scopeKey: string; resourceType: string } | undefined;
    if (!target) fail("TARGET_NOT_FOUND", 404, "目标目录不存在");
    if (target.scopeKey !== source.treeScopeKey) fail("TARGET_SCOPE_MISMATCH", 400, "目标目录必须与源笔记在同一空间");
    if (target.resourceType !== "notebook" && target.resourceType !== "note") {
      fail("TARGET_INVALID", 400, "只能放到文件夹或笔记下");
    }
    parentId = target.id;
  }

  if (parentId === null) {
    const actorRootScope = source.workspaceId ? `workspace:${source.workspaceId}` : `personal:${input.userId}`;
    if (source.treeScopeKey !== actorRootScope) fail("TARGET_FORBIDDEN", 403, "没有在目标目录创建内容的权限");
  } else if (!resolveKnowledgeNodeAccess(parentId, input.userId, db).capabilities.canCreate) {
    fail("TARGET_FORBIDDEN", 403, "没有在目标目录创建内容的权限");
  }
  return parentId;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

/** 新笔记末尾保留指向原 HTML 的附件链接：随时可回看原排版，也让附件始终有引用、不被当作孤儿清理。 */
function withSourceAttachmentLink(doc: Record<string, unknown>, attachment: AttachmentRow): string {
  const size = formatBytes(Number(attachment.size));
  const paragraph = {
    type: "paragraph",
    content: [{
      type: "text",
      text: `📎 ${attachment.filename}${size ? ` (${size})` : ""}`,
      marks: [{
        type: "link",
        attrs: { href: `/api/attachments/${attachment.id}`, target: "_blank", rel: "noopener noreferrer nofollow" },
      }],
    }],
  };
  const content = Array.isArray(doc.content) ? doc.content : [];
  return JSON.stringify({ ...doc, type: "doc", content: [...content, paragraph] });
}

function rewriteSourceContent(
  content: string,
  contentFormat: string,
  targets: Map<string, AttachmentNoteTarget>,
  mode: "card" | "link",
): { content: string; replaced: Map<string, number> } {
  if (contentFormat === "markdown") {
    const result = rewriteMarkdownAttachmentLinks(content, targets, mode);
    return { content: result.value, replaced: result.replaced };
  }
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(content || "{}");
  } catch {
    fail("SOURCE_CONTENT_INVALID", 409, "源笔记正文无法解析，已停止改写");
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.content)) return { content, replaced: new Map() };
  const result = rewriteTiptapAttachmentLinks(doc, targets, mode);
  return { content: JSON.stringify(result.value), replaced: result.replaced };
}

function mapKnownError(error: unknown): never {
  if (error instanceof HtmlAttachmentConvertError) throw error;
  if (error instanceof KnowledgeTreeError) {
    const status = error.status === 403 || error.status === 404 || error.status === 409 ? error.status : 400;
    throw new HtmlAttachmentConvertError(error.code, status, error.message);
  }
  if (error instanceof TransientPersistedImageSourceError) {
    throw new HtmlAttachmentConvertError("ITEM_IMAGE_SOURCE_INVALID", 400, "转换结果包含无法保存的临时图片地址");
  }
  throw error;
}

/**
 * 把源笔记引用的 HTML 附件转换为独立 tiptap-json 笔记，并按需改写源笔记里的附件链接。
 *
 * 整个批次在一个事务里完成：任一校验失败都不会留下半成品。附件实体从不删除；
 * 源笔记不再引用的附件把归属转给新笔记（新笔记末尾保留原文件链接）。
 */
export function convertHtmlAttachmentsToNotes(input: HtmlAttachmentConvertInput): HtmlAttachmentConvertResult {
  const db = getDb();
  const initial = assertSourceAccess(readSourceNote(db, input.sourceNoteId), input);
  resolveTargetParent(db, initial, input);
  // Markdown 编辑器的 Yjs 房间可能持有比数据库更新的正文，改写前先落盘。
  if (input.replaceMode !== "keep") yFlush(initial.id);

  try {
    return db.transaction((): HtmlAttachmentConvertResult => {
      const source = assertSourceAccess(readSourceNote(db, input.sourceNoteId), input);
      const items = prepareItems(db, input);
      const parentId = resolveTargetParent(db, source, input);
      const targets = new Map<string, AttachmentNoteTarget>();
      const created: HtmlAttachmentConvertResult["created"] = [];

      for (const item of items) {
        const node = createKnowledgeChild({
          actorUserId: input.userId,
          workspaceId: source.workspaceId,
          parentId,
          nodeType: "note",
          title: item.title,
          db,
        });
        const noteId = node.resourceId;
        const createdNote = db.prepare("SELECT workspaceId, version FROM notes WHERE id = ?")
          .get(noteId) as { workspaceId: string | null; version: number };
        const stable = stabilizePersistedNoteContent(withSourceAttachmentLink(item.doc, item.attachment), "tiptap-json");
        const withImages = extractInlineBase64Images(stable, input.userId, noteId, createdNote.workspaceId).content;
        const synced = syncNoteBlocks(db, noteId, withImages, "tiptap-json");
        db.prepare(`
          UPDATE notes SET content = ?, contentText = ?, contentFormat = 'tiptap-json', updatedAt = datetime('now')
          WHERE id = ?
        `).run(synced.content, synced.contentText, noteId);
        syncReferences(db, noteId, synced.content);
        syncNoteLinks(db, input.userId, noteId, synced.content);
        rebuildBlockAuthorityStore(db, noteId, synced.content, "tiptap-json", {
          noteVersion: createdNote.version,
          operationType: "create",
        });
        rebuildYjsSubdocumentsIfEnabled(db, noteId, synced.content, "tiptap-json");
        targets.set(item.attachment.id, { noteId, title: node.title || item.title });
        created.push({
          attachmentId: item.attachment.id,
          noteId,
          title: node.title || item.title,
          treeNodeId: node.id,
          treeParentId: node.parentId,
          replacedLinks: 0,
          version: createdNote.version,
          updatedAt: "",
          contentText: synced.contentText,
          notebookId: null,
          workspaceId: createdNote.workspaceId,
        });
      }

      let changed = false;
      let markdownContent: string | null = null;
      if (input.replaceMode !== "keep") {
        const authoritative = readAuthoritativeNoteContent(db, source.id, source.content || "").content;
        const rewritten = rewriteSourceContent(authoritative, source.contentFormat, targets, input.replaceMode);
        if (rewritten.replaced.size > 0) {
          db.prepare(`
            INSERT INTO note_versions (
              id, noteId, userId, title, content, contentText, contentFormat, version, changeType, changeSummary
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'edit', ?)
          `).run(
            uuid(), source.id, input.userId, source.title, authoritative, source.contentText,
            source.contentFormat, source.version, `将 ${rewritten.replaced.size} 个 HTML 附件转为笔记`,
          );
          const synced = syncNoteBlocks(db, source.id, rewritten.content, source.contentFormat);
          const update = db.prepare(`
            UPDATE notes SET content = ?, contentText = ?, version = version + 1, updatedAt = datetime('now')
            WHERE id = ? AND version = ?
          `).run(synced.content, synced.contentText, source.id, source.version);
          if (update.changes !== 1) fail("VERSION_CONFLICT", 409, "笔记已被更新，请刷新后重试");
          syncReferences(db, source.id, synced.content);
          syncNoteLinks(db, input.userId, source.id, synced.content);
          rebuildBlockAuthorityStore(db, source.id, synced.content, source.contentFormat, {
            noteVersion: source.version + 1,
            operationType: "whole-save",
          });
          rebuildYjsSubdocumentsIfEnabled(db, source.id, synced.content, source.contentFormat);

          // 源笔记不再引用、且归属于源笔记的附件转给对应新笔记，避免随源笔记删除被级联清掉。
          const stillReferenced = extractAttachmentIdsFromContent(synced.content);
          const moveAttachment = db.prepare(`
            UPDATE attachments SET noteId = ?, workspaceId = ? WHERE id = ? AND noteId = ?
          `);
          for (const entry of created) {
            const attachment = items.find((item) => item.attachment.id === entry.attachmentId)!.attachment;
            if (attachment.noteId === source.id && !stillReferenced.has(attachment.id)) {
              moveAttachment.run(entry.noteId, entry.workspaceId, attachment.id, source.id);
            }
            entry.replacedLinks = rewritten.replaced.get(entry.attachmentId) || 0;
          }
          changed = true;
          if (source.contentFormat === "markdown") markdownContent = synced.content;
        }
      }

      const sourceRow = db.prepare("SELECT title, version, updatedAt, contentText FROM notes WHERE id = ?")
        .get(source.id) as { title: string; version: number; updatedAt: string; contentText: string };
      const readCreated = db.prepare("SELECT version, updatedAt, notebookId FROM notes WHERE id = ?");
      for (const entry of created) {
        const row = readCreated.get(entry.noteId) as { version: number; updatedAt: string; notebookId: string | null };
        entry.version = row.version;
        entry.updatedAt = row.updatedAt;
        entry.notebookId = row.notebookId;
      }
      return {
        source: {
          id: source.id,
          title: sourceRow.title,
          version: sourceRow.version,
          updatedAt: sourceRow.updatedAt,
          contentText: sourceRow.contentText,
          contentFormat: source.contentFormat,
          changed,
        },
        created,
        markdownContent,
      };
    })();
  } catch (error) {
    mapKnownError(error);
  }
}
