import {
  Pin,
  PinOff,
  Star,
  StarOff,
  FileText,
  FileCode,
  FileType2,
  Trash2,
  FolderInput,
  Folder,
  X,
  Lock,
  Unlock,
  Share2,
  Download,
  Image as ImageIcon,
  Printer,
  Copy,
  LayoutTemplate,
  SplitSquareHorizontal,
  SplitSquareVertical,
  ArrowLeftRight,
  Pencil,
  ShieldCheck,
  Palette,
  BrainCircuit,
  Presentation,
  FileSpreadsheet,
} from "lucide-react";
import { ContextMenuItem } from "@/components/ContextMenu";
import { buildNoteContextMenuLayout } from "@/components/noteContextMenuLayout";
import type { useContextMenu } from "@/hooks/useContextMenu";
import { NOTE_COLOR_MARK_OPTIONS } from "@/lib/noteColorMark";
import { isOfficeNote, resolveNoteVisualKind } from "@/lib/noteTypeIcon";
import type { TFunction } from "i18next";
import type { ListState } from "./types";

interface createNoteMenuItemsOptions {
  state: ListState;
  menu: ReturnType<typeof useContextMenu>["menu"];
  selectedIds: Set<string>;
  t: TFunction;
  contextExcelEnabled: boolean;
}

