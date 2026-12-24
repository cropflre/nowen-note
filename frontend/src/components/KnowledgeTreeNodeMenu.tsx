import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import i18n from "@/i18n";
import { useEffect, useMemo, useState, type RefObject } from "react";
import {
  BrainCircuit,
  ArrowLeftRight,
  Copy,
  Download,
  FileArchive,
  FileCode,
  FilePlus,
  FileSpreadsheet,
  FileText,
  FileType2,
  FolderInput,
  FolderPlus,
  Image as ImageIcon,
  Link2,
  LayoutTemplate,
  Lock,
  LockKeyhole,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Presentation,
  Printer,
  Search,
  SearchX,
  ShieldCheck,
  Share2,
  SlidersHorizontal,
  Smile,
  SplitSquareHorizontal,
  SplitSquareVertical,
  Star,
  StarOff,
  Trash2,
  Unlock,
  Upload,
} from "lucide-react";

import ContextMenu, { type ContextMenuItem } from "@/components/ContextMenu";
import { pluginContextMenuItems } from "@/components/PluginSlotRenderer";
import { runPluginMenuAction, usePluginSlots, type PluginContextMenuTarget } from "@/lib/unrestrictedPluginHost";
import { buildNoteContextMenuLayout } from "@/components/noteContextMenuLayout";
import EmojiIconPicker from "@/components/EmojiPicker";
import EncryptedNoteCreateDialog from "@/components/EncryptedNoteCreateDialog";
import NoteTemplatePickerDialog from "@/components/NoteTemplatePickerDialog";
import { NotebookShareDialog, ShareModal } from "@/components/lazyDialogs";
import { confirm, prompt } from "@/components/ui/confirm";
import {
  importHtmlIntoKnowledgeTree,
  importMarkdownIntoKnowledgeTree,
  importMarkdownZipIntoKnowledgeTree,
  importPptIntoKnowledgeTree,
  importSheetIntoKnowledgeTree,
  importWeChatArticleIntoKnowledgeTree,
  importWordIntoKnowledgeTree,
} from "@/components/knowledgeTreeImport";
import type { ContextMenuState } from "@/hooks/useContextMenu";
import { api, getCurrentWorkspace } from "@/lib/api";
import { isExcelCreationEnabled } from "@/lib/excelApi";
import { pluginApi } from "@/lib/pluginApi";
import {
  exportNotebook,
  exportSingleNote,
  exportSingleNoteAsPDF,
  exportSingleNoteAsHtml,
  exportNoteAsImage,
} from "@/lib/exportServiceLazy";
import type { KnowledgeTreeInlineCreateKind } from "@/lib/knowledgeTreeInlineCreate";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { mightContainHtmlAttachmentLinks, requestHtmlAttachmentConvert } from "@/lib/htmlAttachmentConvertEvents";
import { pushExcelAppPath } from "@/lib/excelDeepLink";
import { pushSheetAppPath } from "@/lib/sheetDeepLink";
import {
  convertNoteContent,
  getNoteFormatConversionTarget,
  requestActiveNoteFormatConversion,
  type NoteFormatConversionTarget,
} from "@/lib/noteFormatConversion";
import { isProtectedNotePayload } from "@/lib/encryptedNotes/blockDocument";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import {
  excludeNotebookFromSearch,
  includeNotebookInSearch,
  listSearchNotebookExclusions,
  resolveSearchNotebookExclusionStatus,
  type SearchNotebookExclusionStatus,
} from "@/lib/searchNotebookExclusions";
import { toast } from "@/lib/toast";
import { useApp, useAppActions } from "@/store/AppContext";
import type { Notebook } from "@/types";

type LoadedNote = Awaited<ReturnType<typeof api.getNote>>;
type NoteStatusPatch = Partial<Pick<LoadedNote, "isPinned" | "isFavorite" | "isLocked">>;

export interface KnowledgeTreeNodeMenuProps {
  menu: ContextMenuState;
  menuRef: RefObject<HTMLDivElement | null>;
  node: KnowledgeTreeNode | null;
  nodes: KnowledgeTreeNode[];
  onClose: () => void;
  onOpen: (node: KnowledgeTreeNode) => void | Promise<void>;
  onSplit: (node: KnowledgeTreeNode, direction: "right" | "down") => void;
  onCreate: (node: KnowledgeTreeNode, kind: KnowledgeTreeInlineCreateKind) => void;
  onRename: (node: KnowledgeTreeNode) => void | Promise<void>;
  onMove: (node: KnowledgeTreeNode) => void;
  onPermissions: (node: KnowledgeTreeNode) => void;
  onPassword: (node: KnowledgeTreeNode) => void;
  isNodeUnlocked: (node: KnowledgeTreeNode) => boolean;
  onUnlockNode: (node: KnowledgeTreeNode) => void;
  onDelete: (node: KnowledgeTreeNode) => void | Promise<void>;
  onReload: () => void | Promise<void>;
  onNotePatched: (nodeId: string, patch: NoteStatusPatch) => void;
}

function separator(id: string): ContextMenuItem {
  return { id, label: "", separator: true };
}

