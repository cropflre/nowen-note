/**
 * 限定笔记本范围的 API Token 与附件。
 *
 * 附件归哪些笔记本，由首次归属的笔记和所有引用它的笔记推出；待办转笔记还会直接复制正文提到的附件。
 * 如果 Token 能随意把附件编号写进自己有权限的笔记，知道编号就能读到授权范围外的附件，
 * 所以写入前要核对：正文里新出现的附件，必须是它本来就能读到的。
 */
import { getDb } from "../db/schema";
import { loadNotebookGrants, resolveTokenNotebookAccess } from "./apiTokenNotebookAccess";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** 附件所在的笔记本：首次归属的笔记，加上所有引用它的笔记。 */
export function attachmentNotebookIds(attachmentId: string): string[] {
  const db = getDb();
  const ids = new Set<string>();
  const primary = db.prepare(`
    SELECT n.notebookId
    FROM attachments a
    LEFT JOIN notes n ON n.id = a.noteId
    WHERE a.id = ?
  `).get(attachmentId) as { notebookId?: string | null } | undefined;
  if (primary?.notebookId) ids.add(primary.notebookId);

  try {
    const refs = db.prepare(`
      SELECT DISTINCT n.notebookId
      FROM attachment_references ar
      JOIN notes n ON n.id = ar.noteId
      WHERE ar.attachmentId = ?
    `).all(attachmentId) as Array<{ notebookId?: string | null }>;
    for (const row of refs) if (row.notebookId) ids.add(row.notebookId);
  } catch {
    // 老数据库尚无 attachment_references 时，退回首次归属笔记。
  }
  return Array.from(ids);
}

/**
 * 文本里的全部 UUID。JSON、HTML 和 URL 转义日后会被保存流程或编辑器还原成普通链接，
 * 而且可以嵌套（\u005cu002d 先变成 \u002d，再变成 -），所以逐层还原，每一层都找一遍。
 */
function uuidsIn(text: string): Set<string> {
  const ascii = (code: number) => (code < 128 ? String.fromCharCode(code) : " ");
  const found = new Set<string>();
  // 正常内容最多两三层；设上限是为了不被刻意堆叠的转义拖慢。
  for (let layer = 0, current = text; layer < 8; layer += 1) {
    for (const value of [current, current.replace(/\\/g, "")]) {
      for (const match of value.matchAll(UUID_RE)) found.add(match[0].toLowerCase());
    }
    const next = current
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => ascii(parseInt(hex, 16)))
      .replace(/&#x([0-9a-f]{1,6});?/gi, (_, hex: string) => ascii(parseInt(hex, 16)))
      .replace(/&#(\d{1,7});?/g, (_, code: string) => ascii(Number(code)))
      .replace(/%([0-9a-f]{2})/gi, (_, hex: string) => ascii(parseInt(hex, 16)));
    if (next === current) break;
    current = next;
  }
  return found;
}

/**
 * 找出文本新引入、但授权笔记本够不到的附件；没有则返回 null。
 * stored 是目标笔记已经存着的正文：块级保存不登记引用，原样写回的附件不算新引入。
 */
export function findUnreadableAttachment(
  text: string,
  canRead: (notebookId: string) => boolean,
  stored = "",
): string | null {
  const mentioned = uuidsIn(text);
  if (mentioned.size === 0) return null;
  const known = uuidsIn(stored);
  const exists = getDb().prepare("SELECT 1 FROM attachments WHERE id = ?");
  for (const id of mentioned) {
    if (!known.has(id) && exists.get(id) && !attachmentNotebookIds(id).some(canRead)) return id;
  }
  return null;
}

/** 是否为限定笔记本范围的 Token；登录用户没有 Token，返回 false。 */
export function isRestrictedToken(tokenId: string | null | undefined): boolean {
  return !!tokenId
    && getDb().prepare("SELECT resourceMode FROM api_tokens WHERE id = ?").pluck().get(tokenId) === "restricted";
}

function tokenNotebookReader(tokenId: string, userId: string): (notebookId: string) => boolean {
  const grants = loadNotebookGrants(tokenId);
  return (notebookId) => grants.has(notebookId) && resolveTokenNotebookAccess(userId, notebookId).level > 0;
}

/** 附件下载路由在 Token 中间件之前，自己核对。登录用户和不限范围的 Token 不受限制。 */
export function canTokenReadAttachment(tokenId: string, userId: string, attachmentId: string): boolean {
  return !isRestrictedToken(tokenId)
    || attachmentNotebookIds(attachmentId).some(tokenNotebookReader(tokenId, userId));
}

/**
 * 对话归档、迁移和公众号文章的正文在服务里才拿到，Token 中间件看不见，用这个版本核对。
 * 登录用户和不限范围的 Token 不受限制，返回 null。
 */
export function findAttachmentOutsideToken(
  tokenId: string | null | undefined,
  userId: string,
  text: string,
): string | null {
  if (!tokenId || !isRestrictedToken(tokenId)) return null;
  return findUnreadableAttachment(text, tokenNotebookReader(tokenId, userId));
}
