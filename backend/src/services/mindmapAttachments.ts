import type Database from "better-sqlite3";

import { getUserWorkspaceRole, isFeatureEnabled, resolveWorkspaceFeatures } from "../middleware/acl";
import { canViewNoteThroughFolderPasswords } from "../lib/knowledgeTreePasswordAccess";
import { hasKnowledgeCapability, resolveResourceKnowledgeAccessForTombstone } from "./knowledgeCapabilities";

export interface DiagramReference {
  id: string;
  title: string;
  kind: "mindmap" | "flowchart";
  isTrashed: number;
  updatedAt: string;
}

/**
 * 脑图和流程图节点的附件只存在 mindmaps.data 里：节点的 attachments = [{ id, name, mimeType, size }]。
 * 图是否使用了某个文件以这里为准，不另建索引表，同步和恢复后也不会对不上。
 */

/** 别名 a 的附件被笔记或图使用时为真；参数传 mindmapAttachmentIdsJson 的结果。 */
export const ATTACHMENT_REFERENCED_SQL = `(
  EXISTS(SELECT 1 FROM attachment_references ar WHERE ar.attachmentId = a.id)
  OR a.id IN (SELECT value FROM json_each(?))
)`;

/** 遍历整份数据里的对象；导图的树、自由主题和流程图节点嵌套层级各不相同。 */
function forEachObject(data: unknown, visit: (value: Record<string, unknown>) => void): void {
  const stack: unknown[] = [data];
  while (stack.length > 0) {
    const value = stack.pop();
    if (!value || typeof value !== "object") continue;
    if (!Array.isArray(value)) visit(value as Record<string, unknown>);
    for (const child of Object.values(value)) stack.push(child);
  }
}

/** 使用了这个附件的图，含回收站里的。用 instr 而非 LIKE，与笔记引用的判断一致。 */
export function mindmapIdsUsingAttachment(db: Database.Database, attachmentId: string): string[] {
  return (db.prepare("SELECT id FROM mindmaps WHERE instr(data, ?) > 0").all(attachmentId) as Array<{ id: string }>)
    .map((row) => row.id);
}

/** 附件 id → 使用它的图；不传 scope 时统计全库。 */
export function mindmapsByAttachment(
  db: Database.Database,
  scope?: { workspaceId: string | null; userId: string },
): Map<string, string[]> {
  const scopeSql = !scope ? "" : scope.workspaceId ? "AND workspaceId = ?" : "AND workspaceId IS NULL AND userId = ?";
  const rows = db.prepare(`SELECT id, data FROM mindmaps WHERE instr(data, '"attachments"') > 0 ${scopeSql}`)
    .all(...(scope ? [scope.workspaceId || scope.userId] : [])) as Array<{ id: string; data: string }>;
  const result = new Map<string, string[]>();
  for (const row of rows) {
    const ids = new Set<string>();
    try {
      forEachObject(JSON.parse(row.data), ({ attachments }) => {
        for (const item of Array.isArray(attachments) ? attachments : []) {
          const id = (item as { id?: unknown } | null)?.id;
          if (typeof id === "string" && id) ids.add(id);
        }
      });
    } catch {
      continue; // 数据损坏的图：删除时仍由 mindmapIdsUsingAttachment 兜底。
    }
    for (const id of ids) result.set(id, [...(result.get(id) ?? []), row.id]);
  }
  return result;
}

export const NOTE_FILES_IN_USE_ERROR = "笔记里的文件仍被脑图或流程图使用，请先从节点移除附件（包括回收站中的图）";

/** 这些笔记名下有没有图还在用的文件。文件库的文件都挂在占位笔记下，彻底删除那篇笔记会把它们一起删掉。 */
export function notesOwnMindmapAttachments(db: Database.Database, noteIds: string[]): boolean {
  const ids = JSON.stringify(noteIds);
  if (!db.prepare("SELECT 1 FROM attachments WHERE noteId IN (SELECT value FROM json_each(?)) LIMIT 1").get(ids)) return false;
  const used = JSON.stringify([...mindmapsByAttachment(db).keys()]);
  return Boolean(db.prepare(`SELECT 1 FROM attachments
    WHERE noteId IN (SELECT value FROM json_each(?)) AND id IN (SELECT value FROM json_each(?)) LIMIT 1`).get(ids, used));
}

export function mindmapAttachmentIdsJson(db: Database.Database, workspaceId: string | null, userId: string): string {
  return JSON.stringify([...mindmapsByAttachment(db, { workspaceId, userId }).keys()]);
}

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

/**
 * 列出引用指定附件的脑图 / 流程图（供文件详情页反向引用展示）。
 * 严格按附件所属空间、知识树 ACL 与加密目录状态过滤，不泄露无权访问的图。
 */