function exportChildren(t: TFunction, isPpt = false): ContextMenuItem[] {
  if (isPpt) {
    return [
      { id: "export_note_ppt", label: "PPTX", icon: <Presentation size={14} className="text-orange-500" /> },
    ];
  }
  return [
    { id: "export_note_md", label: "Markdown", icon: <Download size={14} /> },
    { id: "export_note_md_zip", label: t("noteList.exportAsMarkdownZip"), icon: <Download size={14} /> },
    { id: "export_note_pdf", label: "PDF", icon: <Printer size={14} /> },
    { id: "export_note_png", label: "PNG", icon: <ImageIcon size={14} /> },
    { id: "export_note_jpg", label: "JPG", icon: <ImageIcon size={14} /> },
    { id: "export_note_word", label: "Word", icon: <FileType2 size={14} /> },
    { id: "export_note_html", label: "HTML", icon: <FileCode size={14} /> },
  ];
}

function createChildren(t: TFunction, excelEnabled = true): ContextMenuItem[] {
  return [
    { id: "new_note", label: t("note.contextMenu.document"), icon: <FilePlus size={14} className="text-accent-primary" /> },
    { id: "new_word", label: t("note.contextMenu.wordDocument"), icon: <FileType2 size={14} className="text-blue-500" /> },
    { id: "new_markdown", label: t("note.contextMenu.markdownDocument"), icon: <FileCode size={14} className="text-emerald-500" /> },
    { id: "new_folder", label: t("note.contextMenu.folder"), icon: <FolderPlus size={14} className="text-amber-500" /> },
    separator("sep-create-template"),
    { id: "new_from_template", label: t("note.contextMenu.fromTemplate"), icon: <LayoutTemplate size={14} className="text-violet-500" /> },
    separator("sep-create-more"),
    { id: "new_ppt", label: t("note.contextMenu.pptDocument"), icon: <Presentation size={14} className="text-orange-500" /> },
    { id: "new_plaintext", label: t("note.format.plainTextDocument"), icon: <FileText size={14} className="text-accent-primary" /> },
    { id: "new_mindmap", label: t("note.contextMenu.mindmap"), icon: <BrainCircuit size={14} className="text-accent-primary" /> },
    ...(excelEnabled ? [{ id: "new_excel", label: t("note.contextMenu.excelDocument"), icon: <FileSpreadsheet size={14} className="text-emerald-600" /> }] : []),
    { id: "new_encrypted", label: t("note.contextMenu.encryptedNote"), icon: <Lock size={14} className="text-amber-500" /> },
  ];
}

function importChildren(t: TFunction): ContextMenuItem[] {
  return [
    { id: "import_markdown", label: "Markdown", icon: <FileCode size={14} className="text-emerald-500" /> },
    { id: "import_markdown_zip", label: t("noteList.exportAsMarkdownZip"), icon: <FileArchive size={14} className="text-amber-500" /> },
    { id: "import_word", label: t("note.contextMenu.wordDocument"), icon: <FileType2 size={14} className="text-violet-500" /> },
    { id: "import_html", label: t("htmlNoteFormat.import.submenu"), icon: <FileCode size={14} className="text-rose-500" /> },
    { id: "import_ppt", label: t("knowledgeTreeMenu.importPpt"), icon: <Presentation size={14} className="text-orange-500" /> },
    { id: "import_sheet", label: t("knowledgeTreeMenu.importSheet"), icon: <FileSpreadsheet size={14} className="text-emerald-600" /> },
    { id: "import_url", label: t("knowledgeTreeMenu.importWechat"), icon: <Link2 size={14} className="text-sky-500" /> },
  ];
}

