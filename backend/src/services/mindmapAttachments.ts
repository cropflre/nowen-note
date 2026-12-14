import type Database from "better-sqlite3";

import { isFeatureEnabled, resolveWorkspaceFeatures } from "../middleware/acl";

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

export type MindmapAttachmentBlock = "FEATURE_DISABLED" | "WORKSPACE_SYNC_UNSUPPORTED";

/**
 * 这个空间的图能不能添加附件。
 * 桌面端同步团队空间时只传附件的登记信息，不传文件内容，别人会打不开，所以先不让添加。
 */
export function mindmapAttachmentBlock(db: Database.Database, workspaceId: string | null): MindmapAttachmentBlock | null {
  if (!workspaceId) return null;
  if (!isFeatureEnabled(resolveWorkspaceFeatures(workspaceId), "files")) return "FEATURE_DISABLED";
  const synced = db.prepare(`
    SELECT 1 FROM sync_workspace_scopes scope
    JOIN sync_profiles profile ON profile.id = scope.profileId AND profile.enabled = 1
    WHERE scope.workspaceId = ? LIMIT 1
  `).get(workspaceId);
  return synced ? "WORKSPACE_SYNC_UNSUPPORTED" : null;
}