export function listDiagramReferencesForAttachment(
  db: Database.Database,
  attachmentId: string,
  scope: { workspaceId: string | null; userId: string },
  unlockedFolderNodeIds: Set<string> = new Set(),
): DiagramReference[] {
  if (!attachmentId || !scope.userId) return [];
  if (scope.workspaceId && !getUserWorkspaceRole(scope.workspaceId, scope.userId)) return [];
  if (!tableExists(db, "mindmaps")) return [];

  const hasTree = tableExists(db, "knowledge_tree_nodes");
  const scopeSql = scope.workspaceId
    ? "m.workspaceId = ?"
    : "m.workspaceId IS NULL AND m.userId = ?";
  const scopeParam = scope.workspaceId ?? scope.userId;

  const rows = (hasTree
    ? db.prepare(`
        SELECT m.id, m.title, m.data, m.updatedAt,
               COALESCE(MAX(CASE WHEN tree.isDeleted = 1 THEN 1 ELSE 0 END), 0) AS isTrashed,
               COUNT(tree.id) AS treeCount
        FROM mindmaps m
        LEFT JOIN knowledge_tree_nodes tree
          ON tree.resourceType = 'mindmap' AND tree.resourceId = m.id
        WHERE ${scopeSql}
          AND instr(m.data, '"attachments"') > 0
          AND instr(m.data, ?) > 0
        GROUP BY m.id
        ORDER BY m.updatedAt DESC
      `).all(scopeParam, attachmentId)
    : db.prepare(`
        SELECT m.id, m.title, m.data, m.updatedAt, 0 AS isTrashed, 0 AS treeCount
        FROM mindmaps m
        WHERE ${scopeSql}
          AND instr(m.data, '"attachments"') > 0
          AND instr(m.data, ?) > 0
        ORDER BY m.updatedAt DESC
      `).all(scopeParam, attachmentId)) as Array<{
    id: string;
    title: string;
    data: string;
    updatedAt: string;
    isTrashed: number;
    treeCount: number;
  }>;

  const results: DiagramReference[] = [];
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.data);
    } catch {
      continue;
    }
    let matched = false;
    forEachObject(parsed, ({ attachments }) => {
      if (matched || !Array.isArray(attachments)) return;
      for (const item of attachments) {
        if ((item as { id?: unknown } | null)?.id === attachmentId) {
          matched = true;
          return;
        }
      }
    });
    if (!matched) continue;

    if (row.treeCount > 0) {
      if (!hasKnowledgeCapability(resolveResourceKnowledgeAccessForTombstone("mindmap", row.id, scope.userId, db), "canView")) {
        continue;
      }
      if (!canViewNoteThroughFolderPasswords(db, row.id, unlockedFolderNodeIds, { includeDeleted: true, resourceType: "mindmap" })) {
        continue;
      }
    }

    const kind = parsed && typeof parsed === "object" && (parsed as { kind?: unknown }).kind === "flowchart"
      ? "flowchart"
      : "mindmap";
    results.push({
      id: row.id,
      title: row.title || "",
      kind,
      isTrashed: row.isTrashed ? 1 : 0,
      updatedAt: row.updatedAt || "",
    });
  }
  return results;
}

/** 公开页面的图数据：附件只留名称，有 id 就可能打开文件；节点对应的任务编号也不公开。 */
export function publicMindmapData(raw: string): string {
  if (!raw.includes('"attachments"') && !raw.includes('"taskId"')) return raw;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return "{}"; // 数据损坏时无法确认里面有没有 id，宁可不显示。
  }
  forEachObject(data, (value) => {
    delete value.taskId;
    if (Array.isArray(value.attachments)) {
      value.attachments = value.attachments.map((item) => ({ name: String((item as { name?: unknown } | null)?.name ?? "") }));
    }
  });
  return JSON.stringify(data);
}

/**
 * 访客存回来的图：公开页面拿不到附件和任务的编号，按节点 id 从现有的图里补回去，不然一保存就丢了。
 * 访客自己带来的不算数，否则能把别人的文件挂进这张图。
 */
export function keepPrivateMindmapParts(edited: string, stored: string): string {
  if (![edited, stored].some((raw) => raw.includes('"attachments"') || raw.includes('"taskId"'))) return edited;
  const kept = new Map<unknown, Record<string, unknown>>();
  forEachObject(JSON.parse(stored), ({ id, taskId, attachments }) => {
    if (taskId !== undefined || attachments !== undefined) kept.set(id, { taskId, attachments });
  });
  const data = JSON.parse(edited) as unknown;
  forEachObject(data, (value) => {
    delete value.taskId;
    delete value.attachments;
    Object.assign(value, kept.get(value.id));
  });
  return JSON.stringify(data);
}

export type MindmapAttachmentBlock = "FEATURE_DISABLED";

/**
 * 这个空间的图能不能添加附件。
 * 团队空间附件已接入 Sync V2 元数据与二进制同步（v1.6.5），仅在空间关闭文件管理功能时禁止添加。
 */
export function mindmapAttachmentBlock(_db: Database.Database, workspaceId: string | null): MindmapAttachmentBlock | null {
  if (!workspaceId) return null;
  if (!isFeatureEnabled(resolveWorkspaceFeatures(workspaceId), "files")) return "FEATURE_DISABLED";
  return null;
}