/** Shared by right-click, mobile long-press and the row's More button. */
export function buildKnowledgeTreeNodeMenuItems(
  node: KnowledgeTreeNode,
  note: LoadedNote | null,
  searchExclusionStatus: SearchNotebookExclusionStatus | null = null,
  t: TFunction = i18n.t,
  options: { excelEnabled?: boolean } = {},
): ContextMenuItem[] {
  const excelEnabled = options.excelEnabled !== false;
  const capabilities = node.access.capabilities;
  const isDocument = node.resourceType === "note";
  const isNotebook = node.resourceType === "notebook";
  const isOwned = !node.sharedRootId;

  if (node.resourceType === "mindmap") {
    return [
      { id: "open", label: t("knowledgeTreeMenu.openMindmap"), icon: <BrainCircuit size={14} /> },
      ...((!node.sharedRootId || capabilities.canReshare) ? [{ id: "share_mindmap", label: t("common.share"), icon: <Share2 size={14} /> }] : []),
      ...(capabilities.canEdit ? [{ id: "rename", label: t("common.rename"), icon: <Pencil size={14} /> }] : []),
      ...(capabilities.canMove && !node.sharedRootId ? [{ id: "move", label: t("noteList.moveButton"), icon: <FolderInput size={14} /> }] : []),
      ...(capabilities.canDelete ? [{ id: "delete", label: t("noteList.moveToTrash"), icon: <Trash2 size={14} />, danger: true }] : []),
    ];
  }

  if (isDocument) {
    const flags: ContextMenuItem[] = [];
    const management: ContextMenuItem[] = [];
    const more: ContextMenuItem[] = [];

    if (isOwned && capabilities.canEdit) {
      flags.push(
        {
          id: "toggle_pin",
          label: note?.isPinned === 1 ? t("noteList.unpin") : t("noteList.pin"),
          icon: note?.isPinned === 1 ? <PinOff size={14} /> : <Pin size={14} />,
          disabled: !note,
        },
        {
          id: "toggle_favorite",
          label: note?.isFavorite === 1 ? t("noteList.unfavorite") : t("noteList.favorite"),
          icon: note?.isFavorite === 1 ? <StarOff size={14} /> : <Star size={14} />,
          disabled: !note,
        },
      );
      more.push(
        {
          id: "toggle_lock",
          label: note?.isLocked === 1 ? t("noteList.unlock") : t("noteList.lock"),
          icon: note?.isLocked === 1 ? <Unlock size={14} /> : <Lock size={14} />,
          disabled: !note,
        },
        {
          id: "convert_format",
          label: note?.contentFormat === "markdown" ? t("note.contextMenu.convertToRichText") : t("note.contextMenu.convertToMarkdown"),
          icon: <ArrowLeftRight size={14} />,
          disabled: !note
            || note.isLocked === 1
            || note.contentFormat === "plaintext"
            || node.noteType === "sheet"
            || node.noteType === "excel"
            || node.noteType === "word"
            || node.noteType === "ppt"
            || note.noteType === "sheet"
            || note.noteType === "excel"
            || note.noteType === "word"
            || note.noteType === "ppt",
        },
      );
      // 纯展示 HTML 只从富文本 / Markdown 转出；加密、Office 类与纯文本笔记不提供。
      if (note && (note.contentFormat === "tiptap-json" || note.contentFormat === "markdown")
        && ![node.noteType, note.noteType].some((type) => type === "word" || type === "ppt" || type === "sheet" || type === "excel")) {
        more.push({
          id: "convert_to_html",
          label: t("htmlNoteFormat.convertToHtml"),
          icon: <FileCode size={14} className="text-rose-500" />,
          disabled: note.isLocked === 1,
        });
      }
    }

    if (capabilities.canEdit) {
      management.push({ id: "rename", label: t("common.rename"), icon: <Pencil size={14} /> });
    }
    if (capabilities.canMove && isOwned) {
      management.push({ id: "move", label: t("noteList.moveButton"), icon: <FolderInput size={14} /> });
    }
    if (isOwned || capabilities.canReshare) {
      management.push({ id: "share_note", label: t("note.contextMenu.share"), icon: <Share2 size={14} /> });
    }
    if (note && mightContainHtmlAttachmentLinks(note.content)) {
      management.push({
        id: "convert_html_attachments",
        label: t("htmlAttachmentNotes.splitMenu"),
        icon: <FileCode size={14} className="text-amber-500" />,
      });
    }

    if (capabilities.canEdit) {
      more.push({
        id: "save_as_template",
        label: t("note.contextMenu.saveAsTemplate"),
        icon: <LayoutTemplate size={14} />,
        disabled: !note
          || note.isLocked === 1
          || node.noteType === "sheet"
          || node.noteType === "excel"
          || node.noteType === "word"
          || node.noteType === "ppt"
          || note.noteType === "sheet"
          || note.noteType === "excel"
          || note.noteType === "word"
          || note.noteType === "ppt"
          || (note.contentFormat !== "markdown" && note.contentFormat !== "tiptap-json"),
      });
    }
    if (capabilities.canManageMembers) {
      more.push({ id: "permissions", label: t("note.contextMenu.permissions"), icon: <ShieldCheck size={14} /> });
    }
    if (capabilities.canDownload) {
      const isPpt = node.noteType === "ppt" || note?.noteType === "ppt";
      more.push({ id: "export_note", label: t("noteList.export"), icon: <Download size={14} />, children: exportChildren(t, isPpt) });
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
        disabled: !capabilities.canCreate || !note || note.isLocked === 1 || note.isTrashed === 1,
      },
      create: capabilities.canCreate ? createChildren(t, excelEnabled) : undefined,
      flags,
      management,
      more,
      trash: capabilities.canDelete ? {
        id: "delete",
        label: t("noteList.moveToTrash"),
        icon: <Trash2 size={14} />,
        danger: true,
        disabled: !note || note.isLocked === 1,
      } : undefined,
    }, t);
  }

  const items: ContextMenuItem[] = [];

  // 1. 创建与引入（高频入口，与顶部 + 菜单能力对齐）
  if (capabilities.canCreate) {
    items.push(
      { id: "create", label: t("note.contextMenu.create"), icon: <Plus size={14} />, children: createChildren(t, excelEnabled) },
      { id: "import", label: t("knowledgeTreeMenu.import"), icon: <Upload size={14} />, children: importChildren(t) },
    );
  }

  // 2. 日常整理（高频基础操作直出）
  const organize: ContextMenuItem[] = [];
  if (capabilities.canEdit) {
    organize.push({ id: "rename", label: t("common.rename"), icon: <Pencil size={14} /> });
  }
  if (capabilities.canMove && !node.sharedRootId) {
    organize.push({ id: "move", label: t("noteList.moveButton"), icon: <FolderInput size={14} /> });
  }
  if (isNotebook && isOwned && capabilities.canManageMembers && capabilities.canDownload && !node.isPasswordProtected) {
    organize.push({ id: "transfer_folder", label: t("knowledgeTreeMenu.transferFolder"), icon: <ArrowLeftRight size={14} /> });
  }
  if (organize.length) {
    if (items.length) items.push(separator("sep-organize"));
    items.push(...organize);
  }

  // 3. 协作与更多设置（核心协作直出；低频安全/外观/搜索/导出收纳入“更多设置”）
  const collaborate: ContextMenuItem[] = [];
  if (isNotebook && (capabilities.canReshare || capabilities.canManageMembers)) {
    collaborate.push({ id: "share", label: t("knowledgeTreeMenu.sharePublish"), icon: <Link2 size={14} /> });
  }
  if (capabilities.canManageMembers) {
    collaborate.push({ id: "permissions", label: t("note.contextMenu.permissions"), icon: <ShieldCheck size={14} /> });
  }

  const advanced: ContextMenuItem[] = [];
  if (isNotebook && capabilities.canEdit) {
    advanced.push({ id: "change_icon", label: t("knowledgeTreeMenu.changeIcon"), icon: <Smile size={14} /> });
  }
  if (isNotebook && capabilities.canManageMembers) {
    advanced.push({
      id: "folder_password",
      label: node.isPasswordProtected === 1 ? t("knowledgeTreeMenu.changePassword") : t("knowledgeTreeMenu.setPassword"),
      icon: <LockKeyhole size={14} />,
    });
  }

  // Search scope is a per-user preference, not a content mutation. Any user who can see the
  // notebook (including read-only shared members) can exclude it from their own global search.
  if (isNotebook) {
    if (!searchExclusionStatus) {
      advanced.push({
        id: "search_scope_loading",
        label: t("knowledgeTreeMenu.searchScopeLoading"),
        icon: <Search size={14} />,
        disabled: true,
      });
    } else if (searchExclusionStatus.kind === "direct") {
      advanced.push({
        id: "search_include",
        label: t("knowledgeTreeMenu.searchInclude"),
        icon: <Search size={14} />,
      });
    } else if (searchExclusionStatus.kind === "inherited") {
      advanced.push({
        id: "search_scope_inherited",
        label: t("knowledgeTreeMenu.searchInherited"),
        icon: <SearchX size={14} />,
        disabled: true,
      });
    } else {
      advanced.push({
        id: "search_exclude",
        label: t("knowledgeTreeMenu.searchExclude"),
        icon: <SearchX size={14} />,
      });
    }
  }

  if (capabilities.canDownload && isNotebook) {
    if (advanced.length) advanced.push(separator("sep-advanced-export"));
    advanced.push({ id: "export_folder", label: t("knowledgeTreeMenu.exportFolder"), icon: <Download size={14} /> });
  }

  if (advanced.length) {
    collaborate.push({
      id: "folder_more_menu",
      label: t("knowledgeTreeMenu.moreSettings"),
      icon: <SlidersHorizontal size={14} />,
      children: advanced,
    });
  }

  if (collaborate.length) {
    if (items.length) items.push(separator("sep-manage"));
    items.push(...collaborate);
  }

  // 4. 危险操作（红字底部隔离）
  if (capabilities.canDelete) {
    if (items.length) items.push(separator("sep-delete"));
    items.push({
      id: "delete",
      label: t("noteList.moveToTrash"),
      icon: <Trash2 size={14} />,
      danger: true,
    });
  }

  return items;
}