export function createNoteMenuItems({ state, menu, selectedIds, t, contextExcelEnabled }: createNoteMenuItemsOptions) {
  // 根据当前视图和目标笔记动态构建菜单项
  const getMenuItems = (): ContextMenuItem[] => {
    const targetNote = state.notes.find((n) => n.id === menu.targetId);
    if (!targetNote) return [];

    // 若右键点击的是多选中的一员，批量操作；否则针对该条
    const bulkMode = menu.targetId && selectedIds.has(menu.targetId) && selectedIds.size > 1;
    const bulkCount = bulkMode ? selectedIds.size : 0;

    if (bulkMode) {
      return [
        {
          id: "toggle_pin",
          label: targetNote.isPinned === 1 ? t('noteList.unpin') : t('noteList.pin'),
          icon: targetNote.isPinned === 1 ? <PinOff size={14} /> : <Pin size={14} />,
        },
        {
          id: "toggle_fav",
          label: targetNote.isFavorite === 1 ? t('noteList.unfavorite') : t('noteList.favorite'),
          icon: targetNote.isFavorite === 1 ? <StarOff size={14} /> : <Star size={14} />,
        },
        {
          id: "toggle_lock",
          label: targetNote.isLocked === 1 ? t('noteList.unlock') : t('noteList.lock'),
          icon: targetNote.isLocked === 1 ? <Unlock size={14} /> : <Lock size={14} />,
        },
        { id: "sep1", label: "", separator: true },
        {
          id: "move",
          label: t('noteList.moveNotesTitle', { count: bulkCount }),
          icon: <FolderInput size={14} />,
        },
        { id: "sep2", label: "", separator: true },
        {
          id: "trash",
          label: `${t('noteList.moveToTrash')} (${bulkCount})`,
          icon: <Trash2 size={14} />,
          danger: true,
        },
      ];
    }

    return buildNoteContextMenuLayout({
      open: { id: "open", label: t("common.open"), icon: <FileText size={14} /> },
      split: [
        { id: "split_right", label: t("note.contextMenu.splitRight"), icon: <SplitSquareHorizontal size={14} /> },
        { id: "split_down", label: t("note.contextMenu.splitDown"), icon: <SplitSquareVertical size={14} /> },
      ],
      duplicate: {
        id: "duplicate",
        label: t("note.contextMenu.duplicate"),
        icon: <Copy size={14} />,
        disabled: targetNote.isLocked === 1,
      },
      create: [
        { id: "new_note", label: t("note.contextMenu.document"), icon: <FileText size={14} className="text-accent-primary" /> },
        { id: "new_word", label: t("note.contextMenu.wordDocument"), icon: <FileType2 size={14} className="text-blue-500" /> },
        { id: "new_markdown", label: t("note.contextMenu.markdownDocument"), icon: <FileCode size={14} className="text-emerald-500" /> },
        { id: "new_folder", label: t("note.contextMenu.folder"), icon: <Folder size={14} className="text-amber-500" /> },
        { id: "sep-note-create-template", label: "", separator: true },
        { id: "new_from_template", label: t("note.contextMenu.fromTemplate"), icon: <LayoutTemplate size={14} className="text-violet-500" /> },
        { id: "sep-note-create-more", label: "", separator: true },
        { id: "new_ppt", label: t("note.contextMenu.pptDocument"), icon: <Presentation size={14} className="text-orange-500" /> },
        { id: "new_plaintext", label: t("note.format.plainTextDocument"), icon: <FileText size={14} className="text-accent-primary" /> },
        { id: "new_mindmap", label: t("note.contextMenu.mindmap"), icon: <BrainCircuit size={14} className="text-accent-primary" /> },
        ...(contextExcelEnabled ? [{ id: "new_excel", label: t("note.contextMenu.excelDocument"), icon: <FileSpreadsheet size={14} className="text-emerald-600" /> }] : []),
        { id: "new_encrypted", label: t("note.contextMenu.encryptedNote"), icon: <Lock size={14} className="text-amber-500" /> },
      ],
      flags: [
        {
          id: "color_mark",
          label: t("note.colorMark.action"),
          icon: <Palette size={14} />,
          children: NOTE_COLOR_MARK_OPTIONS.map((option) => ({
            id: `color_mark_${option.value || "none"}`,
            label: t(option.labelKey),
            icon: option.value
              ? <span className="h-3 w-3 rounded-full ring-1 ring-black/10 dark:ring-white/15" style={{ backgroundColor: option.hex }} />
              : <X size={13} />,
          })),
        },
        {
          id: "toggle_pin",
          label: targetNote.isPinned === 1 ? t('noteList.unpin') : t('noteList.pin'),
          icon: targetNote.isPinned === 1 ? <PinOff size={14} /> : <Pin size={14} />,
        },
        {
          id: "toggle_fav",
          label: targetNote.isFavorite === 1 ? t('noteList.unfavorite') : t('noteList.favorite'),
          icon: targetNote.isFavorite === 1 ? <StarOff size={14} /> : <Star size={14} />,
        },
      ],
      management: [
        { id: "rename_note", label: t("common.rename"), icon: <Pencil size={14} />, disabled: targetNote.isLocked === 1 },
        { id: "move", label: t('noteList.moveTo'), icon: <FolderInput size={14} />, disabled: targetNote.isLocked === 1 },
        { id: "share_note", label: t("note.contextMenu.share"), icon: <Share2 size={14} /> },
      ],
      more: [
        {
          id: "toggle_lock",
          label: targetNote.isLocked === 1 ? t('noteList.unlock') : t('noteList.lock'),
          icon: targetNote.isLocked === 1 ? <Unlock size={14} /> : <Lock size={14} />,
        },
        {
          id: "convert_format",
          label: targetNote.contentFormat === "markdown" ? t("note.contextMenu.convertToRichText") : t("note.contextMenu.convertToMarkdown"),
          icon: <ArrowLeftRight size={14} />,
          disabled: targetNote.isLocked === 1
            || targetNote.contentFormat === "plaintext"
            || isOfficeNote(targetNote),
        },
        {
          id: "save_as_template",
          label: t("note.contextMenu.saveAsTemplate"),
          icon: <LayoutTemplate size={14} />,
          disabled: targetNote.isLocked === 1
            || isOfficeNote(targetNote)
            || (targetNote.contentFormat !== "markdown" && targetNote.contentFormat !== "tiptap-json"),
        },
        { id: "permissions", label: t("note.contextMenu.permissions"), icon: <ShieldCheck size={14} /> },
        {
          id: "export_submenu",
          label: t("noteList.export") || "导出",
          icon: <Download size={14} />,
          children: resolveNoteVisualKind(targetNote) === "ppt" ? [
            { id: "export_ppt", label: "PPTX", icon: <Presentation size={14} className="text-orange-500" /> },
          ] : [
            { id: "export_md", label: t("noteList.exportAsMarkdown") || "Markdown", icon: <Download size={14} /> },
            { id: "export_md_zip", label: t("noteList.exportAsMarkdownZip") || "Markdown + 附件（ZIP）", icon: <Download size={14} /> },
            { id: "export_pdf", label: t("noteList.exportAsPDF") || "PDF", icon: <Printer size={14} /> },
            { id: "export_png", label: t("note.exportAsPng") || "图片 PNG", icon: <ImageIcon size={14} /> },
            { id: "export_jpg", label: t("note.exportAsJpg") || "图片 JPG", icon: <ImageIcon size={14} /> },
            { id: "export_word", label: t("noteList.exportAsWord") || "Word", icon: <FileType2 size={14} /> },
            { id: "export_html", label: t("htmlNoteFormat.exportAsHtml"), icon: <FileCode size={14} /> },
          ],
        },
      ],
      trash: {
        id: "trash",
        label: t('noteList.moveToTrash'),
        icon: <Trash2 size={14} />,
        danger: true,
        disabled: targetNote.isLocked === 1,
      },
    }, t);
  };

  return getMenuItems;
}
