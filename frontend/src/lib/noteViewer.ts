import { opensInHtmlPreview } from "@/lib/detectContentFormat";
import { isEncryptedNoteFormat } from "@/lib/encryptedNotes/noteDocument";
import { resolveNoteVisualKind, type NoteVisualSource } from "@/lib/noteTypeIcon";

export type NoteViewer = "encrypted" | "plaintext" | "markdown" | "html" | "table" | "ppt" | "word" | "richtext";

/**
 * 这篇笔记该用哪种界面打开，和主编辑区的选择一致。
 * 分屏、分享页和公开目录都以它为准：演示文稿、网页和表格交给富文本编辑器会被改坏。
 */
export function resolveNoteViewer(note: NoteVisualSource & { content?: string | null }): NoteViewer {
  if (isEncryptedNoteFormat(note.contentFormat)) return "encrypted";
  if (note.contentFormat === "plaintext" || note.contentFormat === "markdown") return note.contentFormat;
  if (opensInHtmlPreview(note)) return "html";
  const kind = resolveNoteVisualKind(note);
  if (kind === "excel" || kind === "sheet") return "table";
  return kind === "ppt" || kind === "word" ? kind : "richtext";
}