function descendantNotebookResources(node: KnowledgeTreeNode, nodes: KnowledgeTreeNode[]) {
  const children = new Map<string, KnowledgeTreeNode[]>();
  for (const candidate of nodes) {
    if (!candidate.parentId) continue;
    const list = children.get(candidate.parentId) || [];
    list.push(candidate);
    children.set(candidate.parentId, list);
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  const stack = [node];
  const visited = new Set<string>();
  while (stack.length) {
    const current = stack.pop()!;
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    if (current.resourceType === "notebook") {
      ids.add(current.resourceId);
      names.add(current.title);
    }
    for (const child of children.get(current.id) || []) stack.push(child);
  }
  return { ids, names };
}

export default function KnowledgeTreeNodeMenu({
  menu,
  menuRef,
  node,
  nodes,
  onClose,
  onOpen,
  onSplit,
  onCreate,
  onRename,
  onMove,
  onPermissions,
  onPassword,
  isNodeUnlocked,
  onUnlockNode,
  onDelete,
  onReload,
  onNotePatched,
}: KnowledgeTreeNodeMenuProps) {
  const { t } = useTranslation();
  const { state } = useApp("notebooks", "activeNote", "selectedNotebookId");
  const actions = useAppActions();
  const [note, setNote] = useState<LoadedNote | null>(null);
  const [shareNotebook, setShareNotebook] = useState<Notebook | null>(null);
  const [shareNote, setShareNote] = useState<{ id: string; title: string; resourceType?: "note" | "mindmap" } | null>(null);
  const [iconPicker, setIconPicker] = useState<{ notebook: Notebook; top: number; left: number } | null>(null);
  const [searchExclusionStatus, setSearchExclusionStatus] = useState<SearchNotebookExclusionStatus | null>(null);
  const [excelEnabled, setExcelEnabled] = useState(true);
  const [templateParent, setTemplateParent] = useState<{ parentId: string | null } | null>(null);
  const [encryptedParent, setEncryptedParent] = useState<{ parentId: string | null } | null>(null);

  useEffect(() => {
    if (!menu.isOpen) return;
    let cancelled = false;
    void isExcelCreationEnabled().then((enabled) => { if (!cancelled) setExcelEnabled(enabled); });
    return () => { cancelled = true; };
  }, [menu.isOpen]);

  useEffect(() => {
    if (!menu.isOpen || node?.resourceType !== "note") {
      setNote(null);
      return;
    }
    let cancelled = false;
    api.getNote(node.resourceId)
      .then((value) => { if (!cancelled) setNote(value); })
      .catch(() => { if (!cancelled) setNote(null); });
    return () => { cancelled = true; };
  }, [menu.isOpen, node?.id, node?.resourceId, node?.resourceType]);

  useEffect(() => {
    if (!menu.isOpen || node?.resourceType !== "notebook") {
      setSearchExclusionStatus(null);
      return;
    }
    let cancelled = false;
    setSearchExclusionStatus(null);
    listSearchNotebookExclusions()
      .then((response) => {
        if (cancelled) return;
        setSearchExclusionStatus(resolveSearchNotebookExclusionStatus(
          node.resourceId,
          response.direct,
          state.notebooks,
        ));
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn("[KnowledgeTreeNodeMenu] failed to load search exclusion status", error);
      });
    return () => { cancelled = true; };
  }, [menu.isOpen, node?.id, node?.resourceId, node?.resourceType, state.notebooks]);

  const { contextMenuItems: pluginMenuItems } = usePluginSlots();
  const pluginTarget: PluginContextMenuTarget | null = node?.resourceType === "note" ? "note"
    : node?.resourceType === "notebook" ? "notebook" : node?.resourceType === "file" ? "attachment" : null;
  const pluginMenuContext = useMemo<Record<string, unknown>>(
    () => node ? { id: node.resourceId, nodeId: node.id, title: node.title, resourceType: node.resourceType, workspaceId: node.workspaceId } : {},
    [node],
  );
  const items = useMemo(
    () => node ? [
      ...buildKnowledgeTreeNodeMenuItems(node, note, searchExclusionStatus, t, { excelEnabled }),
      ...(pluginTarget ? pluginContextMenuItems(pluginTarget, pluginMenuContext, pluginMenuItems) : []),
    ] : [],
    [excelEnabled, node, note, pluginMenuContext, pluginMenuItems, pluginTarget, searchExclusionStatus, t],
  );

  const openLoadedNote = (value: LoadedNote) => {
    if (value.noteType === "excel") {
      pushExcelAppPath(value.id);
      actions.setMobileSidebar(false);
      return;
    }
    if (value.noteType === "sheet") {
      pushSheetAppPath(value.id);
      actions.setMobileSidebar(false);
      return;
    }
    actions.setActiveNote(value);
    actions.setSelectedNotebook(value.notebookId);
    actions.setSelectedTag(null);
    actions.setViewMode("notebook");
    actions.openNoteTab({
      id: value.id,
      title: value.title,
      notebookId: value.notebookId,
      workspaceId: value.workspaceId,
      contentFormat: value.contentFormat,
      isLocked: value.isLocked,
      isTrashed: value.isTrashed,
      updatedAt: value.updatedAt,
    });
    actions.setMobileView("editor");
    actions.setMobileSidebar(false);
  };

  const importWord = async () => {
    if (!node) return;
    const imported = await importWordIntoKnowledgeTree({
      parent: node,
      nodes,
      fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId,
    });
    if (!imported) return;
    revealCreatedKnowledgeTreeNote(node.id);
    openLoadedNote(imported);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const importHtml = async () => {
    if (!node) return;
    const imported = await importHtmlIntoKnowledgeTree({
      parent: node,
      nodes,
      fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId,
    });
    if (!imported) return;
    revealCreatedKnowledgeTreeNote(node.id);
    openLoadedNote(imported);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const importPpt = async () => {
    if (!node) return;
    const imported = await importPptIntoKnowledgeTree({
      parent: node,
      nodes,
      fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId,
    });
    if (!imported) return;
    revealCreatedKnowledgeTreeNote(node.id);
    openLoadedNote(imported);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const importSheet = async () => {
    if (!node) return;
    const imported = await importSheetIntoKnowledgeTree({
      parent: node,
      nodes,
      fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId,
    });
    if (!imported) return;
    revealCreatedKnowledgeTreeNote(node.id, imported.id);
    pushSheetAppPath(imported.resourceId);
    actions.setMobileSidebar(false);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const importMarkdown = async () => {
    if (!node) return;
    const imported = await importMarkdownIntoKnowledgeTree({
      parent: node,
      nodes,
      fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId,
    });
    if (!imported) return;
    revealCreatedKnowledgeTreeNote(node.id);
    openLoadedNote(imported);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const importMarkdownZip = async () => {
    if (!node) return;
    const imported = await importMarkdownZipIntoKnowledgeTree({
      parent: node,
      nodes,
      fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId,
    });
    if (!imported) return;
    revealCreatedKnowledgeTreeNote(node.id);
    openLoadedNote(imported);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const importUrl = async () => {
    if (!node) return;
    const imported = await importWeChatArticleIntoKnowledgeTree({
      parent: node,
      nodes,
      fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId,
    });
    if (!imported) return;
    revealCreatedKnowledgeTreeNote(node.id);
    openLoadedNote(imported);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const getNotebook = async (): Promise<Notebook> => {
    if (!node || node.resourceType !== "notebook") throw new Error(t("knowledgeTreeMenu.notFolder"));
    const cached = state.notebooks.find((candidate) => candidate.id === node.resourceId);
    if (cached) return cached;
    const rows = await api.getNotebooks();
    const found = rows.find((candidate) => candidate.id === node.resourceId);
    if (!found) throw new Error(t("knowledgeTreeMenu.folderMissing"));
    return found;
  };

  const patchNote = async (patch: NoteStatusPatch) => {
    if (!node || node.resourceType !== "note") return;
    const current = note || await api.getNote(node.resourceId);
    await api.updateNote(current.id, patch as any);
    onNotePatched(node.id, patch);
    const next = { ...current, ...patch } as LoadedNote;
    setNote(next);
    actions.updateNoteInList({ id: current.id, ...patch } as any);
    if (patch.isLocked !== undefined) actions.updateNoteTab({ id: current.id, isLocked: patch.isLocked });
    if (state.activeNote?.id === current.id) actions.setActiveNote({ ...state.activeNote, ...patch } as any);
    actions.refreshNotes();
  };

  const duplicateCurrentNote = async () => {
    if (!node || node.resourceType !== "note") return;
    const duplicated = await api.duplicateNote(node.resourceId);
    revealCreatedKnowledgeTreeNote(duplicated.treeParentId);
    openLoadedNote(duplicated);
    actions.setSelectedKnowledgeTreeParent(duplicated.treeParentId);
    await onReload();
    actions.refreshNotes();
    actions.refreshNotebooks();
    toast.success(t("noteList.copyCreated"));
  };

  const convertFormat = async (requestedTarget?: NoteFormatConversionTarget) => {
    if (!node || node.resourceType !== "note") return;
    const current = note || await api.getNote(node.resourceId);
    const targetFormat = requestedTarget ?? getNoteFormatConversionTarget(current.contentFormat);
    const toHtml = targetFormat === "html";
    if (toHtml && current.isLocked === 1) {
      toast.warning(t("editorOps.convertLocked"));
      return;
    }
    if (toHtml && isProtectedNotePayload(current)) {
      toast.warning(t("htmlNoteFormat.encryptedBlocks"));
      return;
    }
    const targetLabel = targetFormat === "markdown" ? "Markdown" : t("knowledgeTreeMenu.richText");
    const accepted = await confirm(toHtml ? {
      title: t("htmlNoteFormat.convertToHtmlTitle"),
      description: t("htmlNoteFormat.convertToHtmlDesc"),
      confirmText: t("htmlNoteFormat.convertToHtmlConfirm"),
    } : {
      title: t("note.format.convertTitle", { target: targetLabel }),
      description: t("knowledgeTreeMenu.convertDesc"),
      confirmText: t("note.format.convertConfirm"),
    });
    if (!accepted) return;

    if (state.activeNote?.id === current.id) {
      requestActiveNoteFormatConversion({ noteId: current.id, targetFormat });
      return;
    }

    const converted = convertNoteContent(current.content, current.contentText, targetFormat, current.title);
    const updated = await api.updateNoteConfirmed(current.id, {
      ...converted,
      version: current.version,
      ...(targetFormat === "markdown" ? { syncToYjs: true } : {}),
    } as any);
    if (targetFormat !== "markdown") {
      try { await api.releaseYjsRoom(current.id); } catch { /* 下次打开时会重新建立房间 */ }
    }
    setNote(updated);
    actions.updateNoteInList({
      id: updated.id,
      contentText: updated.contentText,
      contentFormat: updated.contentFormat,
      updatedAt: updated.updatedAt,
      version: updated.version,
    });
    actions.updateNoteTab({
      id: updated.id,
      contentFormat: updated.contentFormat,
      updatedAt: updated.updatedAt,
    });
    await onReload();
    actions.refreshNotes();
    window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
      detail: { reason: "note-format-converted", noteId: current.id },
    }));
    toast.success(toHtml ? t("htmlNoteFormat.convertedToHtml") : t("noteList.converted", { target: targetLabel }));
  };

  const saveAsTemplate = async () => {
    if (!node || node.resourceType !== "note") return;
    const current = note || await api.getNote(node.resourceId);
    const name = await prompt({
      title: t("note.contextMenu.saveAsTemplate"),
      description: t("noteList.templateSnapshot"),
      defaultValue: current.title || node.title,
      confirmText: t("common.save"),
      validate: (value) => {
        const length = value.trim().length;
        if (length === 0) return t("noteList.templateNameRequired");
        return length > 200 ? t("noteList.templateNameTooLong") : null;
      },
    });
    if (name == null) return;
    await noteTemplatesApi.createFromNote(current.id, name.trim());
    toast.success(t("noteList.templateSaved"));
  };

  const exportFolder = async () => {
    if (!node || node.resourceType !== "notebook") return;
    const { ids, names } = descendantNotebookResources(node, nodes);
    const toastId = toast.info(t("knowledgeTreeMenu.exporting", { title: node.title }), 0);
    try {
      const ok = await exportNotebook({
        notebookId: node.resourceId,
        notebookName: node.title,
        descendantNotebookIds: ids,
        descendantNotebookNames: names,
      });
      toast.dismiss(toastId);
      if (ok === "canceled") return;
      if (ok) toast.success(t("export.exportComplete"));
      else toast.error(t("knowledgeTreeMenu.exportFailed"));
    } catch (error: any) {
      toast.dismiss(toastId);
      throw error;
    }
  };

  const exportNote = async (actionId: string) => {
    if (!node || node.resourceType !== "note") return;
    const noteId = node.resourceId;
    const toastId = toast.info(t("knowledgeTreeMenu.exporting", { title: node.title }), 0);
    try {
      if (actionId === "export_note_md" || actionId === "export_note_md_zip") {
        const ok = await exportSingleNote(noteId, {
          forceZip: actionId === "export_note_md_zip",
        });
        if (!ok) throw new Error(t("knowledgeTreeMenu.exportFailed"));
        if (ok === "canceled") {
          toast.dismiss(toastId);
          return;
        }
      } else if (actionId === "export_note_pdf") {
        const result = await exportSingleNoteAsPDF(noteId);
        if (!result.ok) {
          if (result.mode !== "canceled") throw new Error((result as { error?: string }).error || t("knowledgeTreeMenu.exportFailed"));
          toast.dismiss(toastId);
          return;
        }
      } else if (actionId === "export_note_png" || actionId === "export_note_jpg") {
        const fresh = await api.getNote(noteId);
        await exportNoteAsImage({
          id: fresh.id,
          title: fresh.title,
          content: fresh.content,
          contentText: fresh.contentText,
          contentFormat: fresh.contentFormat,
          updatedAt: fresh.updatedAt,
        }, { format: actionId.endsWith("png") ? "png" : "jpg" });
        toast.dismiss(toastId);
        return;
      } else if (actionId === "export_note_word") {
        const fresh = await api.getNote(noteId);
        const { exportNoteAsDocx, downloadDocxBlob } = await import("@/lib/wordNoteService");
        const blob = await exportNoteAsDocx(fresh.content || "", fresh.title || t("common.untitledNote"), undefined, fresh.id);
        await downloadDocxBlob(blob, fresh.title || t("common.untitledNote"));
      } else if (actionId === "export_note_html") {
        if (!(await exportSingleNoteAsHtml(noteId))) {
          toast.dismiss(toastId);
          return;
        }
      } else if (actionId === "export_note_ppt") {
        const fresh = await api.getNote(noteId);
        const [{ parsePptDeckJson }, { exportPptDeckToFile }] = await Promise.all([
          import("@/office"),
          import("@/lib/pptNoteService"),
        ]);
        const deck = parsePptDeckJson(fresh.content, fresh.title);
        await exportPptDeckToFile(deck, fresh.title || t("knowledgeTreeMenu.untitledPresentation"));
      }
      toast.dismiss(toastId);
      toast.success(t("export.exportComplete"));
    } catch (error) {
      toast.dismiss(toastId);
      throw error;
    }
  };

  const refreshSearchExclusionStatus = async () => {
    if (!node || node.resourceType !== "notebook") return;
    const response = await listSearchNotebookExclusions();
    setSearchExclusionStatus(resolveSearchNotebookExclusionStatus(
      node.resourceId,
      response.direct,
      state.notebooks,
    ));
  };

  const handleAction = async (actionId: string) => {
    if (actionId === "__context_menu_internal_close") {
      onClose();
      return;
    }
    if (!node) return;
    onClose();
    if (runPluginMenuAction(actionId, pluginMenuContext)) return;
    const protectedContentActions = new Set([
      "new_note",
      "new_word",
      "new_markdown",
      "new_plaintext",
      "new_ppt",
      "new_mindmap",
      "new_excel",
      "new_folder",
      "new_from_template",
      "new_encrypted",
      "import_markdown",
      "import_markdown_zip",
      "import_word",
      "import_html",
      "import_ppt",
      "import_sheet",
      "import_url",
      "export_folder",
      "transfer_folder",
      "delete",
    ]);
    if (node.nodeType === "folder" && !isNodeUnlocked(node) && protectedContentActions.has(actionId)) {
      onUnlockNode(node);
      return;
    }
    try {
      switch (actionId) {
        case "open": await onOpen(node); break;
        case "split_right": onSplit(node, "right"); break;
        case "split_down": onSplit(node, "down"); break;
        case "duplicate": await duplicateCurrentNote(); break;
        case "new_note": onCreate(node, "note"); break;
        case "new_word": onCreate(node, "word"); break;
        case "new_markdown": onCreate(node, "markdown"); break;
        case "new_plaintext": onCreate(node, "plaintext"); break;
        case "new_ppt": onCreate(node, "ppt"); break;
        case "new_mindmap": onCreate(node, "mindmap"); break;
        case "new_excel": onCreate(node, "excel"); break;
        case "new_folder": onCreate(node, "folder"); break;
        case "new_from_template": setTemplateParent({ parentId: node.id }); break;
        case "new_encrypted": setEncryptedParent({ parentId: node.id }); break;
        case "import_markdown": await importMarkdown(); break;
        case "import_markdown_zip": await importMarkdownZip(); break;
        case "import_word": await importWord(); break;
        case "import_html": await importHtml(); break;
        case "import_ppt": await importPpt(); break;
        case "import_sheet": await importSheet(); break;
        case "import_url": await importUrl(); break;
        case "toggle_pin": await patchNote({ isPinned: note?.isPinned === 1 ? 0 : 1 }); break;
        case "toggle_favorite": await patchNote({ isFavorite: note?.isFavorite === 1 ? 0 : 1 }); break;
        case "toggle_lock": await patchNote({ isLocked: note?.isLocked === 1 ? 0 : 1 }); break;
        case "convert_format": await convertFormat(); break;
        case "convert_to_html": await convertFormat("html"); break;
        case "save_as_template": await saveAsTemplate(); break;
        case "rename": await onRename(node); break;
        case "move": onMove(node); break;
        case "permissions": onPermissions(node); break;
        case "folder_password": onPassword(node); break;
        case "delete": await onDelete(node); break;
        case "share": setShareNotebook(await getNotebook()); break;
        case "share_note": setShareNote({ id: node.resourceId, title: node.title, resourceType: "note" }); break;
        case "share_mindmap": setShareNote({ id: node.resourceId, title: node.title, resourceType: "mindmap" }); break;
        case "convert_html_attachments": requestHtmlAttachmentConvert({ noteId: node.resourceId }); break;
        case "search_exclude":
          if (node.resourceType === "notebook") {
            await excludeNotebookFromSearch(node.resourceId);
            setSearchExclusionStatus({ kind: "direct", sourceNotebookId: node.resourceId });
            toast.success(t("knowledgeTreeMenu.searchExcluded", { title: node.title }));
          }
          break;
        case "search_include":
          if (node.resourceType === "notebook") {
            await includeNotebookInSearch(node.resourceId);
            await refreshSearchExclusionStatus();
            toast.success(t("knowledgeTreeMenu.searchIncluded", { title: node.title }));
          }
          break;
        case "change_icon": {
          const notebook = await getNotebook();
          setIconPicker({ notebook, top: menu.y, left: menu.x });
          break;
        }
        case "transfer_folder":
          window.dispatchEvent(new CustomEvent("nowen:open-note-transfer", {
            detail: { notebookId: node.resourceId, workspaceId: node.workspaceId },
          }));
          break;
        case "export_folder": await exportFolder(); break;
        default:
          if (actionId.startsWith("export_note_")) await exportNote(actionId);
          break;
      }
    } catch (error: any) {
      console.error("Knowledge tree context menu action failed:", error);
      toast.error(error?.message || t("common.operationFailed"));
      actions.refreshNotes();
      actions.refreshNotebooks();
    }
  };

  return (
    <>
      <ContextMenu
        isOpen={menu.isOpen && !!node}
        x={menu.x}
        y={menu.y}
        items={items}
        menuRef={menuRef}
        onAction={(actionId) => { void handleAction(actionId); }}
        header={node?.title}
      />
      {shareNotebook && <NotebookShareDialog notebook={shareNotebook} onClose={() => setShareNotebook(null)} />}
      {shareNote && (
        <ShareModal
          resourceType={shareNote.resourceType || "note"}
          noteId={shareNote.id}
          noteTitle={shareNote.title}
          onClose={() => setShareNote(null)}
        />
      )}
      <NoteTemplatePickerDialog
        open={Boolean(templateParent)}
        onClose={() => setTemplateParent(null)}
        parentId={templateParent?.parentId ?? null}
        onCreate={async (templateId) => {
          const targetParentId = templateParent?.parentId ?? null;
          const result = await noteTemplatesApi.createNote(templateId, targetParentId);
          revealCreatedKnowledgeTreeNote(targetParentId, result.node.id);
          await onReload();
          actions.refreshNotes();
          actions.refreshNotebooks();
          openLoadedNote(await api.getNote(result.noteId));
        }}
        onCreatePlugin={async (pluginId, templateId, values) => {
          const targetParentId = templateParent?.parentId ?? null;
          const result = await pluginApi.createNoteFromTemplate(pluginId, templateId, {
            workspaceId: getCurrentWorkspace(),
            parentId: targetParentId,
            values,
          });
          revealCreatedKnowledgeTreeNote(targetParentId, result.node.id);
          await onReload();
          actions.refreshNotes();
          actions.refreshNotebooks();
          openLoadedNote(await api.getNote(result.noteId));
        }}
      />
      {encryptedParent && (
        <EncryptedNoteCreateDialog
          parentId={encryptedParent.parentId}
          onClose={() => setEncryptedParent(null)}
        />
      )}
      {iconPicker && (
        <EmojiIconPicker
          currentIcon={iconPicker.notebook.icon || "📁"}
          position={{ top: iconPicker.top, left: iconPicker.left }}
          onClose={() => setIconPicker(null)}
          onSelect={(emoji) => {
            void (async () => {
              try {
                await api.updateNotebook(iconPicker.notebook.id, { icon: emoji });
                actions.updateNotebook({ id: iconPicker.notebook.id, icon: emoji });
                setIconPicker(null);
                await onReload();
                toast.success(t("knowledgeTreeMenu.iconUpdated"));
              } catch (error: any) {
                toast.error(error?.message || t("knowledgeTreeMenu.iconFailed"));
              }
            })();
          }}
        />
      )}
    </>
  );
}
