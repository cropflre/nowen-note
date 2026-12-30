import type Database from "better-sqlite3";
import crypto from "node:crypto";
import { projectMarkdownForUser } from "../lib/markdownUserContent";
import { extractSearchableText } from "../lib/searchIndex";
import { diagnoseTiptapContent } from "../lib/tiptap-note-format";

/** 对外给出或接受一篇笔记时要看的几项；字段名和 notes 表的查询别名一致。 */
export interface SharedNote {
  noteType?: string | null;
  contentFormat?: string | null;
  content?: string | null;
  contentText?: string | null;
}

export const SHARE_EDIT_UNSUPPORTED = { error: "演示文稿、表格和网页分享只能查看或评论，不能由访客编辑", code: "SHARE_EDIT_UNSUPPORTED" };

const isDeck = (note: SharedNote) => note.noteType === "ppt" || note.contentFormat === "ppt-json";

/** 历史剪藏按富文本格式存下的整页网页，和前端 opensInHtmlPreview 的判断一致。 */
const isWebPage = (content: string) => /^(?:\s*<!--[\s\S]*?-->)*\s*<(?:!doctype|html)/i.test(content);

/** 分享页没有演示文稿、表格和网页的编辑器，按富文本存回来会毁掉原来的内容。 */
export function isReadOnlyShare(note: SharedNote): boolean {
  if (isDeck(note) || note.noteType === "excel" || note.noteType === "sheet" || note.contentFormat === "html") return true;
  return note.contentFormat !== "plaintext" && note.contentFormat !== "markdown" && isWebPage(note.content || "");
}

/** 旧版本给这些笔记开放过编辑，也可能分享之后才换了格式：一律按可评论对待。 */
export const effectiveSharePermission = (permission: string, note: SharedNote): string =>
  ((permission === "edit" || permission === "edit_auth") && isReadOnlyShare(note) ? "comment" : permission);

/** 对外的正文。演讲备注只给演讲的人看，公开页面不显示，也不随接口带出去。 */
export function publicNoteContent(note: SharedNote): { content: string; contentText: string } {
  // Interactive imports carry an inert source trailer after the static document.
  // Public links and notebook publications receive only the static page.
  if (note.contentFormat === "html" || isWebPage(note.content || "")) {
    const content = note.content || "";
    const marker = content.indexOf("<!--nowen-interactive-v1:", content.lastIndexOf("</html>"));
    if (marker >= 0) return { content: content.slice(0, marker), contentText: note.contentText || "" };
  }
  if (!isDeck(note)) return { content: note.content || "", contentText: note.contentText || "" };
  try {
    const deck = JSON.parse(note.content || "") as { slides?: unknown };
    if (!Array.isArray(deck?.slides)) return { content: "", contentText: "" };
    const content = JSON.stringify({ ...deck, slides: deck.slides.map((slide) => ({ ...slide, notes: "" })) });
    return { content, contentText: extractSearchableText(content, "ppt-json") };
  } catch {
    return { content: "", contentText: "" };
  }
}

/** 目录和搜索用的摘要。演示文稿存着的检索文字里混有演讲备注，要从正文重新取。 */
export function publicNoteText(db: Database.Database, note: SharedNote & { id: string }): string {
  if (!isDeck(note)) return note.contentText || "";
  const content = db.prepare("SELECT content FROM notes WHERE id = ?").pluck().get(note.id) as string | undefined;
  return publicNoteContent({ ...note, content }).contentText;
}

/**
 * 正文的编号。置顶、移动、改标题都会推进版本号，访客带着它保存，就分得清正文有没有被别人改过。
 * Markdown 里服务端补的段落编号不算修改。
 */
export function sharedContentRevision(note: SharedNote): string {
  const content = note.content || "";
  return crypto.createHash("sha256")
    .update(`${note.contentFormat}\n${note.contentFormat === "markdown" ? projectMarkdownForUser(content) : content}`)
    .digest("base64url");
}

/** 访客页面存回来的正文和笔记现在的格式对得上。旧页面会把 Markdown 笔记存成富文本。 */
export function fitsSharedNote(update: SharedNote, note: SharedNote): boolean {
  if (update.contentFormat !== undefined && update.contentFormat !== (note.contentFormat || "tiptap-json")) return false;
  if (update.content === undefined) return true;
  if (typeof update.content !== "string") return false;
  if (note.contentFormat === "plaintext") return true;
  const isRichText = diagnoseTiptapContent(update.content) === "valid";
  return note.contentFormat === "markdown" ? !isRichText : isRichText;
}
