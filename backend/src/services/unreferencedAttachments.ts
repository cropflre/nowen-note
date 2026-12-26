import type Database from "better-sqlite3";
import { setImmediate as yieldEventLoop } from "node:timers/promises";

import { ATTACHMENT_REFERENCED_SQL, mindmapAttachmentIdsJson } from "./mindmapAttachments";

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
/**
 * 请求上下文里的标记：文件列表会由权限守卫重建，统计里的“未引用”数量也不对外给出，
 * 内层路由就不必为这两样再把正文核对一遍。没有装这层守卫的 Cloudflare 版照常由路由自己算。
 */
export const FILES_REBUILT_BY_GUARD = "filesRebuiltByGuard";
/** 每批核对多少篇正文；两批之间让出事件循环，别的请求不必等整个笔记库读完。 */
const BATCH_SIZE = 50;

/**
 * 没有被笔记正文、脑图或流程图用到的文件编号。上传不足一天的不算，它可能还没来得及存进正文。
 *
 * 引用索引先排除绝大多数文件，剩下的再核对正文：旧数据的引用可能没有登记，宁可少列，不能把在用的文件说成没用。
 * 正文只找附件编号，不找 `/api/attachments/`：旧版手机写进正文的是本机路径。
 */
export async function unreferencedAttachmentIds(
  db: Database.Database,
  workspaceId: string | null,
  userId: string,
): Promise<string[]> {
  const rows = db.prepare(`
    SELECT a.id FROM attachments a INNER JOIN notes n ON n.id = a.noteId
    WHERE a.trashedAt IS NULL AND ${workspaceId ? "a.workspaceId = ?" : "a.userId = ? AND a.workspaceId IS NULL"}
      AND COALESCE(datetime(a.createdAt) <= datetime('now', '-1 day'), 1)
      AND NOT ${ATTACHMENT_REFERENCED_SQL}
  `).all(workspaceId ?? userId, mindmapAttachmentIdsJson(db, workspaceId, userId)) as { id: string }[];
  const unused = new Map(rows.map(({ id }) => [id.toLowerCase(), id]));
  // 编号不是 UUID 的老文件只能逐个查找。
  const irregular = [...unused].filter(([key]) => key.replace(UUID, "") !== "");

  const page = db.prepare(`SELECT id, content FROM notes
    WHERE COALESCE(workspaceId, 'personal') = ? AND (? IS NOT NULL OR userId = ?) AND id > ? ORDER BY id LIMIT ${BATCH_SIZE}`);
  for (let after = ""; unused.size > 0;) {
    const notes = page.all(workspaceId ?? "personal", workspaceId, userId, after) as { id: string; content: string | null }[];
    for (const { content } of notes) {
      if (!content) continue;
      for (const [id] of content.matchAll(UUID)) unused.delete(id.toLowerCase());
      for (const [key, id] of irregular) if (content.includes(id)) unused.delete(key);
    }
    if (notes.length < BATCH_SIZE) break;
    after = notes[notes.length - 1].id;
    await yieldEventLoop();
  }
  return [...unused.values()];
}
