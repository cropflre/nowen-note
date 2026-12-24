import {
  FileCode,
  FileSpreadsheet,
  FileText,
  FileType2,
  Presentation,
  Table2,
  type LucideIcon,
} from "lucide-react";

export type NoteVisualKind =
  | "excel"
  | "sheet"
  | "word"
  | "ppt"
  | "markdown"
  | "html"
  | "richtext";

export interface NoteVisualSource {
  nodeType?: string | null;
  noteType?: string | null;
  contentFormat?: string | null;
}

export interface NoteVisualMeta {
  Icon: LucideIcon;
  className: string;
  labelKey: string;
  defaultLabel: string;
}

/** 统一解析笔记的视觉类型，供目录树与笔记列表共用。 */
export function resolveNoteVisualKind(item: NoteVisualSource): NoteVisualKind {
  if (item.nodeType === "excel" || item.noteType === "excel") return "excel";
  if (item.nodeType === "sheet" || item.noteType === "sheet") return "sheet";
  if (item.nodeType === "word" || item.noteType === "word") return "word";
  // 1.6.6 及更早的服务器会把同步过来的演示文稿记成普通笔记，正文格式仍然可靠。
  if (item.nodeType === "ppt" || item.noteType === "ppt" || item.contentFormat === "ppt-json") return "ppt";
  if (item.nodeType === "markdown" || item.contentFormat === "markdown") return "markdown";
  if (item.contentFormat === "html") return "html";
  return "richtext";
}

/** Word、演示文稿和表格有自己的编辑器和正文格式，不能当富文本或 Markdown 转换。 */
export function isOfficeNote(...items: Array<NoteVisualSource | null | undefined>): boolean {
  return items.some((item) => item && ["word", "ppt", "sheet", "excel"].includes(resolveNoteVisualKind(item)));
}

export const NOTE_VISUAL_META: Record<NoteVisualKind, NoteVisualMeta> = {
  excel: {
    Icon: FileSpreadsheet,
    className: "text-emerald-600 dark:text-emerald-400",
    labelKey: "note.format.excel",
    defaultLabel: "Excel 表格",
  },
  sheet: {
    Icon: Table2,
    className: "text-sky-500",
    labelKey: "note.format.sheet",
    defaultLabel: "表格",
  },
  word: {
    Icon: FileType2,
    className: "text-blue-500",
    labelKey: "note.format.word",
    defaultLabel: "Word 文档",
  },
  ppt: {
    Icon: Presentation,
    className: "text-orange-500",
    labelKey: "note.format.ppt",
    defaultLabel: "PPT 演示文稿",
  },
  markdown: {
    Icon: FileCode,
    className: "text-emerald-500 dark:text-emerald-400",
    labelKey: "note.format.markdown",
    defaultLabel: "Markdown",
  },
  html: {
    Icon: FileCode,
    className: "text-rose-500 dark:text-rose-400",
    labelKey: "note.format.html",
    defaultLabel: "HTML",
  },
  richtext: {
    Icon: FileText,
    className: "text-accent-primary",
    labelKey: "note.format.richText",
    defaultLabel: "富文本",
  },
};
